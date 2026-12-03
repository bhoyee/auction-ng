-- Buyers list (owner decisions 2026-12-01). Staff see every buyer with
-- their spend, wins, strikes and segment, sorted and paged on the server.
-- Figures come from buyer_stats, kept up to date by a worker that recomputes
-- buyers whose invoices, pickups, bids, strikes or flags changed.

-- Short buyer IDs shown to staff (B-10021).
CREATE SEQUENCE buyer_number_seq START WITH 10001;
ALTER TABLE users ADD COLUMN buyer_number BIGINT UNIQUE;
UPDATE users u SET buyer_number = n.num
FROM (
  SELECT id, nextval('buyer_number_seq') AS num
  FROM (SELECT id FROM users WHERE role = 'buyer' ORDER BY created_at, id) ordered
) n
WHERE u.id = n.id;
CREATE FUNCTION assign_buyer_number() RETURNS trigger AS $$
BEGIN
  IF NEW.role = 'buyer' AND NEW.buyer_number IS NULL THEN
    NEW.buyer_number := nextval('buyer_number_seq');
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER users_buyer_number BEFORE INSERT OR UPDATE OF role ON users
  FOR EACH ROW EXECUTE FUNCTION assign_buyer_number();

-- Name search on the Buyers list.
CREATE INDEX IF NOT EXISTS users_name_trgm_idx ON users USING gin (name gin_trgm_ops);
CREATE INDEX users_buyer_created_idx ON users (role, created_at DESC, id DESC);
-- Recently active buyers are found from their sessions.
CREATE INDEX auth_sessions_buyer_active_idx ON auth_sessions (buyer_last_active_at, user_id);

-- Settings for the Buyers module, one row.
CREATE TABLE buyer_settings (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  reseller_wins INTEGER NOT NULL DEFAULT 10 CHECK (reseller_wins BETWEEN 1 AND 1000),
  sessions_scanned_to TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  full_refresh_on DATE,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by_id UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
INSERT INTO buyer_settings (id) VALUES (1);

CREATE TABLE buyer_stats (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  lots_won INTEGER NOT NULL DEFAULT 0 CHECK (lots_won >= 0),
  lots_bid_on INTEGER NOT NULL DEFAULT 0 CHECK (lots_bid_on >= 0),
  total_spent_kobo BIGINT NOT NULL DEFAULT 0 CHECK (total_spent_kobo >= 0 AND total_spent_kobo <= 9007199254740991),
  hammer_total_kobo BIGINT NOT NULL DEFAULT 0 CHECK (hammer_total_kobo >= 0 AND hammer_total_kobo <= 9007199254740991),
  wins_30d INTEGER NOT NULL DEFAULT 0 CHECK (wins_30d >= 0),
  first_win_at TIMESTAMPTZ(3),
  last_win_at TIMESTAMPTZ(3),
  pickups_due INTEGER NOT NULL DEFAULT 0 CHECK (pickups_due >= 0),
  pickups_on_time INTEGER NOT NULL DEFAULT 0 CHECK (pickups_on_time >= 0),
  active_strikes SMALLINT NOT NULL DEFAULT 0 CHECK (active_strikes >= 0),
  open_flags INTEGER NOT NULL DEFAULT 0 CHECK (open_flags >= 0),
  last_bid_at TIMESTAMPTZ(3),
  -- Latest sign-in activity or bid; never earlier than joining.
  last_active_at TIMESTAMPTZ(3) NOT NULL,
  usual_location_id UUID REFERENCES locations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  segment VARCHAR(10) NOT NULL DEFAULT 'new' CHECK (segment IN ('reseller', 'regular', 'new')),
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX buyer_stats_spent_idx ON buyer_stats (total_spent_kobo DESC, user_id DESC);
CREATE INDEX buyer_stats_segment_spent_idx ON buyer_stats (segment, total_spent_kobo DESC, user_id DESC);
CREATE INDEX buyer_stats_won_idx ON buyer_stats (lots_won DESC, user_id DESC);
CREATE INDEX buyer_stats_active_idx ON buyer_stats (last_active_at DESC, user_id DESC);
CREATE INDEX buyer_stats_bidder_idx ON buyer_stats (last_bid_at DESC, user_id DESC) WHERE last_bid_at IS NOT NULL;
CREATE INDEX buyer_stats_location_idx ON buyer_stats (usual_location_id, total_spent_kobo DESC, user_id DESC);
CREATE INDEX buyer_stats_strikes_idx ON buyer_stats (active_strikes, total_spent_kobo DESC, user_id DESC);
CREATE INDEX buyer_stats_flagged_idx ON buyer_stats (total_spent_kobo DESC, user_id DESC) WHERE open_flags > 0;

-- Buyers whose figures need recomputing. Filled by triggers, drained by the
-- worker, so the figures never drift from the source tables.
CREATE TABLE buyer_stats_dirty (
  user_id UUID PRIMARY KEY,
  marked_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX buyer_stats_dirty_marked_idx ON buyer_stats_dirty (marked_at, user_id);
CREATE FUNCTION mark_buyer_stats_dirty() RETURNS trigger AS $$
BEGIN
  INSERT INTO buyer_stats_dirty (user_id) VALUES (NEW.user_id)
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER invoices_buyer_stats AFTER INSERT OR UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION mark_buyer_stats_dirty();
CREATE TRIGGER fulfilments_buyer_stats AFTER INSERT OR UPDATE ON fulfilments
  FOR EACH ROW EXECUTE FUNCTION mark_buyer_stats_dirty();
CREATE TRIGGER bids_buyer_stats AFTER INSERT ON bids
  FOR EACH ROW EXECUTE FUNCTION mark_buyer_stats_dirty();
CREATE TRIGGER strikes_buyer_stats AFTER INSERT OR UPDATE ON strikes
  FOR EACH ROW EXECUTE FUNCTION mark_buyer_stats_dirty();
CREATE TRIGGER risk_flags_buyer_stats AFTER INSERT OR UPDATE ON risk_flags
  FOR EACH ROW EXECUTE FUNCTION mark_buyer_stats_dirty();
CREATE FUNCTION mark_new_buyer_dirty() RETURNS trigger AS $$
BEGIN
  IF NEW.role = 'buyer' THEN
    INSERT INTO buyer_stats_dirty (user_id) VALUES (NEW.id)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER users_buyer_stats AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION mark_new_buyer_dirty();
-- Every existing buyer is worked out once after this migration.
INSERT INTO buyer_stats_dirty (user_id) SELECT id FROM users WHERE role = 'buyer';

-- Buyers module permissions; admins hold them all and can give them to
-- other staff in Staff and roles (owner, 2026-12-01).
ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve']::text[] AND revision>0);

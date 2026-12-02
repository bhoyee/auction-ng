-- Send email to one buyer (owner brief, 2026-12-01): templates staff start
-- from, editable in Settings › Email templates by staff with email.templates.
CREATE TABLE email_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(60) NOT NULL,
  kind varchar(8) NOT NULL DEFAULT 'service',
  subject varchar(150) NOT NULL,
  body text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 1,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT email_templates_kind_check CHECK (kind IN ('service', 'news')),
  CONSTRAINT email_templates_body_check CHECK (char_length(body) BETWEEN 1 AND 5000),
  CONSTRAINT email_templates_revision_check CHECK (revision > 0)
);
CREATE UNIQUE INDEX email_templates_active_name_idx ON email_templates (lower(name))
  WHERE archived_at IS NULL;
CREATE INDEX email_templates_list_idx ON email_templates (kind, archived_at, position, id);

INSERT INTO email_templates (name, kind, subject, body, position) VALUES
('Ready for pickup', 'service', 'Your items are ready at {{hub}}',
 'Your items from invoice **{{invoiceNumber}}** are packed and waiting at **{{hub}}**.

Your slot is **{{pickupSlot}}**. Please bring an ID that matches your account name and show the pickup code in your GiddyDeal app.

If you can''t make it, change your slot in the app.', 1),
('Bring your ID', 'service', 'Bring your ID when you collect',
 'When you come to collect your items, please bring a valid ID (NIN slip, driver''s licence, voter''s card or international passport) that matches the name on your account.

We can''t release items without it.', 2),
('Refund sent', 'service', 'Your refund of {{amount}} has been sent',
 'We have refunded **{{amount}}** for invoice **{{invoiceNumber}}** to your GiddyDeal wallet.

You can use it to bid straight away or withdraw it to your bank.', 3),
('Missing item', 'service', 'About a missing item on {{invoiceNumber}}',
 'We are sorry: one item on invoice **{{invoiceNumber}}** could not be found when we packed your order.

Our team is checking now and will refund it to your wallet if we can''t find it. Reply to this email if you have any questions.', 4);

-- Edit templates (admins hold every new permission and hand it out).
ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve','email.templates']::text[] AND revision>0);

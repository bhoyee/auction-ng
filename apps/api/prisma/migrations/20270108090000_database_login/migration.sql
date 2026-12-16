-- Database protection (2026-12-16). Entries in the audit log can be added but
-- never changed or removed, whoever asks. The one exception: the saved text of
-- a support chat is emptied once the chat is old enough to be cleared. Who did
-- what, and when, stays.
CREATE FUNCTION protect_audit_log() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.entity_type = 'support_message'
    AND NEW.before_ciphertext IS NULL AND NEW.after_ciphertext IS NULL
    AND to_jsonb(NEW) - 'before_ciphertext' - 'after_ciphertext'
      = to_jsonb(OLD) - 'before_ciphertext' - 'after_ciphertext' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'The audit log can only be added to.' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER audit_log_add_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION protect_audit_log();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION protect_audit_log();

-- The two things below need more than the API's own login may do, so they run
-- with the owner's rights: fixed work, checked input, fixed search path.
CREATE FUNCTION clear_support_audit_text(conversation uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE cleared integer;
BEGIN
  UPDATE public.audit_log a SET before_ciphertext = NULL, after_ciphertext = NULL
  WHERE a.entity_type = 'support_message'
    AND (a.before_ciphertext IS NOT NULL OR a.after_ciphertext IS NOT NULL)
    AND a.entity_id IN (
      SELECT m.id::text FROM public.support_messages m
      JOIN public.support_conversations c ON c.id = m.conversation_id
      -- Chats are kept for at least a year (supportRetentionDays).
      WHERE c.id = conversation AND c.closed_at < now() - interval '364 days');
  GET DIAGNOSTICS cleared = ROW_COUNT;
  RETURN cleared;
END $$;

CREATE FUNCTION refresh_report_view(view_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF view_name <> ALL (ARRAY['analytics_lot_facts', 'metrics_daily',
    'analytics_category_daily', 'analytics_bidder_daily', 'finance_monthly',
    'finance_wallet_float', 'report_lots_daily', 'report_buyer_daily',
    'report_intake_daily']) OR view_name IS NULL THEN
    RAISE EXCEPTION 'Unknown report view.';
  END IF;
  EXECUTE format('REFRESH MATERIALIZED VIEW CONCURRENTLY public.%I', view_name);
END $$;

REVOKE EXECUTE ON FUNCTION clear_support_audit_text(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION refresh_report_view(text) FROM PUBLIC;

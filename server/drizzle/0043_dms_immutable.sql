-- Revisionssichere Ablage: festgeschriebene Dokumente lassen sich in der Datenbank weder ändern noch löschen
CREATE OR REPLACE FUNCTION dms_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Festgeschriebene Dokumente (%) können nicht geändert oder gelöscht werden.', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER invoice_pdfs_immutable BEFORE UPDATE OR DELETE ON "invoice_pdfs" FOR EACH ROW EXECUTE FUNCTION dms_immutable();--> statement-breakpoint
CREATE TRIGGER invoice_reminder_pdfs_immutable BEFORE UPDATE OR DELETE ON "invoice_reminder_pdfs" FOR EACH ROW EXECUTE FUNCTION dms_immutable();--> statement-breakpoint
CREATE TRIGGER invoice_reminders_no_delete BEFORE DELETE ON "invoice_reminders" FOR EACH ROW EXECUTE FUNCTION dms_immutable();

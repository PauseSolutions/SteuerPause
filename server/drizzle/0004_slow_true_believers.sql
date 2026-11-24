-- Bereits erfasste Pausen: Eintrag um die Pausenzeit kürzen, damit die Nettozeit gleich bleibt
-- (die Pause liegt künftig als Lücke zwischen zwei Einträgen).
UPDATE "time_entries" SET "ended_at" = "ended_at" - ("break_minutes" * interval '1 minute') WHERE "break_minutes" > 0 AND "ended_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "time_entries" DROP COLUMN "break_minutes";
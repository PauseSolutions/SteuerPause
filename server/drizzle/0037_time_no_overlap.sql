CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
DO $$
BEGIN
  -- Doppelbuchungen schon in der Datenbank ausschließen (Anschließen ist erlaubt).
  -- Gibt es im Altbestand bereits Überschneidungen, wird die Regel nicht angelegt (Hinweis im Log) – die Prüfung im Server bleibt aktiv.
  IF EXISTS (
    SELECT 1 FROM time_entries a JOIN time_entries b
      ON a.user_id = b.user_id AND a.id < b.id AND a.ended_at IS NOT NULL AND b.ended_at IS NOT NULL
     AND tstzrange(a.started_at, a.ended_at) && tstzrange(b.started_at, b.ended_at)
  ) THEN
    RAISE NOTICE 'time_entries_no_overlap nicht angelegt: Altbestand enthält Überschneidungen';
  ELSE
    ALTER TABLE time_entries ADD CONSTRAINT time_entries_no_overlap
      EXCLUDE USING gist (user_id WITH =, tstzrange(started_at, ended_at) WITH &&) WHERE (ended_at IS NOT NULL);
  END IF;
END $$;

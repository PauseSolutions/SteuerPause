CREATE TABLE "client_services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text DEFAULT 'client' NOT NULL,
	"number" text,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "time_entries" ADD COLUMN "client_id" uuid;--> statement-breakpoint
ALTER TABLE "time_entries" ADD COLUMN "service_id" uuid;--> statement-breakpoint
ALTER TABLE "client_services" ADD CONSTRAINT "client_services_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_services_client_idx" ON "client_services" USING btree ("client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "client_services_name_uidx" ON "client_services" USING btree ("client_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "clients_number_uidx" ON "clients" USING btree ("number");--> statement-breakpoint
CREATE INDEX "clients_name_idx" ON "clients" USING btree ("name");--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_service_id_client_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."client_services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "time_entries_client_idx" ON "time_entries" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "time_entries_service_idx" ON "time_entries" USING btree ("service_id");--> statement-breakpoint
-- Der interne Eintrag „Intern“ mit den Standard-Kategorien
INSERT INTO "clients" ("kind", "name", "source") VALUES ('internal', 'Intern', 'manual');--> statement-breakpoint
INSERT INTO "client_services" ("client_id", "name", "sort")
  SELECT c."id", v.name, v.sort FROM "clients" c, (VALUES ('Schulung', 1), ('Verwaltung', 2), ('Akquise', 3), ('Team & Organisation', 4), ('Ohne Kategorie', 9)) AS v(name, sort) WHERE c."kind" = 'internal';--> statement-breakpoint
-- Bisherige Projekte (auch gelöschte, die nur noch als Name an Zeiten hängen) werden zu internen Kategorien
INSERT INTO "client_services" ("client_id", "name", "sort")
  SELECT (SELECT "id" FROM "clients" WHERE "kind" = 'internal'), n.name, 10
  FROM (SELECT "name" FROM "projects" UNION SELECT "deleted_project_name" FROM "time_entries" WHERE "deleted_project_name" IS NOT NULL) n
  ON CONFLICT ("client_id", "name") DO NOTHING;--> statement-breakpoint
UPDATE "time_entries" te SET
  "client_id" = (SELECT "id" FROM "clients" WHERE "kind" = 'internal'),
  "service_id" = (SELECT s."id" FROM "client_services" s WHERE s."client_id" = (SELECT "id" FROM "clients" WHERE "kind" = 'internal')
                  AND s."name" = COALESCE((SELECT p."name" FROM "projects" p WHERE p."id" = te."project_id"), te."deleted_project_name", 'Ohne Kategorie'));--> statement-breakpoint
ALTER TABLE "time_entries" DROP CONSTRAINT "time_entries_project_id_projects_id_fk";--> statement-breakpoint
DROP INDEX "time_entries_project_idx";--> statement-breakpoint
ALTER TABLE "time_entries" DROP COLUMN "project_id";--> statement-breakpoint
ALTER TABLE "time_entries" DROP COLUMN "deleted_project_name";--> statement-breakpoint
ALTER TABLE "projects" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "projects" CASCADE;

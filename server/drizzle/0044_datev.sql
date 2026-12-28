CREATE TABLE "datev_integration" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"base_url" text,
	"username" text,
	"password_enc" text,
	"verify_tls" boolean DEFAULT true NOT NULL,
	"clients_path" text DEFAULT '/master-data/v1/clients' NOT NULL,
	"employees_path" text DEFAULT '/master-data/v1/employees' NOT NULL,
	"responsible_field" text,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"last_summary" jsonb
);
--> statement-breakpoint
CREATE TABLE "datev_staff" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"datev_key" text NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"user_id" uuid,
	"manual" boolean DEFAULT false NOT NULL,
	"listed" boolean DEFAULT false NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "datev_id" text;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "datev_responsible" text;--> statement-breakpoint
ALTER TABLE "datev_staff" ADD CONSTRAINT "datev_staff_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "datev_staff_key_uidx" ON "datev_staff" USING btree ("datev_key");
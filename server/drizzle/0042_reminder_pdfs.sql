CREATE TABLE "invoice_reminder_pdfs" (
	"reminder_id" uuid PRIMARY KEY NOT NULL,
	"data" "bytea" NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoice_reminder_pdfs" ADD CONSTRAINT "invoice_reminder_pdfs_reminder_id_invoice_reminders_id_fk" FOREIGN KEY ("reminder_id") REFERENCES "public"."invoice_reminders"("id") ON DELETE cascade ON UPDATE no action;
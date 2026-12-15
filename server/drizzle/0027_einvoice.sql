ALTER TABLE "invoice_customers" ADD COLUMN "leitweg_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "xml_zugferd" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "xml_xrechnung" text;
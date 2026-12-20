ALTER TABLE "invoice_services" ADD COLUMN "rate_base" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
UPDATE "invoice_services" SET "rate_base" = 20 WHERE "standard_key" IN ('24-10','24-11','24-11a','24-14','24-15','24-a4','27-1','33-4');--> statement-breakpoint
UPDATE "invoice_items" ii SET "stbvv" = jsonb_set(ii."stbvv", '{base}', '20')
  FROM "invoice_services" s, "invoices" inv
 WHERE ii."service_id" = s."id" AND s."rate_base" = 20 AND ii."stbvv" IS NOT NULL
   AND inv."id" = ii."invoice_id" AND inv."status" IN ('draft', 'review');

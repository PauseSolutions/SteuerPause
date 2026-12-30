-- Standard-Leistungen der Mandanten umbenennen (Id bleibt, gebuchte Zeiten bleiben zugeordnet) und neu ordnen
UPDATE "client_services" s
SET "name" = m.new_name, "sort" = m.new_sort
FROM (VALUES
  ('Buchhaltung', 'Finanzbuchhaltung', 0),
  ('Lohn & Gehalt', 'Lohnbuchhaltung', 1),
  ('Jahresabschluss', 'Jahresabschluss / Steuererklärung', 2),
  ('Steuererklärungen', 'Steuererklärung', 3),
  ('Beratung', 'Diverses', 4)
) AS m(old_name, new_name, new_sort)
WHERE s."name" = m.old_name
  AND EXISTS (SELECT 1 FROM "clients" c WHERE c."id" = s."client_id" AND c."kind" = 'client')
  AND NOT EXISTS (SELECT 1 FROM "client_services" t WHERE t."client_id" = s."client_id" AND t."name" = m.new_name);

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  numeric,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid, jsonb } from 'drizzle-orm/pg-core';

export const roleEnum = pgEnum('role', ['chef', 'ma']);
export const absenceTypeEnum = pgEnum('absence_type', ['vacation', 'sick', 'other']);
export const absenceStatusEnum = pgEnum('absence_status', [
  'pending',
  'approved',
  'rejected',
  'cancelled',
]);

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export interface DayTemplate { start: string; end: string; breakAt: string; breakMin: number }

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: roleEnum('role').notNull().default('ma'),
  /** Eigenes Bundesland (BW, BY, BE, …) für die Feiertage – leer (null) = wie die Firma */
  state: text('state'),
  /** Eintrittsdatum – ab hier läuft das Überstundenkonto */
  employmentStart: date('employment_start', { mode: 'string' }).notNull(),
  /** Anfangssaldo des Überstundenkontos (z. B. Übernahme aus dem Altsystem) */
  openingOvertimeHours: doublePrecision('opening_overtime_hours').notNull().default(0),
  /** false = Arbeitsvertrag ohne Zeitbindung (z. B. Provision): Zeiten werden erfasst, aber es gibt kein Soll und kein Überstundenkonto */
  timeBinding: boolean('time_binding').notNull().default(true),
  /** Vertragsende (letzter Arbeitstag der Anstellung); null = unbefristet. Danach kein Soll, im Austrittsjahr anteiliger Urlaub. */
  employmentEnd: date('employment_end', { mode: 'string' }),
  active: boolean('active').notNull().default(true),
  /** archiviert: nicht in Listen, nicht anmeldbar – aber mit allen Daten erhalten (Gegenstück zum Löschen) */
  archived: boolean('archived').notNull().default(false),
  /** Eigene Reihenfolge der Kollegen im Teamkalender (Benutzer-IDs); nicht genannte folgen alphabetisch */
  teamOrder: jsonb('team_order').$type<string[]>(),
  /** Kollegen, die diese Person im Teamkalender nicht sehen möchte (Benutzer-IDs) */
  teamHidden: jsonb('team_hidden').$type<string[]>(),
  /** Zusätzliche Rechte neben der Rolle (z. B. 'boards'); die Rolle „chef“ hat alle Rechte */
  permissions: jsonb('permissions').$type<string[]>(),
  /** Darstellung: system | light | dark – pro Benutzer in der Datenbank */
  theme: text('theme').notNull().default('system'),
  /** Startpasswort (aus der Einrichtung) muss beim ersten Anmelden geändert werden */
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  /** Eigene Standardzeiten je Wochentag (Schlüssel '1' = Montag … '7' = Sonntag); fehlt ein Tag, gilt der Standardtag der Firma */
  dayTemplates: jsonb('day_templates').$type<Record<string, DayTemplate>>(),
  createdAt: createdAt(),
});

export const sessions = pgTable(
  'sessions',
  {
    /** SHA-256 des Cookie-Tokens */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** 'web' = Browser-Cookie, 'app' = Bearer-Token einer nativen App */
    kind: text('kind').notNull().default('web'),
    /** Anzeigename des Geräts (z. B. „iPhone von Lennart“) */
    label: text('label'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

/** Sollzeit-Verlauf: Wochenstunden gelten ab `validFrom` bis zum nächsten Eintrag */
export const workSchedules = pgTable(
  'work_schedules',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    validFrom: date('valid_from', { mode: 'string' }).notNull(),
    /** Sollzeit pro Woche … */
    weeklyHours: doublePrecision('weekly_hours'),
    /** … oder pro Monat (Monatskontingent) – genau eines von beiden ist gesetzt */
    monthlyHours: doublePrecision('monthly_hours'),
    /** Arbeitstage als ISO-Wochentage 1 (Mo) … 7 (So), z. B. '2345' = Di–Fr (Teilzeit) */
    workdays: text('workdays').notNull().default('12345'),
  /** Wochentage, auf die der URLAUB gerechnet wird (z. B. '12345' = 5-Tage-Woche, obwohl die Person nur 2 Tage arbeitet); null = wie die Arbeitstage */
  vacationWeekdays: text('vacation_weekdays'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.validFrom] }),
    check('work_schedules_one_basis', sql`(${t.weeklyHours} is null) <> (${t.monthlyHours} is null)`),
  ],
);

/** Genau eine Zeile (id = 1): globale Einstellungen inkl. Zeitraum-Sperre */
export const settings = pgTable('settings', {
  id: integer('id').primaryKey().default(1),
  /** Einträge bis einschließlich diesem Datum sind gesperrt */
  lockedUntil: date('locked_until', { mode: 'string' }),
  /** Überstundenkonto rechnet erst ab diesem Datum (Einführung des Portals); davor gibt es weder Soll noch Minusstunden. leer = ab Eintritt */
  overtimeStart: date('overtime_start', { mode: 'string' }),
  /** Rückwirkend erlaubt: höchstens so viele Tage in die Vergangenheit (null = unbegrenzt) */
  pastDaysLimit: integer('past_days_limit'),
  /** Höchstens so viele Tage im Voraus dürfen Zeiten erfasst werden (0 = nur heute); null = keine Begrenzung */
  futureDaysLimit: integer('future_days_limit'),
  /** Darf der Chef gesperrte Zeiträume trotzdem bearbeiten? */
  chefBypassLock: boolean('chef_bypass_lock').notNull().default(false),
  /** Name der eigenen Firma (immer der „Kunde“) */
  companyName: text('company_name').notNull().default('Steuer-Pause'),
  /** Bundesland der Firma – Standard für die Feiertage aller Mitarbeiter (sofern sie kein eigenes haben) */
  companyState: text('company_state').notNull().default('NW'),
  /** Standardtag der Firma (Schnellwahl beim Zeit erfassen): Beginn, Ende, Pause – jeder Mitarbeiter kann ihn pro Wochentag überschreiben */
  defaultDay: jsonb('default_day').$type<DayTemplate>().notNull().default({ start: '08:00', end: '16:30', breakAt: '12:00', breakMin: 30 }),
  /** Krankschreibung nötig, wenn eine Krankheit länger als so viele Kalendertage dauert (null = nie) */
  sickNoteAfterDays: integer('sick_note_after_days').default(3),
  /** Benachrichtigungen per E-Mail (über Microsoft Graph). Passwort-vergessen ist immer an und nicht abschaltbar. */
  notifyNewRequest: boolean('notify_new_request').notNull().default(true),
  notifyDecision: boolean('notify_decision').notNull().default(true),
  /** Absender-Postfach für E-Mails (Graph: /users/{Absender}/sendMail) */
  mailSender: text('mail_sender'),
  /** Öffentliche Adresse der App (für Links in E-Mails), z. B. https://beta.steuer-pause.de */
  appUrl: text('app_url'),
  mailLastError: text('mail_last_error'),
  mailLastAt: timestamp('mail_last_at', { withTimezone: true }),
});

/** Wer in DATEV für einen Mandanten zuständig ist (nur vom DATEV-Abgleich gesetzt); diese Mandanten stehen für die Person zuerst */
export const clientAccess = pgTable('client_access', {
  clientId: uuid('client_id').notNull().references(() => clients.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.clientId, t.userId] }), index('client_access_user_idx').on(t.userId)]);

/** Mandanten, die eine Rolle (Chef / MA) nicht sehen darf: keine Zeitbuchung, keine Rechnungen, keine Rechnungsansicht dazu */
export const clientBlocks = pgTable('client_blocks', {
  role: text('role').notNull(),
  clientId: uuid('client_id').notNull().references(() => clients.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.role, t.clientId] })]);

/** Nummernbereiche, die eine Rolle nicht sehen darf (gilt auch für später neu dazukommende Mandanten), z. B. 70000–80000 */
export const clientBlockRanges = pgTable('client_block_ranges', {
  role: text('role').notNull(),
  fromNr: bigint('from_nr', { mode: 'number' }).notNull(),
  toNr: bigint('to_nr', { mode: 'number' }).notNull(),
}, (t) => [primaryKey({ columns: [t.role, t.fromNr, t.toNr] })]);

/**
 * API-Schlüssel für Automatisierungen (z. B. n8n, Skripte). Ein Schlüssel handelt als die Person, die ihn erstellt hat (Teamleitung).
 * Gespeichert wird nur der SHA-256-Hash; das Präfix dient zur Wiedererkennung in der Liste.
 */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    prefix: text('prefix').notNull(),
    createdBy: uuid('created_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
);

/** Einmal-Links zum Zurücksetzen des Passworts (nur der SHA-256-Hash des Tokens wird gespeichert) */
export const passwordResets = pgTable(
  'password_resets',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('password_resets_user_idx').on(t.userId)],
);

/**
 * Mandanten (Zeiterfassung): genau ein interner Eintrag „Intern“ (kind = 'internal', seine Leistungen sind die internen Kategorien,
 * z. B. Schulung) und beliebig viele Mandanten (kind = 'client', Nummer = DATEV-Mandantennummer). Später kommen sie aus dem DATEV-Sync.
 */
export const clients = pgTable(
  'clients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull().default('client'),
    /** DATEV-Mandantennummer (eindeutig, optional) */
    number: text('number'),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    /** 'manual' | 'datev' | 'demo' – Testmandanten lassen sich gesammelt entfernen */
    source: text('source').notNull().default('manual'),
    /** zuständiger Kollege (Mandantenbetreuer); „Meine Mandanten“ stehen bei der Zeiterfassung zuerst */
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    /** Anschrift und Kontakt – wird beim Anlegen als Rechnungskunde übernommen (E-Rechnung braucht sie) */
    street: text('street').notNull().default(''),
    zip: text('zip').notNull().default(''),
    city: text('city').notNull().default(''),
    country: text('country').notNull().default('Deutschland'),
    email: text('email').notNull().default(''),
    phone: text('phone').notNull().default(''),
    /** Kennung des Mandanten in DATEV (GUID) und der dort genannte Zuständige (Rohtext) – nur bei Mandanten aus dem DATEV-Abgleich */
    datevId: text('datev_id'),
    datevResponsible: text('datev_responsible'),
    createdAt: createdAt(),
  },
  (t) => [check('clients_kind_chk', sql`${t.kind} in ('internal', 'client')`), uniqueIndex('clients_number_uidx').on(t.number), index('clients_name_idx').on(t.name), index('clients_owner_idx').on(t.ownerId)],
);

/** Leistungen je Mandant (z. B. Buchhaltung, Jahresabschluss) bzw. interne Kategorien beim Eintrag „Intern“ */
export const clientServices = pgTable(
  'client_services',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id').notNull().references(() => clients.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sort: integer('sort').notNull().default(0),
    active: boolean('active').notNull().default(true),
    /** „Extra Arbeit“: wird rot markiert und später gesondert abgerechnet (in der Rechnungsstellung oben gelistet) */
    extra: boolean('extra').notNull().default(false),
  },
  (t) => [index('client_services_client_idx').on(t.clientId), uniqueIndex('client_services_name_uidx').on(t.clientId, t.name)],
);

export const timeEntries = pgTable(
  'time_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    /** Wofür gearbeitet wurde: Mandant (bzw. „Intern“) und Leistung (bzw. interne Kategorie). Leer nur bei Importen ohne Zuordnung. */
    clientId: uuid('client_id').references(() => clients.id),
    serviceId: uuid('service_id').references(() => clientServices.id),
    description: text('description').notNull().default(''),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    /** Nachvollziehbarkeit: wann und von wem erfasst bzw. zuletzt geändert */
    createdAt: createdAt(),
    createdBy: uuid('created_by').references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by').references(() => users.id),
    /** Herkunft bei Import/Sync, z. B. „clockodo:12345“ – macht den Abgleich wiederholbar (anlegen/aktualisieren/löschen) */
    externalId: text('external_id'),
    /** Gehören mehrere Einträge zu einem gemeinsamen Arbeitsblock (ein Block, mehrere Tätigkeiten), tragen sie dieselbe blockId */
    blockId: uuid('block_id'),
    /** Zeit „auf einen Mitarbeiter“ gebucht (z. B. Gespräch, Einarbeitung): nur Chefs setzen das, zusätzlich zu Mandant/Leistung (meist Intern) */
    aboutUserId: uuid('about_user_id'),
  },
  (t) => [
    index('time_entries_block_idx').on(t.blockId),
    index('time_entries_user_start_idx').on(t.userId, t.startedAt),
    index('time_entries_start_idx').on(t.startedAt), // Berichte/Kontrolle über alle Personen im Zeitraum
    index('time_entries_client_idx').on(t.clientId, t.startedAt), // gebuchte Zeiten je Mandant (Rechnung, Berichte)
    index('time_entries_service_idx').on(t.serviceId),
    check('time_entries_end_after_start', sql`${t.endedAt} is null or ${t.endedAt} > ${t.startedAt}`),
    uniqueIndex('time_entries_external_uidx').on(t.externalId),
  ],
);

export const vacationEntitlements = pgTable(
  'vacation_entitlements',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    year: integer('year').notNull(),
    days: doublePrecision('days').notNull().default(30),
    carryover: doublePrecision('carryover').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.year] })],
);

export const absences = pgTable(
  'absences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    type: absenceTypeEnum('type').notNull().default('vacation'),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    halfDay: boolean('half_day').notNull().default(false),
    /** Arbeitstage (ohne Wochenenden/Feiertage), 0.5 bei halbem Tag */
    days: doublePrecision('days').notNull(),
    status: absenceStatusEnum('status').notNull().default('pending'),
    note: text('note'),
    decidedBy: uuid('decided_by').references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    /** Krankschreibung (AU) liegt vor – vom Chef bestätigt */
    sickNoteConfirmedAt: timestamp('sick_note_confirmed_at', { withTimezone: true }),
    sickNoteConfirmedBy: uuid('sick_note_confirmed_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index('absences_user_idx').on(t.userId, t.startDate)],
);

/** Zusätzliche freie Tage (Brückentage, Betriebsferien) – gelten für alle */
export const companyHolidays = pgTable('company_holidays', {
  id: uuid('id').primaryKey().defaultRandom(),
  date: date('date', { mode: 'string' }).notNull().unique(),
  name: text('name').notNull(),
  /** true = nur ein halber Tag frei (z. B. 24.12. und 31.12.): Soll nur 50 %, Urlaub zählt 0,5 Tage */
  half: boolean('half').notNull().default(false),
});

/** Anbindung an einen Office-365-Kalender (Microsoft Graph). Genau eine Zeile (id = 1). */
export const m365Integration = pgTable('m365_integration', {
  id: integer('id').primaryKey().default(1),
  enabled: boolean('enabled').notNull().default(false),
  tenantId: text('tenant_id'),
  clientId: text('client_id'),
  /** verschlüsselt (AES-256-GCM) – wird nie an den Browser ausgeliefert */
  clientSecretEnc: text('client_secret_enc'),
  /** Postfach, dessen Kalender beschrieben wird (z. B. der Shared Mailbox) */
  mailbox: text('mailbox'),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastError: text('last_error'),
});

/** Zuordnung Abwesenheit → Termin im Office-365-Kalender */
export const calendarEvents = pgTable('calendar_events', {
  absenceId: uuid('absence_id')
    .primaryKey()
    .references(() => absences.id, { onDelete: 'cascade' }),
  eventId: text('event_id').notNull(),
  /** Hash des zuletzt geschriebenen Inhalts – unveränderte Termine werden nicht erneut gesendet */
  payloadHash: text('payload_hash').notNull(),
  syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
});

/* ====================== Aufgaben-Boards (Trello/Planka-Stil) ====================== */
export const boards = pgTable('boards', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** 'private' = nur Besitzer und eingeladene Mitarbeiter, 'public' = alle mit dem Recht „Aufgaben-Boards“ */
  visibility: text('visibility').notNull().default('private'),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const boardMembers = pgTable(
  'board_members',
  {
    boardId: uuid('board_id').notNull().references(() => boards.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.boardId, t.userId] })],
);

export const boardColumns = pgTable(
  'board_columns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id').notNull().references(() => boards.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    position: integer('position').notNull().default(0),
  },
  (t) => [index('board_columns_board_idx').on(t.boardId)],
);

export const boardCards = pgTable(
  'board_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id').notNull().references(() => boards.id, { onDelete: 'cascade' }),
    /** null = „Ohne Zuordnung“ (noch keiner Spalte zugewiesen); wird eine Spalte gelöscht, landen ihre Karten dort */
    columnId: uuid('column_id').references(() => boardColumns.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    dueDate: date('due_date', { mode: 'string' }),
    done: boolean('done').notNull().default(false),
    /** Farbmarke der Karte (z. B. 'red', 'amber', 'green', 'blue', 'violet') */
    color: text('color'),
    position: integer('position').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('board_cards_column_idx').on(t.columnId), index('board_cards_board_idx').on(t.boardId)],
);

/** Verantwortliche je Karte (beliebig viele) */
export const cardAssignees = pgTable(
  'card_assignees',
  {
    cardId: uuid('card_id').notNull().references(() => boardCards.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.cardId, t.userId] }), index('card_assignees_user_idx').on(t.userId)],
);

/* ------------------------------------------------------------------ Rechnungen */

/** Einstellungen der Rechnungsstellung (genau eine Zeile): Firmendaten, Nummernkreis, Texte, Design – als geprüftes JSON */
export const invoiceSettings = pgTable('invoice_settings', {
  id: integer('id').primaryKey().default(1),
  data: jsonb('data').notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const invoiceCustomers = pgTable('invoice_customers', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Kundennummer (frei vergebbar) */
  number: text('number').notNull().default(''),
  name: text('name').notNull(),
  contact: text('contact').notNull().default(''),
  street: text('street').notNull().default(''),
  zip: text('zip').notNull().default(''),
  city: text('city').notNull().default(''),
  country: text('country').notNull().default('Deutschland'),
  email: text('email').notNull().default(''),
  phone: text('phone').notNull().default(''),
  vatId: text('vat_id').notNull().default(''),
  /** Leitweg-ID bei Rechnungen an öffentliche Auftraggeber (XRechnung) */
  leitwegId: text('leitweg_id').notNull().default(''),
  notes: text('notes').notNull().default(''),
  archived: boolean('archived').notNull().default(false),
  /** verknüpfter Mandant der Zeiterfassung (ein Mandant = ein Kunde) – darüber sieht man bei der Rechnung die gebuchten Zeiten */
  clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('invoice_customers_client_uidx').on(t.clientId)]);

/** Rechnungsvorlagen („Standard-Rechnungen“): Texte und Positionen, aus denen neue Entwürfe entstehen */
/** Binärdaten (bytea) als Buffer */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea', fromDriver: (v) => Buffer.from(v) });

/** Archiv der freigegebenen Rechnungs-PDFs (eigene Tabelle, damit Listen die Binärdaten nie mitladen) */
export const invoicePdfs = pgTable('invoice_pdfs', {
  invoiceId: uuid('invoice_id').primaryKey().references(() => invoices.id, { onDelete: 'cascade' }),
  data: bytea('data').notNull(),
});

/** Zertifikat zum Signieren der Rechnungs-PDFs (PKCS#12, Passwort verschlüsselt) */
export const signingCert = pgTable('signing_cert', {
  id: integer('id').primaryKey().default(1),
  p12: bytea('p12').notNull(),
  passwordEnc: text('password_enc').notNull(),
  subject: text('subject').notNull().default(''),
  issuer: text('issuer').notNull().default(''),
  fingerprint: text('fingerprint').notNull().default(''),
  validFrom: timestamp('valid_from', { withTimezone: true }).notNull(),
  validTo: timestamp('valid_to', { withTimezone: true }).notNull(),
  selfSigned: boolean('self_signed').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const invoiceTemplates = pgTable('invoice_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** Rechnungstitel, Einleitung, Schluss; leer = Vorgaben aus den Einstellungen */
  title: text('title').notNull().default(''),
  intro: text('intro').notNull().default(''),
  outro: text('outro').notNull().default(''),
  discountPct: numeric('discount_pct', { precision: 7, scale: 3, mode: 'number' }).notNull().default(0),
  discountCents: integer('discount_cents').notNull().default(0),
  /** Positionen wie im Rechnungsentwurf (title, description, quantity, unit, unitPriceCents, discountPct, taxRate, stbvv, serviceId) */
  items: jsonb('items').$type<Record<string, unknown>[]>().notNull().default([]),
  position: integer('position').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Leistungskatalog: eigene Leistungen und aus dem Standard (z. B. StBVV) übernommene */
export const invoiceServices = pgTable('invoice_services', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** Bereich/Kategorie (z. B. „Steuererklärungen“, „Buchführung“) */
  area: text('area').notNull().default(''),
  /** 'fixed' = Festpreis/Betrag, 'hourly' = Zeitgebühr (Stunden), 'stbvv' = Gebühr nach Gegenstandswert, Tabelle und Zehntelsatz */
  kind: text('kind').notNull().default('fixed'),
  /** Abrechnungszeitraum: 'once' = einmalig, 'monthly' = je Monat (Leistungszeitraum in Monaten), 'yearly' = je Jahr */
  billing: text('billing').notNull().default('once'),
  unit: text('unit').notNull().default('Stk.'),
  unitPriceCents: integer('unit_price_cents').notNull().default(0),
  taxRate: numeric('tax_rate', { precision: 7, scale: 3, mode: 'number' }).notNull().default(19),
  /** StBVV: Tabelle 'A' | 'B' | 'C' und Rahmen in Zehnteln (z. B. 1/10 bis 6/10, Vorschlag 3/10) */
  stbvvTable: text('stbvv_table'),
  tenthFrom: doublePrecision('tenth_from'),
  tenthTo: doublePrecision('tenth_to'),
  tenthDefault: doublePrecision('tenth_default'),
  /** Nenner des Gebührenrahmens laut Verordnung: 10 (Zehntel) oder 20 (Zwanzigstel, z. B. § 27, § 24 Abs. 1 Nr. 10–15) – gespeichert wird immer in Zehnteln */
  rateBase: integer('rate_base').notNull().default(10),
  /** Bezeichnung des Gegenstandswerts (z. B. „Summe der positiven Einkünfte“) und Mindestgegenstandswert in Euro */
  valueLabel: text('value_label').notNull().default(''),
  valueMin: doublePrecision('value_min'),
  /** Fundstelle, z. B. „§ 24 Abs. 1 Nr. 1 StBVV“ */
  paragraph: text('paragraph').notNull().default(''),
  /** 'custom' = selbst angelegt, 'standard' = aus dem Standardkatalog übernommen */
  source: text('source').notNull().default('custom'),
  standardKey: text('standard_key'),
  active: boolean('active').notNull().default(true),
  /** Favorit: erscheint im Katalog-Dialog der Rechnung ganz oben */
  favorite: boolean('favorite').notNull().default(false),
  createdAt: createdAt(),
});

export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Rechnungsnummer – erst beim Abschließen vergeben (lückenlos je Nummernkreis) */
    number: text('number').unique(),
    /** 'draft' | 'open' (gestellt) | 'paid' | 'cancelled' */
    status: text('status').notNull().default('draft'),
    customerId: uuid('customer_id').references(() => invoiceCustomers.id, { onDelete: 'set null' }),
    /** Kundendaten zum Zeitpunkt der Rechnung (bleiben bei späteren Änderungen unverändert) */
    customer: jsonb('customer').notNull().default({}),
    /** Absenderdaten zum Zeitpunkt des Abschließens */
    seller: jsonb('seller'),
    issueDate: date('issue_date', { mode: 'string' }).notNull(),
    serviceFrom: date('service_from', { mode: 'string' }),
    serviceTo: date('service_to', { mode: 'string' }),
    dueDate: date('due_date', { mode: 'string' }),
    title: text('title').notNull().default('Rechnung'),
    reference: text('reference').notNull().default(''),
    intro: text('intro').notNull().default(''),
    outro: text('outro').notNull().default(''),
    smallBusiness: boolean('small_business').notNull().default(false),
    /** beim Abschließen erzeugte E-Rechnungs-Dateien (CII): ZUGFeRD/Factur-X (im PDF eingebettet) und XRechnung */
    /** Freigabe-Ablauf: abgegeben (zur Freigabe), freigegeben, versendet */
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: uuid('submitted_by').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentTo: text('sent_to').notNull().default(''),
    /** Archiv: das beim Freigeben erzeugte PDF (unveränderlich), seine Prüfsumme (SHA-256) und die Verkettung mit der vorherigen Rechnung */
    pdfSha256: text('pdf_sha256'),
    pdfChainHash: text('pdf_chain_hash'),
    pdfArchivedAt: timestamp('pdf_archived_at', { withTimezone: true }),
    /** Zertifikat (Antragsteller), mit dem das PDF signiert wurde; null = nicht signiert */
    pdfSignedBy: text('pdf_signed_by'),
    /** 'invoice' oder 'storno' (Stornorechnung, bezieht sich auf cancelsId) */
    kind: text('kind').notNull().default('invoice'),
    cancelsId: uuid('cancels_id'),
    xmlZugferd: text('xml_zugferd'),
    xmlXrechnung: text('xml_xrechnung'),
    discountPct: numeric('discount_pct', { precision: 7, scale: 3, mode: 'number' }).notNull().default(0),
    discountCents: integer('discount_cents').notNull().default(0),
    discountAmountCents: integer('discount_amount_cents').notNull().default(0),
    netCents: integer('net_cents').notNull().default(0),
    taxCents: integer('tax_cents').notNull().default(0),
    grossCents: integer('gross_cents').notNull().default(0),
    taxBreakdown: jsonb('tax_breakdown').notNull().default([]),
    paidAt: date('paid_at', { mode: 'string' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('invoices_status_idx').on(t.status), index('invoices_customer_idx').on(t.customerId)],
);

export const invoiceItems = pgTable(
  'invoice_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    invoiceId: uuid('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    serviceId: uuid('service_id').references(() => invoiceServices.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    quantity: doublePrecision('quantity').notNull().default(1),
    unit: text('unit').notNull().default('Stk.'),
    unitPriceCents: integer('unit_price_cents').notNull().default(0),
    discountPct: numeric('discount_pct', { precision: 7, scale: 3, mode: 'number' }).notNull().default(0),
    taxRate: numeric('tax_rate', { precision: 7, scale: 3, mode: 'number' }).notNull().default(19),
    netCents: integer('net_cents').notNull().default(0),
    /** StBVV-Angaben (Tabelle, Gegenstandswert, Zehntel, Fundstelle) – nur bei Gebühren nach Gegenstandswert */
    stbvv: jsonb('stbvv'),
    /** Leistungszeitraum (Monate/Jahre von–bis); die Menge ist dann die Anzahl der Monate/Jahre */
    period: jsonb('period'),
  },
  (t) => [index('invoice_items_invoice_idx').on(t.invoiceId)],
);

/** Per Knopfdruck aktualisierte StBVV-Gebührentabellen (Zeile 1); ohne Zeile gelten die eingebauten Tabellen */
export const stbvvData = pgTable('stbvv_data', {
  id: integer('id').primaryKey().default(1),
  tables: jsonb('tables').notNull(),
  source: jsonb('source').notNull(),
  paragraphHashes: jsonb('paragraph_hashes').notNull().default({}),
  appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Verlauf und Kommentare einer Rechnung (Abgabe, Rückgabe mit Kommentar, Freigabe, Versand …) */
export const invoiceEvents = pgTable('invoice_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  userName: text('user_name').notNull().default(''),
  /** created | submitted | withdrawn | returned | approved | sent | marked_sent | paid | reopened | cancelled | comment */
  kind: text('kind').notNull(),
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
}, (t) => [index('invoice_events_invoice_idx').on(t.invoiceId)]);

/** Mahnungen zu einer offenen Rechnung (1. und 2. Mahnung); das PDF wird bei Bedarf aus diesen Daten erzeugt */
export const invoiceReminders = pgTable('invoice_reminders', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  level: integer('level').notNull(),
  issueDate: date('issue_date', { mode: 'string' }).notNull(),
  dueDate: date('due_date', { mode: 'string' }).notNull(),
  feeCents: integer('fee_cents').notNull().default(0),
  interestCents: integer('interest_cents').notNull().default(0),
  note: text('note').notNull().default(''),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdByName: text('created_by_name').notNull().default(''),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  sentTo: text('sent_to').notNull().default(''),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('invoice_reminders_level_uq').on(t.invoiceId, t.level)]);

/** Festgeschriebenes PDF einer Mahnung (unveränderlich, Prüfsumme SHA-256) */
export const invoiceReminderPdfs = pgTable('invoice_reminder_pdfs', {
  reminderId: uuid('reminder_id').primaryKey().references(() => invoiceReminders.id, { onDelete: 'cascade' }),
  data: bytea('data').notNull(),
  sha256: text('sha256').notNull(),
  createdAt: createdAt(),
});

/** Anbindung an den DATEV-Server (DATEVconnect). Genau eine Zeile (id = 1). */
export const datevIntegration = pgTable('datev_integration', {
  id: integer('id').primaryKey().default(1),
  enabled: boolean('enabled').notNull().default(false),
  /** z. B. http://datev-server:58454/datev/api */
  baseUrl: text('base_url'),
  username: text('username'),
  /** verschlüsselt (AES-256-GCM) – wird nie an den Browser ausgeliefert */
  passwordEnc: text('password_enc'),
  /** false = Zertifikat nicht prüfen (selbst signiertes Zertifikat im Büronetz) */
  verifyTls: boolean('verify_tls').notNull().default(true),
  clientsPath: text('clients_path').notNull().default('/master-data/v1/clients'),
  employeesPath: text('employees_path').notNull().default('/master-data/v1/employees'),
  /** Feld im Mandantendatensatz, das den Zuständigen nennt (Punktschreibweise, z. B. responsible.name); leer = automatisch suchen */
  responsibleField: text('responsible_field'),
  /** Zuständigkeiten je Mandant ({id} = DATEV-Mandanten-ID); leer = nicht abrufen */
  responsibilitiesPath: text('responsibilities_path').notNull().default('/master-data/v1/clients/{id}/responsibilities'),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastError: text('last_error'),
  lastSummary: jsonb('last_summary').$type<Record<string, number>>(),
});

/** Mitarbeiter laut DATEV (bzw. als Zuständige an Mandanten genannt) und ihre Zuordnung zu Benutzern der Zeiterfassung */
export const datevStaff = pgTable(
  'datev_staff',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** stabiler Schlüssel aus DATEV (Nummer, sonst Kennung, sonst Name) */
    datevKey: text('datev_key').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** true = von Hand zugeordnet (der Abgleich ändert das nicht mehr) */
    manual: boolean('manual').notNull().default(false),
    /** kommt aus der Mitarbeiterliste von DATEV (sonst nur als Zuständiger an einem Mandanten genannt) */
    listed: boolean('listed').notNull().default(false),
    seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('datev_staff_key_uidx').on(t.datevKey)],
);

/** Aktivitätsprotokoll: wer hat wann was geändert (nur Chefs lesen es; Einträge werden nie geändert). Bewusst ohne Fremdschlüssel – bleibt auch nach dem Löschen von Personen erhalten. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    actorId: uuid('actor_id'),
    actorName: text('actor_name').notNull().default(''),
    actorRole: text('actor_role').notNull().default(''),
    /** 'session' | 'token' | 'api-key' | 'anonym' */
    via: text('via').notNull().default('session'),
    /** kurzer Schlüssel, z. B. 'time.create' */
    action: text('action').notNull(),
    entity: text('entity').notNull().default(''),
    entityId: text('entity_id').notNull().default(''),
    targetUserId: uuid('target_user_id'),
    targetUserName: text('target_user_name').notNull().default(''),
    /** lesbare Zeile: „Zeitbuchung geändert – Finn Muster: 12.03. 08:00–16:00“ */
    summary: text('summary').notNull(),
    /** gesendete Felder (ohne Passwörter/Schlüssel) und bei Änderungen alt → neu */
    details: jsonb('details').$type<Record<string, unknown>>(),
    method: text('method').notNull().default(''),
    path: text('path').notNull().default(''),
    status: integer('status').notNull().default(200),
    ip: text('ip').notNull().default(''),
  },
  (t) => [index('audit_log_at_idx').on(t.at), index('audit_log_actor_idx').on(t.actorId), index('audit_log_target_idx').on(t.targetUserId)],
);

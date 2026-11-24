import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const roleEnum = pgEnum('role', ['admin', 'manager', 'employee']);
export const absenceTypeEnum = pgEnum('absence_type', ['vacation', 'sick', 'other']);
export const absenceStatusEnum = pgEnum('absence_status', [
  'pending',
  'approved',
  'rejected',
  'cancelled',
]);

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: roleEnum('role').notNull().default('employee'),
  /** Bundesland-Kürzel (BW, BY, BE, …) – bestimmt die Feiertage */
  state: text('state').notNull().default('NW'),
  weeklyHours: doublePrecision('weekly_hours').notNull().default(40),
  employmentStart: date('employment_start', { mode: 'string' }),
  active: boolean('active').notNull().default(true),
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
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const customers = pgTable('customers', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  number: text('number'),
  /** Standard-Stundensatz in Cent (netto) */
  hourlyRateCents: integer('hourly_rate_cents').notNull().default(0),
  note: text('note'),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    name: text('name').notNull(),
    /** überschreibt den Kundensatz, wenn gesetzt */
    hourlyRateCents: integer('hourly_rate_cents'),
    billable: boolean('billable').notNull().default(true),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index('projects_customer_idx').on(t.customerId)],
);

/** Mitarbeiterspezifischer Stundensatz je Projekt (überschreibt Projekt- und Kundensatz) */
export const projectUserRates = pgTable(
  'project_user_rates',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rateCents: integer('rate_cents').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

export const timeEntries = pgTable(
  'time_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    description: text('description').notNull().default(''),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    /** null = Timer läuft */
    endedAt: timestamp('ended_at', { withTimezone: true }),
    billable: boolean('billable').notNull().default(true),
    /** Stundensatz-Snapshot zum Zeitpunkt der Erfassung */
    rateCents: integer('rate_cents').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('time_entries_user_start_idx').on(t.userId, t.startedAt),
    index('time_entries_project_idx').on(t.projectId),
    // pro Benutzer darf höchstens ein Timer laufen
    uniqueIndex('time_entries_one_running_idx')
      .on(t.userId)
      .where(sql`${t.endedAt} is null`),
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
    createdAt: createdAt(),
  },
  (t) => [index('absences_user_idx').on(t.userId, t.startDate)],
);

/** Zusätzliche freie Tage (Brückentage, Betriebsferien) – gelten für alle */
export const companyHolidays = pgTable('company_holidays', {
  id: uuid('id').primaryKey().defaultRandom(),
  date: date('date', { mode: 'string' }).notNull().unique(),
  name: text('name').notNull(),
});

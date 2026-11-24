import { and, eq, gte, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { customers, projects, timeEntries, users } from '../db/schema.js';
import { isPrivileged, requireRole } from '../lib/auth.js';
import { hoursBetween, localDate, startOfLocalDay } from '../lib/dates.js';
import { addDays, fmt, parseDate, workingDays } from '../lib/holidays.js';
import { dateStr, HttpError, uuid } from '../lib/http.js';
import { absenceDayMap, companyOffDays } from '../lib/services.js';

const filter = z.object({
  from: dateStr,
  to: dateStr,
  groupBy: z.enum(['customer', 'project', 'user', 'day']).default('project'),
  userId: uuid.optional(),
  customerId: uuid.optional(),
  projectId: uuid.optional(),
});

const round2 = (n: number) => Math.round(n * 100) / 100;

export function reportRoutes(db: Db) {
  async function rows(q: z.infer<typeof filter>, actor: { id: string; role: string }) {
    const priv = actor.role === 'admin' || actor.role === 'manager';
    const userId = priv ? q.userId : actor.id; // Mitarbeiter sehen nur sich selbst
    const from = startOfLocalDay(q.from, config.timezone);
    const to = startOfLocalDay(fmt(addDays(parseDate(q.to), 1)), config.timezone);
    const data = await db
      .select({
        id: timeEntries.id,
        userId: timeEntries.userId,
        userName: users.name,
        projectId: projects.id,
        projectName: projects.name,
        customerId: customers.id,
        customerName: customers.name,
        description: timeEntries.description,
        startedAt: timeEntries.startedAt,
        endedAt: timeEntries.endedAt,
        billable: timeEntries.billable,
        rateCents: timeEntries.rateCents,
      })
      .from(timeEntries)
      .innerJoin(projects, eq(projects.id, timeEntries.projectId))
      .innerJoin(customers, eq(customers.id, projects.customerId))
      .innerJoin(users, eq(users.id, timeEntries.userId))
      .where(
        and(
          gte(timeEntries.startedAt, from),
          lt(timeEntries.startedAt, to),
          userId ? eq(timeEntries.userId, userId) : undefined,
          q.customerId ? eq(customers.id, q.customerId) : undefined,
          q.projectId ? eq(projects.id, q.projectId) : undefined,
        ),
      )
      .orderBy(timeEntries.startedAt);
    const now = new Date();
    return data.map((e) => {
      const hours = hoursBetween(e.startedAt, e.endedAt ?? now);
      return {
        ...e,
        hours,
        date: localDate(e.startedAt, config.timezone),
        revenueCents: e.billable && !priv ? 0 : e.billable ? Math.round(hours * e.rateCents) : 0,
      };
    });
  }

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    app.get('/reports/summary', async (req) => {
      const q = filter.parse(req.query);
      const list = await rows(q, req.user!);
      const priv = isPrivileged(req.user!);
      const groups = new Map<string, { key: string; label: string; sub?: string; hours: number; billableHours: number; revenueCents: number }>();
      for (const e of list) {
        const [key, label, sub] =
          q.groupBy === 'customer'
            ? [e.customerId, e.customerName, undefined]
            : q.groupBy === 'user'
              ? [e.userId, e.userName, undefined]
              : q.groupBy === 'day'
                ? [e.date, e.date, undefined]
                : [e.projectId, e.projectName, e.customerName];
        const g = groups.get(key) ?? { key, label, sub, hours: 0, billableHours: 0, revenueCents: 0 };
        g.hours += e.hours;
        if (e.billable) g.billableHours += e.hours;
        g.revenueCents += e.revenueCents;
        groups.set(key, g);
      }
      const out = [...groups.values()]
        .map((g) => ({ ...g, hours: round2(g.hours), billableHours: round2(g.billableHours), revenueCents: priv ? g.revenueCents : 0 }))
        .sort((a, b) => (q.groupBy === 'day' ? a.key.localeCompare(b.key) : b.hours - a.hours));
      return {
        groups: out,
        totals: {
          hours: round2(out.reduce((s, g) => s + g.hours, 0)),
          billableHours: round2(out.reduce((s, g) => s + g.billableHours, 0)),
          revenueCents: out.reduce((s, g) => s + g.revenueCents, 0),
        },
      };
    });

    /** CSV-Export (Semikolon + BOM, damit deutsches Excel es direkt öffnet) */
    app.get('/reports/csv', async (req, reply) => {
      const q = filter.parse(req.query);
      const list = await rows(q, req.user!);
      const priv = isPrivileged(req.user!);
      const de = (n: number) => n.toFixed(2).replace('.', ',');
      const esc = (s: string) => `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`; // CSV-Injection entschärfen
      const head = ['Datum', 'Mitarbeiter', 'Kunde', 'Projekt', 'Beschreibung', 'Beginn', 'Ende', 'Stunden', 'Abrechenbar', ...(priv ? ['Satz €/h', 'Umsatz €'] : [])];
      const time = (d: Date | null) =>
        d ? new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit' }).format(d) : '';
      const lines = list.map((e) =>
        [
          e.date,
          esc(e.userName),
          esc(e.customerName),
          esc(e.projectName),
          esc(e.description),
          time(e.startedAt),
          time(e.endedAt),
          de(e.hours),
          e.billable ? 'ja' : 'nein',
          ...(priv ? [de(e.rateCents / 100), de(e.revenueCents / 100)] : []),
        ].join(';'),
      );
      reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="zeiten_${q.from}_${q.to}.csv"`);
      return '﻿' + [head.join(';'), ...lines].join('\r\n');
    });

    /** Soll/Ist-Stunden eines Monats (Soll = Arbeitstage ohne Feiertage/Abwesenheit × Wochenstunden/5) */
    app.get('/reports/balance', async (req) => {
      const q = z
        .object({ year: z.coerce.number().int(), month: z.coerce.number().int().min(1).max(12), userId: uuid.optional() })
        .parse(req.query);
      const me = req.user!;
      if (q.userId && q.userId !== me.id && !isPrivileged(me)) throw new HttpError(403, 'Keine Berechtigung');
      const [u] = await db.select().from(users).where(eq(users.id, q.userId ?? me.id));
      if (!u) throw new HttpError(404, 'Benutzer nicht gefunden');
      const first = `${q.year}-${String(q.month).padStart(2, '0')}-01`;
      const last = fmt(new Date(Date.UTC(q.year, q.month, 0)));
      const off = await companyOffDays(db, first, last);
      const days = workingDays(first, last, u.state, off);
      const absent = await absenceDayMap(db, u.id, u.state, first, last);
      const absentDays = [...absent.values()].reduce((a, b) => a + b, 0);
      const dailyTarget = u.weeklyHours / 5;
      const target = (days.length - absentDays) * dailyTarget;
      const entries = await rows({ from: first, to: last, groupBy: 'day', userId: u.id }, me.role === 'employee' ? me : { id: me.id, role: 'admin' });
      const actual = entries.reduce((s, e) => s + e.hours, 0);
      return {
        userId: u.id,
        userName: u.name,
        workingDays: days.length,
        absenceDays: absentDays,
        targetHours: round2(target),
        actualHours: round2(actual),
        balanceHours: round2(actual - target),
      };
    });
  };
}

import { and, eq, gte, isNotNull, isNull, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { clients, clientServices, timeEntries, users } from '../db/schema.js';
import { isPrivileged, requireRole } from '../lib/auth.js';
import { hoursBetween, localDate, startOfLocalDay } from '../lib/dates.js';
import { addDays, fmt, parseDate } from '../lib/holidays.js';
import { dateStr, HttpError, uuid } from '../lib/http.js';
import { computeOvertime, round2 } from '../lib/overtime.js';

const filter = z.object({
  from: dateStr,
  to: dateStr,
  groupBy: z.enum(['client', 'service', 'user', 'day']).default('client'),
  userId: uuid.optional(),
  /** Mandanten-ID (oder "none" = ohne Zuordnung, z. B. importierte Zeiten) und optional eine Leistung */
  clientId: z.union([uuid, z.literal('none')]).optional(),
  serviceId: uuid.optional(),
});

/** Anzeigename mit Status: archivierte Mandanten bleiben in alten Zeiträumen sichtbar */
const clientLabel = (e: { clientId: string | null; clientName: string | null; clientNumber: string | null; clientActive: boolean | null }) =>
  e.clientId ? `${e.clientNumber ? `${e.clientNumber} · ` : ''}${e.clientName}${e.clientActive === false ? ' (archiviert)' : ''}` : null;

export function reportRoutes(db: Db) {
  async function rows(q: z.infer<typeof filter>, actor: { id: string; role: string }) {
    const userId = actor.role === 'chef' ? q.userId : actor.id; // Mitarbeiter sehen nur sich selbst
    const from = startOfLocalDay(q.from, config.timezone);
    const to = startOfLocalDay(fmt(addDays(parseDate(q.to), 1)), config.timezone);
    const data = await db
      .select({
        id: timeEntries.id,
        userId: timeEntries.userId,
        userName: users.name,
        clientId: timeEntries.clientId,
        clientName: clients.name,
        clientNumber: clients.number,
        clientActive: clients.active,
        serviceId: timeEntries.serviceId,
        serviceName: clientServices.name,
        description: timeEntries.description,
        startedAt: timeEntries.startedAt,
        endedAt: timeEntries.endedAt,
      })
      .from(timeEntries)
      .leftJoin(clients, eq(clients.id, timeEntries.clientId))
      .leftJoin(clientServices, eq(clientServices.id, timeEntries.serviceId))
      .innerJoin(users, eq(users.id, timeEntries.userId))
      .where(
        and(
          isNotNull(timeEntries.endedAt),
          gte(timeEntries.startedAt, from),
          lt(timeEntries.startedAt, to),
          userId ? eq(timeEntries.userId, userId) : undefined,
          q.clientId === 'none' ? isNull(timeEntries.clientId) : q.clientId ? eq(timeEntries.clientId, q.clientId) : undefined,
          q.serviceId ? eq(timeEntries.serviceId, q.serviceId) : undefined,
        ),
      )
      .orderBy(timeEntries.startedAt);
    return data.map((e) => ({ ...e, hours: hoursBetween(e.startedAt, e.endedAt!), date: localDate(e.startedAt, config.timezone) }));
  }

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    app.get('/reports/summary', async (req) => {
      const q = filter.parse(req.query);
      const list = await rows(q, req.user!);
      const groups = new Map<string, { key: string; label: string; hours: number }>();
      for (const e of list) {
        const [key, label] =
          q.groupBy === 'user'
            ? [e.userId, e.userName]
            : q.groupBy === 'day'
              ? [e.date, e.date]
              : q.groupBy === 'service'
                ? [e.serviceId ?? 'none', e.serviceName ?? 'Ohne Zuordnung']
                : [e.clientId ?? 'none', clientLabel(e) ?? 'Ohne Zuordnung'];
        const g = groups.get(key) ?? { key, label, hours: 0 };
        g.hours += e.hours;
        groups.set(key, g);
      }
      const out = [...groups.values()]
        .map((g) => ({ ...g, hours: round2(g.hours) }))
        .sort((a, b) => (q.groupBy === 'day' ? a.key.localeCompare(b.key) : b.hours - a.hours));
      return { groups: out, totals: { hours: round2(out.reduce((s, g) => s + g.hours, 0)) } };
    });

    /** CSV-Export (Semikolon + BOM, damit deutsches Excel es direkt öffnet) */
    app.get('/reports/csv', async (req, reply) => {
      const q = filter.parse(req.query);
      const list = await rows(q, req.user!);
      const de = (n: number) => n.toFixed(2).replace('.', ',');
      const esc = (s: string) => `"${s.replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"`; // CSV-Injection entschärfen
      const head = ['Datum', 'Mitarbeiter', 'Mandant', 'Leistung', 'Beschreibung', 'Beginn', 'Ende', 'Stunden'];
      const time = (d: Date | null) =>
        d ? new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit' }).format(d) : '';
      const lines = list.map((e) =>
        [e.date, esc(e.userName), esc(clientLabel(e) ?? ''), esc(e.serviceName ?? ''), esc(e.description), time(e.startedAt), time(e.endedAt), de(e.hours)].join(';'),
      );
      reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="zeiten_${q.from}_${q.to}.csv"`);
      return '﻿' + [head.join(';'), ...lines].join('\r\n');
    });

    /** Überstundenkonto: monatliche Soll/Ist-Werte und laufender Saldo ab Eintritt (inkl. Anfangssaldo) */
    app.get('/reports/overtime', async (req) => {
      const q = z.object({ userId: uuid.optional(), through: dateStr.optional() }).parse(req.query);
      const me = req.user!;
      if (q.userId && q.userId !== me.id && !isPrivileged(me)) throw new HttpError(403, 'Keine Berechtigung');
      const today = localDate(new Date(), config.timezone);
      const through = q.through && q.through < today ? q.through : today; // Zukunft zählt nicht
      return computeOvertime(db, q.userId ?? me.id, through);
    });
  };
}

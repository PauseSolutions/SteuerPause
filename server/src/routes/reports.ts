import { and, eq, gte, isNotNull, isNull, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { projects, timeEntries, users } from '../db/schema.js';
import { isPrivileged, requireRole } from '../lib/auth.js';
import { hoursBetween, localDate, startOfLocalDay } from '../lib/dates.js';
import { addDays, fmt, parseDate } from '../lib/holidays.js';
import { dateStr, HttpError, uuid } from '../lib/http.js';
import { computeOvertime, round2 } from '../lib/overtime.js';

const filter = z.object({
  from: dateStr,
  to: dateStr,
  groupBy: z.enum(['project', 'user', 'day']).default('project'),
  userId: uuid.optional(),
  /** Projekt-ID, "none" (ohne Projekt) oder "deleted" (gelöschte Projekte) */
  projectId: z.union([uuid, z.literal('none'), z.literal('deleted')]).optional(),
});

/** Anzeigename mit Status: archivierte und gelöschte Projekte bleiben in alten Zeiträumen sichtbar */
const projectLabel = (e: { projectId: string | null; projectName: string | null; projectActive: boolean | null; deletedProjectName: string | null }) =>
  e.projectId ? (e.projectActive === false ? `${e.projectName} (archiviert)` : (e.projectName ?? '')) : e.deletedProjectName ? `${e.deletedProjectName} (gelöscht)` : null;
const projectKey = (e: { projectId: string | null; deletedProjectName: string | null }) => e.projectId ?? (e.deletedProjectName ? `deleted:${e.deletedProjectName}` : 'none');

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
        projectId: timeEntries.projectId,
        projectName: projects.name,
        projectActive: projects.active,
        deletedProjectName: timeEntries.deletedProjectName,
        description: timeEntries.description,
        startedAt: timeEntries.startedAt,
        endedAt: timeEntries.endedAt,
      })
      .from(timeEntries)
      .leftJoin(projects, eq(projects.id, timeEntries.projectId))
      .innerJoin(users, eq(users.id, timeEntries.userId))
      .where(
        and(
          isNotNull(timeEntries.endedAt),
          gte(timeEntries.startedAt, from),
          lt(timeEntries.startedAt, to),
          userId ? eq(timeEntries.userId, userId) : undefined,
          q.projectId === 'none'
            ? and(isNull(timeEntries.projectId), isNull(timeEntries.deletedProjectName))
            : q.projectId === 'deleted'
              ? isNotNull(timeEntries.deletedProjectName)
              : q.projectId
                ? eq(timeEntries.projectId, q.projectId)
                : undefined,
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
              : [projectKey(e), projectLabel(e) ?? 'Ohne Projekt'];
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
      const esc = (s: string) => `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`; // CSV-Injection entschärfen
      const head = ['Datum', 'Mitarbeiter', 'Projekt', 'Beschreibung', 'Beginn', 'Ende', 'Stunden'];
      const time = (d: Date | null) =>
        d ? new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit' }).format(d) : '';
      const lines = list.map((e) =>
        [e.date, esc(e.userName), esc(projectLabel(e) ?? ''), esc(e.description), time(e.startedAt), time(e.endedAt), de(e.hours)].join(';'),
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

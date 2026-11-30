import { archivedIds } from '../lib/archive.js';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { users } from '../db/schema.js';
import { isPrivileged, requireRole } from '../lib/auth.js';
import { findIssues } from '../lib/compliance.js';
import { localDate } from '../lib/dates.js';
import { addDays, fmt, parseDate } from '../lib/holidays.js';
import { dateStr, HttpError, uuid } from '../lib/http.js';
import { computeOvertime } from '../lib/overtime.js';
import { vacationBalance } from '../lib/services.js';
import { getSettings } from '../lib/settings.js';
import { sickNoteRequired, sickPeriods } from '../lib/sick.js';

export function oversightRoutes(db: Db) {
  const today = () => localDate(new Date(), config.timezone);

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    /**
     * Zeitprüfung nach Arbeitszeitgesetz (Pausen, 10-Stunden-Grenze, Ruhezeit).
     * Mitarbeiter sehen nur ihre eigenen Hinweise, der Chef alle (optional nach Person gefiltert).
     */
    app.get('/compliance', async (req) => {
      const t = today();
      const q = z.object({ from: dateStr.default(fmt(addDays(parseDate(t), -90))), to: dateStr.default(t), userId: uuid.optional() }).parse(req.query);
      const me = req.user!;
      if (q.userId && q.userId !== me.id && !isPrivileged(me)) throw new HttpError(403, 'Keine Berechtigung');
      const ids = isPrivileged(me) ? (q.userId ? [q.userId] : undefined) : [me.id];
      const gone = ids ? new Set<string>() : await archivedIds(db);
      const issues = (await findIssues(db, q.from, q.to, ids)).filter((i) => !gone.has(i.userId));
      return { from: q.from, to: q.to, issues };
    });

    /**
     * Chef-Kontrolle: pro Mitarbeiter Überstunden/Minusstunden der letzten Monate, Resturlaub zum Jahresende,
     * fehlende Krankschreibungen und Zeitverstöße der letzten 90 Tage.
     */
    app.get('/overview/team', { preHandler: requireRole('chef') }, async (req) => {
      const t = today();
      const q = z.object({ months: z.coerce.number().int().min(1).max(12).default(6) }).parse(req.query);
      const year = Number(t.slice(0, 4));
      const list = await db.select({ id: users.id, name: users.name, role: users.role, active: users.active, employmentEnd: users.employmentEnd, timeBinding: users.timeBinding }).from(users).where(eq(users.archived, false)).orderBy(users.name);
      const settings = await getSettings(db);
      const missing = new Map<string, number>();
      for (const p of (await sickPeriods(db)).filter((p) => sickNoteRequired(settings, p) && !p.confirmed)) missing.set(p.userId, (missing.get(p.userId) ?? 0) + 1);
      const issues = await findIssues(db, fmt(addDays(parseDate(t), -90)), t);

      const rows = [];
      for (const u of list) {
        const ot = await computeOvertime(db, u.id, t);
        const vac = await vacationBalance(db, u.id, year);
        const mine = issues.filter((i) => i.userId === u.id);
        rows.push({
          id: u.id,
          name: u.name,
          role: u.role,
          employmentEnd: u.employmentEnd,
          timeBinding: u.timeBinding,
          monthHours: ot.months.find((m) => m.month === t.slice(0, 7))?.actualHours ?? 0, // gearbeitete Zeit im laufenden Monat (für Personen ohne Zeitbindung statt Überstunden)
          overtime: { balanceHours: ot.balanceHours, months: ot.months.slice(-q.months).map((m) => ({ month: m.month, balanceHours: m.balanceHours, cumulativeHours: m.cumulativeHours })) },
          vacation: vac, // remaining = Resturlaub zum Jahresende (inkl. beantragter/genehmigter Tage)
          sickNotesMissing: missing.get(u.id) ?? 0,
          issueCount: mine.length,
          issuesByCode: mine.reduce<Record<string, number>>((acc, i) => ({ ...acc, [i.code]: (acc[i.code] ?? 0) + 1 }), {}),
        });
      }
      return { year, today: t, users: rows };
    });
  };
}

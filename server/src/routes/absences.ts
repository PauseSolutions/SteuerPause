import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { absences, users } from '../db/schema.js';
import { isPrivileged, requireRole } from '../lib/auth.js';
import { dateStr, HttpError, queryBool, uuid } from '../lib/http.js';
import { assertNoOverlap, countAbsenceDays, vacationBalance } from '../lib/services.js';

const cols = {
  id: absences.id,
  userId: absences.userId,
  userName: users.name,
  type: absences.type,
  startDate: absences.startDate,
  endDate: absences.endDate,
  halfDay: absences.halfDay,
  days: absences.days,
  status: absences.status,
  note: absences.note,
  decidedAt: absences.decidedAt,
  decisionNote: absences.decisionNote,
  createdAt: absences.createdAt,
};

const yearOf = (d: string) => Number(d.slice(0, 4));

export function absenceRoutes(db: Db) {
  const base = () => db.select(cols).from(absences).innerJoin(users, eq(users.id, absences.userId));

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    /** Eigene Anträge; Leitung kann alle bzw. nach Status/Benutzer filtern */
    app.get('/absences', async (req) => {
      const q = z
        .object({
          year: z.coerce.number().int().optional(),
          status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
          userId: uuid.optional(),
          all: queryBool.optional(),
        })
        .parse(req.query);
      const me = req.user!;
      const priv = isPrivileged(me);
      const conds = [
        priv && q.all ? undefined : eq(absences.userId, priv && q.userId ? q.userId : me.id),
        priv && q.all && q.userId ? eq(absences.userId, q.userId) : undefined,
        q.status ? eq(absences.status, q.status) : undefined,
        q.year ? gte(absences.endDate, `${q.year}-01-01`) : undefined,
        q.year ? lte(absences.startDate, `${q.year}-12-31`) : undefined,
      ];
      return base().where(and(...conds)).orderBy(desc(absences.startDate));
    });

    /** Teamkalender: alle genehmigten/beantragten Abwesenheiten; Krankheit wird Kollegen gegenüber nur als „abwesend“ gezeigt */
    app.get('/absences/team', async (req) => {
      const q = z.object({ from: dateStr, to: dateStr }).parse(req.query);
      const rows = await base()
        .where(
          and(
            inArray(absences.status, ['pending', 'approved']),
            lte(absences.startDate, q.to),
            gte(absences.endDate, q.from),
          ),
        )
        .orderBy(absences.startDate);
      const priv = isPrivileged(req.user!);
      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        userName: r.userName,
        startDate: r.startDate,
        endDate: r.endDate,
        halfDay: r.halfDay,
        status: r.status,
        type: !priv && r.type !== 'vacation' && r.userId !== req.user!.id ? 'other' : r.type,
      }));
    });

    app.get('/absences/balance', async (req) => {
      const q = z.object({ year: z.coerce.number().int(), userId: uuid.optional() }).parse(req.query);
      if (q.userId && q.userId !== req.user!.id && !isPrivileged(req.user!)) throw new HttpError(403, 'Keine Berechtigung');
      return vacationBalance(db, q.userId ?? req.user!.id, q.year);
    });

    /** Berechnet die Arbeitstage, ohne etwas zu speichern (Live-Vorschau im Formular) */
    app.get('/absences/preview', async (req) => {
      const q = z
        .object({ from: dateStr, to: dateStr, halfDay: queryBool.default(false) })
        .parse(req.query);
      return { days: await countAbsenceDays(db, req.user!.state, q.from, q.to, q.halfDay) };
    });

    app.post('/absences', async (req, reply) => {
      const me = req.user!;
      const body = z
        .object({
          type: z.enum(['vacation', 'sick', 'other']).default('vacation'),
          startDate: dateStr,
          endDate: dateStr,
          halfDay: z.boolean().default(false),
          note: z.string().max(500).nullish(),
          userId: uuid.optional(),
        })
        .parse(req.body);
      const uid = body.userId ?? me.id;
      if (uid !== me.id && !isPrivileged(me)) throw new HttpError(403, 'Keine Berechtigung');
      if (yearOf(body.startDate) !== yearOf(body.endDate))
        throw new HttpError(400, 'Anträge dürfen nicht über den Jahreswechsel gehen – bitte in zwei Anträge teilen');

      const [target] = await db.select().from(users).where(eq(users.id, uid));
      if (!target) throw new HttpError(404, 'Benutzer nicht gefunden');
      const days = await countAbsenceDays(db, target.state, body.startDate, body.endDate, body.halfDay);
      if (days === 0) throw new HttpError(400, 'Der Zeitraum enthält keine Arbeitstage');
      await assertNoOverlap(db, uid, body.startDate, body.endDate);

      if (body.type === 'vacation') {
        const bal = await vacationBalance(db, uid, yearOf(body.startDate));
        if (days > bal.remaining)
          throw new HttpError(400, `Nicht genug Resturlaub (${bal.remaining} Tage übrig, ${days} beantragt)`);
      }

      // Krankmeldungen und Einträge durch die Leitung brauchen keine Genehmigung
      const auto = body.type === 'sick' || (uid !== me.id && isPrivileged(me));
      const [a] = await db
        .insert(absences)
        .values({
          userId: uid,
          type: body.type,
          startDate: body.startDate,
          endDate: body.endDate,
          halfDay: body.halfDay,
          days,
          note: body.note,
          status: auto ? 'approved' : 'pending',
          decidedBy: auto ? me.id : null,
          decidedAt: auto ? new Date() : null,
        })
        .returning();
      return reply.code(201).send(a);
    });

    app.post('/absences/:id/decision', { preHandler: requireRole('admin', 'manager') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z.object({ approve: z.boolean(), note: z.string().max(500).nullish() }).parse(req.body);
      const [a] = await db.select().from(absences).where(eq(absences.id, id));
      if (!a) throw new HttpError(404, 'Antrag nicht gefunden');
      if (a.status !== 'pending') throw new HttpError(409, 'Der Antrag wurde bereits entschieden');
      if (a.userId === req.user!.id && req.user!.role !== 'admin')
        throw new HttpError(403, 'Eigene Anträge können nicht selbst genehmigt werden');
      const [u] = await db
        .update(absences)
        .set({
          status: body.approve ? 'approved' : 'rejected',
          decidedBy: req.user!.id,
          decidedAt: new Date(),
          decisionNote: body.note,
        })
        .where(eq(absences.id, id))
        .returning();
      return u;
    });

    /** Stornierung: eigene offene Anträge jederzeit, genehmigte nur solange sie in der Zukunft beginnen (oder durch die Leitung) */
    app.post('/absences/:id/cancel', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const [a] = await db.select().from(absences).where(eq(absences.id, id));
      if (!a) throw new HttpError(404, 'Antrag nicht gefunden');
      const me = req.user!;
      if (a.userId !== me.id && !isPrivileged(me)) throw new HttpError(403, 'Keine Berechtigung');
      if (a.status === 'cancelled' || a.status === 'rejected') throw new HttpError(409, 'Bereits storniert oder abgelehnt');
      const today = new Date().toISOString().slice(0, 10);
      if (a.status === 'approved' && !isPrivileged(me) && a.startDate <= today)
        throw new HttpError(403, 'Bereits begonnener Urlaub kann nur von der Leitung storniert werden');
      const [u] = await db.update(absences).set({ status: 'cancelled' }).where(eq(absences.id, id)).returning();
      return u;
    });
  };
}

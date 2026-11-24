import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { projects, timeEntries } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { HttpError, uuid } from '../lib/http.js';

/** Projekte sind optional und haben nur einen Namen – es gibt keine Kunden und keine Stundensätze */
export function projectRoutes(db: Db) {
  const dupe = () => new HttpError(409, 'Ein Projekt mit diesem Namen existiert bereits', 'name_taken');

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    // entryCount = Anzahl bereits gebuchter Zeiten (für die Rückfrage beim Löschen)
    app.get('/projects', async () =>
      db
        .select({
          id: projects.id,
          name: projects.name,
          active: projects.active,
          entryCount: sql<number>`(select count(*)::int from time_entries te where te.project_id = projects.id)`,
        })
        .from(projects)
        .orderBy(projects.name),
    );

    app.post('/projects', { preHandler: requireRole('chef') }, async (req, reply) => {
      const body = z.object({ name: z.string().trim().min(1).max(120) }).parse(req.body);
      const existing = (await db.select({ name: projects.name }).from(projects)).some((p) => p.name.toLowerCase() === body.name.toLowerCase());
      if (existing) throw dupe();
      const [p] = await db.insert(projects).values(body).returning();
      return reply.code(201).send(p);
    });

    app.patch('/projects/:id', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z.object({ name: z.string().trim().min(1).max(120), active: z.boolean() }).partial().parse(req.body);
      if (body.name) {
        const clash = (await db.select({ id: projects.id, name: projects.name }).from(projects)).some((p) => p.id !== id && p.name.toLowerCase() === body.name!.toLowerCase());
        if (clash) throw dupe();
      }
      if (!Object.keys(body).length) throw new HttpError(400, 'Keine Änderung angegeben');
      const [p] = await db.update(projects).set(body).where(eq(projects.id, id)).returning();
      if (!p) throw new HttpError(404, 'Projekt nicht gefunden');
      return p;
    });

    /**
     * Projekt wirklich löschen: Es verschwindet vollständig (Name wieder frei). Bereits gebuchte Zeiten bleiben erhalten –
     * sie verlieren die Zuordnung, behalten aber den Projektnamen als Text und erscheinen in Berichten als „Name (gelöscht)“.
     */
    app.delete('/projects/:id', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      return db.transaction(async (tx) => {
        const [p] = await tx.select().from(projects).where(eq(projects.id, id));
        if (!p) throw new HttpError(404, 'Projekt nicht gefunden');
        const moved = await tx.update(timeEntries).set({ projectId: null, deletedProjectName: p.name }).where(eq(timeEntries.projectId, id)).returning({ id: timeEntries.id });
        await tx.delete(projects).where(eq(projects.id, id));
        return { ok: true, entries: moved.length };
      });
    });

    /**
     * Mehrere Projekte in einem Schritt ändern (ein Speichern in der Oberfläche):
     * { changes: [{ id, name?, active? }] } – ganz oder gar nicht.
     */
    app.put('/projects', { preHandler: requireRole('chef') }, async (req) => {
      const { changes } = z
        .object({ changes: z.array(z.object({ id: uuid, name: z.string().trim().min(1).max(120).optional(), active: z.boolean().optional() })).min(1) })
        .parse(req.body);
      return db.transaction(async (tx) => {
        const all = await tx.select({ id: projects.id, name: projects.name }).from(projects);
        const names = new Map(all.map((p) => [p.id, p.name]));
        for (const c of changes) if (c.name) names.set(c.id, c.name);
        const lower = [...names.values()].map((n) => n.toLowerCase());
        if (new Set(lower).size !== lower.length) throw dupe();
        for (const c of changes) {
          const { id, ...set } = c;
          if (Object.keys(set).length) await tx.update(projects).set(set).where(eq(projects.id, id));
        }
        return { ok: true, changed: changes.length };
      });
    });
  };
}

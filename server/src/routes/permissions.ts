import { and, asc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { clientBlockRanges, clientBlocks, clients, users } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { HttpError, uuid } from '../lib/http.js';
import { effectivePermissions, PERMISSION_KEYS, PERMISSIONS } from '../lib/permissions.js';

/** Rechteverwaltung (nur Teamleitung): Rolle (über PATCH /users/{id}) und zusätzliche Rechte je Benutzer */
export function permissionRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole('chef'));

    /** Alle Rechte und alle (nicht archivierten) Benutzer mit Rolle und Rechten */
    app.get('/permissions', async () => {
      const rows = await db.select({ id: users.id, name: users.name, email: users.email, role: users.role, active: users.active, archived: users.archived, granted: users.permissions }).from(users).orderBy(users.name);
      return {
        permissions: PERMISSIONS,
        users: rows
          .filter((u) => !u.archived)
          .map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, active: u.active, permissions: u.granted ?? [], effective: effectivePermissions(u.role, u.granted) })),
      };
    });

    /** Rechte eines Benutzers setzen (vollständige Liste); bei der Teamleitung wirkt immer alles */
    app.put('/users/:id/permissions', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { permissions } = z.object({ permissions: z.array(z.string()).max(50) }).parse(req.body);
      const unknown = permissions.filter((k) => !PERMISSION_KEYS.includes(k));
      if (unknown.length) throw new HttpError(400, `Unbekanntes Recht: ${unknown.join(', ')}`, 'validation');
      const [u] = await db.update(users).set({ permissions: [...new Set(permissions)] }).where(eq(users.id, id)).returning({ id: users.id, role: users.role, granted: users.permissions });
      if (!u) throw new HttpError(404, 'Benutzer nicht gefunden');
      return { id: u.id, role: u.role, permissions: u.granted ?? [], effective: effectivePermissions(u.role, u.granted) };
    });

    /* Mandanten-Sperren je Rolle: gesperrte Mandanten sehen die Mitglieder der Rolle nicht, buchen keine Zeit darauf und haben keinen Zugriff auf Rechnungen dazu */
    const role = z.enum(['chef', 'ma']);
    app.get('/client-blocks', async () => {
      const rows = await db.select({ role: clientBlocks.role, id: clients.id, number: clients.number, name: clients.name }).from(clientBlocks).innerJoin(clients, eq(clients.id, clientBlocks.clientId)).orderBy(asc(clients.name));
      const pick = (r: string) => rows.filter((x) => x.role === r).map(({ id, number, name }) => ({ id, number, name }));
      const rg = await db.select().from(clientBlockRanges).orderBy(asc(clientBlockRanges.fromNr));
      const ranges = async (r: string) => Promise.all(rg.filter((x) => x.role === r).map(async (x) => ({
        from: x.fromNr, to: x.toNr,
        clients: (await db.select({ n: sql<number>`count(*)::int` }).from(clients).where(and(eq(clients.kind, 'client'), sql`${clients.number} ~ '^[0-9]{1,15}$' and (case when ${clients.number} ~ '^[0-9]{1,15}$' then ${clients.number}::bigint end) between ${x.fromNr} and ${x.toNr}`)))[0]!.n,
      })));
      return { chef: pick('chef'), ma: pick('ma'), ranges: { chef: await ranges('chef'), ma: await ranges('ma') } };
    });
    /** Mandantensuche mit Sperrstatus (unabhängig davon, was die eigene Rolle sehen darf) */
    app.get('/client-blocks/search', async (req) => {
      const { q } = z.object({ q: z.string().trim().min(1).max(100) }).parse(req.query);
      const found = await db.select({ id: clients.id, number: clients.number, name: clients.name }).from(clients)
        .where(and(eq(clients.kind, 'client'), or(ilike(clients.name, `%${q}%`), ilike(clients.number, `%${q}%`)))).orderBy(asc(clients.name)).limit(30);
      const bl = found.length ? await db.select().from(clientBlocks).where(inArray(clientBlocks.clientId, found.map((c) => c.id))) : [];
      const rg = await db.select().from(clientBlockRanges);
      const inRange = (r: string, number: string | null) => !!number && /^[0-9]{1,15}$/.test(number) && rg.some((x) => x.role === r && Number(number) >= x.fromNr && Number(number) <= x.toNr);
      return found.map((c) => ({
        ...c,
        chef: bl.some((b) => b.clientId === c.id && b.role === 'chef'), ma: bl.some((b) => b.clientId === c.id && b.role === 'ma'),
        chefRange: inRange('chef', c.number), maRange: inRange('ma', c.number), // gesperrt über einen Nummernbereich
      }));
    });
    app.put('/client-blocks/:role', async (req) => {
      const r = role.parse((req.params as { role: string }).role);
      const nr = z.number().int().min(0).max(999_999_999_999_999);
      const range = z.object({ from: nr, to: nr }).refine((v) => v.from <= v.to, { message: 'Der Bereich muss von der kleineren zur größeren Nummer gehen', path: ['to'] });
      const body = z.object({ add: z.array(uuid).max(500).default([]), remove: z.array(uuid).max(500).default([]), addRanges: z.array(range).max(50).default([]), removeRanges: z.array(range).max(50).default([]) }).parse(req.body);
      await db.transaction(async (tx) => {
        for (const g of body.removeRanges) await tx.delete(clientBlockRanges).where(and(eq(clientBlockRanges.role, r), eq(clientBlockRanges.fromNr, g.from), eq(clientBlockRanges.toNr, g.to)));
        if (body.addRanges.length) await tx.insert(clientBlockRanges).values(body.addRanges.map((g) => ({ role: r, fromNr: g.from, toNr: g.to }))).onConflictDoNothing();
        if (body.remove.length) await tx.delete(clientBlocks).where(and(eq(clientBlocks.role, r), inArray(clientBlocks.clientId, body.remove)));
        const valid = body.add.length ? await tx.select({ id: clients.id }).from(clients).where(and(inArray(clients.id, body.add), eq(clients.kind, 'client'))) : [];
        if (valid.length) await tx.insert(clientBlocks).values(valid.map((c) => ({ role: r, clientId: c.id }))).onConflictDoNothing();
      });
      return { ok: true };
    });
  };
}

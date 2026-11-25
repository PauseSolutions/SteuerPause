import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { users } from '../db/schema.js';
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
  };
}

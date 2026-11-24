import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { users } from '../db/schema.js';

/** IDs archivierter Mitarbeiter – sie tauchen in Listen, Kalendern und Kontrollen nicht mehr auf */
export async function archivedIds(db: Db): Promise<Set<string>> {
  return new Set((await db.select({ id: users.id }).from(users).where(eq(users.archived, true))).map((u) => u.id));
}

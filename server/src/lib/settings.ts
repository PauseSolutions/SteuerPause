import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { settings } from '../db/schema.js';
import type { AuthUser } from './auth.js';
import { localDate } from './dates.js';
import { fmt } from './holidays.js';
import { HttpError } from './http.js';

export type Settings = typeof settings.$inferSelect;

export async function getSettings(db: Db): Promise<Settings> {
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  const [s] = await db.select().from(settings);
  return s!;
}

/** Wirksame Sperre: Maximum aus manuellem Datum und automatischer Sperre des Vormonats */
export function effectiveLock(s: Settings, today = localDate(new Date(), config.timezone)): string | null {
  const candidates: string[] = [];
  if (s.lockedUntil) candidates.push(s.lockedUntil);
  if (s.autoLockEnabled) {
    const [y, m, d] = today.split('-').map(Number) as [number, number, number];
    // Tag 0 des Monats = letzter Tag des Vormonats
    const monthsBack = d >= s.autoLockAfterDays ? 0 : 1;
    candidates.push(fmt(new Date(Date.UTC(y, m - 1 - monthsBack, 0))));
  }
  return candidates.length ? candidates.sort().at(-1)! : null;
}

export const isLocked = (s: Settings, actor: Pick<AuthUser, 'role'>, date: string) => {
  const lock = effectiveLock(s);
  return !!lock && date <= lock && !(actor.role === 'chef' && s.chefBypassLock);
};

/** Wirft 423, wenn eines der Daten im gesperrten Zeitraum liegt */
export async function assertUnlocked(db: Db, actor: AuthUser, ...dates: string[]) {
  const s = await getSettings(db);
  const lock = effectiveLock(s);
  for (const d of dates)
    if (isLocked(s, actor, d))
      throw new HttpError(423, `Der Zeitraum bis ${lock!.split('-').reverse().join('.')} ist gesperrt (Eintrag vom ${d.split('-').reverse().join('.')})`);
}

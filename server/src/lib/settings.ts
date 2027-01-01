import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { settings } from '../db/schema.js';
import type { AuthUser } from './auth.js';
import { localDate } from './dates.js';
import { fmt } from './holidays.js';
import { HttpError } from './http.js';

export type Settings = typeof settings.$inferSelect;

/** Die Einstellungen werden bei fast jeder Anfrage gebraucht, ändern sich aber selten: pro Datenbank im Speicher gehalten */
const cache = new WeakMap<Db, Settings>();

export async function getSettings(db: Db): Promise<Settings> {
  const hit = cache.get(db);
  if (hit) return hit;
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  const [s] = await db.select().from(settings);
  cache.set(db, s!);
  return s!;
}

/** Nach jeder Änderung der Einstellungen aufrufen */
export const invalidateSettings = (db: Db) => cache.delete(db);

/** Bundesland für die Feiertage: eigenes, sonst das der Firma */
export const effectiveState = (userState: string | null, s: Pick<Settings, 'companyState'>) => userState ?? s.companyState;

/**
 * Wirksame Sperre = Maximum aus
 *  - dem manuell gesetzten Datum (z. B. abgerechnete Monate) und
 *  - der Rückwirkungsgrenze: Zeiten, die mehr als `pastDaysLimit` Tage zurückliegen, sind gesperrt.
 *    Beispiel 7: heute und die 7 Tage davor sind bearbeitbar, alles davor gesperrt.
 */
export function effectiveLock(s: Settings, today = localDate(new Date(), config.timezone)): string | null {
  const candidates: string[] = [];
  if (s.lockedUntil) candidates.push(s.lockedUntil);
  if (s.pastDaysLimit !== null && s.pastDaysLimit !== undefined) {
    const [y, m, d] = today.split('-').map(Number) as [number, number, number];
    candidates.push(fmt(new Date(Date.UTC(y, m - 1, d - s.pastDaysLimit - 1))));
  }
  return candidates.length ? candidates.sort().at(-1)! : null;
}

/** Spätester Tag, für den schon Zeit erfasst werden darf (heute + futureDaysLimit); null = keine Begrenzung nach vorn */
export function effectiveFutureLimit(s: Pick<Settings, 'futureDaysLimit'>, today = localDate(new Date(), config.timezone)): string | null {
  if (s.futureDaysLimit === null || s.futureDaysLimit === undefined) return null;
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  return fmt(new Date(Date.UTC(y, m - 1, d + s.futureDaysLimit)));
}

export const isLocked = (s: Settings, actor: Pick<AuthUser, 'role'>, date: string) => {
  const lock = effectiveLock(s), future = effectiveFutureLimit(s);
  return ((!!lock && date <= lock) || (!!future && date > future)) && !(actor.role === 'chef' && s.chefBypassLock);
};

/** Wirft 423, wenn eines der Daten im gesperrten Zeitraum liegt */
export async function assertUnlocked(db: Db, actor: AuthUser, ...dates: string[]) {
  const s = await getSettings(db);
  const lock = effectiveLock(s);
  const future = effectiveFutureLimit(s);
  for (const d of dates) {
    if (future && d > future && isLocked(s, actor, d))
      throw new HttpError(423, `Zeiten dürfen nur bis ${future.split('-').reverse().join('.')} im Voraus erfasst werden (Eintrag vom ${d.split('-').reverse().join('.')})`, 'period_locked');
    if (isLocked(s, actor, d))
      throw new HttpError(423, `Der Zeitraum bis ${lock!.split('-').reverse().join('.')} ist gesperrt (Eintrag vom ${d.split('-').reverse().join('.')})`, 'period_locked');
  }
}

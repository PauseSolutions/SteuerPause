import { dateTimeDE, localISODate, type Entry } from '../../api';

/** Terminfarben: „Kein Projekt“ = Markenrot, Projekte bekommen stabile Töne aus einer zur Marke passenden Palette (kein Lila/Neon) */
const HUES = [8, 30, 46, 92, 158, 192, 212, 336];
export const hue = (id?: string | null) => { if (!id) return HUES[0]!; let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return HUES[1 + (h % (HUES.length - 1))]!; };
export const nextDay = (iso: string) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + 1); return localISODate(d); };
export const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
/** ISO-Kalenderwoche */
export const isoWeek = (d: Date) => {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
};
export const auditText = (e: Entry) =>
  `Erstellt: ${dateTimeDE(e.createdAt)}${e.createdByName ? ` von ${e.createdByName}` : ''}\nGeändert: ${dateTimeDE(e.updatedAt)}${e.updatedByName ? ` von ${e.updatedByName}` : ''}`;

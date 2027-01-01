import { and, eq, gte, isNotNull, lt, lte } from 'drizzle-orm';
import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { absences, companyHolidays, timeEntries, users, workSchedules } from '../db/schema.js';
import { localDate, startOfLocalDay } from './dates.js';
import { addDays, fmt, holidaysFor, isoWeekday, parseDate, workingDays } from './holidays.js';
import { computeOvertime, round2 } from './overtime.js';
import { scheduleOn, vacationLookup, workdayLookup } from './schedule.js';
import { companyHalfDays, companyOffDays, vacationBalance } from './services.js';
import { effectiveState, getSettings } from './settings.js';

const WD = ['', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export type DayKind = 'work' | 'weekend' | 'holiday' | 'vacation' | 'sick' | 'other' | 'off';
export interface SheetDay {
  date: string; day: number; weekday: string; kind: DayKind; note: string;
  blocks: { from: string; to: string }[]; ist: number; soll: number; saldo: number | null;
}
export interface Sheet {
  userName: string; month: string; companyName: string; weeklyHours: number | null; timeBinding: boolean;
  previousBalance: number; endBalance: number; days: SheetDay[];
  totals: { ist: number; soll: number; plus: number; minus: number };
  vacation: { month: number; year: number; entitlement: number; carryover: number; taken: number; remaining: number };
  sick: { month: number; year: number };
  other: { month: number };
}

const hhmm = (d: Date) => new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
export const monthOf = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

/** Tagesweise Anwesenheitsliste eines Monats: Zeiten, Soll, Feiertage, Urlaub, Krankheit, laufender Saldo */
export async function buildSheet(db: Db, userId: string, month: string): Promise<Sheet> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw new Error('Benutzer nicht gefunden');
  const st = await getSettings(db);
  const state = effectiveState(u.state, st);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = `${month}-01`, last = fmt(new Date(Date.UTC(y, m, 0))), nextFirst = fmt(addDays(parseDate(last), 1));
  const scheds = await db.select().from(workSchedules).where(eq(workSchedules.userId, userId));
  const wd = workdayLookup(scheds), vd = vacationLookup(scheds);
  const off = await companyOffDays(db, first, last), half = await companyHalfDays(db, first, last);
  const compRows = await db.select().from(companyHolidays).where(and(gte(companyHolidays.date, first), lte(companyHolidays.date, last)));
  const compName = new Map(compRows.map((r) => [r.date, r.name]));
  const hol = new Map(holidaysFor(y, state).map((h) => [h.date, h.name]));
  const workdays = new Set(workingDays(first, last, state, off, wd));

  const absRows = await db.select().from(absences).where(and(eq(absences.userId, userId), eq(absences.status, 'approved'), lte(absences.startDate, last), gte(absences.endDate, first)));
  const typeDays = async (type: 'vacation' | 'sick' | 'other', from: string, to: string) => {
    const rows = type === 'vacation' || from !== first ? await db.select().from(absences).where(and(eq(absences.userId, userId), eq(absences.status, 'approved'), eq(absences.type, type), lte(absences.startDate, to), gte(absences.endDate, from))) : absRows.filter((a) => a.type === type);
    const offY = await companyOffDays(db, from, to), halfY = await companyHalfDays(db, from, to);
    const map = new Map<string, number>();
    for (const a of rows) for (const d of workingDays(a.startDate < from ? from : a.startDate, a.endDate > to ? to : a.endDate, state, offY, type === 'vacation' ? vd : wd)) map.set(d, a.halfDay ? 0.5 : halfY.has(d) ? 0.5 : 1);
    return map;
  };
  const sum = (mp: Map<string, number>) => [...mp.values()].reduce((a, b) => a + b, 0);
  const vacM = await typeDays('vacation', first, last), sickM = await typeDays('sick', first, last), othM = await typeDays('other', first, last);

  // Zeiten des Monats (Pausen trennen die Einträge; direkt anschließende Einträge werden zu einem Block)
  const ents = await db.select({ s: timeEntries.startedAt, e: timeEntries.endedAt }).from(timeEntries)
    .where(and(eq(timeEntries.userId, userId), isNotNull(timeEntries.endedAt), gte(timeEntries.startedAt, startOfLocalDay(first, config.timezone)), lt(timeEntries.startedAt, startOfLocalDay(nextFirst, config.timezone))))
    .orderBy(timeEntries.startedAt);
  const byDay = new Map<string, { s: Date; e: Date }[]>();
  for (const e of ents) { const d = localDate(e.s, config.timezone); byDay.set(d, [...(byDay.get(d) ?? []), { s: e.s, e: e.e! }]); }

  const prevLast = fmt(addDays(parseDate(first), -1));
  const before = await computeOvertime(db, userId, prevLast);
  const prevBal = before.months.length || u.employmentStart <= prevLast ? before.balanceHours : u.openingOvertimeHours;
  const ot = await computeOvertime(db, userId, last);
  const otMonth = ot.months.find((x) => x.month === month);
  const binding = u.timeBinding;

  const days: SheetDay[] = [];
  let run = prevBal, ist = 0, soll = 0, plus = 0, minus = 0;
  const monthWorkdays = workdays.size || 1;
  for (let d = parseDate(first); fmt(d) <= last; d = addDays(d, 1)) {
    const date = fmt(d), wdn = isoWeekday(d);
    const blocks: { from: string; to: string }[] = [];
    let hours = 0;
    for (const e of byDay.get(date) ?? []) {
      hours += (e.e.getTime() - e.s.getTime()) / 3_600_000;
      const lastB = blocks[blocks.length - 1];
      if (lastB && lastB.to === hhmm(e.s)) lastB.to = hhmm(e.e); else blocks.push({ from: hhmm(e.s), to: hhmm(e.e) });
    }
    const notes: string[] = [];
    let kind: DayKind = wdn >= 6 ? 'weekend' : 'work';
    const h = hol.get(date), c = compName.get(date);
    if (h) { notes.push(`Feiertag: ${h}`); kind = 'holiday'; }
    else if (c) { notes.push(off.has(date) ? c : `${c} (halber Tag)`); if (off.has(date)) kind = 'off'; }
    else if (wdn < 6 && !wd(date).has(wdn)) { notes.push('kein Arbeitstag'); kind = 'off'; }
    const vac = vacM.get(date), sick = sickM.get(date), oth = othM.get(date);
    if (vac) { notes.push(vac === 0.5 ? 'Urlaub (½ Tag)' : 'Urlaub'); kind = 'vacation'; }
    if (sick) { notes.push(sick === 0.5 ? 'Krank (½ Tag)' : 'Krank'); kind = 'sick'; }
    if (oth) { notes.push('Sonstige Abwesenheit'); kind = 'other'; }
    if (blocks.length > 2) notes.push(`weitere Zeiten: ${blocks.slice(2).map((b) => `${b.from}–${b.to}`).join(', ')}`);

    // Soll wie im Überstundenkonto: Wochenstunden ÷ Arbeitstage je Woche (bzw. Monatsstunden ÷ Arbeitstage des Monats), minus Abwesenheit
    let target = 0;
    if (binding && workdays.has(date) && wd(date).size > 0) {
      const sch = scheduleOn(scheds, date);
      const per = sch?.monthlyHours != null ? sch.monthlyHours / monthWorkdays : (sch?.weeklyHours ?? 0) / Math.max(1, wd(date).size);
      target = per * Math.max(0, (half.has(date) ? 0.5 : 1) - (sick ?? 0) - (oth ?? 0) - 0);
      if (vac) { const credit = sch?.monthlyHours != null ? sch.monthlyHours / Math.max(1, workingDays(first, last, state, off, vd).length) : (sch?.weeklyHours ?? 0) / Math.max(1, vd(date).size); target = Math.max(0, target - credit * vac); }
    }
    hours = binding && wd(date).size === 0 ? hours : hours;
    const diff = hours - target;
    ist += hours; soll += target; if (diff > 0) plus += diff; else minus -= diff;
    const show = hours > 0 || target > 0;
    if (show) run += diff;
    days.push({ date, day: d.getUTCDate(), weekday: WD[wdn]!, kind, note: notes.join(' · '), blocks: blocks.slice(0, 2), ist: round2(hours), soll: round2(target), saldo: show && binding ? round2(run) : null });
  }
  const tot = otMonth && binding ? { ist: otMonth.actualHours, soll: otMonth.targetHours } : { ist: round2(ist), soll: round2(soll) };
  const year = y, yFrom = `${year}-01-01`, yTo = `${year}-12-31`;
  const bal = await vacationBalance(db, userId, year);
  const sch0 = scheduleOn(scheds, last) ?? scheduleOn(scheds, first);
  return {
    userName: u.name, month, companyName: st.companyName, weeklyHours: sch0?.weeklyHours ?? null, timeBinding: binding,
    previousBalance: round2(prevBal), endBalance: binding ? round2(ot.balanceHours) : 0, days,
    totals: { ist: tot.ist, soll: tot.soll, plus: round2(plus), minus: round2(minus) },
    vacation: { month: sum(vacM), year: sum(await typeDays('vacation', yFrom, yTo)), entitlement: bal.entitlement, carryover: bal.carryover, taken: bal.taken, remaining: bal.remaining },
    sick: { month: sum(sickM), year: sum(await typeDays('sick', yFrom, yTo)) },
    other: { month: sum(othM) },
  };
}

/* ------------------------------------------------------------------ PDF */
const MM = 72 / 25.4;
const ACCENT = '#8a100f', INK = '#1b1415', GRAY = '#6b6163', LINE = '#d9d3d4';
const logoPath = fileURLToPath(new URL('../../assets/logo.png', import.meta.url));
const num = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number) => (n > 0 ? '+' : '') + num(n);
const TINT: Record<DayKind, string | null> = { work: null, weekend: '#f1eeee', holiday: '#fde9c8', vacation: '#dcecfb', sick: '#fbdcdc', other: '#e9e2f6', off: '#f6f4f4' };
const KIND_LABEL: Partial<Record<DayKind, string>> = { holiday: 'Feiertag', vacation: 'Urlaub', sick: 'Krank', other: 'Sonstige Abwesenheit' };

export function renderAttendancePdf(sheets: Sheet[], meta: { createdAt: Date; url: string }): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, info: { Title: `Anwesenheitsliste ${sheets[0]?.month ?? ''}`, Author: sheets[0]?.companyName ?? '' } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });
  const M = 28, W = doc.page.width - 2 * M;
  sheets.forEach((s, i) => { if (i) doc.addPage(); drawSheet(doc, s, M, W); });
  const n = doc.bufferedPageRange().count;
  const made = new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(meta.createdAt);
  for (let i = 0; i < n; i++) {
    doc.switchToPage(i);
    const y = doc.page.height - 30;
    doc.moveTo(M, y - 6).lineTo(M + W, y - 6).lineWidth(0.5).strokeColor(LINE).stroke();
    doc.font('Helvetica').fontSize(7).fillColor(GRAY).text(`Erstellt am ${made} Uhr · ${meta.url}`, M, y, { width: W - 70, lineBreak: false });
    doc.text(`Seite ${i + 1} von ${n}`, M, y, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}

function drawSheet(doc: PDFKit.PDFDocument, s: Sheet, M: number, W: number) {
  const [yy, mm] = s.month.split('-');
  doc.image(logoPath, M, 26, { height: 40 });
  doc.font('Helvetica-Bold').fontSize(17).fillColor(INK).text('Anwesenheitsliste', M, 28, { width: W, align: 'right', lineBreak: false });
  doc.font('Helvetica').fontSize(11).fillColor(ACCENT).text(`Monat ${mm}/${yy}`, M, 50, { width: W, align: 'right', lineBreak: false });
  doc.font('Helvetica').fontSize(8).fillColor(GRAY).text(s.companyName, M, 70, { width: W, align: 'right', lineBreak: false });

  // Kopfkarte: Mitarbeiter, Wochenstunden, Saldo Vormonat
  const cy = 86, ch = 34;
  doc.roundedRect(M, cy, W, ch, 5).fillAndStroke('#faf7f7', LINE);
  const cell = (x: number, w: number, label: string, value: string, bold = true) => {
    doc.font('Helvetica').fontSize(7).fillColor(GRAY).text(label.toUpperCase(), x + 10, cy + 6, { width: w - 12, lineBreak: false });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(11).fillColor(INK).text(value, x + 10, cy + 16, { width: w - 12, lineBreak: false });
  };
  cell(M, W * 0.5, 'Mitarbeiter', s.userName);
  cell(M + W * 0.5, W * 0.2, 'Wochenstunden', s.weeklyHours != null && s.timeBinding ? num(s.weeklyHours) : '–', false);
  cell(M + W * 0.7, W * 0.3, 'Saldo Vormonat', s.timeBinding ? `${signed(s.previousBalance)} h` : '–');

  const cols = [
    ['Datum', 34, 'c'], ['W-Tag', 30, 'c'], ['von', 34, 'c'], ['bis', 34, 'c'], ['von', 34, 'c'], ['bis', 34, 'c'],
    ['= Ist', 36, 'r'], ['Soll', 36, 'r'], ['+', 32, 'r'], ['./.', 32, 'r'], ['Saldo', 42, 'r'],
  ] as const;
  const fixed = cols.reduce((a, c) => a + c[1], 0), noteW = W - fixed;
  const hx: number[] = []; let x = M; for (const c of cols) { hx.push(x); x += c[1]; }
  const noteX = x;
  let y = cy + ch + 10;
  const hh = 20, rh = 16.3;
  doc.rect(M, y, W, hh).fill(ACCENT);
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#ffffff');
  cols.forEach((c, i) => doc.text(c[0], hx[i]! + 2, y + 6.5, { width: c[1] - 4, align: c[2] === 'c' ? 'center' : 'right', lineBreak: false }));
  doc.text('Hinweis', noteX + 6, y + 6.5, { width: noteW - 8, lineBreak: false });
  y += hh;
  const top = y;
  s.days.forEach((d, idx) => {
    const tint = TINT[d.kind] ?? (idx % 2 ? '#fcfbfb' : null);
    if (tint) doc.rect(M, y, W, rh).fill(tint);
    doc.lineWidth(0.4).strokeColor(LINE).moveTo(M, y + rh).lineTo(M + W, y + rh).stroke();
    const txt = (i: number, t: string, bold = false, color = INK) => t && doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(color).text(t, hx[i]! + 2, y + 4.6, { width: cols[i]![1] - 4, align: cols[i]![2] === 'c' ? 'center' : 'right', lineBreak: false });
    const weekendish = d.kind === 'weekend' || d.kind === 'holiday';
    txt(0, `${d.day}.`, true); txt(1, d.weekday, false, weekendish ? GRAY : INK);
    const [b1, b2] = d.blocks;
    if (b1) { txt(2, b1.from); txt(3, b1.to); }
    if (b2) { txt(4, b2.from); txt(5, b2.to); }
    if (d.ist > 0) txt(6, num(d.ist), true);
    if (d.soll > 0) txt(7, num(d.soll));
    const diff = round2(d.ist - d.soll);
    if (d.ist > 0 || d.soll > 0) { if (diff > 0) txt(8, num(diff), false, '#1a7f37'); else if (diff < 0) txt(9, num(-diff), false, '#b42318'); }
    if (d.saldo != null) txt(10, signed(d.saldo), false, d.saldo < 0 ? '#b42318' : INK);
    if (d.note) {
      const chip = KIND_LABEL[d.kind];
      doc.font(chip ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.2).fillColor(chip ? INK : GRAY).text(d.note, noteX + 6, y + 4.9, { width: noteW - 8, lineBreak: false, ellipsis: true });
    }
    y += rh;
  });
  // feine senkrechte Linien
  doc.lineWidth(0.4).strokeColor(LINE);
  for (const px of [...hx.slice(1), noteX]) doc.moveTo(px, top).lineTo(px, y).stroke();
  doc.roundedRect(M, top - hh, W, y - top + hh, 3).lineWidth(0.8).strokeColor('#b9afb0').stroke();

  // Summenzeile
  doc.rect(M, y, W, hh).fill('#f1e6e6');
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor(INK);
  doc.text('Summe', M + 4, y + 6, { width: 90, lineBreak: false });
  const put = (i: number, t: string, color = INK) => doc.fillColor(color).text(t, hx[i]! + 2, y + 6, { width: cols[i]![1] - 4, align: 'right', lineBreak: false });
  put(6, num(s.totals.ist)); put(7, num(s.totals.soll)); put(8, num(s.totals.plus), '#1a7f37'); put(9, num(s.totals.minus), '#b42318'); put(10, s.timeBinding ? signed(s.endBalance) : '–', s.endBalance < 0 ? '#b42318' : INK);
  doc.font('Helvetica').fontSize(7.2).fillColor(GRAY).text(s.timeBinding ? 'Saldo = Konto am Monatsende (h)' : 'Vertrag ohne Zeitbindung – kein Soll', noteX + 6, y + 6.4, { width: noteW - 8, lineBreak: false });
  y += hh + 10;

  // Abwesenheiten: drei Kacheln
  const tw = (W - 16) / 3, th = 46;
  const tile = (i: number, title: string, color: string, big: string, small: string) => {
    const tx = M + i * (tw + 8);
    doc.roundedRect(tx, y, tw, th, 5).fillAndStroke('#ffffff', LINE);
    doc.rect(tx, y + 6, 3, th - 12).fill(color);
    doc.font('Helvetica').fontSize(7).fillColor(GRAY).text(title.toUpperCase(), tx + 12, y + 7, { width: tw - 16, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text(big, tx + 12, y + 17, { width: tw - 16, lineBreak: false });
    doc.font('Helvetica').fontSize(7.5).fillColor(GRAY).text(small, tx + 12, y + 33, { width: tw - 16, lineBreak: false });
  };
  const dz = (n: number) => `${String(round2(n)).replace('.', ',')} ${n === 1 ? 'Tag' : 'Tage'}`;
  tile(0, 'Urlaub', '#3b82c4', `${dz(s.vacation.month)} im Monat`, `Jahr ${s.month.slice(0, 4)}: ${String(round2(s.vacation.taken)).replace('.', ',')} von ${String(round2(s.vacation.entitlement + s.vacation.carryover)).replace('.', ',')} genommen · Rest ${String(round2(s.vacation.remaining)).replace('.', ',')}`);
  tile(1, 'Krankheit', '#d9534f', `${dz(s.sick.month)} im Monat`, `Jahr ${s.month.slice(0, 4)}: ${dz(s.sick.year)}`);
  tile(2, 'Sonstige Abwesenheit', '#7c5cc4', `${dz(s.other.month)} im Monat`, 'Feiertage stehen in der Liste als Hinweis');
}

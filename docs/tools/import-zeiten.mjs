#!/usr/bin/env node
/**
 * Importiert Zeiten und Urlaub einer Person aus einer JSON-Datei über die API (API-Schlüssel statt Passwort).
 *
 *   SP_API_KEY=spk_… node docs/tools/import-zeiten.mjs datei.json --url https://beta.steuer-pause.de            # Probelauf (schreibt nichts)
 *   SP_API_KEY=spk_… node docs/tools/import-zeiten.mjs datei.json --url https://beta.steuer-pause.de --apply    # wirklich importieren
 *
 * Der Schlüssel kommt aus der Umgebungsvariable SP_API_KEY (Einstellungen → API-Schlüssel) und wird nie ausgegeben.
 * Wiederholbar: Zeiten laufen über POST /time/sync (Schlüssel externalId, nur Einträge dieser Quelle werden angefasst),
 * Urlaub wird nur angelegt, wenn es für genau diesen Zeitraum noch keinen aktiven Eintrag gibt.
 *
 * Dateiformat:
 *   { "source": "excel-sonka", "email": "person@firma.de", "from": "ISO", "to": "ISO",
 *     "entries": [{ "externalId": "2026-07-01-1", "startedAt": "ISO", "endedAt": "ISO", "description": "" }],
 *     "absences": [{ "type": "vacation|sick|other", "startDate": "JJJJ-MM-TT", "endDate": "JJJJ-MM-TT", "halfDay": false, "note": "" }] }
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const apply = args.includes('--apply');
const key = process.env.SP_API_KEY;
const base = (opt('url') ?? '').replace(/\/+$/, '').replace(/\/api$/, '');
if (!file || !base || !key) {
  console.error('Aufruf: SP_API_KEY=spk_… node docs/tools/import-zeiten.mjs datei.json --url https://dein-server [--apply]');
  process.exit(2);
}
if (!/^https:\/\//.test(base) && !/^http:\/\/localhost/.test(base)) { console.error('Die Adresse muss mit https:// beginnen.'); process.exit(2); }

const data = JSON.parse(readFileSync(file, 'utf8'));
async function api(method, path, body) {
  const r = await fetch(`${base}/api${path}`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}: ${j?.error ?? 'Fehler'}`);
  return j;
}

const info = await api('GET', '/auth/me').catch((e) => { console.error(`Anmeldung mit dem Schlüssel fehlgeschlagen (${e.message}). Ist der Schlüssel gültig und von einer Teamleitung?`); process.exit(1); });
console.log(`Server: ${base} – angemeldet als „${info.name}“ (${info.role}).`);
const users = await api('GET', '/users');
const person = users.find((u) => u.email?.toLowerCase() === data.email.toLowerCase());
if (!person) { console.error(`Keine Person mit der E-Mail-Adresse ${data.email} gefunden.`); process.exit(1); }
console.log(`Person: ${person.name} <${person.email}>`);

/* Bestand im Zeitraum ansehen (zur Warnung vor Überschneidungen) */
const existing = await api('GET', `/time/entries?from=${encodeURIComponent(data.from)}&to=${encodeURIComponent(data.to)}&userId=${person.id}`);
const mine = existing.filter((e) => e.externalId?.startsWith(`${data.source}:`));
const other = existing.filter((e) => !e.externalId?.startsWith(`${data.source}:`));
const year = Number(data.from.slice(0, 4));
const absYears = [...new Set([...data.absences.map((a) => Number(a.startDate.slice(0, 4))), year])];
const exAbs = (await Promise.all(absYears.map((y) => api('GET', `/absences?year=${y}&userId=${person.id}`)))).flat().filter((a) => a.status === 'approved' || a.status === 'pending');

console.log(`\nIm Zeitraum bereits vorhanden: ${existing.length} Zeiteinträge (davon ${mine.length} aus dieser Quelle, ${other.length} anderer Herkunft).`);
if (other.length) console.log('  ⚠ Es gibt Einträge anderer Herkunft – sie bleiben unangetastet, können sich aber mit den importierten überschneiden.');
console.log(`Zu importieren: ${data.entries.length} Zeiteinträge (${data.entries.reduce((n, e) => n + (new Date(e.endedAt) - new Date(e.startedAt)) / 3_600_000, 0).toFixed(1)} Std.), ${data.absences.length} Abwesenheiten.`);
const newAbs = data.absences.filter((a) => !exAbs.some((x) => x.type === a.type && x.startDate === a.startDate && x.endDate === a.endDate));
for (const a of data.absences) console.log(`  Abwesenheit ${a.type} ${a.startDate} – ${a.endDate}${newAbs.includes(a) ? '' : '  (gibt es schon, wird übersprungen)'}`);
if (data.skippedHalfDays?.length) console.log(`Hinweis: halbe Urlaubstage ${data.skippedHalfDays.join(', ')} werden nicht importiert.`);

if (!apply) { console.log('\nProbelauf – es wurde nichts geschrieben. Mit --apply wirklich importieren.'); process.exit(0); }

const res = await api('POST', '/time/sync', { source: data.source, from: data.from, to: data.to, entries: data.entries.map((e) => ({ ...e, email: data.email })) });
console.log(`\nZeiten: ${res.created} neu, ${res.updated} geändert, ${res.unchanged} unverändert, ${res.deleted} gelöscht${res.skipped.length ? `, ${res.skipped.length} übersprungen (${[...new Set(res.skipped.map((s) => s.reason))].join(', ')})` : ''}.`);
let made = 0;
for (const a of newAbs) {
  try { await api('POST', '/absences', { userId: person.id, type: a.type, startDate: a.startDate, endDate: a.endDate, halfDay: !!a.halfDay, note: a.note ?? null }); made++; } catch (e) { console.error(`  ✗ ${a.startDate} – ${a.endDate}: ${e.message}`); }
}
console.log(`Abwesenheiten: ${made} angelegt.`);

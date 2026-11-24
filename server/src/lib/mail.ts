import { eq } from 'drizzle-orm';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { settings, users } from '../db/schema.js';
import { graph, GraphError, loadCredentials } from './m365.js';
import { getSettings, invalidateSettings } from './settings.js';

/**
 * E-Mail-Versand über Microsoft Graph (Anwendungsberechtigung „Mail.Send“) mit der Office-365-App-Registrierung.
 * Versand blockiert nie die eigentliche Anfrage: Fehler werden gespeichert und auf der Benachrichtigungs-Seite angezeigt.
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface MailMessage { to: string; subject: string; html: string }

/** Ist alles für den Versand vorhanden? (Zugangsdaten + Absender) */
export async function mailReady(db: Db) {
  const s = await getSettings(db);
  return !!s.mailSender && !!(await loadCredentials(db).catch(() => null));
}

async function note(db: Db, patch: { mailLastError: string | null; mailLastAt?: Date }) {
  await getSettings(db);
  await db.update(settings).set(patch).where(eq(settings.id, 1));
  invalidateSettings(db);
}

export const mailHint = (e: GraphError) =>
  e.status === 403 ? ' (Berechtigung „Mail.Send“ als Anwendungsberechtigung mit Administratorzustimmung prüfen – und ggf. die Zugriffsbeschränkung auf das Absender-Postfach)'
  : e.status === 404 ? ' (Absender-Postfach nicht gefunden – E-Mail-Adresse prüfen)'
  : '';

/** Sendet sofort; wirft bei Fehlern (für den Testversand) */
export async function sendMailNow(db: Db, m: MailMessage) {
  const s = await getSettings(db);
  const creds = await loadCredentials(db);
  if (!creds || !s.mailSender) throw new GraphError(400, 'E-Mail-Versand ist nicht eingerichtet (Office-365-Zugangsdaten und Absender-Postfach fehlen).');
  await graph({ ...creds, mailbox: s.mailSender }, 'POST', `/users/${encodeURIComponent(s.mailSender)}/sendMail`, {
    message: { subject: m.subject, body: { contentType: 'HTML', content: m.html }, toRecipients: [{ emailAddress: { address: m.to } }] },
    saveToSentItems: true,
  });
}

let chain: Promise<unknown> = Promise.resolve();
/** Wartet, bis alle eingereihten E-Mails verschickt sind (für Tests) */
export const mailIdle = async () => { await chain.catch(() => undefined); };

/** Reiht eine E-Mail ein (nacheinander, nicht blockierend; Fehler werden gespeichert statt geworfen) */
export function queueMail(db: Db, m: MailMessage) {
  chain = chain
    .then(async () => {
      try {
        await sendMailNow(db, m);
        await note(db, { mailLastError: null, mailLastAt: new Date() });
      } catch (e) {
        const err = e as GraphError;
        await note(db, { mailLastError: `${err.message}${mailHint(err)}` }).catch(() => undefined);
      }
    })
    .catch(() => undefined);
}

/* ---------------- Vorlagen ---------------- */
const layout = (title: string, body: string) =>
  `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;color:#1c1917;max-width:560px"><h2 style="margin:0 0 12px;color:#8b1a14">${esc(title)}</h2>${body}<p style="margin-top:28px;color:#78716c;font-size:12px">Steuer-Pause: HR Portal – diese Nachricht wurde automatisch versendet.</p></div>`;
const button = (url: string, label: string) => `<p><a href="${esc(url)}" style="display:inline-block;background:#8b1a14;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">${esc(label)}</a></p>`;
const range = (a: string, b: string) => (a === b ? a.split('-').reverse().join('.') : `${a.split('-').reverse().join('.')} – ${b.split('-').reverse().join('.')}`);
const typeName = { vacation: 'Urlaub', sick: 'Krankmeldung', other: 'Sonstige Abwesenheit' } as const;

export interface AbsenceInfo { userName: string; type: 'vacation' | 'sick' | 'other'; startDate: string; endDate: string; days: number; halfDay: boolean; note: string | null }

const facts = (a: AbsenceInfo) =>
  `<p><strong>${esc(typeName[a.type])}</strong><br>${esc(range(a.startDate, a.endDate))}${a.halfDay ? ' (halber Tag)' : ''} · ${String(a.days).replace('.', ',')} ${a.days === 1 ? 'Arbeitstag' : 'Arbeitstage'}</p>`;

export const newRequestMail = (a: AbsenceInfo, url: string, to: string): MailMessage => ({
  to,
  subject: `Neuer Antrag: ${a.userName} – ${typeName[a.type]}`,
  html: layout('Neuer Antrag wartet auf Entscheidung', `<p><strong>${esc(a.userName)}</strong> hat einen Antrag gestellt.</p>${facts(a)}${a.note ? `<p>Anmerkung: ${esc(a.note)}</p>` : ''}${button(url, 'Antrag ansehen')}`),
});

export const decisionMail = (a: AbsenceInfo, approved: boolean, decisionNote: string | null | undefined, url: string, to: string): MailMessage => ({
  to,
  subject: `Dein Antrag wurde ${approved ? 'genehmigt' : 'abgelehnt'}: ${typeName[a.type]}`,
  html: layout(approved ? 'Dein Antrag wurde genehmigt' : 'Dein Antrag wurde abgelehnt', `${facts(a)}${decisionNote ? `<p>Begründung: ${esc(decisionNote)}</p>` : ''}${button(url, 'Meine Abwesenheiten')}`),
});

export const passwordResetMail = (name: string, url: string, to: string): MailMessage => ({
  to,
  subject: 'Passwort zurücksetzen',
  html: layout('Passwort zurücksetzen', `<p>Hallo ${esc(name)},</p><p>für dein Konto wurde das Zurücksetzen des Passworts angefordert. Der Link ist <strong>eine Stunde</strong> gültig und kann nur einmal verwendet werden.</p>${button(url, 'Neues Passwort festlegen')}<p style="color:#78716c;font-size:13px">Wenn du das nicht angefordert hast, kannst du diese Nachricht ignorieren – dein Passwort bleibt unverändert.</p>`),
});

export const testMail = (to: string): MailMessage => ({ to, subject: 'Testnachricht: Steuer-Pause HR Portal', html: layout('E-Mail-Versand funktioniert', '<p>Diese Testnachricht zeigt, dass das HR Portal E-Mails über Microsoft 365 versenden kann.</p>') });

/** Aktive, nicht archivierte Teamleitung (Chefs) */
export async function chefAddresses(db: Db, exceptUserId?: string) {
  const rows = await db.select({ id: users.id, email: users.email, role: users.role, active: users.active, archived: users.archived }).from(users);
  return rows.filter((u) => u.role === 'chef' && u.active && !u.archived && u.id !== exceptUserId).map((u) => u.email);
}

/** Link-Basis: eingestellte App-Adresse, sonst (nur Entwicklung) die Adresse der Anfrage */
export async function appBase(db: Db, fallback?: string): Promise<string | null> {
  const s = await getSettings(db);
  return (s.appUrl || (config.isProd ? '' : fallback) || '').replace(/\/+$/, '') || null;
}

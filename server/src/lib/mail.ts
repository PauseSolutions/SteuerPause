import { eq } from 'drizzle-orm';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { settings, users } from '../db/schema.js';
import { graph, GraphError, loadCredentials } from './m365.js';
import { MAIL_LOGO_PNG_BASE64, MAIL_LOGO_WIDTH } from './mail-logo.js';
import { getSettings, invalidateSettings } from './settings.js';

/**
 * E-Mail-Versand über Microsoft Graph (Anwendungsberechtigung „Mail.Send“) mit der Office-365-App-Registrierung.
 * Versand blockiert nie die eigentliche Anfrage: Fehler werden gespeichert und auf der Benachrichtigungs-Seite angezeigt.
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface MailAttachment { name: string; contentType: string; contentBase64: string }
export interface MailMessage { to: string; subject: string; html: string; cc?: string[]; /** Blindkopie (z. B. Archiv-Postfach der Kanzlei) */ bcc?: string[]; replyTo?: string; attachments?: MailAttachment[]; /** ohne Logo und ohne Portal-Fußzeile (Mails an Kunden) */ plain?: boolean }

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
    message: {
      subject: m.subject,
      body: { contentType: 'HTML', content: m.html },
      toRecipients: [{ emailAddress: { address: m.to } }],
      ...(m.cc?.length ? { ccRecipients: m.cc.map((address) => ({ emailAddress: { address } })) } : {}),
      ...(m.bcc?.length ? { bccRecipients: m.bcc.map((address) => ({ emailAddress: { address } })) } : {}),
      ...(m.replyTo ? { replyTo: [{ emailAddress: { address: m.replyTo } }] } : {}),
      // Logo als eingebettetes Bild (cid:logo): erscheint auch, wenn der Empfänger externe Bilder blockiert
      attachments: [
        ...(m.plain ? [] : [{ '@odata.type': '#microsoft.graph.fileAttachment', name: 'logo.png', contentType: 'image/png', contentBytes: MAIL_LOGO_PNG_BASE64, isInline: true, contentId: 'logo' }]),
        ...(m.attachments ?? []).map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.name, contentType: a.contentType, contentBytes: a.contentBase64 })),
      ],
    },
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
// Tabellenbasiertes HTML mit Inline-Stilen: so sehen die Mails auch in Outlook, Gmail und auf dem Handy gleich aus.
const BRAND = '#8a100f';
const FONT = "'Segoe UI',Helvetica,Arial,sans-serif";
const range = (a: string, b: string) => (a === b ? a.split('-').reverse().join('.') : `${a.split('-').reverse().join('.')} – ${b.split('-').reverse().join('.')}`);
const shortRange = (a: string, b: string) => { const f = (d: string) => d.split('-').reverse().slice(0, 2).join('.') + '.'; return a === b ? f(a) : `${f(a)}–${f(b)}`; };
const typeName = { vacation: 'Urlaub', sick: 'Krankmeldung', other: 'Abwesenheit' } as const;

const button = (url: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 6px"><tr><td bgcolor="${BRAND}" style="border-radius:9px"><a href="${esc(url)}" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:9px">${esc(label)}</a></td></tr></table>`;

const fallbackLink = (url: string) =>
  `<p style="margin:14px 0 0;font-size:12px;line-height:1.5;color:#78716c">Funktioniert der Button nicht? Kopiere diese Adresse in deinen Browser:<br><a href="${esc(url)}" style="color:#78716c;word-break:break-all">${esc(url)}</a></p>`;

const row = (label: string, value: string) =>
  `<tr><td style="padding:7px 0;font-size:13px;color:#78716c;width:120px;vertical-align:top">${esc(label)}</td><td style="padding:7px 0;font-size:15px;color:#1c1917;font-weight:600">${value}</td></tr>`;

const detailBox = (rows: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 4px;background:#faf8f6;border:1px solid #ece7e2;border-radius:10px"><tr><td style="padding:10px 18px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table></td></tr></table>`;

const badge = (text: string, bg: string, fg: string) =>
  `<span style="display:inline-block;padding:3px 11px;border-radius:99px;background:${bg};color:${fg};font-size:13px;font-weight:700">${esc(text)}</span>`;

interface LayoutOpts { title: string; preheader: string; body: string; base?: string }
const layout = ({ title, preheader, body, base }: LayoutOpts) => `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f1ee">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#f4f1ee">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1ee"><tr><td align="center" style="padding:28px 12px">
 <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #e7e2dd;border-radius:14px;border-top:4px solid ${BRAND}">
  <tr><td style="padding:26px 32px 4px"><img src="cid:logo" width="${MAIL_LOGO_WIDTH}" alt="Steuer-Pause" style="display:block;border:0;outline:none;height:auto"></td></tr>
  <tr><td style="padding:14px 32px 30px;font-family:${FONT};font-size:15px;line-height:1.6;color:#1c1917">
   <h1 style="margin:0 0 14px;font-family:${FONT};font-size:22px;line-height:1.3;color:#1c1917">${esc(title)}</h1>
   ${body}
  </td></tr>
  <tr><td style="padding:16px 32px 22px;border-top:1px solid #efeae5;font-family:${FONT};font-size:12px;line-height:1.6;color:#8a847e">
   Steuer-Pause HR Portal · Pause Steuerberatungsgesellschaft mbH<br>
   Diese Nachricht wurde vom HR Portal erstellt. Fragen beantwortet deine Teamleitung.${base ? `<br><a href="${esc(base)}/impressum" style="color:#8a847e">Impressum</a> · <a href="${esc(base)}/datenschutz" style="color:#8a847e">Datenschutz</a>` : ''}
  </td></tr>
 </table>
</td></tr></table>
</body></html>`;

const p = (html: string) => `<p style="margin:0 0 12px">${html}</p>`;
const baseOf = (url: string) => { try { return new URL(url).origin; } catch { return undefined; } };
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

export interface AbsenceInfo { userName: string; type: 'vacation' | 'sick' | 'other'; startDate: string; endDate: string; days: number; halfDay: boolean; note: string | null }

const absenceRows = (a: AbsenceInfo, who?: boolean) =>
  (who ? row('Mitarbeiter', esc(a.userName)) : '') +
  row('Art', esc(typeName[a.type])) +
  row('Zeitraum', esc(range(a.startDate, a.endDate)) + (a.halfDay ? ' <span style="font-weight:400;color:#78716c">(halber Tag)</span>' : '')) +
  row('Umfang', `${String(a.days).replace('.', ',')} ${a.days === 1 ? 'Arbeitstag' : 'Arbeitstage'}`) +
  (a.note ? row('Anmerkung', `<span style="font-weight:400">${esc(a.note)}</span>`) : '');

export const newRequestMail = (a: AbsenceInfo, url: string, to: string, toName?: string): MailMessage => ({
  to,
  subject: `Neuer Antrag: ${a.userName} – ${typeName[a.type]} (${shortRange(a.startDate, a.endDate)})`,
  html: layout({
    title: 'Ein Antrag wartet auf deine Entscheidung',
    preheader: `${a.userName}: ${typeName[a.type]} ${range(a.startDate, a.endDate)}`,
    base: baseOf(url),
    body: p(`Hallo${toName ? ' ' + esc(firstName(toName)) : ''},`) + p(`<strong>${esc(a.userName)}</strong> hat einen Antrag gestellt und wartet auf deine Entscheidung.`) + detailBox(absenceRows(a)) + button(url, 'Antrag ansehen') + fallbackLink(url),
  }),
});

export const decisionMail = (a: AbsenceInfo, approved: boolean, decisionNote: string | null | undefined, url: string, to: string): MailMessage => ({
  to,
  subject: `${typeName[a.type]} ${approved ? 'genehmigt' : 'abgelehnt'}: ${shortRange(a.startDate, a.endDate)}`,
  html: layout({
    title: approved ? 'Dein Antrag wurde genehmigt' : 'Dein Antrag wurde abgelehnt',
    preheader: `${typeName[a.type]} ${range(a.startDate, a.endDate)} – ${approved ? 'genehmigt' : 'abgelehnt'}`,
    base: baseOf(url),
    body:
      p(`Hallo ${esc(firstName(a.userName))},`) +
      p(approved ? `deine Teamleitung hat deinen Antrag ${badge('Genehmigt', '#e3f3ea', '#1f6b45')}` : `deine Teamleitung hat deinen Antrag ${badge('Abgelehnt', '#fbe6e4', '#9a1c14')}`) +
      detailBox(absenceRows(a)) +
      (decisionNote ? p(`<strong>Begründung:</strong> ${esc(decisionNote)}`) : '') +
      button(url, 'Meine Abwesenheiten') + fallbackLink(url),
  }),
});

export const passwordResetMail = (name: string, url: string, to: string): MailMessage => ({
  to,
  subject: 'Steuer-Pause HR Portal: Passwort zurücksetzen',
  html: layout({
    title: 'Neues Passwort festlegen',
    preheader: 'Mit diesem Link legst du ein neues Passwort für das HR Portal fest.',
    base: baseOf(url),
    body:
      p(`Hallo ${esc(firstName(name))},`) +
      p(`für dein Konto im HR Portal wurde ein neues Passwort angefordert. Mit dem folgenden Button legst du es fest. Der Link ist <strong>eine Stunde</strong> gültig und funktioniert nur einmal.`) +
      button(url, 'Neues Passwort festlegen') + fallbackLink(url) +
      `<p style="margin:20px 0 0;font-size:13px;color:#78716c">Du hast das nicht angefordert? Dann kannst du diese Nachricht einfach ignorieren, dein Passwort bleibt unverändert.</p>`,
  }),
});

/** Aktivierung: das Konto wurde freigeschaltet, die Person legt per Link ihr Passwort fest */
export const activationMail = (name: string, url: string, to: string): MailMessage => ({
  to,
  subject: 'Steuer-Pause HR Portal: Dein Zugang ist freigeschaltet',
  html: layout({
    title: 'Willkommen im HR Portal',
    preheader: 'Dein Zugang ist freigeschaltet. Lege jetzt dein Passwort fest.',
    base: baseOf(url),
    body:
      p(`Hallo ${esc(firstName(name))},`) +
      p(`für dich wurde ein Zugang zum HR Portal freigeschaltet. Mit dem folgenden Button legst du dein Passwort fest und kannst dich danach anmelden. Der Link ist <strong>7 Tage</strong> gültig und funktioniert nur einmal.`) +
      button(url, 'Passwort festlegen') + fallbackLink(url) +
      `<p style="margin:20px 0 0;font-size:13px;color:#78716c">Dein Benutzername ist diese E-Mail-Adresse. Läuft der Link ab, kannst du auf der Anmeldeseite „Passwort vergessen?“ wählen.</p>`,
  }),
});

/** Sicherheits-Hinweis: eine andere Person (Admin/Chef) hat das Passwort geändert – ohne das neue Passwort zu nennen */
export const passwordChangedMail = (name: string, byName: string, url: string, to: string): MailMessage => ({
  to,
  subject: 'Steuer-Pause HR Portal: Dein Passwort wurde geändert',
  html: layout({
    title: 'Dein Passwort wurde geändert',
    preheader: 'Die Teamleitung hat ein neues Passwort für dein Konto gesetzt.',
    base: baseOf(url),
    body:
      p(`Hallo ${esc(firstName(name))},`) +
      p(`${esc(byName)} hat für dein Konto im HR Portal ein neues Passwort gesetzt. Du bekommst es von dieser Person persönlich mitgeteilt. Bitte ändere es nach der ersten Anmeldung in „Mein Konto“ in ein eigenes Passwort.`) +
      button(url, 'Zum HR Portal') + fallbackLink(url) +
      `<p style="margin:20px 0 0;font-size:13px;color:#78716c">Du hast das nicht erwartet? Dann melde dich bitte sofort bei deiner Teamleitung. Alle bisherigen Anmeldungen wurden beendet.</p>`,
  }),
});

export const testMail = (to: string): MailMessage => ({
  to,
  subject: 'Steuer-Pause HR Portal: Testnachricht',
  html: layout({
    title: 'Der E-Mail-Versand funktioniert',
    preheader: 'Testnachricht vom HR Portal',
    body: p('Diese Testnachricht zeigt, dass das HR Portal E-Mails über Microsoft 365 versenden kann. So sehen die Benachrichtigungen für dein Team aus.'),
  }),
});

/** Mail an Kunden (Rechnungsversand): schlichter Text, Absender-Anschrift steht im Text, PDF/XML hängen an */
export const customerInvoiceMail = (to: string, subject: string, text: string, opts: { cc?: string[]; bcc?: string | string[]; replyTo?: string; attachments: MailAttachment[] }): MailMessage => ({
  to, subject, cc: opts.cc, bcc: [opts.bcc ?? []].flat().map((a) => a.trim()).filter((a) => a && a.toLowerCase() !== to.toLowerCase()), replyTo: opts.replyTo, attachments: opts.attachments, plain: true,
  html: `<div style="font-family:${FONT};font-size:15px;line-height:1.6;color:#1c1917">${esc(text).replace(/\r?\n/g, '<br>')}</div>`,
});

export type InvoiceWorkflowKind = 'submitted' | 'returned' | 'approved';
export interface InvoiceWorkflowInfo { label: string; customer: string; amount: string; actor: string; comment?: string }
/** Benachrichtigung im Rechnungs-Ablauf (zur Freigabe abgegeben / zurückgegeben / freigegeben) */
export const invoiceWorkflowMail = (kind: InvoiceWorkflowKind, i: InvoiceWorkflowInfo, url: string, to: string, toName?: string): MailMessage => {
  const t = {
    submitted: { subject: `Rechnung zur Freigabe: ${i.label} (${i.customer})`, title: 'Eine Rechnung wartet auf deine Freigabe', intro: `<strong>${esc(i.actor)}</strong> hat eine Rechnung zur Freigabe abgegeben.`, cta: 'Rechnung prüfen' },
    returned: { subject: `Rechnung zurückgegeben: ${i.label} (${i.customer})`, title: 'Deine Rechnung wurde zurückgegeben', intro: `<strong>${esc(i.actor)}</strong> hat deine Rechnung mit Anmerkungen zurückgegeben. Bitte überarbeite sie und gib sie erneut ab.`, cta: 'Rechnung überarbeiten' },
    approved: { subject: `Rechnung freigegeben: ${i.label} (${i.customer})`, title: 'Deine Rechnung wurde freigegeben', intro: `<strong>${esc(i.actor)}</strong> hat deine Rechnung freigegeben.`, cta: 'Rechnung öffnen' },
  }[kind];
  return {
    to, subject: t.subject,
    html: layout({
      title: t.title, preheader: `${i.label} · ${i.customer} · ${i.amount}`, base: baseOf(url),
      body: p(`Hallo${toName ? ' ' + esc(firstName(toName)) : ''},`) + p(t.intro) + detailBox(row('Rechnung', esc(i.label)) + row('Kunde', esc(i.customer)) + row('Betrag', esc(i.amount))) +
        (i.comment ? p(`<strong>Kommentar:</strong><br>${esc(i.comment).replace(/\r?\n/g, '<br>')}`) : '') + button(url, t.cta) + fallbackLink(url),
    }),
  };
};

/** Aktive, nicht archivierte Teamleitung (Chefs) mit Name */
export async function chefRecipients(db: Db, exceptUserId?: string) {
  const rows = await db.select({ id: users.id, email: users.email, name: users.name, role: users.role, active: users.active, archived: users.archived }).from(users);
  return rows.filter((u) => u.role === 'chef' && u.active && !u.archived && u.id !== exceptUserId).map((u) => ({ email: u.email, name: u.name }));
}

/** Link-Basis: eingestellte App-Adresse, sonst (nur Entwicklung) die Adresse der Anfrage */
export async function appBase(db: Db, fallback?: string): Promise<string | null> {
  const s = await getSettings(db);
  return (s.appUrl || (config.isProd ? '' : fallback) || '').replace(/\/+$/, '') || null;
}

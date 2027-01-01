import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { invoiceSettings } from '../db/schema.js';

const str = (max = 200) => z.string().max(max).default('');
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Farbe als #RRGGBB').default('#8a100f');

export const FONTS = ['Helvetica', 'Times-Roman', 'Courier'] as const;

export const designSchema = z.object({
  accent: hex,
  font: z.enum(FONTS).default('Helvetica'),
  fontSize: z.number().min(8).max(12).default(10),
  /** Logo als Data-URL (PNG oder JPEG), höchstens ~1 MB */
  logo: z.string().max(1_500_000).regex(/^data:image\/(png|jpeg);base64,/, 'Logo: PNG oder JPEG').nullable().default(null),
  logoAlign: z.enum(['left', 'center', 'right']).default('right'),
  logoWidthMm: z.number().min(15).max(90).default(45),
  /** Briefkopf: Firmenname und Anschrift neben/unter dem Logo anzeigen */
  showHeaderText: z.boolean().default(true),
  /** kleine Absenderzeile über dem Anschriftenfeld (Fensterumschlag) */
  showSenderLine: z.boolean().default(true),
  tableStyle: z.enum(['lines', 'zebra', 'minimal']).default('lines'),
  headerBand: z.boolean().default(false),
  marginsMm: z.object({ top: z.number().min(10).max(40).default(18), bottom: z.number().min(15).max(40).default(25), left: z.number().min(15).max(35).default(22), right: z.number().min(10).max(30).default(18) }).default({ top: 18, bottom: 25, left: 22, right: 18 }),
  titleSize: z.number().min(12).max(28).default(18),
  /** Fußzeile: automatisch aus den Firmendaten oder eigene Texte (bis zu 4 Spalten; Platzhalter z. B. {Firma}, {Strasse}, {PLZ}, {Ort}, {IBAN}, {BIC}, {Bank}, {USt-IdNr}, {Steuernummer}, {Telefon}, {E-Mail}, {Web}) */
  footerAuto: z.boolean().default(true),
  footerTexts: z.array(z.string().max(600)).max(4).default([]),
  showPageNumbers: z.boolean().default(true),
  /** Hinweis bei Entwürfen quer über die Seite */
  draftWatermark: z.boolean().default(true),
});

export const settingsSchema = z.object({
  company: z.object({
    name: str(), legalForm: str(60), street: str(), zip: str(20), city: str(), country: str(60).default('Deutschland'),
    email: str(), phone: str(60), website: str(), contactName: str(120),
    vatId: str(30), taxNumber: str(40), managingDirector: str(), register: str(), registerCourt: str(), registerNumber: str(), chamber: str(),
  }).default({ name: '', legalForm: '', street: '', zip: '', city: '', country: 'Deutschland', email: '', phone: '', website: '', contactName: '', vatId: '', taxNumber: '', managingDirector: '', register: '', registerCourt: '', registerNumber: '', chamber: '' }),
  bank: z.object({ holder: str(), iban: str(40), bic: str(20), bankName: str() }).default({ holder: '', iban: '', bic: '', bankName: '' }),
  numbering: z.object({
    /** Platzhalter: {JJJJ} Jahr, {JJ} Jahr zweistellig, {MM} Monat, {NNNN} laufende Nummer (Anzahl N = Stellen) */
    pattern: z.string().min(3).max(60).regex(/\{N+\}/, 'Das Muster braucht eine laufende Nummer, z. B. {NNNN}').default('RE-{JJJJ}-{NNNN}'),
    /** vom Server geführte Zähler je Jahr (oder „all“, wenn das Muster kein Jahr enthält) */
    counters: z.record(z.string(), z.number().int().min(0)).default({}),
  }).default({ pattern: 'RE-{JJJJ}-{NNNN}', counters: {} }),
  defaults: z.object({
    paymentDays: z.number().int().min(0).max(365).default(14),
    taxRate: z.number().min(0).max(100).default(19),
    /** Kleinunternehmer (§ 19 UStG): keine Umsatzsteuer ausweisen */
    smallBusiness: z.boolean().default(false),
    title: str(80).default('Rechnung'),
    intro: z.string().max(3000).default('Sehr geehrte Damen und Herren,\n\nfür unsere Leistungen erlauben wir uns, Ihnen Folgendes in Rechnung zu stellen:'),
    outro: z.string().max(3000).default('Bitte überweisen Sie den Rechnungsbetrag bis zum {Fälligkeit} unter Angabe der Rechnungsnummer {Rechnungsnummer} auf das unten genannte Konto.\n\nMit freundlichen Grüßen'),
  }).default({ paymentDays: 14, taxRate: 19, smallBusiness: false, title: 'Rechnung', intro: 'Sehr geehrte Damen und Herren,\n\nfür unsere Leistungen erlauben wir uns, Ihnen Folgendes in Rechnung zu stellen:', outro: 'Bitte überweisen Sie den Rechnungsbetrag bis zum {Fälligkeit} unter Angabe der Rechnungsnummer {Rechnungsnummer} auf das unten genannte Konto.\n\nMit freundlichen Grüßen' }),
  /** Freigabe und Versand */
  workflow: z.object({
    /** E-Rechnung (ZUGFeRD/XRechnung) erzeugen – nur für Kunden mit E-Mail-Adresse; Kunden ohne E-Mail bekommen immer eine Papierrechnung (normales PDF) */
    eInvoice: z.boolean().default(true),
    /** Postfach (z. B. Sekretariat/Drucker), an das Rechnungen von Kunden OHNE E-Mail-Adresse zum Ausdrucken und Verschicken gehen */
    printMail: z.string().max(320).default(''),
    /** Kunde ohne E-Mail: Rechnung beim Freigeben automatisch ans Druck-Postfach schicken (sonst manuell über „Senden“) */
    autoPrintMail: z.boolean().default(true),
    /** Jede Rechnungs-/Mahn-Mail geht zusätzlich als Blindkopie (BCC) an diese Adresse – als Nachweis, was wirklich rausgegangen ist */
    bccMail: z.string().trim().max(320).refine((v) => v === '' || z.string().email().safeParse(v).success, 'Bitte eine gültige E-Mail-Adresse für die Blindkopie angeben').default(''),
    /** Vier-Augen-Prinzip: Auch wer freigeben darf, kann die eigene Rechnung nicht selbst freigeben */
    fourEyes: z.boolean().default(false),
    /** Vorlage für den Versand an Kunden; Platzhalter: {Rechnungsnummer}, {Datum}, {Fälligkeit}, {Kunde}, {Betrag}, {Firma}, {Ansprechperson} */
    mailSubject: str(200).default('Rechnung {Rechnungsnummer} – {Firma}'),
    mailBody: z.string().max(5000).default('Sehr geehrte Damen und Herren,\n\nanbei erhalten Sie unsere Rechnung {Rechnungsnummer} über {Betrag}. Bitte überweisen Sie den Betrag bis zum {Fälligkeit}.\n\nMit freundlichen Grüßen\n{Ansprechperson}\n{Firma}'),
  }).default({ eInvoice: true, printMail: '', autoPrintMail: true, bccMail: '', fourEyes: false, mailSubject: 'Rechnung {Rechnungsnummer} – {Firma}', mailBody: 'Sehr geehrte Damen und Herren,\n\nanbei erhalten Sie unsere Rechnung {Rechnungsnummer} über {Betrag}. Bitte überweisen Sie den Betrag bis zum {Fälligkeit}.\n\nMit freundlichen Grüßen\n{Ansprechperson}\n{Firma}' }),
  design: designSchema.default(designSchema.parse({})),
});
export type InvoiceSettings = z.infer<typeof settingsSchema>;
export type InvoiceDesign = z.infer<typeof designSchema>;

export async function getInvoiceSettings(db: Db): Promise<InvoiceSettings> {
  const [row] = await db.select().from(invoiceSettings).where(eq(invoiceSettings.id, 1));
  return settingsSchema.parse(row?.data ?? {});
}

export async function saveInvoiceSettings(db: Db, data: InvoiceSettings) {
  await db.insert(invoiceSettings).values({ id: 1, data, updatedAt: new Date() }).onConflictDoUpdate({ target: invoiceSettings.id, set: { data, updatedAt: new Date() } });
}

/** Rechnungsnummer aus dem Muster und dem Zählerstand */
export function formatNumber(pattern: string, counter: number, date: string): string {
  const [y, m] = date.split('-');
  return pattern
    .replace(/\{JJJJ\}/g, y!)
    .replace(/\{JJ\}/g, y!.slice(2))
    .replace(/\{MM\}/g, m!)
    .replace(/\{(N+)\}/g, (_, n: string) => String(counter).padStart(n.length, '0'));
}
/** Schlüssel des Zählers: Jahr, wenn das Muster ein Jahr enthält, sonst „all“ */
export const counterKey = (pattern: string, date: string) => (/\{JJJJ\}|\{JJ\}/.test(pattern) ? date.slice(0, 4) : 'all');

/** IBAN-Prüfsumme (ISO 13616, Modulo 97) */
export function validIban(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const n = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const ch of n) r = (r * 10 + Number(ch)) % 97;
  return r === 1;
}

const COUNTRY_CODES: Record<string, string> = {
  deutschland: 'DE', germany: 'DE', österreich: 'AT', austria: 'AT', schweiz: 'CH', switzerland: 'CH', frankreich: 'FR', italien: 'IT', spanien: 'ES', niederlande: 'NL',
  belgien: 'BE', luxemburg: 'LU', polen: 'PL', tschechien: 'CZ', dänemark: 'DK', schweden: 'SE', 'vereinigtes königreich': 'GB', großbritannien: 'GB', usa: 'US', portugal: 'PT', irland: 'IE', ungarn: 'HU', liechtenstein: 'LI',
};
/** Ländername oder -kürzel → ISO-3166-Alpha-2 (leer, wenn unbekannt) */
export const countryCode = (name: string): string => {
  const t = name.trim();
  if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase();
  return COUNTRY_CODES[t.toLowerCase()] ?? '';
};

/** Angaben, die für eine (E-)Rechnung in den Einstellungen vorhanden sein müssen – gibt die fehlenden zurück */
export function missingSettings(s: InvoiceSettings): string[] {
  const c = s.company, out: string[] = [];
  if (!c.name.trim()) out.push('Firmenname');
  if (!c.street.trim()) out.push('Straße und Hausnummer');
  if (!c.zip.trim()) out.push('PLZ');
  if (!c.city.trim()) out.push('Ort');
  if (!countryCode(c.country)) out.push('Land (z. B. Deutschland)');
  if (!c.vatId.trim() && !c.taxNumber.trim()) out.push('USt-IdNr. oder Steuernummer');
  if (!c.contactName.trim()) out.push('Ansprechperson');
  if (!c.email.trim()) out.push('E-Mail');
  if (!c.phone.trim()) out.push('Telefon');
  if (!validIban(s.bank.iban)) out.push(s.bank.iban.trim() ? 'IBAN (ungültig)' : 'IBAN');
  return out;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Hat der Kunde eine (gültige) E-Mail-Adresse? Sonst geht die Rechnung auf Papier raus (Druck-Postfach, keine E-Rechnung) */
export const hasMail = (c: { email?: string | null }) => EMAIL_RE.test(c.email?.trim() ?? '');

/**
 * Angaben, die der Kunde für eine Rechnung braucht. Nur der Name ist immer Pflicht; Straße, PLZ und Ort verlangt nur die E-Rechnung
 * (`eInvoice` an UND der Kunde hat eine E-Mail). Die E-Mail selbst ist freiwillig – ohne sie gibt es eine Papierrechnung.
 */
export function missingCustomer(c: { name?: string; street?: string; zip?: string; city?: string; country?: string; email?: string }, eInvoice = false): string[] {
  const out: string[] = [];
  if (!c.name?.trim()) out.push('Name');
  if (eInvoice && hasMail(c)) {
    if (!c.street?.trim()) out.push('Straße');
    if (!c.zip?.trim()) out.push('PLZ');
    if (!c.city?.trim()) out.push('Ort');
  }
  if (!countryCode(c.country ?? 'Deutschland')) out.push('Land');
  if (c.email?.trim() && !hasMail(c)) out.push('E-Mail (ungültig)');
  return out;
}

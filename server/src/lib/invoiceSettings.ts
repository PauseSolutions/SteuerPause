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
  logoAlign: z.enum(['left', 'right']).default('right'),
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
    email: str(), phone: str(60), website: str(),
    vatId: str(30), taxNumber: str(40), managingDirector: str(), register: str(), chamber: str(),
  }).default({ name: '', legalForm: '', street: '', zip: '', city: '', country: 'Deutschland', email: '', phone: '', website: '', vatId: '', taxNumber: '', managingDirector: '', register: '', chamber: '' }),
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

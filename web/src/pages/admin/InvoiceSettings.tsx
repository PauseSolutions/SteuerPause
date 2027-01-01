import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api';
import { DocSecurityCard } from './DocSecurity';
import { Card, ConfirmDialog, ErrorMsg, Field, SaveBar, useToast } from '../../ui';

interface Design {
  accent: string; font: 'Helvetica' | 'Times-Roman' | 'Courier'; fontSize: number; logo: string | null; logoAlign: 'left' | 'center' | 'right'; logoWidthMm: number; showHeaderText: boolean; showSenderLine: boolean;
  tableStyle: 'lines' | 'zebra' | 'minimal'; headerBand: boolean; marginsMm: { top: number; bottom: number; left: number; right: number }; titleSize: number; footerAuto: boolean; footerTexts: string[]; showPageNumbers: boolean; draftWatermark: boolean;
}
interface Settings {
  company: { contactName: string; name: string; legalForm: string; street: string; zip: string; city: string; country: string; email: string; phone: string; website: string; vatId: string; taxNumber: string; managingDirector: string; registerCourt: string; registerNumber: string; register: string; chamber: string };
  bank: { holder: string; iban: string; bic: string; bankName: string };
  numbering: { pattern: string; counters: Record<string, number> };
  defaults: { paymentDays: number; taxRate: number; smallBusiness: boolean; title: string; intro: string; outro: string };
  workflow: { eInvoice: boolean; printMail: string; autoPrintMail: boolean; bccMail: string; fourEyes: boolean; mailSubject: string; mailBody: string };
  design: Design;
}
const COLORS = ['#8a100f', '#1d4ed8', '#0f766e', '#7c3aed', '#c2410c', '#111827'];

/** Einstellungen → Rechnungen: Firmendaten, Nummernkreis, Texte und Design-Generator mit Live-Vorschau */
export function InvoiceSettingsTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['inv-settings'], queryFn: () => api<Settings>('/invoicing/settings') });
  const ready = useQuery({ queryKey: ['inv-ready'], queryFn: () => api<{ ready: boolean; missing: string[] }>('/invoicing/readiness') });
  const [s, setS] = useState<Settings | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [previewErr, setPreviewErr] = useState('');
  useEffect(() => { if (q.data && !s) setS(q.data); }, [q.data, s]);

  /* Live-Vorschau: jede Änderung rendert (verzögert) ein Beispiel-PDF vom Server */
  const reqId = useRef(0);
  useEffect(() => {
    if (!s) return;
    const id = ++reqId.current;
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/invoicing/preview-pdf', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', body: JSON.stringify({ design: s.design, settings: s }) });
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Vorschau nicht möglich');
        const url = URL.createObjectURL(await res.blob());
        if (id === reqId.current) { setPdfUrl((old) => { if (old) URL.revokeObjectURL(old); return url; }); setPreviewErr(''); } else URL.revokeObjectURL(url);
      } catch (e) { if (id === reqId.current) setPreviewErr((e as Error).message); }
    }, 700);
    return () => clearTimeout(t);
  }, [s]);

  if (!s) return <p className="center">Lädt …</p>;
  const upd = (fn: (x: Settings) => Settings) => { setS((cur) => (cur ? fn(structuredClone(cur)) : cur)); setDirty(true); };
  const co = (k: keyof Settings['company']) => (e: React.ChangeEvent<HTMLInputElement>) => upd((x) => { x.company[k] = e.target.value; return x; });
  const bk = (k: keyof Settings['bank']) => (e: React.ChangeEvent<HTMLInputElement>) => upd((x) => { x.bank[k] = e.target.value; return x; });
  const ds = <K extends keyof Design>(k: K, v: Design[K]) => upd((x) => { x.design[k] = v; return x; });
  const save = async () => {
    setSaving(true); setError(null);
    try { await api('/invoicing/settings', { method: 'PUT', body: s }); setDirty(false); void qc.invalidateQueries({ queryKey: ['inv-settings'] }); void qc.invalidateQueries({ queryKey: ['inv-ready'] }); toast('Einstellungen gespeichert.'); } catch (e) { setError(e); } finally { setSaving(false); }
  };
  const onLogo = (f?: File) => {
    if (!f) return;
    if (!/^image\/(png|jpeg)$/.test(f.type)) { toast('Bitte ein PNG- oder JPEG-Bild wählen.', 'error'); return; }
    if (f.size > 1_000_000) { toast('Das Logo ist größer als 1 MB – bitte verkleinern.', 'error'); return; }
    const r = new FileReader(); r.onload = () => ds('logo', String(r.result)); r.readAsDataURL(f);
  };
  const D = s.design;
  const c = s.company;
  const ibanOk = (() => { const t = s.bank.iban.replace(/\s+/g, '').toUpperCase(); if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(t)) return false; let r = 0; for (const ch of (t.slice(4) + t.slice(0, 4)).replace(/[A-Z]/g, (x) => String(x.charCodeAt(0) - 55))) r = (r * 10 + Number(ch)) % 97; return r === 1; })();
  const noTax = !c.vatId.trim() && !c.taxNumber.trim();
  const bad = {
    name: !c.name.trim(), street: !c.street.trim(), zip: !c.zip.trim(), city: !c.city.trim(),
    country: !c.country.trim() || (c.country.trim().length > 2 && (ready.data?.missing ?? []).some((m) => m.startsWith('Land'))),
    contactName: !c.contactName.trim(), email: !c.email.trim(), phone: !c.phone.trim(), iban: !ibanOk,
  };

  return (
    <div className="inv-settings">
      <div className="inv-settings-form">
        <Card title="Firmendaten (Absender)">
          {Object.values(bad).some(Boolean) || noTax
            ? <p className="notice warn" role="status">Rot markierte Angaben sind Pflicht für Rechnungen, Versand und E-Rechnung (ZUGFeRD/XRechnung). Solange sie fehlen, kann keine Rechnung angelegt werden.</p>
            : <p className="muted">Alle Pflichtangaben für Rechnungen und E-Rechnung sind ausgefüllt.</p>}
          <div className="form two">
            <Field invalid={bad.name} label="Firmenname"><input value={s.company.name} onChange={co('name')} maxLength={200} /></Field>
            <Field label="Rechtsform / Zusatz"><input value={s.company.legalForm} onChange={co('legalForm')} placeholder="z. B. Steuerberatungsgesellschaft mbH" maxLength={60} /></Field>
            <Field invalid={bad.street} label="Straße und Hausnummer"><input value={s.company.street} onChange={co('street')} /></Field>
            <Field invalid={bad.zip} label="PLZ"><input value={s.company.zip} onChange={co('zip')} maxLength={20} /></Field>
            <Field invalid={bad.city} label="Ort"><input value={s.company.city} onChange={co('city')} /></Field>
            <Field invalid={bad.country} label="Land"><input value={s.company.country} onChange={co('country')} /></Field>
            <Field invalid={bad.contactName} label="Ansprechperson (für die E-Rechnung)"><input value={s.company.contactName} onChange={co('contactName')} /></Field>
            <Field invalid={bad.email} label="E-Mail"><input type="email" value={s.company.email} onChange={co('email')} /></Field>
            <Field invalid={bad.phone} label="Telefon"><input value={s.company.phone} onChange={co('phone')} /></Field>
            <Field label="Website"><input value={s.company.website} onChange={co('website')} /></Field>
            <Field invalid={noTax} label="USt-IdNr."><input value={s.company.vatId} onChange={co('vatId')} placeholder="DE123456789" maxLength={30} /></Field>
            <Field invalid={noTax} label="Steuernummer"><input value={s.company.taxNumber} onChange={co('taxNumber')} maxLength={40} /></Field>
            <Field label="Geschäftsführung"><input value={s.company.managingDirector} onChange={co('managingDirector')} /></Field>
            <Field label="Registergericht"><input value={s.company.registerCourt} onChange={co('registerCourt')} placeholder="z. B. Amtsgericht Köln" /></Field>
            <Field label="HRB-Nummer"><input value={s.company.registerNumber} onChange={co('registerNumber')} placeholder="z. B. HRB 123456" /></Field>
            <Field label="Handelsregister (frei, nur falls oben leer)"><input value={s.company.register} onChange={co('register')} placeholder="z. B. AG Berlin HRB 12345" /></Field>
            <Field label="Steuerberaterkammer / Aufsicht"><input value={s.company.chamber} onChange={co('chamber')} /></Field>
          </div>
        </Card>
        <Card title="Bankverbindung">
          <div className="form two">
            <Field label="Kontoinhaber"><input value={s.bank.holder} onChange={bk('holder')} /></Field>
            <Field label="Bank"><input value={s.bank.bankName} onChange={bk('bankName')} /></Field>
            <Field invalid={bad.iban} label="IBAN"><input value={s.bank.iban} onChange={bk('iban')} maxLength={40} /></Field>
            <Field label="BIC"><input value={s.bank.bic} onChange={bk('bic')} maxLength={20} /></Field>
          </div>
        </Card>
        <Card title="Rechnungsnummern und Standardwerte">
          <div className="form two">
            <Field label="Nummernmuster"><input value={s.numbering.pattern} onChange={(e) => upd((x) => { x.numbering.pattern = e.target.value; return x; })} maxLength={60} /></Field>
            <div className="muted small" style={{ alignSelf: 'end' }}>{'{JJJJ}'} Jahr · {'{JJ}'} Jahr kurz · {'{MM}'} Monat · {'{NNNN}'} laufende Nummer (Zahl der N = Stellen). Der Zähler beginnt je Jahr bei 1; bisher vergeben: {Object.entries(s.numbering.counters).map(([k, v]) => `${k}: ${v}`).join(', ') || 'noch keine'}.</div>
            <Field label="Zahlungsziel (Tage)"><input type="number" min={0} max={365} value={s.defaults.paymentDays} onChange={(e) => upd((x) => { x.defaults.paymentDays = Number(e.target.value); return x; })} /></Field>
            <Field label="Standard-USt.-Satz (%)"><input type="number" min={0} max={100} step={0.5} value={s.defaults.taxRate} onChange={(e) => upd((x) => { x.defaults.taxRate = Number(e.target.value); return x; })} /></Field>
            <Field label="Standardtitel"><input value={s.defaults.title} onChange={(e) => upd((x) => { x.defaults.title = e.target.value; return x; })} maxLength={80} /></Field>
            <label className="switch"><input type="checkbox" checked={s.defaults.smallBusiness} onChange={(e) => upd((x) => { x.defaults.smallBusiness = e.target.checked; return x; })} /><span>Wir sind Kleinunternehmer (§ 19 UStG)<small>gilt für alle Rechnungen – Rechnungen ohne Umsatzsteuer</small></span></label>
            <label className="field" style={{ gridColumn: '1 / -1' }}><span>Einleitungstext (Vorgabe)</span><textarea rows={3} value={s.defaults.intro} onChange={(e) => upd((x) => { x.defaults.intro = e.target.value; return x; })} /></label>
            <label className="field" style={{ gridColumn: '1 / -1' }}><span>Schlusstext (Vorgabe) – Platzhalter {'{Rechnungsnummer}'}, {'{Fälligkeit}'}, {'{Betrag}'}, {'{Datum}'}, {'{Kunde}'}</span><textarea rows={4} value={s.defaults.outro} onChange={(e) => upd((x) => { x.defaults.outro = e.target.value; return x; })} /></label>
          </div>
        </Card>
        <Card title="Freigabe und Versand">
          <p className="muted small">Wer Rechnungen erstellen, freigeben oder versenden darf, legst du je Person unter <Link to="/einstellungen/rechte" className="link">Einstellungen → Rechte</Link> fest („Rechnungen: erstellen / freigeben / versenden“). Ablauf: Entwurf → zur Freigabe abgeben → freigeben (Rechnungsnummer) oder mit Kommentar zurückgeben → versenden.</p>
          <label className="switch"><input type="checkbox" checked={s.workflow.fourEyes} onChange={(e) => upd((x) => { x.workflow.fourEyes = e.target.checked; return x; })} /><span>Vier-Augen-Prinzip<small>Auch Freigeber können eigene Rechnungen nicht selbst freigeben – eine andere Person muss das tun (mindestens zwei Freigeber nötig)</small></span></label>
          <label className="switch"><input type="checkbox" checked={s.workflow.eInvoice} onChange={(e) => upd((x) => { x.workflow.eInvoice = e.target.checked; return x; })} /><span>E-Rechnung (ZUGFeRD/XRechnung) erzeugen<small>Nur für Kunden mit E-Mail-Adresse. Kunden ohne E-Mail bekommen immer eine Papierrechnung (normales PDF). Aus = nie E-Rechnung.</small></span></label>
          <div className="form">
            <Field label="E-Mail-Adresse zum Ausdrucken (für Kunden ohne E-Mail)"><input type="email" value={s.workflow.printMail} onChange={(e) => upd((x) => { x.workflow.printMail = e.target.value; return x; })} maxLength={320} placeholder="z. B. sekretariat@ihre-kanzlei.de" /></Field>
            <Field label="Blindkopie (BCC) jeder Rechnungs- und Mahn-Mail"><input type="email" value={s.workflow.bccMail} onChange={(e) => upd((x) => { x.workflow.bccMail = e.target.value; return x; })} maxLength={320} placeholder="z. B. rechnungsarchiv@kanzlei.de" /></Field>
            <label className="switch" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={s.workflow.autoPrintMail} onChange={(e) => upd((x) => { x.workflow.autoPrintMail = e.target.checked; return x; })} /><span>Papierrechnungen beim Freigeben automatisch an diese Adresse senden<small>Für Kunden ohne E-Mail: PDF mit „Bitte ausdrucken und verschicken“ und der Anschrift. Aus: manuell über „Senden“.</small></span></label>
            <p className="muted small">Beim Versand einer Rechnung an einen Kunden ohne E-Mail-Adresse geht die Mail mit dem PDF und der Anschrift an diese Adresse – Betreff „Bitte ausdrucken und verschicken: …“.</p>
            <Field label="E-Mail an Kunden: Betreff"><input value={s.workflow.mailSubject} onChange={(e) => upd((x) => { x.workflow.mailSubject = e.target.value; return x; })} maxLength={200} /></Field>
            <Field label="E-Mail an Kunden: Text"><textarea rows={7} value={s.workflow.mailBody} onChange={(e) => upd((x) => { x.workflow.mailBody = e.target.value; return x; })} maxLength={5000} /></Field>
            <p className="muted small">Platzhalter: {'{Rechnungsnummer}'}, {'{Datum}'}, {'{Fälligkeit}'}, {'{Kunde}'}, {'{Betrag}'}, {'{Firma}'}, {'{Ansprechperson}'}. Der Versand läuft über das Office-365-Postfach; die Rechnung (PDF/ZUGFeRD) hängt an.</p>
          </div>
        </Card>
        <Card title="Design-Generator">
          <div className="form two">
            <div className="field" style={{ gridColumn: '1 / -1' }}><span>Akzentfarbe</span>
              <span className="row" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
                {COLORS.map((c) => <button key={c} type="button" className={`color-dot ${D.accent === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Farbe ${c}`} aria-pressed={D.accent === c} onClick={() => ds('accent', c)} />)}
                <input type="color" value={D.accent} onChange={(e) => ds('accent', e.target.value)} aria-label="Eigene Farbe" style={{ width: 44, height: 32, padding: 0 }} />
                <code className="small">{D.accent}</code>
              </span>
            </div>
            <Field label="Schriftart"><select value={D.font} onChange={(e) => ds('font', e.target.value as Design['font'])}><option value="Helvetica">Sans-Serif (Helvetica)</option><option value="Times-Roman">Serife (Times)</option><option value="Courier">Schreibmaschine (Courier)</option></select></Field>
            <Field label={`Schriftgröße: ${D.fontSize} pt`}><input type="range" min={8} max={12} step={0.5} value={D.fontSize} onChange={(e) => ds('fontSize', Number(e.target.value))} /></Field>
            <Field label={`Titelgröße: ${D.titleSize} pt`}><input type="range" min={12} max={28} value={D.titleSize} onChange={(e) => ds('titleSize', Number(e.target.value))} /></Field>
            <Field label="Tabellenstil"><select value={D.tableStyle} onChange={(e) => ds('tableStyle', e.target.value as Design['tableStyle'])}><option value="lines">Linien</option><option value="zebra">Zebra</option><option value="minimal">Schlicht</option></select></Field>
            <div className="field" style={{ gridColumn: '1 / -1' }}><span>Logo (PNG oder JPEG, bis 1 MB)</span>
              <span className="row" style={{ flexWrap: 'wrap' }}>
                <label className="btn"><ImagePlus size={16} /> Logo wählen<input type="file" accept="image/png,image/jpeg" hidden onChange={(e) => onLogo(e.target.files?.[0])} /></label>
                {D.logo && <><img src={D.logo} alt="Logo" style={{ height: 36 }} /><button type="button" className="btn ghost-danger sm" onClick={() => ds('logo', null)}><X size={14} /> Entfernen</button></>}
              </span>
            </div>
            {D.logo && <>
              <Field label="Logo-Position"><select value={D.logoAlign} onChange={(e) => ds('logoAlign', e.target.value as 'left' | 'center' | 'right')}><option value="left">links</option><option value="center">Mitte</option><option value="right">rechts</option></select></Field>
              <Field label={`Logo-Breite: ${D.logoWidthMm} mm`}><input type="range" min={15} max={90} value={D.logoWidthMm} onChange={(e) => ds('logoWidthMm', Number(e.target.value))} /></Field>
            </>}
            <label className="switch"><input type="checkbox" checked={D.showHeaderText} onChange={(e) => ds('showHeaderText', e.target.checked)} /><span>Firmenname und Anschrift im Briefkopf</span></label>
            <label className="switch"><input type="checkbox" checked={D.headerBand} onChange={(e) => ds('headerBand', e.target.checked)} /><span>Farbiger Balken am oberen Rand</span></label>
            <label className="switch"><input type="checkbox" checked={D.showSenderLine} onChange={(e) => ds('showSenderLine', e.target.checked)} /><span>Absenderzeile über der Anschrift</span></label>
            <label className="switch"><input type="checkbox" checked={D.showPageNumbers} onChange={(e) => ds('showPageNumbers', e.target.checked)} /><span>Seitenzahlen</span></label>
            <label className="switch"><input type="checkbox" checked={D.draftWatermark} onChange={(e) => ds('draftWatermark', e.target.checked)} /><span>„ENTWURF“ bei Entwürfen</span></label>
            <div className="field" style={{ gridColumn: '1 / -1' }}><span>Seitenränder (mm)</span>
              <span className="row" style={{ flexWrap: 'wrap' }}>
                {(['top', 'bottom', 'left', 'right'] as const).map((k) => <label key={k} className="row" style={{ gap: '0.3rem' }}>{({ top: 'oben', bottom: 'unten', left: 'links', right: 'rechts' })[k]}<input type="number" style={{ width: '4.5rem' }} min={10} max={40} value={D.marginsMm[k]} onChange={(e) => upd((x) => { x.design.marginsMm[k] = Number(e.target.value); return x; })} /></label>)}
              </span>
            </div>
            <label className="switch" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={D.footerAuto} onChange={(e) => ds('footerAuto', e.target.checked)} /><span>Fußzeile automatisch aus den Firmen- und Bankdaten<small>Aus: eigene Texte (bis zu 4 Spalten). Platzhalter: {'{Firma} {Strasse} {PLZ} {Ort} {IBAN} {BIC} {Bank} {USt-IdNr} {Steuernummer} {Telefon} {E-Mail} {Web}'}</small></span></label>
            {!D.footerAuto && [0, 1, 2, 3].map((i) => <label key={i} className="field"><span>Fußzeile Spalte {i + 1}</span><textarea rows={3} value={D.footerTexts[i] ?? ''} onChange={(e) => upd((x) => { const t = [...x.design.footerTexts]; while (t.length <= i) t.push(''); t[i] = e.target.value; x.design.footerTexts = t.filter((v, j) => v || j < i); return x; })} /></label>)}
          </div>
        </Card>
        <StbvvCard />
        <DocSecurityCard />
        <ErrorMsg error={error} />
        <SaveBar dirty={dirty} pending={saving} error={null} onReset={() => { setS(q.data ?? null); setDirty(false); }} onSave={() => void save()} />
      </div>
      <aside className="inv-settings-preview" aria-label="Vorschau">
        <div className="card">
          <header className="card-head"><h2>Live-Vorschau</h2></header>
          {previewErr && <p className="error">{previewErr}</p>}
          {pdfUrl ? <iframe title="Rechnungsvorschau" src={`${pdfUrl}#toolbar=0&navpanes=0`} /> : <p className="muted">Vorschau wird erstellt …</p>}
          <p className="muted small">Beispielrechnung mit deinen Daten – ändert sich mit jeder Einstellung.</p>
        </div>
      </aside>
    </div>
  );
}

interface TableDiff { table: 'A' | 'B' | 'C'; changed: boolean; rowsChanged: number; rowsAdded: number; rowsRemoved: number; stepsChanged: boolean; examples: { limit: number; old: number | null; new: number | null }[] }
interface CheckResult { fassung: string; changed: boolean; tableDiffs: TableDiff[]; paragraphsChanged: number[]; expect: string }
const eurN = (n: number | null) => (n == null ? '–' : `${n.toLocaleString('de-DE')} €`);

/** Gebührenverordnung (StBVV): auf Änderungen prüfen, Unterschiede ansehen, übernehmen oder auf die eingebaute Fassung zurücksetzen */
function StbvvCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const info = useQuery({ queryKey: ['stbvv-tables'], queryFn: () => api<{ source: { fassung: string; abgerufen: string }; custom: boolean; appliedAt: string | null }>('/invoicing/stbvv/tables') });
  const [res, setRes] = useState<CheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(e); } finally { setBusy(false); } };
  const check = () => run(async () => { try { setRes(await api<CheckResult>('/invoicing/stbvv/check', { method: 'POST', body: {} })); } catch (e) { setRes(null); throw new Error(`Prüfung fehlgeschlagen – es wurde nichts geändert. ${(e as Error).message}`); } });
  const done = async (msg: string) => { setRes(null); await qc.invalidateQueries({ queryKey: ['stbvv-tables'] }); toast(msg); };
  const apply = () => run(async () => { await api('/invoicing/stbvv/apply', { method: 'POST', body: { expect: res!.expect } }); await done('Gebührentabellen aktualisiert.'); });
  const reset = () => run(async () => { await api('/invoicing/stbvv/reset', { method: 'POST', body: {} }); await done('Auf die eingebaute Fassung zurückgesetzt.'); });
  const [confirmReload, setConfirmReload] = useState(false);
  const reload = () => run(async () => { setConfirmReload(false); try { await api('/invoicing/stbvv/reload', { method: 'POST', body: {} }); } catch (e) { throw new Error(`Neu laden fehlgeschlagen – die bisherigen Tabellen bleiben unverändert. ${(e as Error).message}`); } await done('Gebührentabellen neu von gesetze-im-internet.de geladen.'); });
  const src = info.data?.source;
  return (
    <Card title="Gebührenverordnung (StBVV)">
      <p className="muted small">
        Gebührentabellen A, B und C: {src ? <><strong>{src.fassung}</strong>, Stand {src.abgerufen}{info.data?.custom ? ' (aktualisiert)' : ' (eingebaut)'}</> : 'wird geladen …'}.
        Quelle: offizielles XML von gesetze-im-internet.de/stbgebv (wird bei jeder Prüfung neu geladen).
      </p>
      <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
        <button type="button" className="btn" disabled={busy} onClick={() => void check()}>{busy && !res ? 'Prüfe …' : 'Auf Änderungen prüfen'}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setConfirmReload(true)}>Löschen und neu laden</button>
        {info.data?.custom && <button type="button" className="btn ghost-danger" disabled={busy} onClick={() => void reset()}>Auf eingebaute Fassung zurücksetzen</button>}
      </div>
      <ErrorMsg error={error} />
      {confirmReload && <ConfirmDialog title="Gebührentabellen neu laden?" confirmLabel="Löschen und neu laden" onCancel={() => setConfirmReload(false)} onConfirm={() => void reload()}><p>Die gespeicherten Gebührentabellen werden verworfen und frisch von gesetze-im-internet.de geladen. Ist die Seite nicht erreichbar, bleibt alles unverändert. Abgeschlossene Rechnungen bleiben unverändert, neue Rechnungen rechnen mit den neu geladenen Tabellen.</p></ConfirmDialog>}
      {res && (
        <div className="stbvv-result" role="status">
          {!res.changed && <p><strong>Keine Änderungen.</strong> Die Tabellen und Gebührenparagrafen entsprechen der Fassung auf gesetze-im-internet.de ({res.fassung}).</p>}
          {res.changed && <>
            <p><strong>Änderungen gefunden</strong> (Fassung laut Gesetz: {res.fassung}).</p>
            <ul className="small">
              {res.tableDiffs.filter((d) => d.changed).map((d) => (
                <li key={d.table}>Tabelle {d.table}: {d.rowsChanged} Werte geändert, {d.rowsAdded} neu, {d.rowsRemoved} entfallen{d.stepsChanged ? ', Zuschläge oberhalb der Tabelle geändert' : ''}
                  {d.examples.length > 0 && <> – z. B. {d.examples.slice(0, 3).map((x) => `bis ${x.limit.toLocaleString('de-DE')} €: ${eurN(x.old)} → ${eurN(x.new)}`).join('; ')}</>}
                </li>
              ))}
              {res.paragraphsChanged.length > 0 && <li>Wortlaut geändert in: {res.paragraphsChanged.map((p) => `§ ${p}`).join(', ')}. <em>Bitte die Standard-Leistungen mit der Verordnung abgleichen – sie werden nicht automatisch verändert.</em></li>}
            </ul>
            <p className="muted small">Neue Rechnungen rechnen danach mit den neuen Tabellen. Abgeschlossene Rechnungen bleiben unverändert.</p>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void apply()}>Übernehmen</button>
          </>}
        </div>
      )}
    </Card>
  );
}

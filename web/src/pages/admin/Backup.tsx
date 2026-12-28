import { Download, Upload } from 'lucide-react';
import { useState } from 'react';
import { api, dateTimeDE } from '../../api';
import { Card, ErrorMsg, useToast } from '../../ui';

type Section = 'persons' | 'credentials' | 'masterdata' | 'm365';
const SECTIONS: { id: Section; label: string; hint: string; secret?: boolean }[] = [
  { id: 'persons', label: 'Personen', hint: 'Benutzer mit Rolle, Rechten, Arbeitszeitmodellen und Urlaubsansprüchen' },
  { id: 'credentials', label: 'Zugänge', hint: 'Passwörter (als Prüfsumme) und API-Schlüssel – gleiche Anmeldung wie bisher', secret: true },
  { id: 'masterdata', label: 'Stammdaten', hint: 'Firma, Feiertage, Mandanten und Leistungen, Rechnungs-Einstellungen, -Kunden, -Leistungen und -Vorlagen' },
  { id: 'm365', label: 'Office 365 (API)', hint: 'Tenant, Client-ID, Client-Secret und Postfach', secret: true },
];
interface Inspect { createdAt: string; source: string | null; sections: Section[]; sensitive: boolean; counts: Record<Section, number | null> }
interface Result { dryRun: boolean; sections: Record<string, { created: number; updated: number; skipped: number }>; notes: string[] }
const NAMES: Record<string, string> = {
  persons: 'Personen', credentials: 'Zugänge (Passwörter)', apiKeys: 'API-Schlüssel', settings: 'Firmeneinstellungen', holidays: 'Betriebliche freie Tage', clients: 'Mandanten',
  clientServices: 'Mandanten-Leistungen', invoiceSettings: 'Rechnungs-Einstellungen', invoiceServices: 'Rechnungs-Leistungen', invoiceCustomers: 'Rechnungskunden',
  invoiceTemplates: 'Rechnungsvorlagen', m365: 'Office 365',
};

function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}

/** Umzug zwischen Installationen: Export in eine Datei, Import mit Auswahl der Bereiche */
export function BackupTab() {
  const toast = useToast();
  // Export
  const [exp, setExp] = useState<Set<Section>>(new Set(['persons', 'credentials', 'masterdata', 'm365']));
  const [expPw, setExpPw] = useState('');
  const [expBusy, setExpBusy] = useState(false);
  const [expErr, setExpErr] = useState<unknown>(null);
  const needPw = SECTIONS.some((s) => s.secret && exp.has(s.id));
  const doExport = async () => {
    setExpBusy(true); setExpErr(null);
    try {
      const data = await api('/backup/export', { body: { sections: [...exp], passphrase: needPw ? expPw : undefined } });
      download(`steuerpause-export-${new Date().toISOString().slice(0, 10)}.json`, data);
      toast('Export gespeichert.');
    } catch (e) { setExpErr(e); } finally { setExpBusy(false); }
  };

  // Import
  const [file, setFile] = useState<unknown>(null);
  const [fileName, setFileName] = useState('');
  const [pw, setPw] = useState('');
  const [info, setInfo] = useState<Inspect | null>(null);
  const [imp, setImp] = useState<Set<Section>>(new Set());
  const [mode, setMode] = useState<'merge' | 'overwrite'>('merge');
  const [preview, setPreview] = useState<Result | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const reset = () => { setInfo(null); setPreview(null); setDone(null); setErr(null); };

  const pick = async (f: File | undefined) => {
    reset(); setFile(null); setFileName(f?.name ?? ''); if (!f) return;
    try { const j = JSON.parse(await f.text()); setFile(j); await inspect(j, pw); } catch (e) { setErr(e instanceof SyntaxError ? new Error('Das ist keine gültige Exportdatei (kein JSON).') : e); }
  };
  const inspect = async (f: unknown, passphrase: string) => {
    setBusy(true); setErr(null); setPreview(null); setDone(null);
    try {
      const r = await api<Inspect>('/backup/inspect', { body: { file: f, passphrase: passphrase || undefined } });
      setInfo(r); setImp(new Set(r.sections));
    } catch (e) { setInfo(null); setErr(e); } finally { setBusy(false); }
  };
  const run = async (dryRun: boolean) => {
    setBusy(true); setErr(null);
    try {
      const r = await api<Result>('/backup/import', { body: { file, passphrase: pw || undefined, sections: [...imp], mode, dryRun } });
      if (dryRun) setPreview(r); else { setDone(r); setPreview(null); toast('Import abgeschlossen.'); }
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const tog = (set: Set<Section>, id: Section, fn: (s: Set<Section>) => void) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); fn(n); setPreview(null); };
  const table = (r: Result) => (
    <div className="table-wrap"><table>
      <thead><tr><th>Bereich</th><th className="num">Neu</th><th className="num">Überschrieben</th><th className="num">Übersprungen</th></tr></thead>
      <tbody>{Object.entries(r.sections).map(([k, v]) => <tr key={k}><td>{NAMES[k] ?? k}</td><td className="num">{v.created}</td><td className="num">{v.updated}</td><td className="num">{v.skipped}</td></tr>)}</tbody>
    </table></div>
  );

  return (
    <>
      <Card title="Exportieren">
        <p className="muted">Speichert die gewählten Bereiche in eine Datei – zum Beispiel, um sie auf einer anderen Installation einzuspielen. Zeiteinträge, Abwesenheiten und Rechnungen sind nicht enthalten.</p>
        <fieldset className="plain" style={{ border: 0, padding: 0, margin: 0 }}>
          {SECTIONS.map((s) => (
            <label key={s.id} className="check" style={{ display: 'flex', gap: '.5rem', alignItems: 'flex-start', margin: '.4rem 0' }}>
              <input type="checkbox" checked={exp.has(s.id)} onChange={() => tog(exp, s.id, setExp)} />
              <span><strong>{s.label}</strong>{s.secret && <span className="badge" style={{ marginLeft: '.4rem' }}>verschlüsselt</span>}<br /><span className="muted small">{s.hint}</span></span>
            </label>
          ))}
        </fieldset>
        {needPw && (
          <label className="field" style={{ maxWidth: '24rem' }}>Passwort für die Datei (mind. 10 Zeichen)
            <input type="password" autoComplete="new-password" value={expPw} onChange={(e) => setExpPw(e.target.value)} />
            <span className="muted small">Zugänge und Office 365 enthalten Geheimnisse – die Datei wird mit diesem Passwort verschlüsselt. Ohne das Passwort lässt sie sich nicht mehr öffnen; es wird nicht gespeichert.</span>
          </label>
        )}
        <ErrorMsg error={expErr} />
        <div><button className="btn primary" disabled={expBusy || !exp.size || (needPw && expPw.length < 10)} onClick={() => void doExport()}><Download size={16} /> Export herunterladen</button></div>
      </Card>

      <Card title="Importieren">
        <label className="field" style={{ maxWidth: '30rem' }}>Exportdatei
          <input type="file" accept=".json,application/json" onChange={(e) => void pick(e.target.files?.[0])} />
        </label>
        {!!fileName && !!file && (!info || info.sensitive) && (
          <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); void inspect(file, pw); }}>
            <label className="field grow" style={{ maxWidth: '24rem' }}>Passwort der Datei
              <input type="password" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} />
            </label>
            <button className="btn" disabled={busy || !pw}>Datei öffnen</button>
          </form>
        )}
        <ErrorMsg error={err} />
        {info && (
          <>
            <p className="muted small">Export vom {dateTimeDE(info.createdAt)}{info.source ? ` (${info.source})` : ''}. Was soll eingespielt werden?</p>
            {SECTIONS.filter((s) => info.sections.includes(s.id)).map((s) => (
              <label key={s.id} className="check" style={{ display: 'flex', gap: '.5rem', alignItems: 'flex-start', margin: '.4rem 0' }}>
                <input type="checkbox" checked={imp.has(s.id)} onChange={() => tog(imp, s.id, setImp)} />
                <span><strong>{s.label}</strong> <span className="muted small">({info.counts[s.id] ?? 0} {info.counts[s.id] === 1 ? "Eintrag" : "Einträge"})</span><br /><span className="muted small">{s.hint}</span></span>
              </label>
            ))}
            <div className="field">
              <span>Wenn es einen Eintrag schon gibt (gleiche E-Mail, Mandantennummer, …)</span>
              <label className="check" style={{ display: 'flex', gap: '.5rem' }}><input type="radio" name="mode" checked={mode === 'merge'} onChange={() => { setMode('merge'); setPreview(null); }} /> Vorhandenes behalten, nur Fehlendes ergänzen (empfohlen)</label>
              <label className="check" style={{ display: 'flex', gap: '.5rem' }}><input type="radio" name="mode" checked={mode === 'overwrite'} onChange={() => { setMode('overwrite'); setPreview(null); }} /> Vorhandenes durch die Datei ersetzen</label>
            </div>
            <p className="muted small" style={{ margin: 0 }}>Zugänge brauchen die dazugehörigen Personen (hier oder schon vorhanden). Ihr eigener Zugang bleibt beim Überschreiben immer Teamleitung und aktiv.</p>
            <div className="row">
              <button className="btn" disabled={busy || !imp.size} onClick={() => void run(true)}>Vorschau (ändert nichts)</button>
              <button className="btn primary" disabled={busy || !imp.size || !preview} onClick={() => void run(false)}><Upload size={16} /> Jetzt importieren</button>
            </div>
          </>
        )}
        {preview && <><strong>Vorschau – so würde es aussehen:</strong>{table(preview)}{preview.notes.map((n) => <p key={n} className="muted small">{n}</p>)}</>}
        {done && <div role="status"><strong>Fertig:</strong>{table(done)}{done.notes.map((n) => <p key={n} className="muted small">{n}</p>)}</div>}
      </Card>
    </>
  );
}

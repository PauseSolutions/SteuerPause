import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { Card, ErrorMsg, Field, useToast } from '../../ui';

type Scope = 'time' | 'absences' | 'invoices' | 'invoiceCustomers' | 'clients' | 'boards';
const ITEMS: { id: Scope; label: string; hint: string }[] = [
  { id: 'time', label: 'Zeiten aller Mitarbeiter', hint: 'Alle erfassten Arbeitszeiten (Zeiterfassung). Überstundenkonten beginnen wieder bei null.' },
  { id: 'absences', label: 'Abwesenheiten', hint: 'Urlaub, Krankheit und alle Anträge. Urlaubsansprüche (Stammdaten) bleiben. Einträge im Office-365-Kalender werden nicht mitgelöscht.' },
  { id: 'invoices', label: 'Rechnungen', hint: 'Alle Rechnungen, Stornos und Mahnungen samt PDF-Archiv und Verlauf. Die Rechnungsnummern beginnen wieder bei 1. Kunden, Leistungen und Vorlagen bleiben.' },
  { id: 'invoiceCustomers', label: 'Rechnungs-Kunden', hint: 'Die Kundenliste der Rechnungen. Bereits erstellte Rechnungen behalten ihre Kundendaten.' },
  { id: 'clients', label: 'Mandanten', hint: 'Alle Mandanten samt Leistungen – und damit auch alle gebuchten Zeiten darauf. „Intern“ bleibt. Mit DATEV kommen sie beim nächsten Abgleich zurück.' },
  { id: 'boards', label: 'Aufgaben-Boards', hint: 'Alle Boards mit Spalten, Karten und Mitgliedern.' },
];
const ALL = ITEMS.map((i) => i.id);

function ResetDialog({ scopes, title, onClose, onDone }: { scopes: Scope[]; title: string; onClose: () => void; onDone: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api<{ deleted: Record<string, number> }>('/admin/reset', { method: 'POST', body: { scopes, password, confirm } });
      const sum = Object.values(r.deleted).reduce((a, b) => a + b, 0);
      toast(`Zurückgesetzt: ${sum} Datensätze gelöscht.`); onDone(); ref.current?.close();
    } catch (er) { setError(er); } finally { setBusy(false); }
  };
  return (
    <dialog ref={ref} className="modal card-modal" aria-label={title} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <h2>{title}</h2>
      <form className="form" onSubmit={run}>
        <p className="notice" role="alert"><TriangleAlert size={16} aria-hidden /> Das lässt sich nicht rückgängig machen. Benutzer, Stammdaten, Rechte und Einstellungen bleiben erhalten. Lade vorher bei Bedarf unter „Export / Import“ eine Sicherung herunter.</p>
        <ul className="muted small">{ITEMS.filter((i) => scopes.includes(i.id)).map((i) => <li key={i.id}>{i.label}</li>)}</ul>
        <Field label="Dein Passwort"><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required autoFocus /></Field>
        <Field label="Zur Bestätigung „ZURÜCKSETZEN“ eintippen"><input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" required /></Field>
        <ErrorMsg error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button>
          <button className="btn danger" disabled={busy || confirm.trim() !== 'ZURÜCKSETZEN' || !password}>Endgültig zurücksetzen</button>
        </div>
      </form>
    </dialog>
  );
}

/** Bereiche einzeln oder gemeinsam zurücksetzen (nur Teamleitung) – Benutzer und Stammdaten bleiben immer */
export function DangerZoneTab() {
  const qc = useQueryClient();
  const counts = useQuery({ queryKey: ['reset-counts'], queryFn: () => api<Record<Scope, number>>('/admin/reset/counts') });
  const [dlg, setDlg] = useState<{ scopes: Scope[]; title: string } | null>(null);
  const done = () => { void qc.invalidateQueries(); };
  return (
    <>
      <Card title="Danger Zone – Daten zurücksetzen">
        <p className="muted">Hier lassen sich einzelne Bereiche komplett leeren, z. B. nach dem Ausprobieren. <strong>Team und Stammdaten</strong> (Benutzer, Sollzeiten, Urlaubsansprüche, Rechte, Einstellungen, Leistungskatalog, Vorlagen, Zugänge) bleiben immer erhalten. Jede Aktion verlangt dein Passwort.</p>
        <div className="danger-list">
          {ITEMS.map((i) => (
            <div key={i.id} className="danger-row">
              <div style={{ flex: 1 }}><strong>{i.label}</strong> <span className="badge">{counts.data ? counts.data[i.id] : '…'}</span><div className="muted small">{i.hint}</div></div>
              <button type="button" className="btn danger" onClick={() => setDlg({ scopes: [i.id], title: `${i.label} zurücksetzen` })}>Zurücksetzen …</button>
            </div>
          ))}
        </div>
      </Card>
      <Card title="Alles auf einmal">
        <p className="muted">Setzt alle sechs Bereiche oben zurück – es bleiben nur Team und Stammdaten.</p>
        <button type="button" className="btn danger" onClick={() => setDlg({ scopes: ALL, title: 'Alles außer Team und Stammdaten zurücksetzen' })}>Alles außer Team &amp; Stammdaten zurücksetzen …</button>
      </Card>
      {dlg && <ResetDialog scopes={dlg.scopes} title={dlg.title} onClose={() => setDlg(null)} onDone={done} />}
    </>
  );
}

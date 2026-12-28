import { useQuery } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ConfirmDialog, ErrorMsg } from '../../ui';
import type { InvoiceEvent } from './shared';

const KIND: Record<string, string> = {
  created: 'Entwurf angelegt', submitted: 'Zur Freigabe abgegeben', withdrawn: 'Zurückgezogen', returned: 'Zurückgegeben', approved: 'Freigegeben', sent: 'Per E-Mail versendet',
  marked_sent: 'Als versendet markiert', paid: 'Als bezahlt gebucht', reopened: 'Wieder auf offen gesetzt', cancelled: 'Storniert', reminder: 'Mahnung erstellt', reminder_sent: 'Mahnung versendet', comment: 'Kommentar',
};
const when = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Verlauf und Kommentare einer Rechnung */
export function EventsPanel({ id, events, onChanged }: { id: string; events: InvoiceEvent[]; onChanged: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const add = async () => {
    if (!text.trim()) return;
    setBusy(true); setError(null);
    try { await api(`/invoicing/invoices/${id}/comments`, { method: 'POST', body: { text } }); setText(''); onChanged(); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <section className="card inv-events" aria-label="Verlauf und Kommentare">
      <header className="card-head"><h2>Verlauf und Kommentare</h2></header>
      <ol className="ev-list">
        {events.map((e) => (
          <li key={e.id} className={`ev ev-${e.kind}`}>
            <div className="ev-head"><strong>{e.userName || 'System'}</strong> <span className="ev-kind">{KIND[e.kind] ?? e.kind}</span><time className="muted small">{when(e.createdAt)}</time></div>
            {e.note && <p className={`ev-note ${e.kind === 'returned' ? 'ev-return' : ''}`}>{e.note}</p>}
          </li>
        ))}
      </ol>
      <div className="ev-add">
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Kommentar schreiben …" aria-label="Kommentar" maxLength={3000} />
        <button type="button" className="btn" disabled={busy || !text.trim()} onClick={() => void add()}><Send size={15} /> Senden</button>
      </div>
      <ErrorMsg error={error} />
    </section>
  );
}

/** Dialog mit einem Textfeld (Kommentar zur Abgabe, Begründung der Rückgabe) */
export function NoteDialog({ title, label, required, confirmLabel, hint, onConfirm, onCancel, error, pending }: {
  title: string; label: string; required?: boolean; confirmLabel: string; hint?: string; onConfirm: (text: string) => void; onCancel: () => void; error?: unknown; pending?: boolean;
}) {
  const [text, setText] = useState('');
  return (
    <ConfirmDialog title={title} confirmLabel={confirmLabel} pending={pending} error={error} onCancel={onCancel} onConfirm={() => { if (!required || text.trim()) onConfirm(text.trim()); }}>
      {hint && <p className="muted">{hint}</p>}
      <label className="field"><span>{label}{required ? ' (Pflicht)' : ' (optional)'}</span><textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} maxLength={3000} autoFocus aria-label={label} /></label>
      {required && !text.trim() && <p className="muted small">Bitte kurz beschreiben, was zu ändern ist.</p>}
    </ConfirmDialog>
  );
}

interface MailDraft { delivery?: 'email' | 'print'; printMailMissing?: boolean; to: string; subject: string; body: string; hasXrechnung: boolean; attachXmlDefault: boolean; mailReady: boolean; sentAt: string | null; sentTo: string }

/** E-Mail an den Kunden: Vorlage aus den Einstellungen, PDF (ZUGFeRD) hängt an, XRechnung optional */
export function SendDialog({ id, onSent, onCancel }: { id: string; onSent: () => void; onCancel: () => void }) {
  const draft = useQuery({ queryKey: ['inv-mail', id], queryFn: () => api<MailDraft>(`/invoicing/invoices/${id}/mail-draft`), staleTime: 0, gcTime: 0 });
  const [to, setTo] = useState<string | null>(null), [cc, setCc] = useState(''), [subject, setSubject] = useState<string | null>(null), [body, setBody] = useState<string | null>(null), [xml, setXml] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const d = draft.data;
  const send = async () => {
    if (!d) return;
    setBusy(true); setError(null);
    try {
      await api(`/invoicing/invoices/${id}/send`, { method: 'POST', body: { to: (to ?? d.to).trim(), cc: cc.split(/[,;\s]+/).filter(Boolean), subject: subject ?? d.subject, body: body ?? d.body, attachXml: xml ?? d.attachXmlDefault } });
      onSent();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  if (!d) return <ConfirmDialog title="Rechnung per E-Mail senden" confirmLabel="Senden" onCancel={onCancel} onConfirm={() => undefined}><p className="muted">Lädt …</p>{draft.isError && <ErrorMsg error={draft.error} />}</ConfirmDialog>;
  const print = d.delivery === 'print';
  return (
    <ConfirmDialog title={print ? 'Zum Ausdrucken senden' : 'Rechnung per E-Mail senden'} confirmLabel={d.sentAt ? 'Erneut senden' : 'Senden'} pending={busy} error={error} onCancel={onCancel} onConfirm={() => { if (d.mailReady && !(print && d.printMailMissing)) void send(); }}>
      {print && <p className="notice" role="status">Dieser Kunde hat keine E-Mail-Adresse. Die Rechnung geht als Papierrechnung (ohne E-Rechnung) an die Druck-Adresse mit dem Hinweis „Bitte ausdrucken und verschicken“.</p>}
      {print && d.printMailMissing && <p className="notice" role="alert">Es ist noch keine Adresse zum Ausdrucken eingetragen. Bitte unter Einstellungen → Rechnungen „E-Mail-Adresse zum Ausdrucken“ ergänzen.</p>}
      {!d.mailReady && <p className="notice" role="alert">Der E-Mail-Versand ist nicht eingerichtet (Office 365 in den Einstellungen). Lade die Rechnung als PDF und markiere sie danach als versendet.</p>}
      {d.sentAt && <p className="notice">Diese Rechnung wurde schon versendet{d.sentTo ? ` an ${d.sentTo}` : ''} ({new Date(d.sentAt).toLocaleDateString('de-DE')}).</p>}
      <div className="form">
        <label className="field"><span>{print ? 'An (Druck-Adresse aus den Einstellungen)' : 'An'}</span><input type="email" value={to ?? d.to} readOnly={print} onChange={(e) => setTo(e.target.value)} aria-label="Empfänger" /></label>
        {!print && <label className="field"><span>Kopie (optional, mehrere mit Komma)</span><input value={cc} onChange={(e) => setCc(e.target.value)} aria-label="Kopie" /></label>}
        <label className="field"><span>Betreff</span><input value={subject ?? d.subject} onChange={(e) => setSubject(e.target.value)} aria-label="Betreff" maxLength={200} /></label>
        <label className="field"><span>Text</span><textarea rows={8} value={body ?? d.body} onChange={(e) => setBody(e.target.value)} aria-label="Nachricht" maxLength={5000} /></label>
        <p className="muted small">{print ? 'Anhang: Rechnung als PDF (normale Papierrechnung).' : 'Anhang: Rechnung als PDF (ZUGFeRD, enthält die E-Rechnung).'}</p>
        {d.hasXrechnung && <label className="switch"><input type="checkbox" checked={xml ?? d.attachXmlDefault} onChange={(e) => setXml(e.target.checked)} /><span>Zusätzlich XRechnung (XML) anhängen<small>für Behörden und Auftraggeber, die eine reine XML-Datei verlangen</small></span></label>}
      </div>
    </ConfirmDialog>
  );
}

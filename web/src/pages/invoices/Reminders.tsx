import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileDown, Mail, MailWarning } from 'lucide-react';
import { useState } from 'react';
import { api, dateDE } from '../../api';
import { ErrorMsg, useToast } from '../../ui';
import { centsFromInput, eur } from './shared';

interface Reminder { id: string; level: number; issueDate: string; dueDate: string; feeCents: number; interestCents: number; note: string; createdByName: string; sentAt: string | null; sentTo: string }
interface ReminderInfo { reminders: Reminder[]; overdueDays: number; next: { level: number; name: string; issueDate: string; dueDate: string; grossCents: number } | null }

/** Mahnwesen: 1. und 2. Mahnung zu einer offenen Rechnung erstellen, als PDF laden oder per E-Mail senden */
export function ReminderCard({ id, canRemind, customerEmail, onChanged }: { id: string; canRemind: boolean; customerEmail?: string; onChanged: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['reminders', id], queryFn: () => api<ReminderInfo>(`/invoicing/invoices/${id}/reminders`) });
  const [dlg, setDlg] = useState(false);
  const [f, setF] = useState({ issueDate: '', dueDate: '', fee: '', interest: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const reload = () => { void qc.invalidateQueries({ queryKey: ['reminders', id] }); onChanged(); };
  const data = info.data;
  if (!data || (!data.reminders.length && !data.next)) return null;
  const next = data.next;
  const open = () => { if (!next) return; setError(null); setF({ issueDate: next.issueDate, dueDate: next.dueDate, fee: '', interest: '', note: '' }); setDlg(true); };
  const create = async () => {
    setBusy(true); setError(null);
    try {
      await api(`/invoicing/invoices/${id}/reminders`, { method: 'POST', body: { issueDate: f.issueDate, dueDate: f.dueDate, feeCents: f.fee.trim() ? centsFromInput(f.fee) : 0, interestCents: f.interest.trim() ? centsFromInput(f.interest) : 0, note: f.note } });
      setDlg(false); toast(`${next?.name} erstellt.`); reload();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const send = async (r: Reminder) => {
    try { await api(`/invoicing/invoices/${id}/reminders/${r.level}/send`, { method: 'POST', body: {} }); toast(`${r.level}. Mahnung versendet.`); reload(); } catch (e) { toast((e as Error).message, 'error'); }
  };
  return (
    <section className="card inv-pay-card" aria-label="Mahnungen" style={{ flexWrap: 'wrap' }}>
      <div>
        <strong>Mahnungen</strong>
        <div className="muted small">{data.overdueDays > 0 ? `Die Rechnung ist seit ${data.overdueDays} Tag${data.overdueDays === 1 ? '' : 'en'} überfällig.` : 'Die Rechnung ist noch nicht überfällig.'}{!data.reminders.length && ' Noch keine Mahnung erstellt.'}</div>
        {data.reminders.map((r) => (
          <div key={r.id} className="row small" style={{ gap: '0.6rem', flexWrap: 'wrap', marginTop: '0.35rem' }}>
            <span><strong>{r.level}. Mahnung</strong> vom {dateDE(r.issueDate)} · neue Frist {dateDE(r.dueDate)}{r.feeCents + r.interestCents > 0 ? ` · Gebühren ${eur(r.feeCents + r.interestCents)}` : ''}{r.sentAt ? ` · versendet an ${r.sentTo}` : ''}</span>
            <a className="btn small" href={`/api/invoicing/invoices/${id}/reminders/${r.level}/pdf`} target="_blank" rel="noreferrer"><FileDown size={14} /> PDF</a>
            {canRemind && <button type="button" className="btn small" onClick={() => void send(r)}><Mail size={14} /> {r.sentAt ? 'Erneut senden' : 'Per E-Mail senden'}</button>}
          </div>
        ))}
      </div>
      {canRemind && next && <div className="row"><button type="button" className="btn primary" onClick={open}><MailWarning size={16} /> {next.name} erstellen</button></div>}
      {dlg && next && (
        <dialog ref={(el) => { if (el && !el.open) el.showModal(); }} className="modal" aria-label={next.name} onClose={() => setDlg(false)}>
          <h2>{next.name} erstellen</h2>
          <p className="muted small">Offener Rechnungsbetrag {eur(next.grossCents)}{customerEmail ? ` · Kunde: ${customerEmail}` : ''}. Das PDF kannst du danach laden oder per E-Mail senden.</p>
          <div className="form two">
            <label className="field"><span>Datum der Mahnung</span><input type="date" value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} /></label>
            <label className="field"><span>Zahlbar bis</span><input type="date" value={f.dueDate} min={f.issueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></label>
            <label className="field"><span>Mahngebühr (€)</span><input inputMode="decimal" placeholder="0,00" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} /></label>
            <label className="field"><span>Verzugszinsen (€)</span><input inputMode="decimal" placeholder="0,00" value={f.interest} onChange={(e) => setF({ ...f, interest: e.target.value })} /></label>
          </div>
          <label className="field"><span>Zusätzlicher Text (optional)</span><textarea rows={3} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          <ErrorMsg error={error} />
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}>
            <button type="button" className="btn" onClick={() => setDlg(false)}>Abbrechen</button>
            <button type="button" className="btn primary" disabled={busy || !f.issueDate || !f.dueDate} onClick={() => void create()}>{next.name} erstellen</button>
          </div>
        </dialog>
      )}
    </section>
  );
}

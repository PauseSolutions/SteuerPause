import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Clock, Link2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, dateDE } from '../../api';
import { ErrorMsg } from '../../ui';
import { ClientPicker, type PickedClient } from '../time/ClientPicker';
import type { Customer } from './shared';

interface Times {
  linked: boolean; client: { id: string; name: string; number: string | null } | null; totalMinutes: number; count: number;
  byService: { serviceName: string; minutes: number; count: number }[];
  byUser: { userName: string; minutes: number; count: number }[];
  entries: TimeRow[]; extraEntries?: TimeRow[]; extraMinutes?: number;
}
interface TimeRow { id: string; startedAt: string; endedAt: string; userName: string; serviceName: string | null; extra?: boolean | null; description: string; minutes: number }
const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
const dec = (m: number) => (m / 60).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Dialog: Mandant aus der Zeiterfassung als Kunden übernehmen (legt ihn an oder liefert den schon verknüpften) */
export function FromClientDialog({ onClose, onPicked }: { onClose: () => void; onPicked: (c: Customer) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (c: PickedClient) => {
    setBusy(true); setErr(null);
    try { onPicked(await api<Customer>('/invoicing/customers/from-client', { method: 'POST', body: { clientId: c.id } })); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <dialog ref={ref} className="modal card-modal" aria-label="Mandant als Kunden übernehmen" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <h2>Mandant als Kunden übernehmen</h2>
      <p className="muted">Mandanten und Kunden sind dieselben Firmen: Nummer und Name kommen vom Mandanten, die Anschrift ergänzt du danach. Ist der Mandant schon Kunde, wird er einfach ausgewählt.</p>
      <ClientPicker value={null} autoFocus label="Mandant" onChange={(c) => { if (c.kind !== 'internal') void pick(c); }} />
      {busy && <p className="muted small">Übernehme …</p>}
      <ErrorMsg error={err} />
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}><button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button></div>
    </dialog>
  );
}

/** Rechnungseditor: Was wurde bisher auf diesen Kunden (= Mandanten) gebucht? Mit Zeitraum-Auswahl und Summen je Leistung. */
export function CustomerTimes({ customer, serviceFrom, serviceTo }: { customer: Customer; serviceFrom?: string; serviceTo?: string }) {
  const qc = useQueryClient();
  const hasPeriod = !!serviceFrom && !!serviceTo;
  const [range, setRange] = useState<'period' | '12m' | 'all'>(hasPeriod ? 'period' : '12m');
  const [open, setOpen] = useState(true);
  const [linkErr, setLinkErr] = useState<unknown>(null);
  const eff = range === 'period' && !hasPeriod ? '12m' : range;
  const params = eff === 'period' ? `?from=${serviceFrom}&to=${serviceTo}` : eff === '12m' ? `?from=${iso(new Date(Date.now() - 365 * 86_400_000))}` : '';
  const q = useQuery({ queryKey: ['customer-times', customer.id, customer.clientId ?? null, params], queryFn: () => api<Times>(`/invoicing/customers/${customer.id}/times${params}`) });
  const link = async (c: PickedClient) => {
    setLinkErr(null);
    try { await api(`/invoicing/customers/${customer.id}`, { method: 'PATCH', body: { clientId: c.id } }); void qc.invalidateQueries({ queryKey: ['customers'] }); } catch (e) { setLinkErr(e); }
  };

  if (q.data && !q.data.linked) {
    return (
      <section className="ctimes" aria-label="Gebuchte Zeiten">
        <div className="ctimes-head"><Clock size={16} /> <strong>Gebuchte Zeiten</strong></div>
        <p className="muted small" style={{ margin: '0.3rem 0 0.6rem' }}>„{customer.name}“ ist noch keinem Mandanten der Zeiterfassung zugeordnet – dann sähest du hier, was bisher auf ihn gebucht wurde.</p>
        <div style={{ maxWidth: 420 }}><ClientPicker value={null} label="Mandant zuordnen" onChange={(c) => { if (c.kind !== 'internal') void link(c); }} /></div>
        <ErrorMsg error={linkErr} />
      </section>
    );
  }
  const d = q.data;
  return (
    <section className="ctimes" aria-label="Gebuchte Zeiten">
      <button type="button" className="ctimes-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />} <Clock size={16} /> <strong>Gebuchte Zeiten</strong>
        {d && <span className="muted small">{d.client ? <><Link2 size={12} /> {d.client.number ? `${d.client.number} · ` : ''}{d.client.name} · </> : null}{d.count} {d.count === 1 ? 'Eintrag' : 'Einträge'} · <strong>{hm(d.totalMinutes)} Std.</strong> ({dec(d.totalMinutes)} h)</span>}
      </button>
      {open && (
        <div>
          <div className="chips" role="group" aria-label="Zeitraum" style={{ margin: '0.5rem 0' }}>
            {hasPeriod && <button type="button" className={`chip ${eff === 'period' ? 'on' : ''}`} onClick={() => setRange('period')}>Leistungszeitraum ({dateDE(serviceFrom!)}–{dateDE(serviceTo!)})</button>}
            <button type="button" className={`chip ${eff === '12m' ? 'on' : ''}`} onClick={() => setRange('12m')}>Letzte 12 Monate</button>
            <button type="button" className={`chip ${eff === 'all' ? 'on' : ''}`} onClick={() => setRange('all')}>Alle</button>
          </div>
          {q.isLoading && <p className="muted small">Lädt …</p>}
          {d && d.count === 0 && <p className="muted small">In diesem Zeitraum wurde nichts auf diesen Mandanten gebucht.</p>}
          {d && d.count > 0 && (
            <>
              <div className="ctimes-sum" aria-label="Wer hat wie viel gearbeitet">
                <span className="muted small" style={{ alignSelf: 'center' }}>Gearbeitet haben:</span>
                {d.byUser.map((u) => <span key={u.userName} className="ctimes-chip"><b>{u.userName}</b> {hm(u.minutes)} Std. ({dec(u.minutes)} h)</span>)}
              </div>
              {!!d.extraEntries?.length && (
                <div className="ctimes-extra" role="region" aria-label="Extra Arbeit">
                  <div className="ctimes-extra-head"><strong>Extra Arbeit – gesondert abzurechnen</strong><span>{d.extraEntries.length} {d.extraEntries.length === 1 ? 'Eintrag' : 'Einträge'} · <b>{hm(d.extraMinutes ?? 0)} Std.</b> ({dec(d.extraMinutes ?? 0)} h)</span></div>
                  <table className="abs-table">
                    <thead><tr><th>Datum</th><th>Mitarbeiter</th><th>Beschreibung</th><th className="num">Dauer</th></tr></thead>
                    <tbody>{d.extraEntries.map((e) => <tr key={e.id}><td className="nowrap">{dateDE(e.startedAt.slice(0, 10))}</td><td>{e.userName}</td><td className="muted">{e.description || '–'}</td><td className="num nowrap">{hm(e.minutes)}</td></tr>)}</tbody>
                  </table>
                </div>
              )}
              <div className="ctimes-sum">{d.byService.map((s) => <span key={s.serviceName} className="ctimes-chip"><b>{s.serviceName}</b> {hm(s.minutes)} Std.</span>)}</div>
              <div className="table-wrap" style={{ maxHeight: 280, overflow: 'auto' }}>
                <table className="abs-table">
                  <thead><tr><th>Datum</th><th>Mitarbeiter</th><th>Leistung</th><th>Beschreibung</th><th className="num">Dauer</th></tr></thead>
                  <tbody>
                    {d.entries.map((e) => (
                      <tr key={e.id} className={e.extra ? 'extra-row' : ''}><td className="nowrap">{dateDE(e.startedAt.slice(0, 10))}</td><td>{e.userName}</td><td>{e.serviceName ?? '–'}{e.extra && <span className="extra-tag">Extra</span>}</td><td className="muted">{e.description || '–'}</td><td className="num nowrap">{hm(e.minutes)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {d.count > d.entries.length && <p className="muted small">Es werden die neuesten {d.entries.length} von {d.count} Einträgen angezeigt; die Summen gelten für alle.</p>}
            </>
          )}
        </div>
      )}
    </section>
  );
}

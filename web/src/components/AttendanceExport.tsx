import { useQuery } from '@tanstack/react-query';
import { FileDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, isPriv, localISODate, type Me, type User } from '../api';

/** Kleines Symbol: öffnet ein Fenster mit Monatsauswahl und PDF-Download der Anwesenheitsliste (Chefs: Mitarbeiter oder alle) */
export function AttendanceExport({ me, source = 'start' }: { me: Me; source?: 'start' | 'zeit' }) {
  const chef = isPriv(me);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => localISODate(new Date()).slice(0, 7));
  const [who, setWho] = useState<string>('me');
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number }>({ top: 0, right: 0 });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'archived' | 'active'>[]>('/users'), enabled: chef && open });
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const url = `/api/time/export/attendance?month=${month}&source=${source}${chef && who !== 'me' ? `&userId=${who}` : ''}`;
  return (
    <div ref={box} className="att-export">
      <button type="button" className="icon-btn" aria-label="Export Anwesenheitsliste" aria-expanded={open} title="Export: Anwesenheitsliste (PDF)" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) }); setOpen((o) => !o); }}><FileDown size={19} /></button>
      {open && (
        <div className="att-pop card" style={pos} role="dialog" aria-label="Export Anwesenheitsliste">
          <strong>Anwesenheitsliste (PDF)</strong>
          <p className="muted small" style={{ margin: '0.2rem 0 0.6rem' }}>Zeiten, Soll, Saldo, Feiertage, Urlaub und Krankheit je Tag.</p>
          <label className="field"><span>Monat</span><input type="month" value={month} max="2100-12" onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
          {chef && (
            <label className="field"><span>Mitarbeiter</span>
              <select value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="me">Ich ({me.name})</option>
                <option value="all">Alle Mitarbeiter (eine Seite je Person)</option>
                {(users.data ?? []).filter((u) => u.active && !u.archived && u.id !== me.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
          )}
          <a className="btn primary" href={url} download onClick={() => setOpen(false)}><FileDown size={16} /> PDF herunterladen</a>
        </div>
      )}
    </div>
  );
}

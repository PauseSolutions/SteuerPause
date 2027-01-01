import { useQuery } from '@tanstack/react-query';
import { FileDown } from 'lucide-react';
import { useState } from 'react';
import { api, isPriv, localISODate, type Me, type User } from '../api';
import { Card } from '../ui';

/** Anwesenheitsliste eines Monats als PDF (Zeiten, Soll/Saldo, Feiertage, Urlaub, Krankheit); Chefs wählen Mitarbeiter oder alle */
export function AttendanceExport({ me, source = 'start' }: { me: Me; source?: 'start' | 'zeit' }) {
  const chef = isPriv(me);
  const [month, setMonth] = useState(() => localISODate(new Date()).slice(0, 7));
  const [who, setWho] = useState<string>('me');
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'archived' | 'active'>[]>('/users'), enabled: chef });
  const url = `/api/time/export/attendance?month=${month}&source=${source}${chef && who !== 'me' ? `&userId=${who}` : ''}`;
  return (
    <Card title="Export: Anwesenheitsliste">
      <p className="muted small" style={{ marginTop: 0 }}>Zeiten, Soll und Saldo je Tag – mit Feiertagen, Urlaub, Krankheit und den Urlaubs- und Krankheitstagen als PDF.</p>
      <div className="row wrap">
        <label className="field" style={{ minWidth: 160 }}><span>Monat</span><input type="month" value={month} max="2100-12" onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        {chef && (
          <label className="field" style={{ minWidth: 220 }}><span>Mitarbeiter</span>
            <select value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="me">Ich ({me.name})</option>
              <option value="all">Alle Mitarbeiter (eine Seite je Person)</option>
              {(users.data ?? []).filter((u) => u.active && !u.archived && u.id !== me.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </label>
        )}
        <a className="btn primary" href={url} download style={{ alignSelf: 'flex-end' }}><FileDown size={17} /> PDF herunterladen</a>
      </div>
    </Card>
  );
}

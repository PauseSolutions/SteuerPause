import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Search, X } from 'lucide-react';
import { useState } from 'react';
import { api, roleLabel } from '../../api';
import { Card, useToast } from '../../ui';

interface Perm { key: string; label: string; description: string }
interface RightsUser { id: string; name: string; email: string; role: 'chef' | 'ma'; permissions: string[]; effective: string[] }

/** Rechte: Rolle (Chef / MA) und Zusatzrechte je Benutzer */
export function RightsTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const data = useQuery({ queryKey: ['permissions'], queryFn: () => api<{ permissions: Perm[]; users: RightsUser[] }>('/permissions') });
  const users = { data: data.data?.users };
  const perms = { data: data.data?.permissions };
  const done = () => { void qc.invalidateQueries({ queryKey: ['permissions'] }); void qc.invalidateQueries({ queryKey: ['users'] }); void qc.invalidateQueries({ queryKey: ['me'] }); };

  const setRole = async (u: RightsUser, role: string) => {
    try { await api(`/users/${u.id}`, { method: 'PATCH', body: { role } }); done(); } catch (e) { toast((e as Error).message, 'error'); }
  };
  const toggle = async (u: RightsUser, key: string) => {
    const cur = new Set(u.effective);
    if (cur.has(key)) cur.delete(key); else cur.add(key);
    try { await api(`/users/${u.id}/permissions`, { method: 'PUT', body: { permissions: [...cur] } }); done(); } catch (e) { toast((e as Error).message, 'error'); }
  };

  return (
    <>
    <Card title="Rollen und Rechte">
      <p className="muted">Die Rolle bestimmt den Grundumfang: <strong>Chef</strong> darf alles (Teamleitung, Einstellungen), <strong>MA</strong> nur die eigenen Daten. Die Schalter geben einzelne Funktionen frei – bei Mitarbeitern wie bei Chefs; ein Chef kann sich eine Funktion also auch abschalten.</p>
      <div className="table-wrap">
        <table className="rights-table">
          <thead><tr><th>Benutzer</th><th>Rolle</th>{(perms.data ?? []).map((p) => <th key={p.key} title={p.description}>{p.label}</th>)}</tr></thead>
          <tbody>
            {(users.data ?? []).map((u) => (
              <tr key={u.id}>
                <td><strong>{u.name}</strong><br /><span className="muted small">{u.email}</span></td>
                <td>
                  <select aria-label={`Rolle von ${u.name}`} value={u.role} onChange={(e) => void setRole(u, e.target.value)}>
                    <option value="chef">{roleLabel.chef}</option><option value="ma">{roleLabel.ma}</option>
                  </select>
                </td>
                {(perms.data ?? []).map((p) => (
                  <td key={p.key}>
                    <label className="switch" title={p.description}>
                      <input type="checkbox" aria-label={`${p.label} für ${u.name}`} checked={u.effective.includes(p.key)} onChange={() => void toggle(u, p.key)} />
                    </label>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
    <ClientBlocks />
    </>
  );
}

interface BlockedClient { id: string; number: string; name: string }
type Role = 'chef' | 'ma';

/** Mandanten-Sperren je Rolle (Chef / MA): unsichtbar, keine Zeitbuchung, keine Rechnungen, keine Rechnungsansicht */
function ClientBlocks() {
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const blocks = useQuery({ queryKey: ['client-blocks'], queryFn: () => api<Record<Role, BlockedClient[]>>('/client-blocks') });
  const found = useQuery({
    queryKey: ['client-blocks-search', q], enabled: q.trim().length > 0,
    queryFn: () => api<(BlockedClient & Record<Role, boolean>)[]>(`/client-blocks/search?q=${encodeURIComponent(q.trim())}`),
  });
  const change = async (role: Role, body: { add?: string[]; remove?: string[] }) => {
    try {
      await api(`/client-blocks/${role}`, { method: 'PUT', body });
      void qc.invalidateQueries({ queryKey: ['client-blocks'] }); void qc.invalidateQueries({ queryKey: ['client-blocks-search'] });
      void qc.invalidateQueries({ queryKey: ['clients'] }); void qc.invalidateQueries({ queryKey: ['clients-recent'] });
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  const roles: [Role, string][] = [['chef', roleLabel.chef], ['ma', roleLabel.ma]];
  return (
    <Card title="Gesperrte Mandanten je Rolle">
      <p className="muted">Gesperrte Mandanten sind für die Rolle unsichtbar: darauf lässt sich <strong>keine Zeit buchen</strong>, es können <strong>keine Rechnungen erstellt</strong> und <strong>keine vorhandenen Rechnungen</strong> (auch keine Dokumente und Mahnungen) dieser Mandanten angesehen werden. Die Mandanten kommen aus DATEV, die Sperren gelten nur in dieser App.</p>
      <label className="field" style={{ maxWidth: 420 }}>
        <span><Search size={14} /> Mandant suchen (Name oder Nummer)</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="z. B. Müller oder 10234" />
      </label>
      {q.trim() && (
        <div className="table-wrap" style={{ margin: '.75rem 0' }}>
          <table>
            <thead><tr><th>Mandant</th>{roles.map(([r, l]) => <th key={r}>Für {l} gesperrt</th>)}</tr></thead>
            <tbody>
              {(found.data ?? []).map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.name}</strong> <span className="muted small">{c.number}</span></td>
                  {roles.map(([r, l]) => (
                    <td key={r}>
                      <label className="switch" title={`Für ${l} sperren`}>
                        <input type="checkbox" aria-label={`${c.name} für ${l} sperren`} checked={c[r]} onChange={() => void change(r, c[r] ? { remove: [c.id] } : { add: [c.id] })} />
                      </label>
                    </td>
                  ))}
                </tr>
              ))}
              {found.data && !found.data.length && <tr><td colSpan={3} className="muted">Kein Mandant gefunden.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ marginTop: "1rem", display: "grid", gap: "1.5rem", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" }}>
        {roles.map(([r, l]) => (
          <div key={r}>
            <h3 style={{ margin: '0 0 .4rem' }}><Ban size={16} /> Gesperrt für {l} ({blocks.data?.[r].length ?? 0})</h3>
            {blocks.data && !blocks.data[r].length && <p className="muted small">Keine – {l} sehen alle Mandanten.</p>}
            <ul className="plain" style={{ maxHeight: '18rem', overflow: 'auto', margin: 0, padding: 0, listStyle: 'none' }}>
              {(blocks.data?.[r] ?? []).map((c) => (
                <li key={c.id} className="row" style={{ justifyContent: 'space-between', padding: '.2rem 0' }}>
                  <span>{c.name} <span className="muted small">{c.number}</span></span>
                  <button type="button" className="icon-btn" aria-label={`Sperre für ${c.name} aufheben`} title="Sperre aufheben" onClick={() => void change(r, { remove: [c.id] })}><X size={16} /></button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}

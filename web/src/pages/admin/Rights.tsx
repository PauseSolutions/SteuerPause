import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, roleLabel } from '../../api';
import { Card, useToast } from '../../ui';

interface Perm { key: string; label: string; description: string }
interface RightsUser { id: string; name: string; email: string; role: 'chef' | 'ma'; permissions: string[] }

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
    const cur = new Set(u.permissions ?? []);
    if (cur.has(key)) cur.delete(key); else cur.add(key);
    try { await api(`/users/${u.id}/permissions`, { method: 'PUT', body: { permissions: [...cur] } }); done(); } catch (e) { toast((e as Error).message, 'error'); }
  };

  return (
    <Card title="Rollen und Rechte">
      <p className="muted">Die Rolle bestimmt den Grundumfang: <strong>Chef</strong> darf alles (Teamleitung, Einstellungen, alle Funktionen), <strong>MA</strong> nur die eigenen Daten. Zusatzrechte schalten einzelne Funktionen für Mitarbeiter frei.</p>
      <div className="table-wrap">
        <table className="list rights-table">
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
                    <label className="switch" title={u.role === 'chef' ? 'Chefs haben alle Rechte' : p.description}>
                      <input type="checkbox" aria-label={`${p.label} für ${u.name}`} disabled={u.role === 'chef'} checked={u.role === 'chef' || !!u.permissions?.includes(p.key)} onChange={() => void toggle(u, p.key)} />
                    </label>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

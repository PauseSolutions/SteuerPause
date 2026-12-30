import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Search, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { api, roleLabel } from '../../api';
import { Card, ConfirmDialog, useToast } from '../../ui';

interface Perm { key: string; label: string; description: string }
interface RightsUser { id: string; name: string; email: string; role: 'chef' | 'ma'; permissions: string[]; effective: string[] }

/** Rechte: Rolle (Chef / MA) und Zusatzrechte je Benutzer */
export function RightsTab() {
  const meId = useQuery({ queryKey: ['me'], queryFn: () => api<{ id: string }>('/auth/me') }).data?.id;
  const [del, setDel] = useState<RightsUser | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [delError, setDelError] = useState<unknown>(null);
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

  const remove = async () => {
    if (!del) return;
    setDeleting(true); setDelError(null);
    try {
      await api(`/users/${del.id}`, { method: 'DELETE' });
      const self = del.id === meId;
      setDel(null); done();
      if (self) qc.setQueryData(['me'], null); // eigenes Konto gelöscht: abmelden
      for (const k of ['overview', 'team', 'workdays', 'client-blocks']) void qc.invalidateQueries({ queryKey: [k] });
    } catch (e) { setDelError(e); } finally { setDeleting(false); }
  };

  return (
    <>
    {del && (
      <ConfirmDialog title={`${del.name} löschen?`} confirmLabel="Endgültig löschen" pending={deleting} error={delError} onConfirm={() => void remove()} onCancel={() => setDel(null)}>
        <p><strong>{del.name}</strong> ({roleLabel[del.role]}) wird mit allen Zeiten, Abwesenheiten, Sollzeiten und Urlaubsansprüchen gelöscht{del.role === 'chef' ? ', ebenso die API-Schlüssel und Aufgaben-Boards dieser Person' : ''}. Das lässt sich nicht rückgängig machen. Wer nur nicht mehr arbeitet, wird besser archiviert (Team → Stammdaten). Es muss immer mindestens ein aktiver Chef bleiben.{del.id === meId ? ' Du löschst dein eigenes Konto und wirst danach abgemeldet.' : ''}</p>
      </ConfirmDialog>
    )}
    <Card title="Rollen und Rechte">
      <p className="muted">Die Rolle bestimmt den Grundumfang: <strong>Chef</strong> darf alles (Teamleitung, Einstellungen), <strong>MA</strong> nur die eigenen Daten. Die Schalter geben einzelne Funktionen frei – bei Mitarbeitern wie bei Chefs; ein Chef kann sich eine Funktion also auch abschalten.</p>
      <div className="table-wrap">
        <table className="rights-table">
          <thead><tr><th>Benutzer</th><th>Rolle</th>{(perms.data ?? []).map((p) => <th key={p.key} title={p.description}>{p.label}</th>)}<th>Löschen</th></tr></thead>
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
                <td>
                  <button type="button" className="icon-btn" aria-label={`${u.name} löschen`} title="Benutzer löschen" onClick={() => { setDelError(null); setDel(u); }}><Trash2 size={17} /></button>
                </td>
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
interface BlockRange { from: number; to: number; clients: number }

/** Mandanten-Sperren je Rolle (Chef / MA): unsichtbar, keine Zeitbuchung, keine Rechnungen, keine Rechnungsansicht */
function ClientBlocks() {
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const blocks = useQuery({ queryKey: ['client-blocks'], queryFn: () => api<Record<Role, BlockedClient[]> & { ranges: Record<Role, BlockRange[]> }>('/client-blocks') });
  const found = useQuery({
    queryKey: ['client-blocks-search', q], enabled: q.trim().length > 0,
    queryFn: () => api<(BlockedClient & Record<Role, boolean> & { chefRange: boolean; maRange: boolean })[]>(`/client-blocks/search?q=${encodeURIComponent(q.trim())}`),
  });
  const change = async (role: Role, body: { add?: string[]; remove?: string[]; addRanges?: { from: number; to: number }[]; removeRanges?: { from: number; to: number }[] }) => {
    try {
      await api(`/client-blocks/${role}`, { method: 'PUT', body });
      void qc.invalidateQueries({ queryKey: ['client-blocks'] }); void qc.invalidateQueries({ queryKey: ['client-blocks-search'] });
      void qc.invalidateQueries({ queryKey: ['clients'] }); void qc.invalidateQueries({ queryKey: ['clients-recent'] });
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  const roles: [Role, string][] = [['chef', roleLabel.chef], ['ma', roleLabel.ma]];
  return (
    <Card title="Gesperrte Mandanten je Rolle">
      <p className="muted">Gesperrte Mandanten sind für die Rolle unsichtbar: darauf lässt sich <strong>keine Zeit buchen</strong>, es können <strong>keine Rechnungen erstellt</strong> und <strong>keine vorhandenen Rechnungen</strong> (auch keine Dokumente und Mahnungen) dieser Mandanten angesehen werden. Gesperrt wird einzeln oder über einen Nummernbereich (z. B. 70000 – 80000); ein Bereich gilt auch für Mandanten, die später aus DATEV dazukommen. Mandanten mit Buchstaben in der Nummer erfasst ein Bereich nicht. Die Mandanten kommen aus DATEV, die Sperren gelten nur in dieser App.</p>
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
                        <input type="checkbox" aria-label={`${c.name} für ${l} sperren`} checked={c[r] || c[`${r}Range`]} disabled={c[`${r}Range`]} title={c[`${r}Range`] ? 'Gesperrt über einen Nummernbereich' : undefined} onChange={() => void change(r, c[r] ? { remove: [c.id] } : { add: [c.id] })} />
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
            <h4 style={{ margin: '.9rem 0 .3rem' }}>Nummernbereiche</h4>
            {!blocks.data?.ranges[r].length && <p className="muted small">Kein Bereich gesperrt.</p>}
            <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
              {(blocks.data?.ranges[r] ?? []).map((g) => (
                <li key={`${g.from}-${g.to}`} className="row" style={{ justifyContent: 'space-between', padding: '.2rem 0' }}>
                  <span><strong>{g.from} – {g.to}</strong> <span className="muted small">({g.clients} Mandanten)</span></span>
                  <button type="button" className="icon-btn" aria-label={`Bereich ${g.from} bis ${g.to} freigeben`} title="Bereich freigeben" onClick={() => void change(r, { removeRanges: [{ from: g.from, to: g.to }] })}><X size={16} /></button>
                </li>
              ))}
            </ul>
            <form className="row" style={{ marginTop: '.4rem', flexWrap: 'wrap' }} onSubmit={(e) => {
              e.preventDefault(); const f = new FormData(e.currentTarget);
              const from = Number(f.get('from')), to = Number(f.get('to'));
              if (!Number.isInteger(from) || !Number.isInteger(to) || from > to) return toast('Bitte einen gültigen Bereich eingeben (von ≤ bis).', 'error');
              void change(r, { addRanges: [{ from, to }] }); e.currentTarget.reset();
            }}>
              <input name="from" type="number" min={0} required placeholder="von, z. B. 70000" aria-label={`Bereich für ${l}: von`} style={{ width: '9rem' }} />
              <span>–</span>
              <input name="to" type="number" min={0} required placeholder="bis, z. B. 80000" aria-label={`Bereich für ${l}: bis`} style={{ width: '9rem' }} />
              <button className="btn" type="submit"><Ban size={15} /> Bereich sperren</button>
            </form>
          </div>
        ))}
      </div>
    </Card>
  );
}

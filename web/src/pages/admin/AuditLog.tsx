import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type User } from '../../api';
import { Card, DateField, ErrorMsg, Field } from '../../ui';

interface AuditItem {
  id: string; at: string; actorName: string; actorRole: string; via: string; entity: string; targetUserName: string; summary: string;
  details: Record<string, unknown> | null; method: string; path: string; status: number;
}
interface AuditRes { total: number; items: AuditItem[]; entities: string[] }

const when = (iso: string) => new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'medium' });

/** Aktivitätsprotokoll: jede Änderung im System – wer, was, wann (nur Chefs) */
export function AuditLogTab() {
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [userId, setUserId] = useState(''); const [entity, setEntity] = useState(''); const [q, setQ] = useState('');
  const [limit, setLimit] = useState(100);
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'archived'>[]>('/users') });
  const qs = new URLSearchParams({ limit: String(limit), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(userId ? { userId } : {}), ...(entity ? { entity } : {}), ...(q.trim() ? { q: q.trim() } : {}) }).toString();
  const res = useQuery({ queryKey: ['audit', qs], queryFn: () => api<AuditRes>(`/admin/audit?${qs}`), refetchInterval: 30_000 });
  const reset = () => { setFrom(''); setTo(''); setUserId(''); setEntity(''); setQ(''); setLimit(100); };
  return (
    <Card title="Aktivitätsprotokoll">
      <p className="muted small" style={{ marginTop: 0 }}>Jede Änderung im System wird festgehalten: Zeitbuchungen und ihre Änderungen, Stammdaten, Abwesenheiten, Rechnungen, Einstellungen, Anmeldungen. Einträge lassen sich nicht ändern oder löschen.</p>
      <div className="row wrap audit-filter">
        <Field label="Von"><div style={{ width: 160 }}><DateField value={from} onChange={(v) => { setFrom(v); setLimit(100); }} label="Von" /></div></Field>
        <Field label="Bis"><div style={{ width: 160 }}><DateField value={to} onChange={(v) => { setTo(v); setLimit(100); }} label="Bis" /></div></Field>
        <Field label="Mitarbeiter (Urheber oder betroffen)">
          <select value={userId} onChange={(e) => { setUserId(e.target.value); setLimit(100); }} aria-label="Mitarbeiter filtern">
            <option value="">Alle</option>
            {(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}{u.archived ? ' (archiviert)' : ''}</option>)}
          </select>
        </Field>
        <Field label="Bereich">
          <select value={entity} onChange={(e) => { setEntity(e.target.value); setLimit(100); }} aria-label="Bereich filtern">
            <option value="">Alle</option>
            {(res.data?.entities ?? []).map((e) => <option key={e} value={e}>{e}</option>)}
          </select>
        </Field>
        <Field label="Suche"><input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(100); }} placeholder="Text im Protokoll" aria-label="Protokoll durchsuchen" /></Field>
        <button type="button" className="btn" onClick={reset} style={{ alignSelf: 'flex-end' }}>Zurücksetzen</button>
      </div>
      <ErrorMsg error={res.error} />
      <div className="table-wrap"><table className="abs-table audit-table">
        <thead><tr><th>Wann</th><th>Wer</th><th>Was</th></tr></thead>
        <tbody>
          {(res.data?.items ?? []).map((i) => (
            <tr key={i.id}>
              <td className="nowrap">{when(i.at)}</td>
              <td>{i.actorName || '—'}{i.via === 'api-key' && <span className="badge" style={{ marginLeft: '0.3rem' }}>API-Schlüssel</span>}<div className="muted small">{i.actorRole === 'chef' ? 'Chef' : i.actorRole ? 'Mitarbeiter' : ''}</div></td>
              <td>
                <div><span className="badge">{i.entity}</span> {i.summary}</div>
                {i.details && <details><summary className="muted small">Details</summary><pre className="audit-pre">{JSON.stringify(i.details, null, 2)}</pre><div className="muted small">{i.method} {i.path} · Status {i.status}</div></details>}
              </td>
            </tr>
          ))}
          {res.data && !res.data.items.length && <tr><td colSpan={3} className="muted">Keine Einträge für diese Auswahl.</td></tr>}
        </tbody>
      </table></div>
      {res.data && <div className="row" style={{ justifyContent: 'space-between', marginTop: '0.6rem' }}>
        <span className="muted small">{res.data.items.length} von {res.data.total} Einträgen</span>
        {res.data.items.length < res.data.total && <button type="button" className="btn" onClick={() => setLimit((l) => l + 100)}>Mehr laden</button>}
      </div>}
    </Card>
  );
}

import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, FlaskConical, Home, ListChecks, Loader2, Plus, Search, Trash2, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type Client, type Service, type User } from '../../api';
import { Card, ConfirmDialog, ErrorMsg, formData, post, useApiMutation } from '../../ui';

interface Page { items: (Client & { serviceCount: number })[]; total: number; hasMore: boolean }
const LIMIT = 40;

/* ====================== Mandanten & Leistungen ====================== */
export function Clients() {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [inactive, setInactive] = useState(false);
  const [svc, setSvc] = useState<Client | null>(null);
  const [del, setDel] = useState<Client | null>(null);
  const [acc, setAcc] = useState<Client | null>(null);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 200); return () => clearTimeout(t); }, [q]);

  const list = useInfiniteQuery({
    queryKey: ['clients-admin', dq, inactive],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<Page>(`/clients?limit=${LIMIT}&offset=${pageParam}&q=${encodeURIComponent(dq)}${inactive ? '&inactive=1' : ''}`),
    getNextPageParam: (last, all) => (last.hasMore ? all.reduce((s, p) => s + p.items.length, 0) : undefined),
  });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total ?? 0;
  const refresh = [['clients-admin'], ['clients-recent']];

  const add = useApiMutation((b: { name: string; number?: string }) => post('/clients', b), refresh);
  const patch = useApiMutation((v: { id: string; body: object }) => api(`/clients/${v.id}`, { method: 'PATCH', body: v.body }), refresh);
  const remove = useApiMutation((id: string) => api(`/clients/${id}`, { method: 'DELETE' }), [...refresh, ['entries']], () => setDel(null));
  const demo = useApiMutation(() => post('/clients/demo', { count: 800 }), refresh);
  const demoOff = useApiMutation(() => api<{ deleted: number; archived: number }>('/clients/demo', { method: 'DELETE' }), refresh);

  return (
    <>
      <Card title="Neuer Mandant">
        <p className="muted" style={{ marginTop: 0 }}>Bei jeder Zeit wählt man Mandant und Leistung. Jeder Mandant hat einen Betreuer (Kollegen sehen ihre eigenen Mandanten bei der Zeiterfassung zuerst) und 5 Standard-Leistungen. Später kommen Mandanten und Leistungen aus dem DATEV-Sync.</p>
        <form className="row wrap" style={{ marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); add.mutate({ name: f.name!, ...(f.number ? { number: f.number } : {}) }); e.currentTarget.reset(); }}>
          <input name="number" placeholder="Nr. (DATEV)" maxLength={20} style={{ width: '8rem' }} />
          <input name="name" placeholder="Name des Mandanten" required maxLength={120} className="grow" />
          <button className="btn primary"><Plus size={16} /> Anlegen</button>
        </form>
        <ErrorMsg error={add.error} />
      </Card>

      <Card title={`Mandanten (${total})`}>
        <div className="row wrap" style={{ marginBottom: '0.75rem' }}>
          <label className="search grow"><Search size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen nach Nummer oder Name …" aria-label="Mandanten suchen" /></label>
          <label className="switch"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} /><span>Archivierte zeigen</span></label>
        </div>
        <div style={{ margin: '0 -1.35rem' }}>
          {items.map((c) => (
            <div key={c.id} className={`user-row ${c.active ? '' : 'inactive'}`}>
              <span className="cust-ico">{c.kind === 'internal' ? <Home size={19} /> : <Building2 size={19} />}</span>
              {c.kind === 'internal'
                ? <strong className="grow">Intern <span className="muted small">(Schulung, Verwaltung … – eigene Kategorien)</span></strong>
                : <>
                  <span className="muted nowrap" style={{ minWidth: '4.5rem' }}>{c.number ?? '–'}</span>
                  <input className="grow" defaultValue={c.name} maxLength={120} aria-label={`Name ${c.name}`} key={c.name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== c.name) patch.mutate({ id: c.id, body: { name: v } }); else e.target.value = c.name; }} />
                </>}
              {c.kind !== 'internal' && (
                <select aria-label={`Betreuer ${c.name}`} value={c.ownerId ?? ''} onChange={(e) => patch.mutate({ id: c.id, body: { ownerId: e.target.value || null } })} style={{ maxWidth: '10rem' }}>
                  <option value="">ohne Betreuer</option>
                  {(users.data ?? []).filter((u) => !u.archived || u.id === c.ownerId).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              )}
              {c.source === 'demo' && <span className="badge" title="Testdaten">Test</span>}
              {c.kind !== 'internal' && <button type="button" className="btn sm" onClick={() => setAcc(c)} title="Wer diesen Mandanten sehen darf"><Users size={14} /> Zugriff</button>}
              <button type="button" className="btn sm" onClick={() => setSvc(c)}><ListChecks size={14} /> {c.kind === 'internal' ? 'Kategorien' : 'Leistungen'} ({c.serviceCount})</button>
              {c.kind !== 'internal' && (
                <>
                  <label className="switch"><input type="checkbox" checked={c.active} onChange={(e) => patch.mutate({ id: c.id, body: { active: e.target.checked } })} /><span>{c.active ? 'Aktiv' : 'Archiviert'}</span></label>
                  <button type="button" className="btn sm ghost-danger" aria-label={`${c.name} löschen`} onClick={() => { remove.reset(); setDel(c); }}><Trash2 size={14} /></button>
                </>
              )}
              {c.kind !== 'internal' && (
                <div className="row wrap" style={{ flexBasis: '100%', margin: 0, gap: '0.4rem' }}>
                  {([['street', 'Straße', '12rem'], ['zip', 'PLZ', '5.5rem'], ['city', 'Ort', '9rem'], ['email', 'E-Mail', '14rem']] as const).map(([k, label, w]) => (
                    <input key={`${k}-${c[k] ?? ''}`} defaultValue={c[k] ?? ''} placeholder={label} aria-label={`${label} ${c.name}`} maxLength={120} style={{ width: w }}
                      onBlur={(e) => { const v = e.target.value.trim(); if (v !== (c[k] ?? '')) patch.mutate({ id: c.id, body: { [k]: v } }); }} />
                  ))}
                  {(!c.street || !c.zip || !c.city || !c.email) && <span className="muted small" title="Für Rechnungen (E-Rechnung) nötig">⚠ Angaben für Rechnung fehlen</span>}
                </div>
              )}
            </div>
          ))}
          {list.isLoading && <p className="muted" style={{ padding: '1rem 1.35rem' }}><Loader2 size={14} className="spin" /> Lädt …</p>}
          {!list.isLoading && items.length === 0 && <p className="muted" style={{ padding: '1rem 1.35rem' }}>Keine Treffer.</p>}
          {list.hasNextPage && <div style={{ padding: '0.75rem 1.35rem' }}><button className="btn" disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>{list.isFetchingNextPage ? 'Lädt …' : `Weitere laden (${items.length} von ${total})`}</button></div>}
        </div>
        <ErrorMsg error={patch.error} />
      </Card>

      <Card title="Testdaten">
        <p className="muted" style={{ marginTop: 0 }}>Zum Ausprobieren: 800 Pseudo-Mandanten (Nr. ab 10001) mit je 5 Standard-Leistungen, reihum auf die Kollegen als Betreuer verteilt. Beim Entfernen werden unbenutzte gelöscht, bereits gebuchte archiviert.</p>
        <div className="row wrap" style={{ marginBottom: 0 }}>
          <button className="btn" disabled={demo.isPending} onClick={() => demo.mutate()}><FlaskConical size={16} /> {demo.isPending ? 'Erzeuge …' : '800 Testmandanten erzeugen'}</button>
          <button className="btn ghost-danger" disabled={demoOff.isPending} onClick={() => demoOff.mutate()}><Trash2 size={16} /> Testmandanten entfernen</button>
        </div>
        {demoOff.data && <p className="muted small">{demoOff.data.deleted} gelöscht, {demoOff.data.archived} archiviert (schon bebucht).</p>}
        <ErrorMsg error={demo.error ?? demoOff.error} />
      </Card>

      {acc && <AccessDialog client={acc} users={users.data ?? []} onClose={() => setAcc(null)} />}
      {svc && <ServicesDialog client={svc} onClose={() => { setSvc(null); void qc.invalidateQueries({ queryKey: ['clients-admin'] }); }} />}
      {del && (
        <ConfirmDialog title={`Mandant „${del.name}“ löschen?`} confirmLabel="Endgültig löschen" pending={remove.isPending} error={remove.error} onConfirm={() => remove.mutate(del.id)} onCancel={() => setDel(null)}>
          <p>Mandanten mit gebuchten Zeiten lassen sich nicht löschen – <strong>archiviere</strong> sie dann stattdessen (bleibt in alten Zeiten und Berichten erhalten, ist aber nicht mehr buchbar).</p>
        </ConfirmDialog>
      )}
    </>
  );
}

function ServicesDialog({ client, onClose }: { client: Client; onClose: () => void }) {
  const key = ['client-services-all', client.id];
  const q = useQuery({ queryKey: key, queryFn: () => api<Service[]>(`/clients/${client.id}/services?all=1`) });
  const inv = [key, ['client-services', client.id]];
  const add = useApiMutation((name: string) => post(`/clients/${client.id}/services`, { name }), inv);
  const patch = useApiMutation((v: { id: string; body: object }) => api(`/clients/${client.id}/services/${v.id}`, { method: 'PATCH', body: v.body }), inv);
  const del = useApiMutation((id: string) => api(`/clients/${client.id}/services/${id}`, { method: 'DELETE' }), inv);
  return (
    <ConfirmDialog title={`${client.kind === 'internal' ? 'Kategorien' : 'Leistungen'}: ${client.name}`} confirmLabel="Fertig" pending={false} error={null} onConfirm={onClose} onCancel={onClose}>
      <div className="svc-admin">
        {(q.data ?? []).map((s) => (
          <div key={s.id} className={`svc-admin-row ${s.active ? '' : 'inactive'}`}>
            <input defaultValue={s.name} key={s.name} maxLength={80} aria-label={`Leistung ${s.name}`} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== s.name) patch.mutate({ id: s.id, body: { name: v } }); else e.target.value = s.name; }} />
            {!!s.entryCount && <span className="muted small nowrap">{s.entryCount}×</span>}
            <label className="switch"><input type="checkbox" checked={s.active} onChange={(e) => patch.mutate({ id: s.id, body: { active: e.target.checked } })} /><span>{s.active ? 'Aktiv' : 'Archiv'}</span></label>
            <button type="button" className="btn sm ghost-danger" aria-label={`${s.name} löschen`} onClick={() => del.mutate(s.id)}><Trash2 size={14} /></button>
          </div>
        ))}
        <form className="row" style={{ marginTop: '0.6rem', marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); add.mutate(f.name!); e.currentTarget.reset(); }}>
          <input name="name" placeholder="Neue Leistung" required maxLength={80} className="grow" />
          <button className="btn"><Plus size={16} /></button>
        </form>
        <ErrorMsg error={add.error ?? patch.error ?? del.error} />
      </div>
    </ConfirmDialog>
  );
}

/** Wer den Mandanten außer dem Betreuer sehen darf (wirkt, wenn „Mitarbeiter sehen nur ihre eigenen Mandanten“ an ist) */
function AccessDialog({ client, users, onClose }: { client: Client; users: User[]; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['client-access', client.id], queryFn: () => api<{ ownerId: string | null; userIds: string[] }>(`/clients/${client.id}/access`) });
  const [sel, setSel] = useState<string[] | null>(null);
  const ids = sel ?? q.data?.userIds ?? [];
  const save = useApiMutation((userIds: string[]) => api(`/clients/${client.id}/access`, { method: 'PUT', body: { userIds } }), [['client-access', client.id]], onClose);
  const toggle = (id: string) => setSel(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  return (
    <ConfirmDialog title={`Zugriff: ${client.name}`} confirmLabel="Speichern" pending={save.isPending} error={save.error} onConfirm={() => { save.mutate(ids); void qc.invalidateQueries({ queryKey: ['clients'] }); }} onCancel={onClose}>
      <p className="muted small">Der Betreuer sieht den Mandanten immer. Die Teamleitung sieht alle. Diese Freigaben gelten, wenn unter Einstellungen → Allgemein „Mitarbeiter sehen nur ihre eigenen Mandanten“ eingeschaltet ist.</p>
      {q.isLoading ? <p className="muted">Lädt …</p> : (users.filter((u) => !u.archived && u.role !== 'chef' && u.id !== q.data?.ownerId)).map((u) => (
        <label key={u.id} className="switch" style={{ display: 'flex' }}><input type="checkbox" checked={ids.includes(u.id)} onChange={() => toggle(u.id)} /><span>{u.name}</span></label>
      ))}
    </ConfirmDialog>
  );
}

import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, FlaskConical, Home, ListChecks, Loader2, Plus, Search, Trash2 } from 'lucide-react';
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
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 200); return () => clearTimeout(t); }, [q]);

  const list = useInfiniteQuery({
    queryKey: ['clients-admin', dq, inactive],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<Page>(`/clients?limit=${LIMIT}&offset=${pageParam}&q=${encodeURIComponent(dq)}${inactive ? '&inactive=1' : ''}`),
    getNextPageParam: (last, all) => (last.hasMore ? all.reduce((s, p) => s + p.items.length, 0) : undefined),
  });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const datev = useQuery({ queryKey: ['datev'], queryFn: () => api<{ enabled: boolean }>('/integrations/datev') });
  const managed = !!datev.data?.enabled; // aus DATEV: nur ansehen
  const ownerName = (id: string | null | undefined) => (users.data ?? []).find((u) => u.id === id)?.name ?? null;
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
      {managed && <Card title="Mandanten aus DATEV"><p className="muted" style={{ margin: 0 }}>Nummer, Name, Status, Betreuer und Zugriff kommen aus DATEV und werden stündlich abgeglichen. Hier lässt sich alles ansehen, aber nichts ändern – bitte in DATEV pflegen. Nur die Leistungen je Mandant gehören zur Zeiterfassung.</p></Card>}
      {!managed && <Card title="Neuer Mandant">
        <p className="muted" style={{ marginTop: 0 }}>Bei jeder Zeit wählt man Mandant und Leistung. Jeder Mandant hat einen Betreuer (Kollegen sehen ihre eigenen Mandanten bei der Zeiterfassung zuerst) und 5 Standard-Leistungen. Später kommen Mandanten und Leistungen aus dem DATEV-Sync.</p>
        <form className="row wrap" style={{ marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); add.mutate({ name: f.name!, ...(f.number ? { number: f.number } : {}) }); e.currentTarget.reset(); }}>
          <input name="number" placeholder="Nr. (DATEV)" maxLength={20} style={{ width: '8rem' }} />
          <input name="name" placeholder="Name des Mandanten" required maxLength={120} className="grow" />
          <button className="btn primary"><Plus size={16} /> Anlegen</button>
        </form>
        <ErrorMsg error={add.error} />
      </Card>}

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
                  {managed ? <strong className="grow">{c.name}</strong> : <input className="grow" defaultValue={c.name} maxLength={120} aria-label={`Name ${c.name}`} key={c.name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== c.name) patch.mutate({ id: c.id, body: { name: v } }); else e.target.value = c.name; }} />}
                </>}
              {c.kind !== 'internal' && managed && <span className="muted small" style={{ minWidth: '8rem' }}>{ownerName(c.ownerId) ?? 'kein Betreuer in DATEV'}</span>}
              {c.kind !== 'internal' && !managed && (
                <select aria-label={`Betreuer ${c.name}`} value={c.ownerId ?? ''} onChange={(e) => patch.mutate({ id: c.id, body: { ownerId: e.target.value || null } })} style={{ maxWidth: '10rem' }}>
                  <option value="">ohne Betreuer</option>
                  {(users.data ?? []).filter((u) => !u.archived || u.id === c.ownerId).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              )}
              {c.source === 'demo' && <span className="badge" title="Testdaten">Test</span>}
              <button type="button" className="btn sm" onClick={() => setSvc(c)}><ListChecks size={14} /> {c.kind === 'internal' ? 'Kategorien' : 'Leistungen'} ({c.serviceCount})</button>
              {c.kind !== 'internal' && managed && !c.active && <span className="badge cancelled">in DATEV nicht aktiv</span>}
              {c.kind !== 'internal' && !managed && (
                <>
                  <label className="switch"><input type="checkbox" checked={c.active} onChange={(e) => patch.mutate({ id: c.id, body: { active: e.target.checked } })} /><span>{c.active ? 'Aktiv' : 'Archiviert'}</span></label>
                  <button type="button" className="btn sm ghost-danger" aria-label={`${c.name} löschen`} onClick={() => { remove.reset(); setDel(c); }}><Trash2 size={14} /></button>
                </>
              )}
              {c.kind !== 'internal' && !managed && (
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

      {!managed && <Card title="Testdaten">
        <p className="muted" style={{ marginTop: 0 }}>Zum Ausprobieren: 800 Pseudo-Mandanten (Nr. ab 10001) mit je 5 Standard-Leistungen, reihum auf die Kollegen als Betreuer verteilt. Beim Entfernen werden unbenutzte gelöscht, bereits gebuchte archiviert.</p>
        <div className="row wrap" style={{ marginBottom: 0 }}>
          <button className="btn" disabled={demo.isPending} onClick={() => demo.mutate()}><FlaskConical size={16} /> {demo.isPending ? 'Erzeuge …' : '800 Testmandanten erzeugen'}</button>
          <button className="btn ghost-danger" disabled={demoOff.isPending} onClick={() => demoOff.mutate()}><Trash2 size={16} /> Testmandanten entfernen</button>
        </div>
        {demoOff.data && <p className="muted small">{demoOff.data.deleted} gelöscht, {demoOff.data.archived} archiviert (schon bebucht).</p>}
        <ErrorMsg error={demo.error ?? demoOff.error} />
      </Card>}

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

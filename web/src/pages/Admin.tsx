import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, dateDE, eur, localISODate, roleLabel, type Balance, type Customer, type Holiday, type Me, type Project, type Role, type Schedule, type Service, type Settings, type User } from '../api';
import { Card, ErrorMsg, Field, formData, post, useApiMutation } from '../ui';
import { YearPicker } from './Absences';

interface StateInfo { code: string; name: string }
const cents = (v: string | undefined) => (v ? Math.round(parseFloat(v.replace(',', '.')) * 100) : null);

export function AdminPage({ me }: { me: Me }) {
  const [tab, setTab] = useState<'users' | 'projects' | 'services' | 'holidays' | 'settings'>('users');
  return (
    <>
      <div className="tabs">
        <button className={tab === 'users' ? 'on' : ''} onClick={() => setTab('users')}>Benutzer</button>
        <button className={tab === 'projects' ? 'on' : ''} onClick={() => setTab('projects')}>Kunden &amp; Projekte</button>
        <button className={tab === 'services' ? 'on' : ''} onClick={() => setTab('services')}>Leistungen</button>
        <button className={tab === 'holidays' ? 'on' : ''} onClick={() => setTab('holidays')}>Feiertage</button>
        <button className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>Einstellungen</button>
      </div>
      {tab === 'users' && <Users me={me} />}
      {tab === 'projects' && <Projects />}
      {tab === 'services' && <Services />}
      {tab === 'holidays' && <Holidays />}
      {tab === 'settings' && <SettingsTab />}
    </>
  );
}

function StateSelect({ name, defaultValue, value, onChange }: { name?: string; defaultValue?: string; value?: string; onChange?: (v: string) => void }) {
  const states = useQuery({ queryKey: ['states'], queryFn: () => api<StateInfo[]>('/states'), staleTime: Infinity });
  return (
    <select name={name} {...(onChange ? { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) } : { defaultValue })}>
      {states.data?.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
    </select>
  );
}

function Users({ me }: { me: Me }) {
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const [editId, setEditId] = useState<string | 'new' | null>(null);
  const edit = users.data?.find((u) => u.id === editId);
  const save = useApiMutation(
    (v: { id?: string; body: Record<string, unknown> }) => (v.id ? api(`/users/${v.id}`, { method: 'PATCH', body: v.body }) : post('/users', v.body)),
    [['users']],
    () => setEditId(null),
  );
  return (
    <>
      <Card title="Benutzer" actions={<button className="btn primary" onClick={() => setEditId('new')}>Neuer Benutzer</button>}>
        <table>
          <thead><tr><th>Name</th><th>E-Mail</th><th>Rolle</th><th>Bundesland</th><th className="num">Std./Woche</th><th /></tr></thead>
          <tbody>
            {users.data?.map((u) => (
              <tr key={u.id} className={u.active ? '' : 'inactive'}>
                <td>{u.name}{!u.active && <span className="badge cancelled">inaktiv</span>}</td>
                <td>{u.email}</td><td>{roleLabel[u.role]}</td><td>{u.state}</td><td className="num">{u.weeklyHours}</td>
                <td><button className="link" onClick={() => setEditId(u.id)}>Bearbeiten</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {editId && (
        <Card title={edit ? `${edit.name} bearbeiten` : 'Neuer Benutzer'}>
          <form
            key={editId}
            className="form two"
            onSubmit={(e) => {
              const f = formData(e);
              save.mutate({
                id: edit?.id,
                body: {
                  name: f.name, email: f.email, role: f.role, state: f.state,
                  employmentStart: f.employmentStart,
                  openingOvertimeHours: Number((f.openingOvertimeHours || '0').replace(',', '.')),
                  ...(edit ? { active: f.active === 'on' } : { weeklyHours: Number(f.weeklyHours) }),
                  ...(f.password ? { password: f.password } : {}),
                },
              });
            }}
          >
            <Field label="Name"><input name="name" required defaultValue={edit?.name} /></Field>
            <Field label="E-Mail"><input name="email" type="email" required defaultValue={edit?.email} /></Field>
            <Field label="Rolle">
              <select name="role" defaultValue={edit?.role ?? 'employee'}>
                {(Object.keys(roleLabel) as Role[]).map((r) => <option key={r} value={r}>{roleLabel[r]}</option>)}
              </select>
            </Field>
            <Field label="Bundesland (Feiertage)"><StateSelect name="state" defaultValue={edit?.state ?? 'NW'} /></Field>
            {!edit && <Field label="Wochenstunden (Sollzeit)"><input name="weeklyHours" type="number" step="0.5" min="0" max="80" required defaultValue={40} /></Field>}
            <Field label="Eintrittsdatum (Start Überstundenkonto)"><input name="employmentStart" type="date" required defaultValue={edit?.employmentStart ?? localISODate(new Date())} /></Field>
            <Field label="Anfangssaldo Überstunden (h)"><input name="openingOvertimeHours" type="text" inputMode="decimal" defaultValue={String(edit?.openingOvertimeHours ?? 0).replace('.', ',')} /></Field>
            <Field label={edit ? 'Neues Passwort (leer = unverändert)' : 'Passwort (min. 10 Zeichen)'}>
              <input name="password" type="password" minLength={10} required={!edit} autoComplete="new-password" />
            </Field>
            {edit && <label className="check"><input type="checkbox" name="active" defaultChecked={edit.active} disabled={edit.id === me.id} /> aktiv</label>}
            <div className="row full">
              <button className="btn primary">Speichern</button>
              <button type="button" className="btn" onClick={() => setEditId(null)}>Abbrechen</button>
            </div>
            <ErrorMsg error={save.error} />
          </form>
          {edit && <Schedules user={edit} />}
          {edit && <Entitlements user={edit} />}
        </Card>
      )}
    </>
  );
}

function Schedules({ user }: { user: User }) {
  const list = useQuery({ queryKey: ['schedules', user.id], queryFn: () => api<Schedule[]>(`/users/${user.id}/schedules`) });
  const keys = [['schedules'], ['users'], ['overtime']];
  const save = useApiMutation((v: { validFrom: string; weeklyHours: number }) => api(`/users/${user.id}/schedules/${v.validFrom}`, { method: 'PUT', body: { weeklyHours: v.weeklyHours } }), keys);
  const del = useApiMutation((validFrom: string) => api(`/users/${user.id}/schedules/${validFrom}`, { method: 'DELETE' }), keys);
  return (
    <div className="sub">
      <h3>Sollzeit-Verlauf (Wochenstunden)</h3>
      <table>
        <tbody>
          {list.data?.map((s, i) => (
            <tr key={s.validFrom}>
              <td>{i === 0 ? 'ab Eintritt, ' : ''}gültig ab {dateDE(s.validFrom)}</td>
              <td className="num"><strong>{s.weeklyHours} Std./Woche</strong></td>
              <td>{(list.data?.length ?? 0) > 1 && <button className="link danger" onClick={() => confirm('Eintrag löschen?') && del.mutate(s.validFrom)}>Löschen</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="row wrap" onSubmit={(e) => { const f = formData(e); save.mutate({ validFrom: f.validFrom!, weeklyHours: Number(f.weeklyHours) }); e.currentTarget.reset(); }}>
        <Field label="Neu ab"><input name="validFrom" type="date" required /></Field>
        <Field label="Wochenstunden"><input name="weeklyHours" type="number" step="0.5" min="0" max="80" required /></Field>
        <button className="btn">Hinzufügen / ändern</button>
      </form>
      <p className="muted small">Wirkt auf das Soll im Überstundenkonto ab dem jeweiligen Datum. Ein bestehendes Datum wird überschrieben.</p>
      <ErrorMsg error={save.error ?? del.error} />
    </div>
  );
}

function Entitlements({ user }: { user: User }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const bal = useQuery({ queryKey: ['balance', year, user.id], queryFn: () => api<Balance>(`/absences/balance?year=${year}&userId=${user.id}`) });
  const save = useApiMutation((v: { days: number; carryover: number }) => api(`/users/${user.id}/entitlements/${year}`, { method: 'PUT', body: v }), [['balance']]);
  return (
    <div className="sub">
      <h3>Urlaubsanspruch</h3>
      <YearPicker year={year} setYear={setYear} />
      <form key={`${user.id}-${year}-${bal.data?.entitlement}-${bal.data?.carryover}`} className="row wrap" onSubmit={(e) => { const f = formData(e); save.mutate({ days: Number(f.days), carryover: Number(f.carryover) }); }}>
        <Field label="Tage"><input name="days" type="number" step="0.5" min="0" defaultValue={bal.data?.entitlement ?? 30} /></Field>
        <Field label="Resturlaub Vorjahr"><input name="carryover" type="number" step="0.5" min="0" defaultValue={bal.data?.carryover ?? 0} /></Field>
        <button className="btn">Speichern</button>
        <span className="muted">genommen {bal.data?.taken ?? 0} · beantragt {bal.data?.pending ?? 0} · übrig {bal.data?.remaining ?? 0}</span>
      </form>
      <ErrorMsg error={save.error} />
    </div>
  );
}

function Projects() {
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => api<Customer[]>('/customers') });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/projects') });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const [rateFor, setRateFor] = useState<Project | null>(null);
  const keys = [['customers'], ['projects']];
  const addCustomer = useApiMutation((v: object) => post('/customers', v), keys);
  const addProject = useApiMutation((v: object) => post('/projects', v), keys);
  const patchCustomer = useApiMutation((v: { id: string; body: object }) => api(`/customers/${v.id}`, { method: 'PATCH', body: v.body }), keys);
  const patchProject = useApiMutation((v: { id: string; body: object }) => api(`/projects/${v.id}`, { method: 'PATCH', body: v.body }), keys);

  return (
    <>
      <Card title="Kunden">
        <form className="row wrap" onSubmit={(e) => { const f = formData(e); addCustomer.mutate({ name: f.name, number: f.number || null, hourlyRateCents: cents(f.rate) ?? 0 }); e.currentTarget.reset(); }}>
          <input name="name" placeholder="Name" required className="grow" />
          <input name="number" placeholder="Kundennr." size={10} />
          <input name="rate" placeholder="Stundensatz €" size={10} inputMode="decimal" />
          <button className="btn primary">Kunde anlegen</button>
        </form>
        <ErrorMsg error={addCustomer.error ?? patchCustomer.error} />
        <table>
          <thead><tr><th>Kunde</th><th>Nr.</th><th className="num">Stundensatz</th><th /></tr></thead>
          <tbody>
            {customers.data?.map((c) => (
              <tr key={c.id} className={c.active ? '' : 'inactive'}>
                <td>{c.name}</td><td>{c.number}</td>
                <td className="num">
                  <input className="inline" defaultValue={(c.hourlyRateCents / 100).toFixed(2).replace('.', ',')} size={8}
                    onBlur={(e) => { const v = cents(e.target.value); if (v !== null && v !== c.hourlyRateCents) patchCustomer.mutate({ id: c.id, body: { hourlyRateCents: v } }); }} /> €/h
                </td>
                <td><button className="link" onClick={() => patchCustomer.mutate({ id: c.id, body: { active: !c.active } })}>{c.active ? 'Archivieren' : 'Reaktivieren'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card title="Projekte">
        <form className="row wrap" onSubmit={(e) => { const f = formData(e); addProject.mutate({ customerId: f.customerId, name: f.name, hourlyRateCents: cents(f.rate), billable: f.billable === 'on' }); e.currentTarget.reset(); }}>
          <select name="customerId" required defaultValue="">
            <option value="" disabled>Kunde …</option>
            {customers.data?.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <input name="name" placeholder="Projektname" required className="grow" />
          <input name="rate" placeholder="Satz € (leer = Kunde)" size={14} inputMode="decimal" />
          <label className="check"><input type="checkbox" name="billable" defaultChecked /> abrechenbar</label>
          <button className="btn primary">Projekt anlegen</button>
        </form>
        <ErrorMsg error={addProject.error ?? patchProject.error} />
        <table>
          <thead><tr><th>Projekt</th><th>Kunde</th><th className="num">Satz</th><th>Abr.</th><th /></tr></thead>
          <tbody>
            {projects.data?.map((p) => (
              <tr key={p.id} className={p.active ? '' : 'inactive'}>
                <td>{p.name}</td><td>{p.customerName}</td>
                <td className="num">{p.hourlyRateCents != null ? eur(p.hourlyRateCents) : <span className="muted">{eur(p.customerRateCents ?? 0)} (Kunde)</span>}</td>
                <td>{p.billable ? 'ja' : 'nein'}</td>
                <td className="nowrap">
                  <button className="link" onClick={() => setRateFor(p)}>Mitarbeitersätze</button>{' '}
                  <button className="link" onClick={() => patchProject.mutate({ id: p.id, body: { active: !p.active } })}>{p.active ? 'Archivieren' : 'Reaktivieren'}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {rateFor && <UserRates project={rateFor} users={users.data ?? []} close={() => setRateFor(null)} />}
    </>
  );
}

function UserRates({ project, users, close }: { project: Project; users: User[]; close: () => void }) {
  const rates = useQuery({ queryKey: ['rates', project.id], queryFn: () => api<{ userId: string; rateCents: number }[]>(`/projects/${project.id}/rates`) });
  const set = useApiMutation((v: { userId: string; rateCents: number }) => api(`/projects/${project.id}/rates/${v.userId}`, { method: 'PUT', body: { rateCents: v.rateCents } }), [['rates']]);
  const del = useApiMutation((userId: string) => api(`/projects/${project.id}/rates/${userId}`, { method: 'DELETE' }), [['rates']]);
  return (
    <Card title={`Mitarbeitersätze – ${project.customerName} › ${project.name}`} actions={<button className="btn" onClick={close}>Schließen</button>}>
      <p className="muted">Überschreibt den Projekt- bzw. Kundensatz für neue Zeiteinträge. Bestehende Einträge behalten ihren Satz.</p>
      <table>
        <tbody>
          {users.filter((u) => u.active).map((u) => {
            const r = rates.data?.find((x) => x.userId === u.id);
            return (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td className="num">
                  <input key={r?.rateCents ?? 'none'} className="inline" size={8} placeholder="–" defaultValue={r ? (r.rateCents / 100).toFixed(2).replace('.', ',') : ''}
                    onBlur={(e) => { const v = cents(e.target.value); if (v === null) { if (r) del.mutate(u.id); } else if (v !== r?.rateCents) set.mutate({ userId: u.id, rateCents: v }); }} /> €/h
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <ErrorMsg error={set.error ?? del.error} />
    </Card>
  );
}

function Holidays() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [state, setState] = useState('NW');
  const list = useQuery({ queryKey: ['holidays', year, state, 'admin'], queryFn: () => api<Holiday[]>(`/holidays?year=${year}&state=${state}`) });
  const add = useApiMutation((v: object) => post('/holidays/company', v), [['holidays'], ['preview']]);
  const del = useApiMutation((id: string) => api(`/holidays/company/${id}`, { method: 'DELETE' }), [['holidays'], ['preview']]);
  return (
    <>
      <Card title="Feiertage" actions={<div className="row"><StateSelect value={state} onChange={setState} /><YearPicker year={year} setYear={setYear} /></div>}>
        <table>
          <tbody>
            {list.data?.map((h) => (
              <tr key={h.date + h.name}>
                <td>{dateDE(h.date)}</td><td>{h.name}</td>
                <td>{h.kind === 'company' ? <><span className="badge pending">betrieblich</span> <button className="link danger" onClick={() => del.mutate(h.id!)}>Entfernen</button></> : <span className="muted">gesetzlich</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">Regional begrenzte Feiertage (z. B. Mariä Himmelfahrt in Teilen Bayerns, Augsburger Friedensfest) sind nicht enthalten – dafür bitte betriebliche freie Tage nutzen.</p>
      </Card>
      <Card title="Betrieblichen freien Tag eintragen (gilt für alle, z. B. Brückentag)">
        <form className="row wrap" onSubmit={(e) => { const f = formData(e); add.mutate({ date: f.date, name: f.name }); e.currentTarget.reset(); }}>
          <input name="date" type="date" required />
          <input name="name" placeholder="Bezeichnung, z. B. Brückentag" required className="grow" />
          <button className="btn primary">Hinzufügen</button>
        </form>
        <ErrorMsg error={add.error ?? del.error} />
      </Card>
    </>
  );
}

function Services() {
  const list = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/services') });
  const add = useApiMutation((name: string) => post('/services', { name }), [['services']]);
  const patch = useApiMutation((v: { id: string; body: object }) => api(`/services/${v.id}`, { method: 'PATCH', body: v.body }), [['services'], ['entries'], ['summary']]);
  return (
    <Card title="Leistungen">
      <p className="muted">Eine Leistung (z. B. „Entwicklung“, „Beratung“) wird je Zeiteintrag gewählt und kann in den Berichten ausgewertet werden. Archivierte Leistungen bleiben in alten Einträgen erhalten.</p>
      <form className="row wrap" onSubmit={(e) => { const f = formData(e); add.mutate(f.name!); e.currentTarget.reset(); }}>
        <input name="name" placeholder="Neue Leistung" required maxLength={80} className="grow" />
        <button className="btn primary">Anlegen</button>
      </form>
      <ErrorMsg error={add.error ?? patch.error} />
      <table>
        <thead><tr><th>Name</th><th>Status</th><th /></tr></thead>
        <tbody>
          {list.data?.map((sv) => (
            <tr key={sv.id} className={sv.active ? '' : 'inactive'}>
              <td>
                <input className="inline wide" defaultValue={sv.name} maxLength={80}
                  onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== sv.name) patch.mutate({ id: sv.id, body: { name: v } }); else e.target.value = sv.name; }} />
              </td>
              <td>{sv.active ? 'aktiv' : 'archiviert'}</td>
              <td><button className="link" onClick={() => patch.mutate({ id: sv.id, body: { active: !sv.active } })}>{sv.active ? 'Archivieren' : 'Reaktivieren'}</button></td>
            </tr>
          ))}
          {list.data?.length === 0 && <tr><td colSpan={3} className="muted">Noch keine Leistungen angelegt.</td></tr>}
        </tbody>
      </table>
    </Card>
  );
}

function SettingsTab() {
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const save = useApiMutation((body: Partial<Settings>) => api('/settings', { method: 'PUT', body }), [['settings'], ['entries']]);
  const st = q.data;
  if (!st) return null;
  const endOfPrevMonth = () => { const d = new Date(); return localISODate(new Date(d.getFullYear(), d.getMonth(), 0)); };
  const lockDate = st.effectiveLockedUntil ? new Date(st.effectiveLockedUntil + 'T00:00:00').toLocaleDateString('de-DE') : null;
  return (
    <>
      <Card title="Zeiträume sperren">
        <p>
          {lockDate ? <>Aktuell gesperrt: alle Zeiten <strong>bis einschließlich {lockDate}</strong>.</> : <>Aktuell ist <strong>kein Zeitraum gesperrt</strong>.</>}
          {' '}Gesperrte Zeiten können weder angelegt noch geändert oder gelöscht werden (auch nicht durch Verschieben).
        </p>
        <form key={st.lockedUntil ?? 'none'} className="row wrap" onSubmit={(e) => { const f = formData(e); save.mutate({ lockedUntil: f.lockedUntil || null }); }}>
          <Field label="Manuell sperren bis einschließlich"><input name="lockedUntil" type="date" defaultValue={st.lockedUntil ?? ''} /></Field>
          <button className="btn primary">Speichern</button>
          <button type="button" className="btn" onClick={() => save.mutate({ lockedUntil: endOfPrevMonth() })}>Bis Ende Vormonat sperren</button>
          <button type="button" className="btn" disabled={!st.lockedUntil} onClick={() => save.mutate({ lockedUntil: null })}>Manuelle Sperre aufheben</button>
        </form>
        <hr />
        <label className="check">
          <input type="checkbox" checked={st.autoLockEnabled} onChange={(e) => save.mutate({ autoLockEnabled: e.target.checked })} /> Vormonat automatisch sperren
        </label>
        <form key={st.autoLockAfterDays} className="row wrap" onSubmit={(e) => { const f = formData(e); save.mutate({ autoLockAfterDays: Number(f.days) }); }}>
          <Field label="… ab dem Tag des Folgemonats (1–28)"><input name="days" type="number" min={1} max={28} defaultValue={st.autoLockAfterDays} disabled={!st.autoLockEnabled} /></Field>
          <button className="btn" disabled={!st.autoLockEnabled}>Übernehmen</button>
        </form>
        <p className="muted small">Beispiel „5“: Der Oktober ist ab dem 5. November gesperrt. Es gilt immer das spätere Datum aus manueller und automatischer Sperre.</p>
        <label className="check">
          <input type="checkbox" checked={st.chefBypassLock} onChange={(e) => save.mutate({ chefBypassLock: e.target.checked })} /> Chef darf gesperrte Zeiträume trotzdem bearbeiten
        </label>
        <ErrorMsg error={save.error} />
      </Card>
      <Card title="Zeiterfassung">
        <label className="check">
          <input type="checkbox" checked={st.serviceRequired} onChange={(e) => save.mutate({ serviceRequired: e.target.checked })} /> Leistung ist bei jedem Zeiteintrag Pflicht
        </label>
      </Card>
    </>
  );
}

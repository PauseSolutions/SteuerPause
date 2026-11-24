import { useQuery } from '@tanstack/react-query';
import { Archive, Building2, Pencil, Plus, RotateCcw, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { api, dateDE, eur, localISODate, roleLabel, type Balance, type Customer, type Holiday, type Me, type Project, type Role, type Schedule, type Settings, type User } from '../api';
import { Card, DateField, ErrorMsg, Field, formData, post, useApiMutation } from '../ui';
import { YearPicker } from './Absences';

interface StateInfo { code: string; name: string }
const cents = (v: string | undefined) => (v && v.trim() ? Math.round(parseFloat(v.replace(',', '.')) * 100) : null);
const money = (c: number) => (c / 100).toFixed(2).replace('.', ',');
const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

export type AdminTab = 'users' | 'projects' | 'holidays' | 'settings';

export function AdminPage({ me, tab }: { me: Me; tab: AdminTab }) {
  return (
    <>
      {tab === 'users' && <Users me={me} />}
      {tab === 'projects' && <Projects />}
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

/* ====================== Mitarbeiter ====================== */
function Users({ me }: { me: Me }) {
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const states = useQuery({ queryKey: ['states'], queryFn: () => api<StateInfo[]>('/states'), staleTime: Infinity });
  const [editId, setEditId] = useState<string | 'new' | null>(null);
  const edit = users.data?.find((u) => u.id === editId);
  const save = useApiMutation(
    (v: { id?: string; body: Record<string, unknown> }) => (v.id ? api(`/users/${v.id}`, { method: 'PATCH', body: v.body }) : post('/users', v.body)),
    [['users'], ['me'], ['holidays']],
    () => setEditId(null),
  );
  const stateName = (c: string) => states.data?.find((s) => s.code === c)?.name ?? c;

  return (
    <>
      <Card
        title={`Mitarbeiter (${users.data?.length ?? 0})`}
        actions={<button className="btn primary" onClick={() => setEditId('new')}><UserPlus size={16} /> Neuer Mitarbeiter</button>}
      >
        <div style={{ margin: '0 -1.35rem -1.15rem' }}>
          {users.data?.map((u) => (
            <div key={u.id} className={`user-row ${u.active ? '' : 'inactive'}`}>
              <span className="avatar">{initials(u.name)}</span>
              <div className="who"><strong>{u.name}{u.id === me.id && <span className="muted"> (du)</span>}</strong><span>{u.email}</span></div>
              <span className={`badge ${u.role === 'chef' ? 'brand' : ''}`}>{roleLabel[u.role]}</span>
              {!u.active && <span className="badge cancelled">inaktiv</span>}
              <span className="muted small" style={{ minWidth: '12rem' }}>{stateName(u.state)} · {u.weeklyHours} Std./Woche</span>
              <button className="btn sm" onClick={() => setEditId(u.id)}><Pencil size={14} /> Bearbeiten</button>
            </div>
          ))}
        </div>
      </Card>

      {editId && (
        <Card title={edit ? `${edit.name} bearbeiten` : 'Neuer Mitarbeiter'}>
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
                  // Das eigene Konto kann nicht deaktiviert werden (Checkbox ist dort gesperrt und wird nicht mitgesendet)
                  ...(edit ? { active: edit.id === me.id ? true : f.active === 'on' } : { weeklyHours: Number(f.weeklyHours), vacationDays: Number(f.vacationDays) }),
                  ...(f.password ? { password: f.password } : {}),
                },
              });
            }}
          >
            <Field label="Name"><input name="name" required defaultValue={edit?.name} /></Field>
            <Field label="E-Mail"><input name="email" type="email" required defaultValue={edit?.email} /></Field>
            <Field label="Rolle">
              <select name="role" defaultValue={edit?.role ?? 'ma'}>
                {(Object.keys(roleLabel) as Role[]).map((r) => <option key={r} value={r}>{roleLabel[r]}</option>)}
              </select>
            </Field>
            <Field label="Bundesland (für Feiertage)"><StateSelect name="state" defaultValue={edit?.state ?? 'NW'} /></Field>
            {!edit && <Field label="Wochenstunden (Sollzeit)"><input name="weeklyHours" type="number" step="0.5" min="0" max="80" required defaultValue={40} /></Field>}
            {!edit && <Field label="Urlaubstage pro Jahr"><input name="vacationDays" type="number" step="0.5" min="0" max="366" required defaultValue={30} /></Field>}
            <Field label="Eintrittsdatum (Start Überstundenkonto)"><DateField name="employmentStart" required value={edit?.employmentStart ?? localISODate(new Date())} /></Field>
            <Field label="Anfangssaldo Überstunden (h)"><input name="openingOvertimeHours" type="text" inputMode="decimal" defaultValue={String(edit?.openingOvertimeHours ?? 0).replace('.', ',')} /></Field>
            <Field label={edit ? 'Neues Passwort (leer = unverändert)' : 'Passwort (min. 10 Zeichen)'}>
              <input name="password" type="password" minLength={10} required={!edit} autoComplete="new-password" />
            </Field>
            {edit && (
              <label className="switch" style={{ alignSelf: 'end', paddingBottom: '0.5rem' }}>
                <input type="checkbox" name="active" defaultChecked={edit.active} disabled={edit.id === me.id} />
                <span>Aktiv<small>{edit.id === me.id ? 'Dein eigenes Konto kann nicht deaktiviert werden' : 'Inaktive können sich nicht anmelden'}</small></span>
              </label>
            )}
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
              <td className="num">{(list.data?.length ?? 0) > 1 && <button className="link danger" onClick={() => confirm('Eintrag löschen?') && del.mutate(s.validFrom)}>Löschen</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="row wrap" style={{ marginTop: '0.8rem', alignItems: 'end' }} onSubmit={(e) => { const f = formData(e); save.mutate({ validFrom: f.validFrom!, weeklyHours: Number(f.weeklyHours) }); }}>
        <Field label="Neu ab"><DateField name="validFrom" required /></Field>
        <Field label="Wochenstunden"><input name="weeklyHours" type="number" step="0.5" min="0" max="80" required style={{ width: 120 }} /></Field>
        <button className="btn"><Plus size={15} /> Hinzufügen / ändern</button>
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
      <div className="card-head"><h3>Urlaubsanspruch</h3><YearPicker year={year} setYear={setYear} /></div>
      <form key={`${user.id}-${year}-${bal.data?.entitlement}-${bal.data?.carryover}`} className="row wrap" style={{ alignItems: 'end' }} onSubmit={(e) => { const f = formData(e); save.mutate({ days: Number(f.days), carryover: Number(f.carryover) }); }}>
        <Field label="Tage"><input name="days" type="number" step="0.5" min="0" defaultValue={bal.data?.entitlement ?? 30} style={{ width: 120 }} /></Field>
        <Field label="Resturlaub Vorjahr"><input name="carryover" type="number" step="0.5" min="0" defaultValue={bal.data?.carryover ?? 0} style={{ width: 140 }} /></Field>
        <button className="btn">Speichern</button>
        <span className="muted">genommen {bal.data?.taken ?? 0} · beantragt {bal.data?.pending ?? 0} · übrig {bal.data?.remaining ?? 0}</span>
      </form>
      <ErrorMsg error={save.error} />
    </div>
  );
}

/* ====================== Kunden & Projekte ====================== */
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
      <Card title="Neuer Kunde">
        <form className="row wrap" style={{ marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); addCustomer.mutate({ name: f.name, number: f.number || null, hourlyRateCents: cents(f.rate) ?? 0 }); e.currentTarget.reset(); }}>
          <input name="name" placeholder="Kundenname" required className="grow" />
          <input name="number" placeholder="Kundennr. (optional)" style={{ width: 170 }} />
          <input name="rate" placeholder="Stundensatz €" inputMode="decimal" style={{ width: 140 }} />
          <button className="btn primary"><Plus size={16} /> Kunde anlegen</button>
        </form>
        <ErrorMsg error={addCustomer.error ?? patchCustomer.error ?? addProject.error ?? patchProject.error} />
      </Card>

      {customers.data?.length === 0 && <div className="card empty"><Building2 size={34} /><strong>Noch keine Kunden</strong><span>Lege oben den ersten Kunden an, danach Projekte darunter.</span></div>}

      {customers.data?.map((c) => {
        const ps = (projects.data ?? []).filter((p) => p.customerId === c.id);
        return (
          <div key={c.id} className={`card flush cust ${c.active ? '' : 'inactive'}`}>
            <div className="cust-head">
              <span className="cust-ico"><Building2 size={20} /></span>
              <div className="cust-name"><strong>{c.name}</strong><span>{c.number ? `Kundennr. ${c.number}` : 'ohne Kundennummer'} · {ps.length} {ps.length === 1 ? 'Projekt' : 'Projekte'}</span></div>
              <label className="row small muted" style={{ gap: '0.4rem' }}>
                Stundensatz
                <input className="inline" size={7} defaultValue={money(c.hourlyRateCents)} aria-label={`Stundensatz ${c.name}`}
                  onBlur={(e) => { const v = cents(e.target.value); if (v !== null && v !== c.hourlyRateCents) patchCustomer.mutate({ id: c.id, body: { hourlyRateCents: v } }); }} /> €/h
              </label>
              <button className="btn sm" onClick={() => patchCustomer.mutate({ id: c.id, body: { active: !c.active } })}>
                {c.active ? <><Archive size={14} /> Archivieren</> : <><RotateCcw size={14} /> Reaktivieren</>}
              </button>
            </div>

            {ps.map((p) => (
              <div key={p.id} className={`proj ${p.active ? '' : 'inactive'}`}>
                <span className="pname">{p.name}</span>
                <label className="row small muted" style={{ gap: '0.4rem' }}>
                  Satz
                  <input className="inline" size={7} placeholder={money(c.hourlyRateCents)} defaultValue={p.hourlyRateCents != null ? money(p.hourlyRateCents) : ''} aria-label={`Stundensatz ${p.name}`}
                    onBlur={(e) => { const v = cents(e.target.value); if (v !== (p.hourlyRateCents ?? null)) patchProject.mutate({ id: p.id, body: { hourlyRateCents: v } }); }} /> €/h
                </label>
                <button className="link" onClick={() => setRateFor(p)}>Mitarbeitersätze</button>
                <button className="link" onClick={() => patchProject.mutate({ id: p.id, body: { active: !p.active } })}>{p.active ? 'Archivieren' : 'Reaktivieren'}</button>
              </div>
            ))}

            {c.active && (
              <form className="proj" onSubmit={(e) => { const f = formData(e); addProject.mutate({ customerId: c.id, name: f.name, hourlyRateCents: cents(f.rate) }); e.currentTarget.reset(); }}>
                <input name="name" placeholder="Neues Projekt …" required className="grow" />
                <input name="rate" placeholder={`Satz € (leer = ${eur(c.hourlyRateCents)})`} inputMode="decimal" style={{ width: 190 }} />
                <button className="btn sm"><Plus size={14} /> Projekt</button>
              </form>
            )}
          </div>
        );
      })}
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
      <p className="muted" style={{ marginTop: 0 }}>Überschreibt den Projekt- bzw. Kundensatz für neue Zeiteinträge. Bestehende Einträge behalten ihren Satz.</p>
      <table>
        <tbody>
          {users.filter((u) => u.active).map((u) => {
            const r = rates.data?.find((x) => x.userId === u.id);
            return (
              <tr key={u.id}>
                <td><span className="row"><span className="avatar sm">{initials(u.name)}</span>{u.name}</span></td>
                <td className="num">
                  <input key={r?.rateCents ?? 'none'} className="inline" size={8} placeholder="–" defaultValue={r ? money(r.rateCents) : ''}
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

/* ====================== Feiertage ====================== */
function Holidays() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [state, setState] = useState('NW');
  const list = useQuery({ queryKey: ['holidays', year, state, 'admin'], queryFn: () => api<Holiday[]>(`/holidays?year=${year}&state=${state}`) });
  const add = useApiMutation((v: object) => post('/holidays/company', v), [['holidays'], ['preview']]);
  const del = useApiMutation((id: string) => api(`/holidays/company/${id}`, { method: 'DELETE' }), [['holidays'], ['preview']]);
  const byMonth = Object.entries(Object.groupBy(list.data ?? [], (h) => h.date.slice(0, 7)));

  return (
    <>
      <Card title="Feiertage" actions={<div className="row"><StateSelect value={state} onChange={setState} /><YearPicker year={year} setYear={setYear} /></div>}>
        {byMonth.map(([ym, items]) => (
          <div key={ym} className="hol-month">
            <h3>{new Date(ym + '-01T00:00:00').toLocaleDateString('de-DE', { month: 'long' })}</h3>
            {items!.map((h) => {
              const d = new Date(h.date + 'T00:00:00');
              return (
                <div key={h.date + h.name} className="hol-row">
                  <div className={`hol-date ${h.kind === 'company' ? 'company' : ''}`}><b>{d.getDate()}</b><span>{d.toLocaleDateString('de-DE', { weekday: 'short' })}</span></div>
                  <strong className="grow">{h.name}</strong>
                  {h.kind === 'company'
                    ? <><span className="badge brand">betrieblich</span><button className="link danger" onClick={() => del.mutate(h.id!)}>Entfernen</button></>
                    : <span className="badge">gesetzlich</span>}
                </div>
              );
            })}
          </div>
        ))}
        <p className="muted small">Regional begrenzte Feiertage (z. B. Mariä Himmelfahrt in Teilen Bayerns, Augsburger Friedensfest) sind nicht enthalten – dafür bitte betriebliche freie Tage nutzen.</p>
      </Card>
      <Card title="Betrieblichen freien Tag eintragen">
        <p className="muted" style={{ marginTop: 0 }}>Gilt für alle Mitarbeiter, z. B. ein Brückentag oder Betriebsferien. Der Tag zählt nicht als Urlaub und senkt das Soll.</p>
        <form className="row wrap" style={{ marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); add.mutate({ date: f.date, name: f.name }); e.currentTarget.reset(); }}>
          <div style={{ width: 170 }}><DateField name="date" required label="Datum" /></div>
          <input name="name" placeholder="Bezeichnung, z. B. Brückentag" required className="grow" />
          <button className="btn primary"><Plus size={16} /> Hinzufügen</button>
        </form>
        <ErrorMsg error={add.error ?? del.error} />
      </Card>
    </>
  );
}

/* ====================== Allgemein & Sperren ====================== */
function SettingsTab() {
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const save = useApiMutation((body: Partial<Settings>) => api('/settings', { method: 'PUT', body }), [['settings'], ['entries'], ['sicknotes'], ['absences'], ['team']]);
  const st = q.data;
  if (!st) return null;
  const lockDate = st.effectiveLockedUntil ? new Date(st.effectiveLockedUntil + 'T00:00:00').toLocaleDateString('de-DE') : null;
  const limited = st.pastDaysLimit !== null;
  const sickOn = st.sickNoteAfterDays !== null;

  return (
    <>
      <Card title="Zeiträume sperren">
        <div className="settings-block">
          <p>
            {lockDate ? <>Aktuell gesperrt: alle Zeiten <strong>bis einschließlich {lockDate}</strong>.</> : <>Aktuell ist <strong>kein Zeitraum gesperrt</strong>.</>}
            {' '}Gesperrte Zeiten können weder angelegt noch geändert, gelöscht oder verschoben werden.
          </p>
        </div>

        <div className="settings-block">
          <h3>Rückwirkend erfassen</h3>
          <label className="switch">
            <input type="checkbox" checked={limited} onChange={(e) => save.mutate({ pastDaysLimit: e.target.checked ? 7 : null })} />
            <span>Zeiten nur begrenzt in die Vergangenheit erlauben<small>Ältere Zeiten sind gesperrt – die Grenze wandert jeden Tag mit.</small></span>
          </label>
          <form key={String(st.pastDaysLimit)} className="row wrap" style={{ alignItems: 'end', marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); save.mutate({ pastDaysLimit: Number(f.days) }); }}>
            <Field label="Höchstens … Tage rückwirkend (0 = nur heute)">
              <input name="days" type="number" min={0} max={3650} required defaultValue={st.pastDaysLimit ?? 7} disabled={!limited} style={{ width: 120 }} />
            </Field>
            <button className="btn" disabled={!limited}>Übernehmen</button>
          </form>
          <p className="muted small">Beispiel „7“: Heute und die 7 Tage davor sind bearbeitbar, alles davor ist gesperrt.</p>
        </div>

        <div className="settings-block">
          <h3>Zusätzlich fest sperren (z. B. abgerechnete Monate)</h3>
          <form key={st.lockedUntil ?? 'none'} className="row wrap" style={{ alignItems: 'end', marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); save.mutate({ lockedUntil: f.lockedUntil || null }); }}>
            <Field label="Gesperrt bis einschließlich"><div style={{ width: 170 }}><DateField name="lockedUntil" value={st.lockedUntil ?? ''} label="Gesperrt bis" /></div></Field>
            <button className="btn primary">Speichern</button>
            <button type="button" className="btn" disabled={!st.lockedUntil} onClick={() => save.mutate({ lockedUntil: null })}>Sperre aufheben</button>
          </form>
          <p className="muted small">Es gilt immer das spätere Datum aus Rückwirkungsgrenze und fester Sperre.</p>
        </div>

        <div className="settings-block">
          <label className="switch">
            <input type="checkbox" checked={st.chefBypassLock} onChange={(e) => save.mutate({ chefBypassLock: e.target.checked })} />
            <span>Chef darf gesperrte Zeiträume trotzdem bearbeiten<small>Mitarbeiter bleiben immer gesperrt.</small></span>
          </label>
        </div>
        <ErrorMsg error={save.error} />
      </Card>

      <Card title="Krankmeldung">
        <div className="settings-block">
          <label className="switch">
            <input type="checkbox" checked={sickOn} onChange={(e) => save.mutate({ sickNoteAfterDays: e.target.checked ? 3 : null })} />
            <span>Ärztliche Krankschreibung ab einer bestimmten Dauer verlangen<small>Mitarbeiter melden sich krank (rot für alle sichtbar). Dauert es länger, sieht der Chef, dass eine Krankschreibung nötig ist, und bestätigt den Eingang.</small></span>
          </label>
          <form key={String(st.sickNoteAfterDays)} className="row wrap" style={{ alignItems: 'end', marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); save.mutate({ sickNoteAfterDays: Number(f.days) }); }}>
            <Field label="Krankschreibung nötig, wenn länger als … Kalendertage">
              <input name="days" type="number" min={1} max={30} required defaultValue={st.sickNoteAfterDays ?? 3} disabled={!sickOn} style={{ width: 120 }} />
            </Field>
            <button className="btn" disabled={!sickOn}>Übernehmen</button>
          </form>
          <p className="muted small">Beispiel „3“: Ab dem 4. Krankheitstag ist eine Krankschreibung nötig. Zusammenhängende Meldungen (auch über Wochenenden/Feiertage hinweg) zählen als eine Krankheit.</p>
        </div>
      </Card>
    </>
  );
}

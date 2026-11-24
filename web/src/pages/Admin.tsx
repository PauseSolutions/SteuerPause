import { useQuery } from '@tanstack/react-query';
import { FolderKanban, Info, Pencil, Plus, Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { api, hoursLabel, localISODate, roleLabel, type Balance, type Entitlement, type Holiday, type Me, type Project, type Role, type Schedule, type Settings, type User } from '../api';
import { Card, ConfirmDialog, DateField, ErrorMsg, Field, SaveBar, formData, post, useApiMutation } from '../ui';
import { YearPicker } from './Absences';

interface StateInfo { code: string; name: string }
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
              <span className="muted small" style={{ minWidth: '12rem' }}>{stateName(u.state)} · {hoursLabel(u)}</span>
              <button className="btn sm" onClick={() => setEditId(u.id)}><Pencil size={14} /> Bearbeiten</button>
            </div>
          ))}
        </div>
      </Card>
      {editId === 'new' && <UserForm key="new" me={me} onClose={() => setEditId(null)} />}
      {edit && <UserEditor key={edit.id} me={me} user={edit} onClose={() => setEditId(null)} />}
    </>
  );
}

/** Lädt Sollzeit-Verlauf und Urlaubsansprüche, dann erscheint das Formular (damit „ein Speichern“ alles kennt) */
function UserEditor({ me, user, onClose }: { me: Me; user: User; onClose: () => void }) {
  const scheds = useQuery({ queryKey: ['schedules', user.id], queryFn: () => api<Schedule[]>(`/users/${user.id}/schedules`) });
  const ents = useQuery({ queryKey: ['entitlements', user.id], queryFn: () => api<Entitlement[]>(`/users/${user.id}/entitlements`) });
  if (!scheds.data || !ents.data) return <Card><p className="muted" style={{ margin: 0 }}>Lädt …</p></Card>;
  return <UserForm me={me} user={user} schedules={scheds.data} entitlements={ents.data} onClose={onClose} />;
}

interface SchedRow { validFrom: string; kind: 'weekly' | 'monthly'; hours: string }
interface EntRow { year: number; days: string; carryover: string }

/** Ein Formular, ein Speichern: Stammdaten + Sollzeit-Verlauf + Urlaubsansprüche */
function UserForm({ me, user, schedules, entitlements, onClose }: { me: Me; user?: User; schedules?: Schedule[]; entitlements?: Entitlement[]; onClose: () => void }) {
  const thisYear = new Date().getFullYear();
  const [rows, setRows] = useState<SchedRow[]>(() => (schedules ?? []).map((s) => ({ validFrom: s.validFrom, kind: s.monthlyHours != null ? 'monthly' : 'weekly', hours: String(s.monthlyHours ?? s.weeklyHours ?? 40) })));
  const [ent, setEnt] = useState<EntRow[]>(() => {
    const list = (entitlements ?? []).map((e) => ({ year: e.year, days: String(e.days), carryover: String(e.carryover) }));
    return user && !list.some((e) => e.year === thisYear) ? [...list, { year: thisYear, days: '30', carryover: '0' }].sort((a, b) => a.year - b.year) : list;
  });
  const bal = useQuery({ queryKey: ['balance', thisYear, user?.id], enabled: !!user, queryFn: () => api<Balance>(`/absences/balance?year=${thisYear}&userId=${user!.id}`) });
  const self = user?.id === me.id;

  const save = useApiMutation(
    (body: Record<string, unknown>) => (user ? api(`/users/${user.id}`, { method: 'PATCH', body }) : post('/users', body)),
    [['users'], ['schedules'], ['entitlements'], ['balance'], ['overtime'], ['holidays'], ['team']],
    onClose,
  );
  const setRow = (i: number, patch: Partial<SchedRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const setEntRow = (i: number, patch: Partial<EntRow>) => setEnt((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <Card title={user ? `${user.name} bearbeiten` : 'Neuer Mitarbeiter'}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const f = formData(e);
          save.mutate({
            name: f.name, email: f.email, role: f.role ?? user?.role ?? 'ma', state: f.state,
            employmentStart: f.employmentStart,
            openingOvertimeHours: Number((f.openingOvertimeHours || '0').replace(',', '.')),
            ...(f.password ? { password: f.password } : {}),
            ...(user
              ? {
                  active: self ? true : f.active === 'on', // das eigene Konto bleibt immer aktiv
                  schedules: [...rows].sort((a, b) => a.validFrom.localeCompare(b.validFrom)).map((r) => ({ validFrom: r.validFrom, ...(r.kind === 'monthly' ? { monthlyHours: Number(r.hours.replace(',', '.')) } : { weeklyHours: Number(r.hours.replace(',', '.')) }) })),
                  entitlements: ent.map((r) => ({ year: r.year, days: Number(r.days.replace(',', '.')), carryover: Number(r.carryover.replace(',', '.')) })),
                }
              : { ...(f.hoursKind === 'monthly' ? { monthlyHours: Number(f.hours) } : { weeklyHours: Number(f.hours) }), vacationDays: Number(f.vacationDays) }),
          });
        }}
      >
        <div className="form two">
          <Field label="Name"><input name="name" required defaultValue={user?.name} /></Field>
          <Field label="E-Mail"><input name="email" type="email" required defaultValue={user?.email} /></Field>
          <Field label="Rolle">
            <select name="role" defaultValue={user?.role ?? 'ma'} disabled={self}>
              {(Object.keys(roleLabel) as Role[]).map((r) => <option key={r} value={r}>{roleLabel[r]}</option>)}
            </select>
          </Field>
          <Field label="Bundesland (für Feiertage)"><StateSelect name="state" defaultValue={user?.state ?? 'NW'} /></Field>
          <Field label="Eintrittsdatum (Start Überstundenkonto)"><DateField name="employmentStart" required value={user?.employmentStart ?? localISODate(new Date())} /></Field>
          <Field label="Anfangssaldo Überstunden (h)"><input name="openingOvertimeHours" type="text" inputMode="decimal" defaultValue={String(user?.openingOvertimeHours ?? 0).replace('.', ',')} /></Field>
          {!user && (
            <Field label="Sollzeit">
              <div className="row" style={{ margin: 0 }}>
                <select name="hoursKind" defaultValue="weekly" style={{ flex: 1 }}><option value="weekly">pro Woche</option><option value="monthly">pro Monat (Kontingent)</option></select>
                <input name="hours" type="number" step="0.5" min="0" max="300" required defaultValue={40} style={{ width: 100 }} aria-label="Sollstunden" />
              </div>
            </Field>
          )}
          {!user && <Field label="Urlaubstage pro Jahr"><input name="vacationDays" type="number" step="0.5" min="0" max="366" required defaultValue={30} /></Field>}
          <Field label={user ? 'Neues Passwort (leer = unverändert)' : 'Passwort (min. 10 Zeichen)'}>
            <input name="password" type="password" minLength={10} required={!user} autoComplete="new-password" />
          </Field>
          {user && (
            <label className="switch" style={{ alignSelf: 'end', paddingBottom: '0.5rem' }}>
              <input type="checkbox" name="active" defaultChecked={user.active} disabled={self} />
              <span>Aktiv<small>{self ? 'Dein eigenes Konto kann nicht deaktiviert werden' : 'Inaktive können sich nicht anmelden'}</small></span>
            </label>
          )}
        </div>

        {user && (
          <>
            <div className="sub" style={{ marginTop: 0 }}>
              <h3 style={{ marginBottom: '0.7rem' }}>Sollzeit-Verlauf (Wochenstunden)</h3>
              <div className="rows">
                {rows.map((r, i) => (
                  <div key={i} className="row">
                    <span className="lbl">{i === 0 ? 'ab Eintritt' : 'gültig ab'}</span>
                    <DateField required value={r.validFrom} onChange={(v) => setRow(i, { validFrom: v })} label="Gültig ab" />
                    <select value={r.kind} onChange={(e) => setRow(i, { kind: e.target.value as SchedRow['kind'] })} aria-label="Sollzeit pro Woche oder Monat"><option value="weekly">pro Woche</option><option value="monthly">pro Monat</option></select>
                    <input type="number" step="0.5" min="0" max="300" required value={r.hours} onChange={(e) => setRow(i, { hours: e.target.value })} style={{ width: 100 }} aria-label="Sollstunden" /> <span className="muted">Std./{r.kind === 'monthly' ? 'Monat' : 'Woche'}</span>
                    <button type="button" className="icon-btn" title="Zeile entfernen" aria-label="Zeile entfernen" disabled={rows.length <= 1} onClick={() => setRows((l) => l.filter((_, j) => j !== i))}><Trash2 size={17} /></button>
                  </div>
                ))}
              </div>
              <button type="button" className="btn sm" onClick={() => setRows((l) => [...l, { validFrom: '', kind: l.at(-1)?.kind ?? 'weekly', hours: l.at(-1)?.hours ?? '40' }])}><Plus size={14} /> Zeitraum hinzufügen</button>
              <p className="muted small"><strong>Pro Woche</strong>: Soll = Wochenstunden ÷ 5 je Arbeitstag. <strong>Pro Monat</strong> (Kontingent): Das Monatssoll gilt unabhängig von der Wochenverteilung und verteilt sich auf die Arbeitstage des Monats (Eintrittsmonat anteilig). Gilt ab dem jeweiligen Datum, jedes Datum nur einmal.</p>
            </div>

            <div className="sub" style={{ marginTop: 0 }}>
              <h3 style={{ marginBottom: '0.7rem' }}>Urlaubsanspruch</h3>
              <div className="rows">
                {ent.map((r, i) => (
                  <div key={r.year} className="row">
                    <span className="lbl"><strong>{r.year}</strong></span>
                    <input type="number" step="0.5" min="0" max="366" required value={r.days} onChange={(e) => setEntRow(i, { days: e.target.value })} style={{ width: 100 }} aria-label={`Urlaubstage ${r.year}`} /> <span className="muted">Tage</span>
                    <input type="number" step="0.5" min="0" max="366" required value={r.carryover} onChange={(e) => setEntRow(i, { carryover: e.target.value })} style={{ width: 100 }} aria-label={`Resturlaub aus dem Vorjahr ${r.year}`} /> <span className="muted">Rest aus Vorjahr</span>
                  </div>
                ))}
              </div>
              <button type="button" className="btn sm" onClick={() => setEnt((l) => { const y = (l.at(-1)?.year ?? thisYear) + 1; return [...l, { year: y, days: l.at(-1)?.days ?? '30', carryover: '0' }]; })}><Plus size={14} /> Jahr hinzufügen</button>
              <p className="muted small">{bal.data ? `${thisYear}: genommen ${bal.data.taken} · beantragt ${bal.data.pending} · übrig ${bal.data.remaining}` : ''}</p>
            </div>
          </>
        )}
        <SaveBar dirty pending={save.isPending} error={save.error} onReset={onClose} resetLabel="Abbrechen" />
      </form>
    </Card>
  );
}

/* ====================== Projekte ====================== */
function Projects() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/projects') });
  const [draft, setDraft] = useState<Record<string, { name?: string; active?: boolean }>>({});
  const [toDelete, setToDelete] = useState<Project | null>(null);
  const list = projects.data ?? [];
  const eff = (p: Project) => ({ name: draft[p.id]?.name ?? p.name, active: draft[p.id]?.active ?? p.active });
  const changes = list
    .map((p) => ({ id: p.id, ...(eff(p).name !== p.name ? { name: eff(p).name.trim() } : {}), ...(eff(p).active !== p.active ? { active: eff(p).active } : {}) }))
    .filter((c) => Object.keys(c).length > 1);
  const empty = list.some((p) => !eff(p).name.trim());

  const add = useApiMutation((name: string) => post('/projects', { name }), [['projects']]);
  const save = useApiMutation(() => api('/projects', { method: 'PUT', body: { changes } }), [['projects'], ['entries']], () => setDraft({}));
  const remove = useApiMutation(
    (id: string) => api(`/projects/${id}`, { method: 'DELETE' }),
    [['projects'], ['entries'], ['summary']],
    () => { if (toDelete) setDraft((d) => { const { [toDelete.id]: _gone, ...rest } = d; return rest; }); setToDelete(null); },
  );
  const set = (id: string, patch: { name?: string; active?: boolean }) => setDraft((d) => ({ ...d, [id]: { ...d[id], ...patch } }));

  return (
    <>
      <Card title="Neues Projekt">
        <p className="muted" style={{ marginTop: 0 }}>Projekte sind optional. Bei jeder Zeit kann man ein Projekt wählen – Standard ist immer „Kein Projekt“.</p>
        <p className="muted small" style={{ display: 'flex', gap: '0.5rem' }}><Info size={16} style={{ flex: 'none', marginTop: 2 }} /><span><strong>Archiviert</strong> = nicht mehr buchbar, bleibt aber bei alten Zeiten erhalten. <strong>Gelöscht</strong> = Projekt ist komplett weg; bereits gebuchte Zeiten bleiben, erscheinen in Berichten aber als „Name (gelöscht)“.</span></p>
        <form className="row wrap" style={{ marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); add.mutate(f.name!); e.currentTarget.reset(); }}>
          <input name="name" placeholder="Projektname" required maxLength={120} className="grow" />
          <button className="btn primary"><Plus size={16} /> Projekt anlegen</button>
        </form>
        <ErrorMsg error={add.error} />
      </Card>

      <Card title={`Projekte (${list.length})`}>
        {list.length === 0 && <div className="empty"><FolderKanban size={34} /><strong>Noch keine Projekte</strong><span>Das ist in Ordnung – Zeiten lassen sich auch ohne Projekt erfassen.</span></div>}
        <div style={{ margin: '0 -1.35rem -1.15rem' }}>
          {list.map((p) => {
            const e = eff(p);
            return (
              <div key={p.id} className={`user-row ${e.active ? '' : 'inactive'}`}>
                <span className="cust-ico"><FolderKanban size={19} /></span>
                <input className="grow" value={e.name} maxLength={120} aria-label="Projektname" onChange={(ev) => set(p.id, { name: ev.target.value })} />
                {draft[p.id] && (e.name !== p.name || e.active !== p.active) && <span className="pending-note">geändert</span>}
                {!!p.entryCount && <span className="muted small nowrap">{p.entryCount} {p.entryCount === 1 ? 'Zeit' : 'Zeiten'}</span>}
                <label className="switch">
                  <input type="checkbox" checked={e.active} onChange={(ev) => set(p.id, { active: ev.target.checked })} />
                  <span>{e.active ? 'Aktiv' : 'Archiviert'}</span>
                </label>
                <button type="button" className="btn sm ghost-danger" onClick={() => { remove.reset(); setToDelete(p); }}><Trash2 size={14} /> Löschen</button>
              </div>
            );
          })}
        </div>
      </Card>
      {toDelete && (
        <ConfirmDialog title={`Projekt „${toDelete.name}“ löschen?`} confirmLabel="Endgültig löschen" pending={remove.isPending} error={remove.error} onConfirm={() => remove.mutate(toDelete.id)} onCancel={() => setToDelete(null)}>
          <p>Das Projekt wird <strong>endgültig gelöscht</strong>. Es ist danach nirgends mehr auswählbar und auch nicht archiviert.</p>
          {toDelete.entryCount
            ? <p><strong>{toDelete.entryCount} bereits gebuchte {toDelete.entryCount === 1 ? 'Zeit bleibt' : 'Zeiten bleiben'} erhalten</strong> – die Stunden ändern sich nicht. In Berichten erscheinen sie weiter als <strong>„{toDelete.name} (gelöscht)“</strong>.</p>
            : <p>Auf dieses Projekt wurde noch nichts gebucht.</p>}
          <p className="muted small">Wenn du es nur nicht mehr buchen möchtest, ist <strong>Archivieren</strong> die sanftere Wahl.</p>
        </ConfirmDialog>
      )}
      {list.length > 0 && <SaveBar dirty={changes.length > 0 && !empty} pending={save.isPending} error={save.error} onSave={() => save.mutate()} onReset={() => setDraft({})} />}
    </>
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
  if (!q.data) return null;
  return <SettingsForm key={JSON.stringify(q.data)} st={q.data} />;
}

/** Ein Formular für alle Einstellungen – ein Speichern */
function SettingsForm({ st }: { st: Settings }) {
  const init = {
    companyName: st.companyName,
    limitOn: st.pastDaysLimit !== null, limitDays: String(st.pastDaysLimit ?? 7),
    lockedUntil: st.lockedUntil ?? '', bypass: st.chefBypassLock,
    sickOn: st.sickNoteAfterDays !== null, sickDays: String(st.sickNoteAfterDays ?? 3),
  };
  const [d, setD] = useState(init);
  const dirty = JSON.stringify(d) !== JSON.stringify(init);
  const upd = (patch: Partial<typeof init>) => setD((x) => ({ ...x, ...patch }));
  const save = useApiMutation(
    (body: object) => api('/settings', { method: 'PUT', body }),
    [['settings'], ['entries'], ['sicknotes'], ['absences'], ['team']],
  );
  const lockDate = st.effectiveLockedUntil ? new Date(st.effectiveLockedUntil + 'T00:00:00').toLocaleDateString('de-DE') : null;

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({
          companyName: d.companyName.trim(),
          pastDaysLimit: d.limitOn ? Number(d.limitDays) : null,
          lockedUntil: d.lockedUntil || null,
          chefBypassLock: d.bypass,
          sickNoteAfterDays: d.sickOn ? Number(d.sickDays) : null,
        });
      }}
    >
      <Card title="Eigene Firma">
        <div className="settings-block">
          <p className="muted">Die eigene Firma ist bei allen Zeiten automatisch der „Kunde“. Weitere Kunden gibt es nicht; wer möchte, bucht eine Zeit zusätzlich auf ein Projekt.</p>
          <Field label="Firmenname"><input value={d.companyName} required maxLength={120} onChange={(e) => upd({ companyName: e.target.value })} style={{ maxWidth: 420 }} /></Field>
        </div>
      </Card>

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
            <input type="checkbox" checked={d.limitOn} onChange={(e) => upd({ limitOn: e.target.checked })} />
            <span>Zeiten nur begrenzt in die Vergangenheit erlauben<small>Ältere Zeiten sind gesperrt – die Grenze wandert jeden Tag mit.</small></span>
          </label>
          <Field label="Höchstens … Tage rückwirkend (0 = nur heute)">
            <input type="number" min={0} max={3650} required={d.limitOn} value={d.limitDays} disabled={!d.limitOn} onChange={(e) => upd({ limitDays: e.target.value })} style={{ width: 120 }} />
          </Field>
          <p className="muted small">Beispiel „7“: Heute und die 7 Tage davor sind bearbeitbar, alles davor ist gesperrt.</p>
        </div>
        <div className="settings-block">
          <h3>Zusätzlich fest sperren (z. B. abgerechnete Monate)</h3>
          <Field label="Gesperrt bis einschließlich (leer = keine feste Sperre)"><div style={{ width: 170 }}><DateField value={d.lockedUntil} onChange={(v) => upd({ lockedUntil: v })} label="Gesperrt bis" /></div></Field>
          <p className="muted small">Es gilt immer das spätere Datum aus Rückwirkungsgrenze und fester Sperre.</p>
        </div>
        <div className="settings-block">
          <label className="switch">
            <input type="checkbox" checked={d.bypass} onChange={(e) => upd({ bypass: e.target.checked })} />
            <span>Chef darf gesperrte Zeiträume trotzdem bearbeiten<small>Mitarbeiter bleiben immer gesperrt.</small></span>
          </label>
        </div>
      </Card>

      <Card title="Krankmeldung">
        <div className="settings-block">
          <label className="switch">
            <input type="checkbox" checked={d.sickOn} onChange={(e) => upd({ sickOn: e.target.checked })} />
            <span>Ärztliche Krankschreibung ab einer bestimmten Dauer verlangen<small>Mitarbeiter melden sich krank (rot für alle sichtbar). Dauert es länger, sieht der Chef, dass eine Krankschreibung nötig ist, und bestätigt den Eingang.</small></span>
          </label>
          <Field label="Krankschreibung nötig, wenn länger als … Kalendertage">
            <input type="number" min={1} max={30} required={d.sickOn} value={d.sickDays} disabled={!d.sickOn} onChange={(e) => upd({ sickDays: e.target.value })} style={{ width: 120 }} />
          </Field>
          <p className="muted small">Beispiel „3“: Ab dem 4. Krankheitstag ist eine Krankschreibung nötig. Zusammenhängende Meldungen (auch über Wochenenden/Feiertage hinweg) zählen als eine Krankheit.</p>
        </div>
      </Card>

      <SaveBar dirty={dirty} pending={save.isPending} error={save.error} onReset={() => setD(init)} />
    </form>
  );
}

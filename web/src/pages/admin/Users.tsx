import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus, Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, DEFAULT_WORKDAYS, hoursLabel, isPartTime, parseWorkdays, workdaysLabel, localISODate, roleLabel, type Balance, type Entitlement, type Me, type Role, type Schedule, type Settings, type User } from '../../api';
import { TeamTabs } from '../Team';
import { Card, DateField, Field, SaveBar, formData, post, useApiMutation } from '../../ui';

import { initials, StateSelect, WorkdayChips, type StateInfo } from './shared';

/* ====================== Mitarbeiter ====================== */
export function Users({ me }: { me: Me }) {
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const states = useQuery({ queryKey: ['states'], queryFn: () => api<StateInfo[]>('/states'), staleTime: Infinity });
  const [params] = useSearchParams();
  const [editId, setEditId] = useState<string | 'new' | null>(params.get('edit')); // Deep-Link aus der Mitarbeiterseite
  const edit = users.data?.find((u) => u.id === editId);
  const stateName = (c: string) => states.data?.find((s) => s.code === c)?.name ?? c;

  return (
    <>
      <TeamTabs />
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
              <span className="muted small" style={{ minWidth: '12rem' }}>{u.state ? stateName(u.state) : `${stateName(u.effectiveState)} (Firma)`} · {hoursLabel(u)}{isPartTime(u.workdays) ? ` · ${workdaysLabel(u.workdays)}` : ''}</span>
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

interface SchedRow { validFrom: string; kind: 'weekly' | 'monthly'; hours: string; days: string }

interface EntRow { year: number; days: string; carryover: string; auto?: boolean }

/** Ein Formular, ein Speichern: Stammdaten + Sollzeit-Verlauf + Urlaubsansprüche */
function UserForm({ me, user, schedules, entitlements, onClose }: { me: Me; user?: User; schedules?: Schedule[]; entitlements?: Entitlement[]; onClose: () => void }) {
  const thisYear = new Date().getFullYear();
  const settingsQ = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const statesQ = useQuery({ queryKey: ['states'], queryFn: () => api<StateInfo[]>('/states'), staleTime: Infinity });
  const companyStateName = statesQ.data?.find((s) => s.code === settingsQ.data?.companyState)?.name ?? '…';
  const [rows, setRows] = useState<SchedRow[]>(() => (schedules ?? []).map((s) => ({ validFrom: s.validFrom, kind: s.monthlyHours != null ? 'monthly' : 'weekly', hours: String(s.monthlyHours ?? s.weeklyHours ?? 40), days: s.workdays ?? DEFAULT_WORKDAYS })));
  const [newDays, setNewDays] = useState(DEFAULT_WORKDAYS); // Arbeitstage beim Anlegen
  const [ent, setEnt] = useState<EntRow[]>(() => {
    const list = (entitlements ?? []).map((e) => ({ year: e.year, days: String(e.days), carryover: String(e.carryover), auto: e.auto }));
    return user && !list.some((e) => e.year === thisYear) ? [...list, { year: thisYear, days: '30', carryover: '0' }].sort((a, b) => a.year - b.year) : list;
  });
  const bal = useQuery({ queryKey: ['balance', thisYear, user?.id], enabled: !!user, queryFn: () => api<Balance>(`/absences/balance?year=${thisYear}&userId=${user!.id}`) });
  const self = user?.id === me.id;

  const save = useApiMutation(
    (body: Record<string, unknown>) => (user ? api(`/users/${user.id}`, { method: 'PATCH', body }) : post('/users', body)),
    [['users'], ['schedules'], ['entitlements'], ['balance'], ['overtime'], ['holidays'], ['team'], ['workdays'], ['absences']],
    onClose,
  );
  const setRow = (i: number, patch: Partial<SchedRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch, auto: false } : x)));
  const setEntRow = (i: number, patch: Partial<EntRow>) => setEnt((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <Card title={user ? `${user.name} bearbeiten` : 'Neuer Mitarbeiter'}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const f = formData(e);
          save.mutate({
            name: f.name, email: f.email, role: f.role ?? user?.role ?? 'ma', state: f.state || null,
            employmentStart: f.employmentStart,
            openingOvertimeHours: Number((f.openingOvertimeHours || '0').replace(',', '.')),
            ...(f.password ? { password: f.password } : {}),
            ...(user
              ? {
                  active: self ? true : f.active === 'on', // das eigene Konto bleibt immer aktiv
                  schedules: [...rows].sort((a, b) => a.validFrom.localeCompare(b.validFrom)).map((r) => ({ validFrom: r.validFrom, workdays: r.days, ...(r.kind === 'monthly' ? { monthlyHours: Number(r.hours.replace(',', '.')) } : { weeklyHours: Number(r.hours.replace(',', '.')) }) })),
                  entitlements: ent.filter((r) => !r.auto).map((r) => ({ year: r.year, days: Number(r.days.replace(',', '.')), carryover: Number(r.carryover.replace(',', '.')) })),
                }
              : { workdays: newDays, ...(f.hoursKind === 'monthly' ? { monthlyHours: Number(f.hours) } : { weeklyHours: Number(f.hours) }), vacationDays: Number(f.vacationDays) }),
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
          <Field label="Bundesland (für Feiertage)"><StateSelect name="state" defaultValue={user?.state ?? ''} inheritLabel={`Wie die Firma (${companyStateName})`} /></Field>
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
          {!user && <div className="field" style={{ gridColumn: '1 / -1' }} role="group" aria-labelledby="wd-label">{/* kein <label>: sonst würde jeder Tag-Knopf den ganzen Text als Namen bekommen */}<span id="wd-label">Arbeitstage</span><WorkdayChips value={newDays} onChange={setNewDays} /><small className="muted">Bei Teilzeit nur die Tage wählen, an denen die Person arbeitet (z. B. Di–Fr). Urlaub zählt nur an diesen Tagen, die Wochenstunden verteilen sich auf diese Tage.</small></div>}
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
                    <span className="lbl" style={{ marginLeft: '0.4rem' }}>Arbeitstage</span><WorkdayChips value={r.days} onChange={(v) => setRow(i, { days: v })} />
                    <button type="button" className="icon-btn" title="Zeile entfernen" aria-label="Zeile entfernen" disabled={rows.length <= 1} onClick={() => setRows((l) => l.filter((_, j) => j !== i))}><Trash2 size={17} /></button>
                  </div>
                ))}
              </div>
              <button type="button" className="btn sm" onClick={() => setRows((l) => [...l, { validFrom: '', kind: l.at(-1)?.kind ?? 'weekly', hours: l.at(-1)?.hours ?? '40', days: l.at(-1)?.days ?? DEFAULT_WORKDAYS }])}><Plus size={14} /> Zeitraum hinzufügen</button>
              <p className="muted small"><strong>Pro Woche</strong>: Soll = Wochenstunden ÷ Anzahl der Arbeitstage je Arbeitstag (Mo–Fr = ÷ 5, Di–Fr = ÷ 4). An freien Wochentagen gibt es kein Soll – wer dort arbeitet, bekommt Plusstunden. <strong>Pro Monat</strong> (Kontingent): Das Monatssoll gilt unabhängig von der Wochenverteilung und verteilt sich auf die Arbeitstage des Monats (Eintrittsmonat anteilig). Gilt ab dem jeweiligen Datum, jedes Datum nur einmal.</p>
            </div>

            <div className="sub" style={{ marginTop: 0 }}>
              <h3 style={{ marginBottom: '0.3rem' }}>Urlaubsanspruch</h3>
              <p className="muted small" style={{ marginTop: 0 }}>Neue Jahre werden automatisch angelegt: gleicher Anspruch wie im Vorjahr, der Resturlaub des Vorjahres wird übernommen. Nur ändern, wenn es abweicht.</p>
              <div className="rows">
                {ent.map((r, i) => (
                  <div key={r.year} className="row">
                    <span className="lbl"><strong>{r.year}</strong></span>
                    <input type="number" step="0.5" min="0" max="366" required value={r.days} onChange={(e) => setEntRow(i, { days: e.target.value })} style={{ width: 100 }} aria-label={`Urlaubstage ${r.year}`} /> <span className="muted">Tage</span>
                    <input type="number" step="0.5" min="0" max="366" required value={r.carryover} onChange={(e) => setEntRow(i, { carryover: e.target.value })} style={{ width: 100 }} aria-label={`Resturlaub aus dem Vorjahr ${r.year}`} /> <span className="muted">Rest aus Vorjahr</span>
                    {r.auto && <span className="badge" title="Wird automatisch aus dem Vorjahr übernommen: gleicher Anspruch, Resturlaub als Übertrag. Ändern, um das Jahr selbst festzulegen.">automatisch</span>}
                  </div>
                ))}
              </div>
              <button type="button" className="btn sm" onClick={() => setEnt((l) => { const y = (l.at(-1)?.year ?? thisYear) + 1; return [...l, { year: y, days: l.at(-1)?.days ?? '30', carryover: '0' }]; })}><Plus size={14} /> Jahr hinzufügen</button>
              {rows.some((r) => parseWorkdays(r.days).size < 5) && <p className="muted small">Teilzeit: Der Urlaubsanspruch richtet sich nach den Arbeitstagen, anteilig zum Vollzeit-Anspruch (Vollzeit × Arbeitstage ÷ 5, z. B. 30 × 4 ÷ 5 = 24 Tage). Urlaub zählt nur an den Arbeitstagen der Person.</p>}
              <p className="muted small">{bal.data ? `${thisYear}: genommen ${bal.data.taken} · beantragt ${bal.data.pending} · übrig ${bal.data.remaining}` : ''}</p>
            </div>
          </>
        )}
        <SaveBar dirty pending={save.isPending} error={save.error} onReset={onClose} resetLabel="Abbrechen" />
      </form>
    </Card>
  );
}

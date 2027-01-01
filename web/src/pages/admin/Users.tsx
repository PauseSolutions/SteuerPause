import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, dateDE, DEFAULT_WORKDAYS, parseWorkdays, localISODate, roleLabel, type Balance, type Entitlement, type Me, type Role, type Schedule, type Settings, type User } from '../../api';
import { Card, DateField, ErrorMsg, Field, SaveBar, formData, post, useApiMutation, useToast } from '../../ui';

import { StateSelect, WorkdayChips, type StateInfo } from './shared';

/** Lädt Sollzeit-Verlauf und Urlaubsansprüche, dann erscheint das Formular (damit „ein Speichern“ alles kennt) */
export function UserEditor({ me, user, onClose }: { me: Me; user: User; onClose: () => void }) {
  const scheds = useQuery({ queryKey: ['schedules', user.id], queryFn: () => api<Schedule[]>(`/users/${user.id}/schedules`) });
  const ents = useQuery({ queryKey: ['entitlements', user.id], queryFn: () => api<Entitlement[]>(`/users/${user.id}/entitlements`) });
  if (!scheds.data || !ents.data) return <Card><p className="muted" style={{ margin: 0 }}>Lädt …</p></Card>;
  return <UserForm me={me} user={user} schedules={scheds.data} entitlements={ents.data} onClose={onClose} />;
}

interface SchedRow { validFrom: string; kind: 'weekly' | 'monthly' | 'none'; hours: string; days: string; vac: string } // vac: Urlaubs-Wochentage, '' = wie die Arbeitstage

interface EntRow { year: number; days: string; carryover: string; auto?: boolean }

/** Ein Formular, ein Speichern: Stammdaten + Sollzeit-Verlauf + Urlaubsansprüche */
export function UserForm({ me, user, schedules, entitlements, onClose }: { me: Me; user?: User; schedules?: Schedule[]; entitlements?: Entitlement[]; onClose: () => void }) {
  const thisYear = new Date().getFullYear();
  const settingsQ = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const statesQ = useQuery({ queryKey: ['states'], queryFn: () => api<StateInfo[]>('/states'), staleTime: Infinity });
  const companyStateName = statesQ.data?.find((s) => s.code === settingsQ.data?.companyState)?.name ?? '…';
  const [rows, setRows] = useState<SchedRow[]>(() => (schedules ?? []).map((s) => ({ validFrom: s.validFrom, kind: s.workdays === '' ? 'none' : s.monthlyHours != null ? 'monthly' : 'weekly', hours: String(s.workdays === '' ? 40 : (s.monthlyHours ?? s.weeklyHours ?? 40)), days: s.workdays === '' ? DEFAULT_WORKDAYS : (s.workdays ?? DEFAULT_WORKDAYS), vac: s.vacationWeekdays ?? '' })));
  const [newDays, setNewDays] = useState(DEFAULT_WORKDAYS); // Arbeitstage beim Anlegen
  const [newKind, setNewKind] = useState('weekly'); // Sollzeit-Art beim Anlegen
  const [newVac, setNewVac] = useState(''); // Urlaubs-Wochentage beim Anlegen ('' = wie Arbeitstage)
  const [ent, setEnt] = useState<EntRow[]>(() => {
    const list = (entitlements ?? []).map((e) => ({ year: e.year, days: String(e.days), carryover: String(e.carryover), auto: e.auto }));
    return user && !list.some((e) => e.year === thisYear) ? [...list, { year: thisYear, days: '30', carryover: '0' }].sort((a, b) => a.year - b.year) : list;
  });
  const bal = useQuery({ queryKey: ['balance', thisYear, user?.id], enabled: !!user, queryFn: () => api<Balance>(`/absences/balance?year=${thisYear}&userId=${user!.id}`) });
  const self = user?.id === me.id;
  const toast = useToast();
  const [inviteChoice, setInviteChoice] = useState<boolean | null>(null); // neuer Mitarbeiter: Aktivierungs-E-Mail statt Passwort
  const mailOn = !!(settingsQ.data as { mailSender?: string | null } | undefined)?.mailSender;
  const invite = inviteChoice ?? mailOn; // Standard: an, sobald der E-Mail-Versand eingerichtet ist
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<unknown>(null);
  const sendInvite = async () => {
    if (!user) return;
    setInviting(true); setInviteError(null);
    try { const r = await api<{ sentTo: string }>(`/users/${user.id}/activation`, { method: 'POST', body: {} }); toast(`Aktivierungs-E-Mail an ${r.sentTo} gesendet.`); } catch (e) { setInviteError(e); }
    setInviting(false);
  };

  const save = useApiMutation(
    (body: Record<string, unknown>) => (user ? api(`/users/${user.id}`, { method: 'PATCH', body }) : post('/users', body)),
    [['users'], ['schedules'], ['entitlements'], ['balance'], ['overtime'], ['holidays'], ['team'], ['workdays'], ['absences'], ['preview'], ['pending'], ['overview']],
    onClose,
  );
  const setRow = (i: number, patch: Partial<SchedRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const setEntRow = (i: number, patch: Partial<EntRow>) => setEnt((r) => r.map((x, j) => (j === i ? { ...x, ...patch, auto: false } : x)));

  return (
    <Card title={user ? `${user.name} bearbeiten` : 'Neuer Mitarbeiter'}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const f = formData(e);
          save.mutate({
            name: f.name, email: f.email, role: f.role ?? user?.role ?? 'ma', state: f.state || null,
            timeBinding: f.noBinding !== 'on', // Haken = ohne Zeitbindung (z. B. Provision)
            employmentStart: f.employmentStart,
            employmentEnd: f.employmentEnd || null,
            openingOvertimeHours: Number((f.openingOvertimeHours || '0').replace(',', '.')),
            ...(f.password && (user || !invite) ? { password: f.password } : {}),
            ...(!user && invite ? { sendActivation: true } : {}),
            ...(user
              ? {
                  active: self ? true : f.active === 'on', // das eigene Konto bleibt immer aktiv
                  schedules: [...rows].sort((a, b) => a.validFrom.localeCompare(b.validFrom)).map((r) => r.kind === 'none' || r.days === '' ? { validFrom: r.validFrom, weeklyHours: 0, workdays: '' } : ({ validFrom: r.validFrom, workdays: r.days, vacationWeekdays: r.vac || null, ...(r.kind === 'monthly' ? { monthlyHours: Number(r.hours.replace(',', '.')) } : { weeklyHours: Number(r.hours.replace(',', '.')) }) })),
                  entitlements: ent.filter((r) => !r.auto).map((r) => ({ year: r.year, days: Number(r.days.replace(',', '.')), carryover: Number(r.carryover.replace(',', '.')) })),
                }
              : f.hoursKind === 'none' || newDays === '' ? { workdays: '', weeklyHours: 0, vacationDays: 0 } : { workdays: newDays, vacationWeekdays: newVac || null, ...(f.hoursKind === 'monthly' ? { monthlyHours: Number(f.hours) } : { weeklyHours: Number(f.hours) }), vacationDays: Number(f.vacationDays) }),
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
          <Field label="Vertragsende (leer = unbefristet)"><DateField name="employmentEnd" label="Vertragsende" value={user?.employmentEnd ?? ''} /></Field>
          <Field label="Anfangssaldo Überstunden (h)"><input name="openingOvertimeHours" type="text" inputMode="decimal" defaultValue={String(user?.openingOvertimeHours ?? 0).replace('.', ',')} /></Field>
          <label className="switch" style={{ gridColumn: '1 / -1' }}>
            <input type="checkbox" name="noBinding" defaultChecked={user ? user.timeBinding === false : false} />
            <span>Arbeitsvertrag ohne Zeitbindung (z. B. Provision)<small>Die Zeiten werden trotzdem erfasst (gesetzliche bzw. interne Pflicht), es gibt aber kein Soll und keine Überstunden. Die Teamleitung sieht das als Info-Symbol in der Teamübersicht.</small></span>
          </label>
          {!user && (
            <Field label="Sollzeit">
              <div className="row" style={{ margin: 0 }}>
                <select name="hoursKind" value={newKind} onChange={(e) => setNewKind(e.target.value)} style={{ flex: 1 }}><option value="weekly">pro Woche</option><option value="monthly">pro Monat (Kontingent)</option><option value="none">keine Sollzeit (arbeitet nie / Freelancer)</option></select>
                {newKind !== 'none' && <input name="hours" type="number" step="0.01" min="0" max="300" required defaultValue={40} style={{ width: 100 }} aria-label="Sollstunden" />}
              </div>
            </Field>
          )}
          {!user && newKind !== 'none' && <div className="field" style={{ gridColumn: '1 / -1' }} role="group" aria-labelledby="wd-label">{/* kein <label>: sonst würde jeder Tag-Knopf den ganzen Text als Namen bekommen */}<span id="wd-label">Arbeitstage</span><WorkdayChips value={newDays} onChange={setNewDays} /><small className="muted">Bei Teilzeit nur die Tage wählen, an denen die Person arbeitet (z. B. Di–Fr). Urlaub zählt nur an diesen Tagen, die Wochenstunden verteilen sich auf diese Tage. <strong>Kein Tag gewählt</strong> = arbeitet nie (z. B. Freelancer): alle Tage ausgegraut, überall „nicht verfügbar“.</small></div>}
          {!user && newKind !== 'none' && newDays !== '' && (
            <div className="field" style={{ gridColumn: '1 / -1' }}>
              <span>Urlaub zählt auf</span>
              <div className="row wrap" style={{ margin: 0 }}>
                <select aria-label="Urlaub zählt auf" value={newVac ? 'custom' : 'same'} onChange={(e) => setNewVac(e.target.value === 'custom' ? DEFAULT_WORKDAYS : '')}>
                  <option value="same">die Arbeitstage</option>
                  <option value="custom">andere Wochentage (z. B. 5-Tage-Woche)</option>
                </select>
                {newVac && <WorkdayChips label="Urlaubs-Wochentage" value={newVac} onChange={setNewVac} />}
              </div>
              <small className="muted">Beispiel: Die Person arbeitet nur Di und Do, der Jahresurlaub gilt aber für eine 5-Tage-Woche. Dann zählt jeder Urlaubstag 1 Tag, und das Soll sinkt um Wochenstunden ÷ 5.</small>
            </div>
          )}
          {!user && newKind !== 'none' && <Field label="Urlaubstage pro Jahr"><input name="vacationDays" type="number" step="0.5" min="0" max="366" required defaultValue={30} /></Field>}
          {!user && (
            <label className="switch" style={{ gridColumn: '1 / -1' }}>
              <input type="checkbox" checked={invite} onChange={(e) => setInviteChoice(e.target.checked)} />
              <span>Aktivierungs-E-Mail senden<small>Die Person bekommt einen Link und legt ihr Passwort selbst fest. Voraussetzung: E-Mail-Versand eingerichtet (Einstellungen → Benachrichtigungen).</small></span>
            </label>
          )}
          {(user || !invite) && (
            <Field label={user ? 'Neues Passwort setzen (leer = unverändert)' : 'Passwort (min. 10 Zeichen)'}>
              <input name="password" type="password" minLength={10} required={!user} autoComplete="new-password" />
              {user && <small className="muted">Die Person bekommt eine Info-E-Mail (ohne das Passwort), alle ihre Anmeldungen enden, und sie ändert das Passwort bei der nächsten Anmeldung selbst.</small>}
            </Field>
          )}
          {user && (
            <label className="switch" style={{ alignSelf: 'end', paddingBottom: '0.5rem' }}>
              <input type="checkbox" name="active" defaultChecked={user.active} disabled={self} />
              <span>Aktiv<small>{self ? 'Dein eigenes Konto kann nicht deaktiviert werden' : 'Inaktive können sich nicht anmelden, bleiben aber in allen Listen sichtbar'}</small></span>
            </label>
          )}
          {user && !self && (
            <div className="field" style={{ gridColumn: '1 / -1' }}>
              <span>Zugang</span>
              <div className="row wrap" style={{ margin: 0 }}>
                <button type="button" className="btn" disabled={inviting || !user.active} onClick={() => void sendInvite()}>Aktivierungs-E-Mail senden</button>
                <small className="muted">{user.active ? 'Die Person legt über den Link in der E-Mail selbst ihr Passwort fest (7 Tage gültig).' : 'Zuerst auf „Aktiv“ stellen und speichern.'}</small>
              </div>
              <ErrorMsg error={inviteError} />
            </div>
          )}
        </div>

        {user && (
          <>
            <div className="sub" style={{ marginTop: 0 }}>
              <h3 style={{ marginBottom: '0.7rem' }}>Sollzeit-Verlauf (Wochenstunden)</h3>
              <div className="rows">
                {rows.map((r, i) => (
                  <div key={i} className="sched-row">
                    <span className="lbl">{i === 0 ? 'ab Eintritt' : 'gültig ab'}</span>
                    <div className="sched-fields">
                      <DateField required value={r.validFrom} onChange={(v) => setRow(i, { validFrom: v })} label="Gültig ab" />
                      <select value={r.kind} onChange={(e) => setRow(i, { kind: e.target.value as SchedRow['kind'] })} aria-label="Sollzeit pro Woche oder Monat"><option value="weekly">pro Woche</option><option value="monthly">pro Monat</option><option value="none">keine Sollzeit</option></select>
                      {r.kind === 'none' ? (
                        <span className="muted small sched-hint">arbeitet nie / keine Anstellung: kein Soll, kein Überstundenkonto, kein Urlaub</span>
                      ) : (
                        <>
                          <span className="sched-hours">
                            <input type="number" step="0.01" min="0" max="300" required value={r.hours} onChange={(e) => setRow(i, { hours: e.target.value })} aria-label="Sollstunden" />
                            <span className="muted">Std./{r.kind === 'monthly' ? 'Monat' : 'Woche'}</span>
                          </span>
                          <span className="sched-days">
                            <span className="lbl" aria-hidden="true">Arbeitstage</span>
                            <WorkdayChips value={r.days} onChange={(v) => setRow(i, { days: v })} />
                          </span>
                          <span className="sched-days sched-vac">
                            <span className="lbl" aria-hidden="true">Urlaub zählt auf</span>
                            <select aria-label="Urlaub zählt auf" value={r.vac ? 'custom' : 'same'} onChange={(e) => setRow(i, { vac: e.target.value === 'custom' ? DEFAULT_WORKDAYS : '' })}>
                              <option value="same">die Arbeitstage</option>
                              <option value="custom">andere Wochentage</option>
                            </select>
                            {r.vac && <WorkdayChips label="Urlaubs-Wochentage" value={r.vac} onChange={(v) => setRow(i, { vac: v })} />}
                          </span>
                          {r.vac && <span className="muted small sched-hint">Jeder Urlaubstag zählt 1 Tag vom Jahresurlaub und mindert das Soll um {r.kind === 'monthly' ? 'Monatsstunden ÷ Urlaubstage des Monats' : `Wochenstunden ÷ ${parseWorkdays(r.vac).size} (= ${(Number(r.hours.replace(',', '.')) / parseWorkdays(r.vac).size || 0).toLocaleString('de-DE', { maximumFractionDigits: 2 })} Std.)`}. Anwesenheit, Planung und Soll-Verteilung richten sich weiter nach den Arbeitstagen.</span>}
                          {r.days === '' && <span className="muted small sched-hint">Kein Tag gewählt: arbeitet nie, überall „nicht verfügbar“</span>}
                        </>
                      )}
                    </div>
                    <button type="button" className="icon-btn" title="Zeile entfernen" aria-label="Zeile entfernen" disabled={rows.length <= 1} onClick={() => setRows((l) => l.filter((_, j) => j !== i))}><Trash2 size={17} /></button>
                  </div>
                ))}
              </div>
              <button type="button" className="btn sm" onClick={() => setRows((l) => [...l, { validFrom: '', kind: l.at(-1)?.kind ?? 'weekly', hours: l.at(-1)?.hours ?? '40', days: l.at(-1)?.days ?? DEFAULT_WORKDAYS, vac: l.at(-1)?.vac ?? '' }])}><Plus size={14} /> Zeitraum hinzufügen</button>
              {user?.employmentEnd && <p className="note" style={{ margin: '0 0 0.7rem' }}>Vertragsende {dateDE(user.employmentEnd)}: Danach gibt es kein Soll mehr, das Überstundenkonto bleibt auf dem Stand zum Vertragsende. Im Austrittsjahr wird der Urlaubsanspruch anteilig gerechnet (1/12 je vollem Monat, auf halbe Tage aufgerundet); für spätere Jahre gibt es keinen Anspruch. Neue Abwesenheiten nach dem Vertragsende sind nicht möglich.</p>}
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

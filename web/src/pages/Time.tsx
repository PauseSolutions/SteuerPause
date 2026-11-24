import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { api, dateDE, eur, hrs, isPriv, localISODate, timeDE, toLocalInput, type Entry, type Me, type Project, type Service, type Settings } from '../api';
import { Card, ErrorMsg, Field, formData, post, useApiMutation } from '../ui';

const mondayOf = (d: Date) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
};
const hoursOf = (e: Entry, now = Date.now()) => ((e.endedAt ? new Date(e.endedAt).getTime() : now) - new Date(e.startedAt).getTime()) / 3_600_000;
const clock = (h: number) => {
  const s = Math.max(0, Math.floor(h * 3600));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
};

function ServiceSelect({ services, required, value, onChange, defaultValue = '', name = 'serviceId' }: { services: Service[]; required?: boolean; value?: string; onChange?: (v: string) => void; defaultValue?: string; name?: string }) {
  return (
    <select name={name} required={required} {...(onChange ? { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) } : { defaultValue })}>
      <option value="" disabled={required}>{required ? 'Leistung wählen …' : 'Ohne Leistung'}</option>
      {services.filter((s) => s.active || s.id === value || s.id === defaultValue).map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (archiviert)'}</option>)}
    </select>
  );
}

function ProjectSelect({ projects, name = 'projectId', value, onChange, defaultValue = '' }: { projects: Project[]; name?: string; value?: string; onChange?: (v: string) => void; defaultValue?: string }) {
  const byCustomer = Object.groupBy(projects.filter((p) => p.active), (p) => p.customerName);
  return (
    <select name={name} required {...(onChange ? { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) } : { defaultValue })}>
      <option value="" disabled>Projekt wählen …</option>
      {Object.entries(byCustomer).map(([c, ps]) => (
        <optgroup key={c} label={c}>{ps!.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
      ))}
    </select>
  );
}

export function TimePage({ me }: { me: Me }) {
  const [week, setWeek] = useState(() => mondayOf(new Date()));
  const [now, setNow] = useState(Date.now());
  const [editing, setEditing] = useState<Entry | null>(null);
  const [project, setProject] = useState('');
  const [desc, setDesc] = useState('');
  const [service, setService] = useState('');

  const from = week;
  const to = new Date(week.getFullYear(), week.getMonth(), week.getDate() + 7);
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/projects') });
  const services = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/services') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const svcRequired = settings.data?.serviceRequired ?? false;
  const running = useQuery({ queryKey: ['running'], queryFn: () => api<Entry | null>('/time/running') });
  const entries = useQuery({
    queryKey: ['entries', localISODate(week)],
    queryFn: () => api<Entry[]>(`/time/entries?from=${from.toISOString()}&to=${to.toISOString()}`),
  });

  useEffect(() => {
    if (!running.data) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running.data]);

  const keys = [['running'], ['entries']];
  const start = useApiMutation(() => post('/time/start', { projectId: project, serviceId: service || null, description: desc }), keys, () => setDesc(''));
  const stop = useApiMutation(() => post('/time/stop'), keys);
  const del = useApiMutation((id: string) => api(`/time/entries/${id}`, { method: 'DELETE' }), keys);
  const add = useApiMutation((v: object) => post('/time/entries', v), keys);
  const save = useApiMutation((v: { id: string; body: object }) => api(`/time/entries/${v.id}`, { method: 'PATCH', body: v.body }), keys, () => setEditing(null));

  const days = useMemo(() => {
    const g = new Map<string, Entry[]>();
    for (const e of entries.data ?? []) {
      const k = localISODate(new Date(e.startedAt));
      g.set(k, [...(g.get(k) ?? []), e]);
    }
    return [...g.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [entries.data]);

  const weekTotal = (entries.data ?? []).reduce((s, e) => s + hoursOf(e, now), 0);
  const r = running.data;
  const priv = isPriv(me);

  return (
    <>
      {settings.data?.effectiveLockedUntil && (
        <p className="notice">🔒 Zeiten bis einschließlich {new Date(settings.data.effectiveLockedUntil + 'T00:00:00').toLocaleDateString('de-DE')} sind gesperrt und können nicht mehr geändert werden.</p>
      )}
      <Card title="Timer">
        {r ? (
          <div className="timer">
            <div>
              <div className="clock">{clock((now - new Date(r.startedAt).getTime()) / 3_600_000)}</div>
              <div className="muted">{r.customerName} › {r.projectName}{r.serviceName && ` · ${r.serviceName}`} {r.description && `· ${r.description}`}</div>
            </div>
            <button className="btn danger" onClick={() => stop.mutate()}>Stopp</button>
          </div>
        ) : (
          <div className="row">
            <ProjectSelect projects={projects.data ?? []} name="p" value={project} onChange={setProject} />
            <ServiceSelect services={services.data ?? []} required={svcRequired} value={service} onChange={setService} name="s" />
            <input placeholder="Woran arbeitest du?" value={desc} onChange={(e) => setDesc(e.target.value)} className="grow" />
            <button className="btn primary" disabled={!project || (svcRequired && !service)} onClick={() => start.mutate()}>Start</button>
          </div>
        )}
        <ErrorMsg error={start.error ?? stop.error} />
      </Card>

      <Card title="Zeit nachtragen">
        <form
          className="row wrap"
          onSubmit={(e) => {
            const f = formData(e);
            add.mutate({ projectId: f.projectId, serviceId: f.serviceId || null, description: f.description, startedAt: new Date(f.start!).toISOString(), endedAt: new Date(f.end!).toISOString(), billable: f.billable === 'on' });
          }}
        >
          <ProjectSelect projects={projects.data ?? []} />
          <ServiceSelect services={services.data ?? []} required={svcRequired} />
          <input name="description" placeholder="Beschreibung" className="grow" />
          <input name="start" type="datetime-local" required defaultValue={toLocalInput(new Date(new Date().setHours(9, 0, 0, 0)))} />
          <input name="end" type="datetime-local" required defaultValue={toLocalInput(new Date(new Date().setHours(10, 0, 0, 0)))} />
          <label className="check"><input type="checkbox" name="billable" defaultChecked /> abrechenbar</label>
          <button className="btn">Hinzufügen</button>
        </form>
        <ErrorMsg error={add.error} />
      </Card>

      <Card
        title={`Woche ab ${week.toLocaleDateString('de-DE')} · ${hrs(weekTotal)} h`}
        actions={
          <div className="row">
            <button className="btn" onClick={() => setWeek(new Date(week.getFullYear(), week.getMonth(), week.getDate() - 7))}>‹</button>
            <button className="btn" onClick={() => setWeek(mondayOf(new Date()))}>Heute</button>
            <button className="btn" onClick={() => setWeek(new Date(week.getFullYear(), week.getMonth(), week.getDate() + 7))}>›</button>
          </div>
        }
      >
        {days.length === 0 && <p className="muted">Keine Einträge in dieser Woche.</p>}
        {days.map(([day, list]) => (
          <div key={day} className="day">
            <h3>{dateDE(day)} <span className="muted">{hrs(list.reduce((s, e) => s + hoursOf(e, now), 0))} h</span></h3>
            <table>
              <tbody>
                {list.map((e) => (
                  <tr key={e.id}>
                    <td className="grow">
                      <strong>{e.projectName}</strong> <span className="muted">{e.customerName}</span>{e.serviceName && <span className="badge">{e.serviceName}</span>}
                      <div>{e.description}</div>
                    </td>
                    <td className="nowrap">{timeDE(e.startedAt)} – {e.endedAt ? timeDE(e.endedAt) : 'läuft'}</td>
                    <td className="num">{hrs(hoursOf(e, now))} h</td>
                    {priv && <td className="num muted">{e.billable ? eur(Math.round(hoursOf(e, now) * e.rateCents)) : 'nicht abr.'}</td>}
                    <td className="nowrap">
                      {e.locked ? <span className="muted" title="Zeitraum ist gesperrt">🔒 gesperrt</span> : <>
                        {e.endedAt && <button className="link" onClick={() => setEditing(e)}>Bearbeiten</button>}{' '}
                        <button className="link danger" onClick={() => confirm('Eintrag löschen?') && del.mutate(e.id)}>Löschen</button>
                      </>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        <ErrorMsg error={del.error} />
      </Card>

      {editing && (
        <dialog open className="modal">
          <form
            className="form"
            onSubmit={(ev) => {
              const f = formData(ev);
              save.mutate({ id: editing.id, body: { projectId: f.projectId, serviceId: f.serviceId || null, description: f.description, startedAt: new Date(f.start!).toISOString(), endedAt: new Date(f.end!).toISOString(), billable: f.billable === 'on' } });
            }}
          >
            <h2>Eintrag bearbeiten</h2>
            <Field label="Projekt"><ProjectSelect projects={projects.data ?? []} defaultValue={editing.projectId} /></Field>
            <Field label="Leistung"><ServiceSelect services={services.data ?? []} required={svcRequired} defaultValue={editing.serviceId ?? ''} /></Field>
            <Field label="Beschreibung"><input name="description" defaultValue={editing.description} /></Field>
            <Field label="Beginn"><input name="start" type="datetime-local" required defaultValue={toLocalInput(new Date(editing.startedAt))} /></Field>
            <Field label="Ende"><input name="end" type="datetime-local" required defaultValue={toLocalInput(new Date(editing.endedAt!))} /></Field>
            <label className="check"><input type="checkbox" name="billable" defaultChecked={editing.billable} /> abrechenbar</label>
            <div className="row">
              <button className="btn primary">Speichern</button>
              <button type="button" className="btn" onClick={() => setEditing(null)}>Abbrechen</button>
            </div>
            <ErrorMsg error={save.error} />
          </form>
        </dialog>
      )}
    </>
  );
}

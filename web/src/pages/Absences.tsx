import { useQuery } from '@tanstack/react-query';
import { CalendarOff, ChevronLeft, ChevronRight, Info, Palmtree, Send, ShieldAlert, ShieldCheck, Thermometer, TriangleAlert, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, dateDE, dateTimeDE, localISODate, statusLabel, typeLabel, type Absence, type AbsenceType, type Balance, type Holiday, type Me, type Settings, type User } from '../api';
import { Card, DateField, ErrorMsg, isoToDE, post, useApiMutation } from '../ui';

const dayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const typeIcon = { vacation: Palmtree, sick: Thermometer, other: CalendarOff } as const;
const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

export function AbsencesPage({ me }: { me: Me }) {
  const isChef = me.role === 'chef';
  const today = localISODate(new Date());
  const [year, setYear] = useState(new Date().getFullYear());
  const [forUser, setForUser] = useState(me.id);
  const [type, setType] = useState<AbsenceType>('vacation');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [half, setHalf] = useState(false);
  const [note, setNote] = useState('');
  const own = forUser === me.id;

  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'active' | 'state'>[]>('/users') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const sickAfter = settings.data?.sickNoteAfterDays ?? null;
  const target = users.data?.find((u) => u.id === forUser);
  const state = (own ? me.state : target?.state) ?? me.state;

  const reqYear = Number(from.slice(0, 4)) || year;
  const balance = useQuery({ queryKey: ['balance', year, forUser], queryFn: () => api<Balance>(`/absences/balance?year=${year}${own ? '' : `&userId=${forUser}`}`) });
  const balanceReq = useQuery({ queryKey: ['balance', reqYear, forUser], queryFn: () => api<Balance>(`/absences/balance?year=${reqYear}${own ? '' : `&userId=${forUser}`}`) });
  const mine = useQuery({ queryKey: ['absences', 'mine', year, forUser], queryFn: () => api<Absence[]>(`/absences?year=${year}${own ? '' : `&userId=${forUser}`}`) });
  const preview = useQuery({
    queryKey: ['preview', from, to, half, forUser],
    queryFn: () => api<{ days: number; calendarDays: number; holidays: { date: string; name: string }[] }>(`/absences/preview?from=${from}&to=${to}&halfDay=${half}${own ? '' : `&userId=${forUser}`}`),
    enabled: !!from && !!to && to >= from,
  });

  const keys = [['absences'], ['balance'], ['team'], ['pending'], ['preview'], ['sicknotes']];
  const create = useApiMutation((v: object) => post('/absences', v), keys, () => setNote(''));
  const cancel = useApiMutation((id: string) => post(`/absences/${id}/cancel`), keys);
  const sickNote = useApiMutation((v: { id: string; received: boolean }) => post(`/absences/${v.id}/sick-note`, { received: v.received }), keys);

  const days = preview.data?.days ?? 0;
  const remainingAfter = (balanceReq.data?.remaining ?? 0) - (type === 'vacation' ? days : 0);
  const crossYear = from.slice(0, 4) !== to.slice(0, 4);
  const tooMany = type === 'vacation' && remainingAfter < 0;
  const invalidRange = !from || !to || to < from;
  const canSubmit = !invalidRange && !crossYear && days > 0 && !tooMany && !create.isPending;

  const b = balance.data;
  const total = b ? b.entitlement + b.carryover : 0;
  const pct = (n: number) => (total ? `${Math.min(100, (n / total) * 100)}%` : '0%');

  return (
    <>
      {/* ---- Resturlaub ---- */}
      <Card
        title={`Urlaubskonto ${year}`}
        actions={
          <div className="row">
            {isChef && users.data && (
              <select value={forUser} onChange={(e) => setForUser(e.target.value)} aria-label="Mitarbeiter">
                {users.data.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.id === me.id ? `${u.name} (ich)` : u.name}</option>)}
              </select>
            )}
            <YearPicker year={year} setYear={setYear} />
          </div>
        }
      >
        <div className="bal">
          <div className="bal-top">
            <div className="big">{b ? b.remaining : '–'} <small>von {total} Tagen verbleibend</small></div>
            {!!b?.carryover && <span className="chip">inkl. {b.carryover} Tage Resturlaub aus dem Vorjahr</span>}
          </div>
          {b && total === 0 && <div className="sum-note neg"><TriangleAlert size={16} /><span>Für {year} ist noch kein Urlaubsanspruch hinterlegt. Bitte den Chef informieren.</span></div>}
          <div className="bar" role="img" aria-label="Urlaubsverbrauch">
            <i className="taken" style={{ width: pct(b?.taken ?? 0) }} />
            <i className="pending" style={{ width: pct(b?.pending ?? 0) }} />
          </div>
          <div className="legend-row">
            <span><i className="dot taken" /> genommen: <strong>{b?.taken ?? 0}</strong></span>
            <span><i className="dot pending" /> beantragt: <strong>{b?.pending ?? 0}</strong></span>
            <span><i className="dot rest" /> verbleibend: <strong>{b?.remaining ?? 0}</strong></span>
          </div>
        </div>
      </Card>

      {/* ---- Antrag ---- */}
      <Card title={isChef && !own ? `Abwesenheit eintragen für ${target?.name ?? ''}` : 'Abwesenheit beantragen'}>
        <div className="request">
          <div className="form">
            <div className="type-chips" role="radiogroup" aria-label="Art der Abwesenheit">
              {(Object.keys(typeLabel) as AbsenceType[]).map((t) => {
                const Icon = typeIcon[t];
                return (
                  <button key={t} type="button" role="radio" aria-checked={type === t} className={`type-chip ${type === t ? 'on' : ''}`} onClick={() => setType(t)}>
                    <Icon size={20} />{typeLabel[t]}
                  </button>
                );
              })}
            </div>
            <RangeCalendar
              from={from} to={to} state={state} userId={forUser}
              onPick={(a, c) => { setFrom(a); setTo(c); if (a !== c) setHalf(false); }}
            />
          </div>

          <form
            className="summary"
            onSubmit={(e) => { e.preventDefault(); create.mutate({ type, startDate: from, endDate: to, halfDay: half, note: note || null, ...(own ? {} : { userId: forUser }) }); }}
          >
            <div className="row">
              <label className="field grow">Von<DateField required value={from} onChange={(v) => { setFrom(v); if (to < v) setTo(v); }} label="Von" /></label>
              <label className="field grow">Bis<DateField required value={to} min={from} onChange={setTo} label="Bis" /></label>
            </div>
            <label className="switch">
              <input type="checkbox" checked={half} disabled={from !== to} onChange={(e) => setHalf(e.target.checked)} />
              <span>Nur ein halber Tag<small>{from !== to ? 'Nur bei eintägigen Anträgen möglich' : 'Zählt 0,5 Tage'}</small></span>
            </label>
            <label className="field">Notiz (optional)
              <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="z. B. Sommerurlaub, Arzttermin …" />
            </label>

            <div className={`sum-box ${tooMany || crossYear ? 'bad' : days > 0 ? 'ok' : ''}`} aria-live="polite">
              <div className="sum-days">{days.toLocaleString('de-DE')} <small>{days === 1 ? 'Arbeitstag' : 'Arbeitstage'}</small></div>
              <div className="sum-range">
                {invalidRange ? 'Bitte einen gültigen Zeitraum wählen' : from === to ? dateDE(from) : `${dateDE(from)} – ${dateDE(to)}`}
              </div>
            </div>
            {preview.data && preview.data.calendarDays > days && !crossYear && (
              <div className="sum-note"><Info size={16} /><span>
                Wochenenden{preview.data.holidays.length > 0 && <> und Feiertage ({preview.data.holidays.map((h) => `${h.name}, ${isoToDE(h.date).slice(0, 6)}`).join('; ')})</>} zählen nicht mit.
              </span></div>
            )}
            {type === 'vacation' && !invalidRange && !crossYear && days > 0 && (
              <div className="sum-note"><Palmtree size={16} /><span>Resturlaub danach: <strong className={tooMany ? 'neg' : ''}>{remainingAfter.toLocaleString('de-DE')} Tage</strong></span></div>
            )}
            {tooMany && <div className="sum-note neg"><TriangleAlert size={16} /><span>Nicht genug Resturlaub für diesen Zeitraum.</span></div>}
            {crossYear && <div className="sum-note neg"><TriangleAlert size={16} /><span>Anträge dürfen nicht über den Jahreswechsel gehen – bitte in zwei Anträge teilen.</span></div>}
            {type === 'sick' && (
              <div className="sum-note"><Info size={16} /><span>
                Krankmeldungen werden sofort eingetragen und sind für alle sichtbar.
                {sickAfter !== null && <> Dauert die Krankheit <strong>länger als {sickAfter} {sickAfter === 1 ? 'Tag' : 'Tage'}</strong> (Kalendertage, auch zusammenhängende Meldungen), brauchst du eine ärztliche Krankschreibung. Der Chef bestätigt den Eingang.</>}
              </span></div>
            )}
            {type === 'sick' && sickAfter !== null && preview.data && preview.data.calendarDays > sickAfter && (
              <div className="sum-note neg"><ShieldAlert size={16} /><span><strong>Krankschreibung nötig:</strong> {preview.data.calendarDays} Kalendertage sind mehr als {sickAfter}. Bitte reiche sie beim Chef ein.</span></div>
            )}
            {isChef && !own && <div className="sum-note"><Info size={16} /><span>Eintragungen durch den Chef gelten sofort als genehmigt.</span></div>}

            <button className="btn primary lg" disabled={!canSubmit}>
              <Send size={17} /> {type === 'vacation' && own ? 'Urlaub beantragen' : type === 'sick' ? 'Krankmeldung eintragen' : own ? 'Beantragen' : 'Eintragen'}
            </button>
            <ErrorMsg error={create.error} />
          </form>
        </div>
      </Card>

      {/* ---- Meine Anträge ---- */}
      <Card title={`${own ? 'Meine' : `Abwesenheiten von ${target?.name ?? ''}:`} Abwesenheiten ${year}`}>
        {mine.data?.length === 0 && (
          <div className="empty"><Palmtree size={32} /><strong>Noch keine Abwesenheiten in {year}</strong><span>Wähle oben im Kalender einen Zeitraum, um Urlaub zu beantragen.</span></div>
        )}
        <div className="req-list">
          {(mine.data ?? []).map((a) => {
            const Icon = typeIcon[a.type];
            const inactive = a.status === 'cancelled' || a.status === 'rejected';
            return (
              <div key={a.id} className={`req ${a.type} ${inactive ? 'dim' : ''}`}>
                <span className="t-ico"><Icon size={20} /></span>
                <div className="req-main">
                  <strong>{typeLabel[a.type]}{a.halfDay && ' · halber Tag'}</strong>
                  <span className="req-sub">{a.startDate === a.endDate ? dateDE(a.startDate) : `${dateDE(a.startDate)} – ${dateDE(a.endDate)}`}{a.note && ` · ${a.note}`}</span>
                  {a.decisionNote && <span className="req-sub"> · Antwort: {a.decisionNote}</span>}
                  {a.type === 'sick' && a.sickNote?.required && (
                    a.sickNote.confirmed
                      ? <span className="req-sub ok"><ShieldCheck size={14} style={{ verticalAlign: -2 }} /> Krankschreibung liegt vor{a.sickNote.confirmedAt && ` (bestätigt am ${dateTimeDE(a.sickNote.confirmedAt)}${a.sickNote.confirmedByName ? ` von ${a.sickNote.confirmedByName}` : ''})`}</span>
                      : <span className="req-sub neg"><ShieldAlert size={14} style={{ verticalAlign: -2 }} /> Krankschreibung erforderlich – {a.sickNote.calendarDays} Kalendertage ({dateDE(a.sickNote.periodStart)} – {dateDE(a.sickNote.periodEnd)}), bitte beim Chef abgeben</span>
                  )}
                </div>
                <div className="req-days">{a.days.toLocaleString('de-DE')}<small>{a.days === 1 ? 'Tag' : 'Tage'}</small></div>
                <div className="req-actions row">
                  {a.type === 'sick' && a.sickNote?.required
                    ? <span className={`badge ${a.sickNote.confirmed ? 'approved' : 'rejected'}`}>{a.sickNote.confirmed ? 'AU liegt vor' : 'AU fehlt'}</span>
                    : <span className={`badge ${a.status}`}>{statusLabel[a.status]}</span>}
                  {isChef && a.type === 'sick' && a.sickNote?.required && (
                    a.sickNote.confirmed
                      ? <button className="link" onClick={() => sickNote.mutate({ id: a.id, received: false })}>Zurücknehmen</button>
                      : <button className="btn success sm" onClick={() => sickNote.mutate({ id: a.id, received: true })}><ShieldCheck size={14} /> Krankschreibung liegt vor</button>
                  )}
                  {(a.status === 'pending' || a.status === 'approved') && (
                    <button className="link danger" onClick={() => confirm('Diese Abwesenheit wirklich stornieren?') && cancel.mutate(a.id)}>Stornieren</button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <ErrorMsg error={cancel.error ?? sickNote.error} />
      </Card>

      <TeamCalendar me={me} />
    </>
  );
}

export const YearPicker = ({ year, setYear }: { year: number; setYear: (y: number) => void }) => (
  <div className="seg">
    <button type="button" aria-label="Vorjahr" onClick={() => setYear(year - 1)}><ChevronLeft size={17} /></button>
    <button type="button" style={{ cursor: 'default', minWidth: '4.2rem', justifyContent: 'center' }}>{year}</button>
    <button type="button" aria-label="Nächstes Jahr" onClick={() => setYear(year + 1)}><ChevronRight size={17} /></button>
  </div>
);

/** Monatskalender zum Aufziehen eines Zeitraums: 1. Klick = Beginn, 2. Klick = Ende */
function RangeCalendar({ from, to, onPick, state, userId }: { from: string; to: string; onPick: (from: string, to: string) => void; state: string; userId: string }) {
  const start = from ? new Date(from + 'T00:00:00') : new Date();
  const [month, setMonth] = useState(new Date(start.getFullYear(), start.getMonth(), 1));
  const [picking, setPicking] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const y = month.getFullYear();
  const m = month.getMonth();
  const today = localISODate(new Date());

  const holidays = useQuery({ queryKey: ['holidays', y, state], queryFn: () => api<Holiday[]>(`/holidays?year=${y}&state=${state}`) });
  const mine = useQuery({ queryKey: ['absences', 'mine', y, userId], queryFn: () => api<Absence[]>(`/absences?year=${y}${userId ? `&userId=${userId}` : ''}`) });
  const hol = useMemo(() => new Map((holidays.data ?? []).map((h) => [h.date, h.name])), [holidays.data]);

  const lead = (new Date(y, m, 1).getDay() + 6) % 7;
  const count = new Date(y, m + 1, 0).getDate();
  const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];

  const [a, c] = picking && hover ? [from, hover].sort() as [string, string] : [from, to];
  const click = (d: string) => {
    if (!picking) { onPick(d, d); setPicking(true); setHover(d); }
    else { const [x, z] = [from, d].sort() as [string, string]; onPick(x, z); setPicking(false); setHover(null); }
  };
  const taken = (d: string) => (mine.data ?? []).find((x) => (x.status === 'approved' || x.status === 'pending') && x.startDate <= d && x.endDate >= d);

  return (
    <div className="rangecal">
      <div className="rc-head">
        <button type="button" className="icon-btn" aria-label="Vorheriger Monat" onClick={() => setMonth(new Date(y, m - 1, 1))}><ChevronLeft size={18} /></button>
        <span>{month.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</span>
        <button type="button" className="icon-btn" aria-label="Nächster Monat" onClick={() => setMonth(new Date(y, m + 1, 1))}><ChevronRight size={18} /></button>
      </div>
      <div className="rc-grid">
        {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((d) => <div key={d} className="rc-dow">{d}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={`b${i}`} />;
          const id = iso(y, m, d);
          const wd = new Date(y, m, d).getDay();
          const t = taken(id);
          const cls = [
            'rc-day',
            wd === 0 || wd === 6 ? 'we' : '',
            hol.has(id) ? 'hol' : '',
            id === today ? 'today' : '',
            t ? `mine ${t.status}` : '',
            id > a && id < c ? 'in' : '',
            id === a ? 'start' : '',
            id === c ? 'end' : '',
          ].filter(Boolean).join(' ');
          return (
            <button
              key={id} type="button" className={cls} onClick={() => click(id)} onMouseEnter={() => picking && setHover(id)}
              title={[hol.get(id), t && `${typeLabel[t.type]} (${statusLabel[t.status]})`].filter(Boolean).join(' · ') || undefined}
            >
              {d}
            </button>
          );
        })}
      </div>
      <div className="rc-legend">
        <span><i style={{ background: 'var(--hol)' }} /> Feiertag ({state})</span>
        <span><i style={{ background: 'color-mix(in srgb, var(--success) 30%, var(--surface))' }} /> bereits eingetragen</span>
        <span><i style={{ background: 'var(--primary)' }} /> gewählt</span>
      </div>
    </div>
  );
}

/** Monatsübersicht aller Kollegen mit Feiertagen des eigenen Bundeslandes */
function TeamCalendar({ me }: { me: Me }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const y = month.getFullYear();
  const m = month.getMonth();
  const last = new Date(y, m + 1, 0).getDate();
  const today = localISODate(new Date());
  const id = (d: number) => iso(y, m, d);

  const team = useQuery({ queryKey: ['team', y, m], queryFn: () => api<Absence[]>(`/absences/team?from=${id(1)}&to=${id(last)}`) });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'active'>[]>('/users') });
  const holidays = useQuery({ queryKey: ['holidays', y, me.state], queryFn: () => api<Holiday[]>(`/holidays?year=${y}&state=${me.state}`) });
  const hol = new Map((holidays.data ?? []).map((h) => [h.date, h.name]));
  const rows = (users.data ?? []).filter((u) => u.active);

  return (
    <Card
      title="Teamkalender"
      actions={
        <div className="seg">
          <button type="button" aria-label="Vorheriger Monat" onClick={() => setMonth(new Date(y, m - 1, 1))}><ChevronLeft size={17} /></button>
          <button type="button" style={{ cursor: 'default', minWidth: '9.5rem', justifyContent: 'center', textTransform: 'capitalize' }}>{month.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</button>
          <button type="button" aria-label="Nächster Monat" onClick={() => setMonth(new Date(y, m + 1, 1))}><ChevronRight size={17} /></button>
        </div>
      }
    >
      <div className="scroll">
        <table className="cal">
          <thead>
            <tr>
              <th />
              {Array.from({ length: last }, (_, i) => {
                const d = i + 1;
                const wd = new Date(y, m, d).getDay();
                return <th key={d} className={`${wd === 0 || wd === 6 ? 'we' : ''} ${hol.has(id(d)) ? 'hol' : ''} ${id(d) === today ? 'today' : ''}`} title={hol.get(id(d))}>{d}<br /><small>{dayNames[wd]}</small></th>;
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <th className="who"><span><i className="avatar sm">{initials(u.name)}</i>{u.name}</span></th>
                {Array.from({ length: last }, (_, i) => {
                  const d = id(i + 1);
                  const a = (team.data ?? []).find((x) => x.userId === u.id && x.startDate <= d && x.endDate >= d);
                  const wd = new Date(y, m, i + 1).getDay();
                  const needAU = !!a?.sickNote?.required && !a.sickNote.confirmed;
                  const title = a ? `${typeLabel[a.type]} (${statusLabel[a.status]})${a.sickNote?.required ? (a.sickNote.confirmed ? ' – Krankschreibung liegt vor' : ' – Krankschreibung fehlt!') : ''}` : hol.get(d);
                  return <td key={i} className={`${wd === 0 || wd === 6 ? 'we' : ''} ${hol.has(d) ? 'hol' : ''} ${d === today ? 'today' : ''} ${a ? `abs ${a.type} ${a.status}` : ''} ${needAU ? 'need' : ''}`} title={title}>{needAU ? '!' : ''}</td>;
                })}
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={last + 1} className="muted"><Users size={16} /> Keine Mitarbeiter</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        <span className="legend abs vacation approved" /> Urlaub <span className="legend abs vacation pending" /> beantragt <span className="legend abs sick approved" /> krank <span className="legend abs other approved" /> abwesend <span className="legend hol" /> Feiertag ({me.state}){me.role === 'chef' && <> · <strong className="neg">!</strong> Krankschreibung fehlt</>}
      </p>
    </Card>
  );
}

import { useQuery } from '@tanstack/react-query';
import { CalendarOff, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Info, Palmtree, Plus, Send, ShieldAlert, ShieldCheck, Thermometer, TriangleAlert, X } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { DayPicker } from 'react-day-picker';
import { de } from 'react-day-picker/locale';
import { absenceBadge, api, WEEKDAY_LONG, workdaysOn, vacationWeekdaysOn, type UserWorkdays, dateDE, dateTimeDE, localISODate, typeLabel, type Absence, type AbsenceType, type Balance, type Holiday, type Me, type Settings, type User } from '../api';
import { useUrlNumber, useUrlParam } from '../urlState';
import { Card, DateField, ErrorMsg, isoToDE, post, useApiMutation, useToast } from '../ui';

const typeIcon = { vacation: Palmtree, sick: Thermometer, other: CalendarOff } as const;
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

export function AbsencesPage({ me }: { me: Me }) {
  const isChef = me.role === 'chef';
  // Jahr, Person und Filter stehen in der Adresse (…/abwesenheiten?jahr=2025&for=<Person>&art=krank) – Neuladen und Verschicken funktionieren
  const [year, setYear] = useUrlNumber('jahr', new Date().getFullYear());
  const [forParam, setForParam] = useUrlParam('for', me.id);
  const forUser = isChef ? forParam : me.id;
  const setForUser = (id: string) => setForParam(id);
  const [open, setOpen] = useState(false); // Dialog „Neue Abwesenheit“
  const [artParam, setArtParam] = useUrlParam('art', 'alle');
  const artMap: Record<string, 'all' | AbsenceType> = { alle: 'all', urlaub: 'vacation', krank: 'sick', sonstiges: 'other' };
  const filter = artMap[artParam] ?? 'all';
  const setFilter = (k: 'all' | AbsenceType) => setArtParam(({ all: 'alle', vacation: 'urlaub', sick: 'krank', other: 'sonstiges' } as const)[k]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const own = forUser === me.id;
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'archived' | 'effectiveState'>[]>('/users') });
  const target = users.data?.find((u) => u.id === forUser);

  const balance = useQuery({ queryKey: ['balance', year, forUser], queryFn: () => api<Balance>(`/absences/balance?year=${year}${own ? '' : `&userId=${forUser}`}`) });
  const mine = useQuery({ queryKey: ['absences', 'mine', year, forUser], queryFn: () => api<Absence[]>(`/absences?year=${year}${own ? '' : `&userId=${forUser}`}`) });
  const keys = [['absences'], ['balance'], ['team'], ['pending'], ['preview'], ['sicknotes']];
  const cancel = useApiMutation((id: string) => post(`/absences/${id}/cancel`), keys);
  const sickNote = useApiMutation((v: { id: string; received: boolean }) => post(`/absences/${v.id}/sick-note`, { received: v.received }), keys);

  const b = balance.data;
  const total = b ? b.entitlement + b.carryover : 0;
  const pct = (n: number) => (total ? `${Math.min(100, (n / total) * 100)}%` : '0%');

  const list = mine.data ?? [];
  const sickDays = list.filter((x) => x.type === 'sick' && x.status !== 'cancelled' && x.status !== 'rejected').reduce((n, x) => n + x.days, 0);
  const needAu = list.filter((x) => x.type === 'sick' && x.status === 'approved' && x.sickNote?.required && !x.sickNote.confirmed).length;
  const counts: Record<'all' | AbsenceType, number> = { all: list.length, vacation: list.filter((x) => x.type === 'vacation').length, sick: list.filter((x) => x.type === 'sick').length, other: list.filter((x) => x.type === 'other').length };
  const shownList = [...list].filter((x) => filter === 'all' || x.type === filter).sort((x, y) => y.startDate.localeCompare(x.startDate));
  const personName = own ? '' : (target?.name ?? '');

  return (
    <>
      {/* ---- Kopfzeile: Person, Jahr, Neue Abwesenheit ---- */}
      <div className="abs-toolbar">
        <div className="abs-title">
          <h2>{`${own ? 'Meine Abwesenheiten' : `Abwesenheiten von ${personName}`} ${year}`}</h2>
          <span className="muted small">Urlaub, Krankmeldungen und sonstige Abwesenheiten</span>
        </div>
        <div className="row">
          {isChef && users.data && (
            <select value={forUser} onChange={(e) => setForUser(e.target.value)} aria-label="Mitarbeiter">
              {users.data.filter((u) => !u.archived).map((u) => <option key={u.id} value={u.id}>{u.id === me.id ? `${u.name} (ich)` : u.name}</option>)}
            </select>
          )}
          <YearPicker year={year} setYear={setYear} />
          <button type="button" className="btn primary" onClick={() => setOpen(true)}><Plus size={17} /> Neue Abwesenheit</button>
        </div>
      </div>

      {/* ---- Kompaktes Urlaubskonto ---- */}
      <div className="abs-kpis" aria-label={`Urlaubskonto ${year}`}>
        <div className="kpi kpi-main">
          <div className="muted small">Resturlaub {year}</div>
          <div className="big">{b ? b.remaining.toLocaleString('de-DE') : '–'} <small className="muted">von {total.toLocaleString('de-DE')} Tagen</small></div>
          <div className="bar slim" role="img" aria-label="Urlaubsverbrauch"><i className="taken" style={{ width: pct(b?.taken ?? 0) }} /><i className="pending" style={{ width: pct(b?.pending ?? 0) }} /></div>
          {!!b?.carryover && <div className="muted small">inkl. {b.carryover.toLocaleString('de-DE')} Tage Übertrag aus dem Vorjahr</div>}
          {b?.proratedFrom != null && <div><span className="badge pending" title={`Jahresanspruch ${b.proratedFrom} Tage`}>anteilig bis Vertragsende</span></div>}
        </div>
        <div className="kpi"><div className="muted small"><i className="dot taken" /> Genommen</div><div className="big">{(b?.taken ?? 0).toLocaleString('de-DE')} <small className="muted">Tage</small></div></div>
        <div className="kpi"><div className="muted small"><i className="dot pending" /> Beantragt (offen)</div><div className="big">{(b?.pending ?? 0).toLocaleString('de-DE')} <small className="muted">Tage</small></div></div>
        <div className="kpi"><div className="muted small"><Thermometer size={13} /> Krank {year}</div><div className="big">{sickDays.toLocaleString('de-DE')} <small className="muted">Tage</small></div></div>
      </div>
      {b && total === 0 && <div className="sum-note neg"><TriangleAlert size={16} /><span>Für {year} ist noch kein Urlaubsanspruch hinterlegt. {isChef ? 'Unter Team → Mitarbeiter → Stammdaten eintragen.' : 'Bitte deine Vorgesetzten informieren.'}</span></div>}
      {needAu > 0 && <div className="sum-note neg"><ShieldAlert size={16} /><span><strong>{needAu === 1 ? 'Eine Krankmeldung braucht' : `${needAu} Krankmeldungen brauchen`} noch die ärztliche Bescheinigung (AU).</strong> Bitte bei den Vorgesetzten abgeben – in der Liste ist sie mit „AU ausstehend“ markiert.</span></div>}

      {/* ---- Liste ---- */}
      <Card>
        <div className="abs-filter" role="group" aria-label="Art filtern">
          {([['all', 'Alle'], ['vacation', 'Urlaub'], ['sick', 'Krank'], ['other', 'Sonstiges']] as const).map(([k, label]) => (
            <button key={k} type="button" className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{label} <span className="n">{counts[k]}</span></button>
          ))}
        </div>
        {shownList.length === 0 ? (
          <div className="empty">
            <Palmtree size={32} /><strong>{list.length === 0 ? `Noch keine Abwesenheiten in ${year}` : 'Keine Einträge in dieser Auswahl'}</strong>
            <span>{list.length === 0 ? 'Trage Urlaub, eine Krankmeldung oder eine sonstige Abwesenheit ein.' : 'Wähle oben „Alle“ oder eine andere Art.'}</span>
            {list.length === 0 && <button type="button" className="btn primary" onClick={() => setOpen(true)}><Plus size={16} /> Neue Abwesenheit</button>}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="abs-table">
              <thead><tr><th>Art</th><th>Zeitraum</th><th className="num">Tage</th><th>Status</th><th className="c-note">Notiz</th><th aria-label="Details" /></tr></thead>
              <tbody>
                {shownList.map((a) => {
                  const Icon = typeIcon[a.type];
                  const inactive = a.status === 'cancelled' || a.status === 'rejected';
                  const bd = absenceBadge(a);
                  const isOpen = expanded === a.id;
                  const range = a.startDate === a.endDate ? dateDE(a.startDate) : `${dateDE(a.startDate)} – ${dateDE(a.endDate)}`;
                  const short = a.startDate === a.endDate ? isoToDE(a.startDate) : a.startDate.slice(0, 4) === a.endDate.slice(0, 4) ? `${isoToDE(a.startDate).slice(0, 6)} – ${isoToDE(a.endDate)}` : `${isoToDE(a.startDate)} – ${isoToDE(a.endDate)}`;
                  return (
                    <Fragment key={a.id}>
                      <tr className={`abs-row ${a.type} ${inactive ? 'dim' : ''} ${isOpen ? 'open' : ''}`}>
                        <td className="c-type"><button type="button" className="row-toggle" aria-expanded={isOpen} onClick={() => setExpanded(isOpen ? null : a.id)}><span className="t-ico"><Icon size={17} /></span><strong>{typeLabel[a.type]}{a.halfDay && ' · ½'}</strong></button></td>
                        <td className="c-range"><span className="d-long">{range}</span><span className="d-short">{short}</span></td>
                        <td className="num">{a.days.toLocaleString('de-DE')}</td>
                        <td><span className={`badge ${bd.cls}`}>{bd.label}</span></td>
                        <td className="c-note muted">{a.note ?? ''}</td>
                        <td className="c-more"><button type="button" className="icon-btn" aria-label={isOpen ? 'Details zuklappen' : 'Details aufklappen'} onClick={() => setExpanded(isOpen ? null : a.id)}>{isOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</button></td>
                      </tr>
                      {isOpen && (
                        <tr className="abs-detail"><td colSpan={6}>
                          <div className="detail-grid">
                            <div><span className="muted small">Zeitraum</span><div>{range}{a.halfDay && ' (halber Tag)'}</div></div>
                            <div><span className="muted small">Arbeitstage</span><div>{a.days.toLocaleString('de-DE')}</div></div>
                            {a.note && <div><span className="muted small">Notiz</span><div>{a.note}</div></div>}
                            {a.decisionNote && <div><span className="muted small">Antwort der Teamleitung</span><div>{a.decisionNote}</div></div>}
                            {a.type === 'sick' && a.sickNote?.required && (
                              <div className="wide">
                                {a.sickNote.confirmed
                                  ? <span className="ok"><ShieldCheck size={15} style={{ verticalAlign: -3 }} /> AU bestätigt{a.sickNote.confirmedAt && ` (am ${dateTimeDE(a.sickNote.confirmedAt)}${a.sickNote.confirmedByName ? ` von ${a.sickNote.confirmedByName}` : ''})`}</span>
                                  : <span className="neg"><ShieldAlert size={15} style={{ verticalAlign: -3 }} /> AU ausstehend – {a.sickNote.calendarDays} Kalendertage ({dateDE(a.sickNote.periodStart)} – {dateDE(a.sickNote.periodEnd)}). Bitte die ärztliche Bescheinigung bei den Vorgesetzten abgeben.</span>}
                              </div>
                            )}
                          </div>
                          {isChef && (
                            <div className="row detail-actions">
                              {a.type === 'sick' && a.sickNote?.required && (a.sickNote.confirmed
                                ? <button type="button" className="link" onClick={() => sickNote.mutate({ id: a.id, received: false })}>Bestätigung zurücknehmen</button>
                                : <button type="button" className="btn success sm" onClick={() => sickNote.mutate({ id: a.id, received: true })}><ShieldCheck size={14} /> AU bestätigen</button>)}
                              {(a.status === 'pending' || a.status === 'approved') && (
                                <button type="button" className="link danger" onClick={() => confirm(a.type === 'sick' ? 'Diese Krankmeldung wirklich zurücknehmen?' : 'Diese Abwesenheit wirklich stornieren?') && cancel.mutate(a.id)}>{a.type === 'sick' ? 'Krankmeldung zurücknehmen' : 'Stornieren'}</button>
                              )}
                            </div>
                          )}
                        </td></tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <ErrorMsg error={cancel.error ?? sickNote.error} />
      </Card>

      {/* ---- Neue Abwesenheit (Dialog) ---- */}
      {open && <NewAbsenceDialog me={me} initialUser={forUser} onUserChange={setForUser} onClose={() => setOpen(false)} onCreated={(y) => { if (y) setYear(y); }} />}
    </>
  );
}

/** Dialog „Neue Abwesenheit“ – wird auf der Abwesenheiten-Seite und auf der Mitarbeiterseite (Chef) verwendet */
export function NewAbsenceDialog({ me, initialUser, onUserChange, onClose, onCreated }: { me: Me; initialUser?: string; onUserChange?: (id: string) => void; onClose: () => void; onCreated?: (year: number) => void }) {
  const isChef = me.role === 'chef';
  const [forUser, setForUserState] = useState(isChef ? (initialUser ?? me.id) : me.id);
  const setForUser = (id: string) => { setForUserState(id); onUserChange?.(id); };
  const [type, setType] = useState<AbsenceType>('vacation');
  // Beim Öffnen ist bewusst kein Tag vorausgewählt
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [half, setHalf] = useState(false);
  const [note, setNote] = useState('');
  const own = forUser === me.id;
  const toast = useToast();
  // Teilzeit: freie Wochentage (Mo–Fr, an denen die Person laut Sollzeit nicht arbeitet)
  const wdQ = useQuery({ queryKey: ['workdays'], queryFn: () => api<UserWorkdays[]>('/users/workdays'), staleTime: 60_000 });
  const wdEntry = (wdQ.data ?? []).find((w) => w.userId === forUser);
  const offDow = [1, 2, 3, 4, 5].filter((d) => !(type === 'vacation' ? vacationWeekdaysOn : workdaysOn)(wdEntry, from || localISODate(new Date())).has(d)); // Urlaub: Urlaubs-Wochentage, sonst Arbeitstage

  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'archived' | 'effectiveState'>[]>('/users') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const sickAfter = settings.data?.sickNoteAfterDays ?? null;
  const target = users.data?.find((u) => u.id === forUser);
  const state = (own ? me.state : target?.effectiveState) ?? me.state;

  const reqYear = Number(from.slice(0, 4)) || new Date().getFullYear();
  const balanceReq = useQuery({ queryKey: ['balance', reqYear, forUser], queryFn: () => api<Balance>(`/absences/balance?year=${reqYear}${own ? '' : `&userId=${forUser}`}`) });
  const preview = useQuery({
    queryKey: ['preview', from, to, half, forUser, type],
    queryFn: () => api<{ days: number; calendarDays: number; overlapDays: number; workdays: string; workdaysLabel: string; holidays: { date: string; name: string }[]; halfDays?: { date: string; name: string }[] }>(`/absences/preview?from=${from}&to=${to}&halfDay=${half}&type=${type}${own ? '' : `&userId=${forUser}`}`),
    enabled: !!from && !!to && to >= from,
  });

  const keys = [['absences'], ['balance'], ['team'], ['pending'], ['preview'], ['sicknotes'], ['overview'], ['overtime']];
  /** Meldet nach einer Krankmeldung, was mit geplantem Urlaub passiert ist */
  const announce = (r: unknown) => {
    const adj = (r as { adjusted?: { type: AbsenceType; from: string; to: string; action: string; freedDays: number }[] })?.adjusted ?? [];
    for (const x of adj) {
      const what = x.type === 'vacation' ? 'Urlaub' : 'Abwesenheit';
      const how = x.action === 'cancelled' ? 'wurde zurückgenommen' : x.action === 'split' ? 'wurde um die Krankheitstage gekürzt (in zwei Teile geteilt)' : 'wurde um die Krankheitstage gekürzt';
      toast(`${what} ${dateDE(x.from)} – ${dateDE(x.to)} ${how}. ${x.freedDays.toLocaleString('de-DE')} ${x.freedDays === 1 ? 'Tag wird' : 'Tage werden'} gutgeschrieben.`);
    }
    return r;
  };
  const create = useApiMutation((v: object) => post('/absences', v).then(announce), keys, () => { onClose(); const y = Number(from.slice(0, 4)); if (y) onCreated?.(y); }); // Liste und Konto springen zum Jahr des neuen Eintrags

  const days = preview.data?.days ?? 0;
  const remainingAfter = (balanceReq.data?.remaining ?? 0) - (type === 'vacation' ? days : 0);
  const crossYear = from.slice(0, 4) !== to.slice(0, 4);
  const byChef = isChef && !own; // Chef trägt für einen Mitarbeiter ein (auch rückwirkend)
  const tooMany = type === 'vacation' && remainingAfter < 0;
  const blockedByBalance = tooMany && !byChef; // Chef-Einträge dürfen das Kontingent überschreiten (Hinweis statt Sperre)
  const inPast = !!to && to < localISODate(new Date());
  const invalidRange = !from || !to || to < from;
  const needReason = type === 'other'; // „Sonstiges“: Begründung ist Pflicht
  const canSubmit = !invalidRange && !crossYear && days > 0 && !blockedByBalance && !create.isPending && (!needReason || note.trim().length >= 3);

  return (
    <NewDialog title={isChef && !own ? `Abwesenheit eintragen für ${target?.name ?? ''}` : 'Neue Abwesenheit'} onClose={onClose}>
          {isChef && users.data && (
            <label className="row" style={{ gap: '0.5rem', fontWeight: 600, marginBottom: '0.9rem' }}>Eintragen für
              <select value={forUser} onChange={(e) => setForUser(e.target.value)} aria-label="Eintragen für Mitarbeiter">
                {users.data.filter((u) => !u.archived).map((u) => <option key={u.id} value={u.id}>{u.id === me.id ? `${u.name} (ich)` : u.name}</option>)}
              </select>
            </label>
          )}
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
              from={from} to={to} state={state} userId={forUser} offDow={offDow}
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
            <label className="field">{needReason ? 'Begründung (Pflicht)' : 'Notiz (optional)'}
              <input value={note} maxLength={500} required={needReason} minLength={needReason ? 3 : undefined} onChange={(e) => setNote(e.target.value)}
                placeholder={needReason ? 'Warum bist du abwesend? z. B. Umzug, Weiterbildung, Behördentermin' : 'z. B. Sommerurlaub, Arzttermin …'} aria-required={needReason} />
            </label>

            <div className={`sum-box ${tooMany || crossYear ? 'bad' : days > 0 ? 'ok' : ''}`} aria-live="polite">
              <div className="sum-days">{days.toLocaleString('de-DE')} <small>{days === 1 ? 'Arbeitstag' : 'Arbeitstage'}</small></div>
              <div className="sum-range">
                {invalidRange ? (from ? 'Bitte einen gültigen Zeitraum wählen' : 'Bitte Tage im Kalender wählen') : from === to ? dateDE(from) : `${dateDE(from)} – ${dateDE(to)}`}
              </div>
            </div>
            {preview.data && preview.data.calendarDays > days && !crossYear && (
              <div className="sum-note"><Info size={16} /><span>
                Wochenenden{offDow.length > 0 && <>, freie Tage ({offDow.map((d) => WEEKDAY_LONG[d - 1]).join(', ')})</>}{preview.data.holidays.length > 0 && <> und Feiertage ({preview.data.holidays.map((h) => `${h.name}, ${isoToDE(h.date).slice(0, 6)}`).join('; ')})</>} zählen nicht mit.
              </span></div>
            )}
            {!!preview.data?.halfDays?.length && !crossYear && (
              <div className="sum-note"><Info size={16} /><span>{preview.data.halfDays.map((h) => `${h.name}, ${isoToDE(h.date).slice(0, 6)}`).join('; ')} {preview.data.halfDays.length === 1 ? 'ist' : 'sind'} betrieblich nur ein halber Tag frei und {preview.data.halfDays.length === 1 ? 'zählt' : 'zählen'} daher 0,5 Tage.</span></div>
            )}
            {type === 'vacation' && !invalidRange && !crossYear && days > 0 && (
              <div className="sum-note"><Palmtree size={16} /><span>Resturlaub danach: <strong className={tooMany ? 'neg' : ''}>{remainingAfter.toLocaleString('de-DE')} Tage</strong></span></div>
            )}
            {tooMany && !byChef && <div className="sum-note neg"><TriangleAlert size={16} /><span>Nicht genug Resturlaub für diesen Zeitraum.</span></div>}
            {tooMany && byChef && <div className="sum-note neg"><TriangleAlert size={16} /><span>Das Kontingent von {target?.name} wird damit um {Math.abs(remainingAfter).toLocaleString('de-DE')} {Math.abs(remainingAfter) === 1 ? 'Tag' : 'Tage'} überschritten (Rest {balanceReq.data?.remaining ?? 0}). Du kannst trotzdem eintragen – ggf. den Urlaubsanspruch unter Administration → Mitarbeiter anpassen.</span></div>}
            {byChef && inPast && <div className="sum-note"><Info size={16} /><span><strong>Nachtrag für die Vergangenheit:</strong> Wird sofort als genehmigt eingetragen und mindert das Urlaubskonto im Jahr {from.slice(0, 4)}.</span></div>}
            {crossYear && <div className="sum-note neg"><TriangleAlert size={16} /><span>Anträge dürfen nicht über den Jahreswechsel gehen – bitte in zwei Anträge teilen.</span></div>}
            {type === 'sick' && (
              <div className="sum-note"><Info size={16} /><span>
                Eine Krankmeldung wird sofort eingetragen – du bist damit <strong>krank gemeldet</strong>. Sie muss nicht genehmigt werden; im Teamkalender sehen Kollegen nur „abwesend“.
                {sickAfter !== null && <> Dauert die Krankheit <strong>länger als {sickAfter} {sickAfter === 1 ? 'Tag' : 'Tage'}</strong> (Kalendertage, auch zusammenhängende Meldungen), brauchst du eine ärztliche Bescheinigung (AU). Bis deine Vorgesetzten den Eingang bestätigen, steht dort <strong>„AU ausstehend“</strong>, danach <strong>„AU bestätigt“</strong>.</>}
              </span></div>
            )}
            {type === 'sick' && !!preview.data?.overlapDays && (
              <div className="sum-note"><Info size={16} /><span><strong>Du hast in diesem Zeitraum Urlaub bzw. eine Abwesenheit ({preview.data.overlapDays.toLocaleString('de-DE')} {preview.data.overlapDays === 1 ? 'Tag' : 'Tage'}).</strong> Wer krank ist, hat in diesen Tagen keinen Urlaub: Sie werden aus dem Urlaub herausgenommen und dir wieder gutgeschrieben.</span></div>
            )}
            {type === 'sick' && sickAfter !== null && preview.data && preview.data.calendarDays > sickAfter && (
              <div className="sum-note neg"><ShieldAlert size={16} /><span><strong>AU nötig:</strong> {preview.data.calendarDays} Kalendertage sind mehr als {sickAfter}. Bitte reiche die ärztliche Bescheinigung (AU) bei deinen Vorgesetzten ein.</span></div>
            )}
            {isChef && !own && type !== 'sick' && <div className="sum-note"><Info size={16} /><span>Eintragungen durch den Chef gelten sofort als genehmigt.</span></div>}

            <button className="btn primary lg" disabled={!canSubmit}>
              <Send size={17} /> {type === 'vacation' && own ? 'Urlaub beantragen' : type === 'sick' ? 'Krankmeldung eintragen' : own ? 'Beantragen' : 'Eintragen'}
            </button>
            <ErrorMsg error={create.error} />
          </form>
        </div>
    </NewDialog>
  );
}

/** Großer Dialog für „Neue Abwesenheit“ (Kalender + Zusammenfassung) */
function NewDialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="modal abs-modal" aria-label={title} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <div className="abs-modal-head"><h2>{title}</h2><button type="button" className="icon-btn" aria-label="Schließen" onClick={() => ref.current?.close()}><X size={20} /></button></div>
      {children}
    </dialog>
  );
}

export const YearPicker = ({ year, setYear }: { year: number; setYear: (y: number) => void }) => (
  <div className="seg">
    <button type="button" aria-label="Vorjahr" onClick={() => setYear(year - 1)}><ChevronLeft size={17} /></button>
    <button type="button" style={{ cursor: 'default', minWidth: '4.2rem', justifyContent: 'center' }}>{year}</button>
    <button type="button" aria-label="Nächstes Jahr" onClick={() => setYear(year + 1)}><ChevronRight size={17} /></button>
  </div>
);

const dateOf = (isoStr: string) => new Date(`${isoStr}T00:00:00`);
const eachDay = (a: string, b: string) => { const out: Date[] = []; for (let d = dateOf(a); d <= dateOf(b) && out.length < 400; d.setDate(d.getDate() + 1)) out.push(new Date(d)); return out; };

/** Breite < 1750 px: ein großer Monat neben der Zusammenfassung, darüber zwei Monate nebeneinander */
function useMonths() {
  const calc = () => (typeof window !== 'undefined' && window.innerWidth < 1750 ? 1 : 2);
  const [n, setN] = useState(calc);
  useEffect(() => { const f = () => setN(calc()); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); }, []);
  return n;
}

/** Großer Zeitraum-Kalender (react-day-picker): 1. Klick = Beginn, 2. Klick = Ende */
function RangeCalendar({ from, to, onPick, state, userId, offDow = [] }: { from: string; to: string; onPick: (from: string, to: string) => void; state: string; userId: string; offDow?: number[] }) {
  const [month, setMonth] = useState(from ? dateOf(from) : new Date());
  const months = useMonths();
  // Wird der Beginn in den Feldern geändert, springt der Kalender zum gewählten Zeitraum (sonst sieht man die Auswahl nicht)
  useEffect(() => {
    if (!from) return;
    const d = dateOf(from);
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const last = new Date(month.getFullYear(), month.getMonth() + months, 0);
    if (d < first || d > last) setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- nur bei geändertem Beginn
  }, [from]);
  const years = [...new Set([month.getFullYear(), new Date(month.getFullYear(), month.getMonth() + months - 1, 1).getFullYear()])];

  const holidays = useQuery({
    queryKey: ['holidays', years.join(), state, 'range'],
    queryFn: async () => (await Promise.all(years.map((y) => api<Holiday[]>(`/holidays?year=${y}&state=${state}`)))).flat(),
  });
  const mine = useQuery({
    queryKey: ['absences', 'mine-range', years.join(), userId],
    queryFn: async () => (await Promise.all(years.map((y) => api<Absence[]>(`/absences?year=${y}${userId ? `&userId=${userId}` : ''}`)))).flat(),
  });
  const holDates = useMemo(() => (holidays.data ?? []).filter((h) => !h.half).map((h) => dateOf(h.date)), [holidays.data]);
  const halfDates = useMemo(() => (holidays.data ?? []).filter((h) => h.half).map((h) => dateOf(h.date)), [holidays.data]);
  const datesOf = (status: 'approved' | 'pending') => (mine.data ?? []).filter((a) => a.status === status).flatMap((a) => eachDay(a.startDate, a.endDate));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- datesOf liest nur mine.data
  const mineDates = useMemo(() => datesOf('approved'), [mine.data]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- datesOf liest nur mine.data
  const pendingDates = useMemo(() => datesOf('pending'), [mine.data]);

  return (
    <div className="big-cal">
      <DayPicker
        mode="range" locale={de} weekStartsOn={1} numberOfMonths={months} navLayout="around" showOutsideDays={false}
        month={month} onMonthChange={setMonth}
        selected={from ? { from: dateOf(from), to: dateOf(to || from) } : undefined}
        onSelect={(r) => { if (r?.from) onPick(iso(r.from.getFullYear(), r.from.getMonth(), r.from.getDate()), iso((r.to ?? r.from).getFullYear(), (r.to ?? r.from).getMonth(), (r.to ?? r.from).getDate())); }}
        modifiers={{ holiday: holDates, halfday: halfDates, mine: mineDates, pending: pendingDates, weekend: { dayOfWeek: [0, 6, ...offDow] } }}
        modifiersClassNames={{ holiday: 'day-hol', halfday: 'day-half', mine: 'day-mine', pending: 'day-pending day-mine', weekend: 'day-we' }}
      />
      <div className="rc-legend">
        <span><i style={{ background: 'var(--primary)' }} /> gewählter Zeitraum</span>
        <span><i style={{ background: 'var(--hol)' }} /> Feiertag</span>
        {halfDates.length > 0 && <span><i style={{ background: 'linear-gradient(135deg, var(--hol) 50%, transparent 50%)', border: '1px solid var(--border)' }} /> halber Tag frei</span>}
        <span><i style={{ background: 'var(--we)' }} /> Wochenende / kein Arbeitstag</span>
        <span><i style={{ background: 'color-mix(in srgb, var(--success) 30%, var(--surface))' }} /> bereits eingetragen</span>
      </div>
    </div>
  );
}

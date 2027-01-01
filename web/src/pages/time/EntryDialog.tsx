import { useQuery } from '@tanstack/react-query';
import { Clock, Minus, Plus, Trash2, X, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, dateTimeDE, type DayTemplate, localISODate, type Entry, type RecentTarget } from '../../api';
import { DateField, ErrorMsg, TimeField } from '../../ui';

import { hhmm, hue } from './helpers';
import { checkBreaks, fromMin, segmentsText, toMin } from './breaks';
import { TimeBar } from './TimeBar';
import { ClientPicker, ServiceChips, clientText, type PickedClient } from './ClientPicker';

/* ---------- Dialog zum Anlegen/Bearbeiten: Arbeitszeit + was in dieser Zeit gemacht wurde ---------- */
export interface DialogState { entry?: Entry; /** alle Einträge eines Arbeitsblocks mit mehreren Tätigkeiten (zeitlich sortiert) */ block?: Entry[]; start: Date; end: Date }

/** Eine Tätigkeit innerhalb der Arbeitszeit */
interface Row { key: number; client: PickedClient | null; serviceId: string; minutes: number; desc: string; aboutUserId: string }
let rowKey = 1;
/** Tätigkeiten eines Arbeitsblocks: gleiche Mandant/Leistung/Beschreibung zusammengefasst, Dauer = Summe der Teile */
function blockRows(block: Entry[]): Row[] {
  const out: Row[] = [];
  for (const x of block) {
    const min = Math.round((new Date(x.endedAt!).getTime() - new Date(x.startedAt).getTime()) / 60_000);
    const hit = out.find((r) => r.client?.id === x.clientId && r.serviceId === (x.serviceId ?? '') && r.desc === x.description && r.aboutUserId === (x.aboutUserId ?? ''));
    if (hit) hit.minutes += min;
    else out.push({ key: rowKey++, client: x.clientId ? { id: x.clientId, kind: (x.clientKind as 'internal' | 'client') ?? 'client', number: x.clientNumber, name: x.clientName ?? '' } : null, serviceId: x.serviceId ?? '', minutes: min, desc: x.description, aboutUserId: x.aboutUserId ?? '' });
  }
  return out;
}
const newRow = (p: Partial<Row> = {}): Row => ({ key: rowKey++, client: null, serviceId: '', minutes: 0, desc: '', aboutUserId: '', ...p });

const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
/** „1:30“, „1,5“ (Stunden) oder „90“ (Minuten) → Minuten; sonst null */
function parseDur(s: string): number | null {
  const t = s.trim().replace(',', '.');
  if (/^\d{1,2}:\d{1,2}$/.test(t)) { const [h, m] = t.split(':').map(Number); return h! * 60 + m!; }
  if (/^\d+\.\d+$/.test(t)) return Math.round(parseFloat(t) * 60);
  if (/^\d+$/.test(t)) return Number(t);
  return null;
}

export function EntryDialog({ init, people, offDay, standardDay, onClose, onSave, onDelete, pending, error }: {
  init: DialogState; /** nur Chefs: Mitarbeiter, auf die sich eine Tätigkeit beziehen kann */ people?: { id: string; name: string }[]; offDay?: (date: string) => boolean; standardDay?: (date: string) => DayTemplate; onClose: () => void;
  onSave: (body: Record<string, unknown>, createMore: boolean) => void; onDelete?: () => void; pending: boolean; error: unknown;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const e = init.entry;

  const [date, setDate] = useState(localISODate(init.start));
  const [start, setStart] = useState(hhmm(init.start));
  const [end, setEnd] = useState(hhmm(init.end));
  const [brks, setBrks] = useState<{ at: string; min: number }[]>(() => {
    const b = init.block;
    const gaps = b ? b.slice(1).map((x, i) => ({ at: hhmm(new Date(b[i]!.endedAt!)), min: Math.round((new Date(x.startedAt).getTime() - new Date(b[i]!.endedAt!).getTime()) / 60_000) })).filter((g) => g.min > 0) : [];
    return gaps.length ? gaps : [{ at: '', min: 0 }];
  });
  const brk = brks.reduce((sum, b) => sum + (b.min || 0), 0); // Pausenminuten gesamt
  const setBrk = (i: number, patch: Partial<{ at: string; min: number }>) => setBrks((l) => l.map((b, n) => (n === i ? { ...b, ...patch } : b)));
  const [dur, setDur] = useState('');
  const [more, setMore] = useState(false);
  const [localErr, setLocalErr] = useState('');

  // Tätigkeiten: beim Bearbeiten genau eine (der Eintrag selbst)
  const [rows, setRows] = useState<Row[]>(() => init.block ? blockRows(init.block) : [e?.clientId ? newRow({ client: { id: e.clientId, kind: (e.clientKind as 'internal' | 'client') ?? 'client', number: e.clientNumber, name: e.clientName ?? '' }, serviceId: e.serviceId ?? '', desc: e.description, aboutUserId: e.aboutUserId ?? '' }) : newRow({ desc: e?.description ?? '' })]);
  const [focusSvc, setFocusSvc] = useState<number | null>(null);

  const netMin = Math.max(0, toMin(end) - toMin(start) - brk);
  useEffect(() => setDur(fromMin(netMin)), [netMin]);

  const applyDuration = (v: string) => {
    if (!/^\d{1,2}:\d{2}$/.test(v)) return setDur(fromMin(netMin));
    const total = toMin(v) + brk;
    setEnd(fromMin(Math.min(total + toMin(start), 24 * 60 - 1)));
  };

  /* ----- Tätigkeiten: die ganze Arbeitszeit muss verteilt werden. Eine Tätigkeit = die ganze Zeit; bei mehreren hat jede ihre Dauer, die Summe muss die Arbeitszeit ergeben ----- */
  const multi = rows.length > 1;
  const minutesOf = (r: Row) => (multi ? r.minutes : netMin);
  const left = multi ? netMin - rows.reduce((sum, r) => sum + r.minutes, 0) : 0; // >0: noch zu verteilen, <0: zu viel
  const setRow = (key: number, patch: Partial<Row>) => setRows((l) => l.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const biggest = Math.max(...rows.map((r) => (multi ? r.minutes : netMin)));
  const canAdd = rows.length < 12 && biggest >= 2;
  /** Neue Tätigkeit: nimmt die Hälfte der größten bisherigen Tätigkeit (auf 15 Min. gerundet) */
  const addRow = () => setRows((l) => {
    const base = l.map((r) => ({ ...r, minutes: l.length > 1 ? r.minutes : netMin }));
    const big = base.reduce((m, r) => (r.minutes > m.minutes ? r : m), base[0]!);
    const give = Math.min(big.minutes - 1, Math.max(1, Math.round(big.minutes / 2 / 15) * 15 || 1));
    return [...base.map((r) => (r.key === big.key ? { ...r, minutes: r.minutes - give } : r)), newRow({ minutes: give })];
  });
  /** Entfernen: die Zeit der gelöschten Tätigkeit geht an die Nachbarin, damit nichts verloren geht */
  const removeRow = (key: number) => setRows((l) => {
    if (l.length < 2) return l;
    const i = l.findIndex((r) => r.key === key);
    const to = i > 0 ? i - 1 : 1;
    return l.filter((r) => r.key !== key).map((r) => (r.key === l[to]!.key ? { ...r, minutes: r.minutes + l[i]!.minutes } : r));
  });
  /** Uhrzeit von–bis je Tätigkeit: die Tätigkeiten liegen nacheinander in der Arbeitszeit, Pausen werden übersprungen */
  const spanTexts = (() => {
    if (!multi) return new Map<number, string>();
    const pauses = brks.filter((b) => b.at && b.min > 0).map((b) => ({ at: toMin(b.at), min: b.min })).sort((x, y) => x.at - y.at);
    let t = toMin(start);
    const skip = () => { for (const p of pauses) if (t >= p.at && t < p.at + p.min) t = p.at + p.min; };
    const out = new Map<number, string>();
    for (const r of rows) {
      skip(); const from = t; let left = Math.max(0, r.minutes);
      while (left > 0) {
        skip();
        const next = pauses.find((p) => p.at > t);
        const take = next ? Math.min(left, next.at - t) : left;
        t += take; left -= take;
      }
      out.set(r.key, `${fromMin(from)}–${fromMin(t)}`);
    }
    return out;
  })();
  const step = (r: Row, d: number) => setRow(r.key, { minutes: Math.max(1, Math.min(24 * 60, r.minutes + d)) });

  /* ----- Zuletzt verwendet: ein Klick füllt die erste leere Tätigkeit (sonst die letzte) ----- */
  const recent = useQuery({ queryKey: ['clients-recent'], queryFn: () => api<RecentTarget[]>('/clients/recent'), staleTime: 30_000, enabled: !e });
  /** Kachel angeklickt: füllt die erste leere Tätigkeit (= ganze Zeit), sonst kommt eine neue dazu und teilt die größte Tätigkeit */
  const applyRecent = (t: RecentTarget) => {
    const pick: PickedClient = { id: t.clientId, kind: t.kind as 'internal' | 'client', number: t.clientNumber, name: t.clientName };
    setRows((l) => {
      const empty = l.find((r) => !r.client || !r.serviceId);
      if (empty) return l.map((r) => (r.key === empty.key ? { ...r, client: pick, serviceId: t.serviceId } : r));
      if (l.length >= 12) return l;
      const base = l.map((r) => ({ ...r, minutes: l.length > 1 ? r.minutes : netMin }));
      const big = base.reduce((m, r) => (r.minutes > m.minutes ? r : m), base[0]!);
      if (big.minutes < 2) return l;
      const give = Math.min(big.minutes - 1, Math.max(1, Math.round(big.minutes / 2 / 15) * 15 || 1));
      return [...base.map((r) => (r.key === big.key ? { ...r, minutes: r.minutes - give } : r)), newRow({ client: pick, serviceId: t.serviceId, minutes: give })];
    });
  };
  /** Trenner in der Zeitleiste gezogen: Zeit wandert zwischen Tätigkeit i und i+1 */
  const moveSplit = (i: number, nm: number) => setRows((l) => {
    const a = l[i], b = l[i + 1];
    if (!a || !b || a.minutes + b.minutes < 30) return l;
    const tot = a.minutes + b.minutes;
    const v = Math.max(15, Math.min(tot - 15, nm));
    return v === a.minutes ? l : l.map((r, k) => (k === i ? { ...r, minutes: v } : k === i + 1 ? { ...r, minutes: tot - v } : r));
  });

  /* ----- Pause schnell: Voreinstellungen setzen die Dauer und legen den Beginn passend (12:00, sonst Mitte) ----- */
  const quickPause = (min: number) => {
    const s = toMin(start), en = toMin(end);
    let at = 12 * 60;
    if (at <= s + 5 || at + min >= en - 5) at = Math.round((s + en - min) / 2 / 5) * 5;
    setBrks((l) => [{ at: fromMin(Math.max(s + 1, at)), min }, ...l.slice(1)]);
  };

  const { issues, notes, segs } = checkBreaks(start, end, brks);
  const segTxt = segmentsText(segs);

  /** Alles, was noch fehlt – jeweils mit klarer Anweisung, was zu tun ist */
  const todo: { text: string; fix?: { label: string; run: () => void } }[] = [];
  for (const m of issues) {
    const st = /^(\d\d:\d\d)–(\d\d:\d\d): .*am Stück/.exec(m); // zu lange Strecke ohne Pause → Pause genau dort vorschlagen
    const at = st ? Math.max(toMin(st[1]!) + 1, Math.round((toMin(st[1]!) + toMin(st[2]!) - 30) / 2 / 5) * 5) : 0;
    todo.push({ text: st ? `Zwischen ${st[1]} und ${st[2]} (${hm(toMin(st[2]!) - toMin(st[1]!))} Std.) fehlt eine Pause – gesetzlich höchstens 6 Std. am Stück.` : m, ...(st ? { fix: { label: `30 Min. Pause um ${fromMin(at)} einfügen`, run: () => setBrks((l) => (l[0] && !l[0].min ? [{ at: fromMin(at), min: 30 }, ...l.slice(1)] : [...l, { at: fromMin(at), min: 30 }])) } } : {}) });
  }
  for (const [i, r] of rows.entries()) {
    const nr = rows.length > 1 ? `Tätigkeit ${i + 1}: ` : '';
    if (!r.client) todo.push({ text: `${nr}Mandant wählen (oder „Intern“) – oben im Feld „Mandant“ suchen.` });
    else if (!r.serviceId) todo.push({ text: `${nr}Leistung für „${r.client.name}“ wählen – auf eine der Schaltflächen klicken (oder Ziffer drücken).` });
    if (multi && r.minutes < 1) todo.push({ text: `${nr}Dauer eintragen (mindestens 1 Minute) oder die Tätigkeit mit ✕ entfernen.` });
  }
  if (multi && left > 0) todo.push({ text: `Noch ${hm(left)} Std. der Arbeitszeit sind keiner Tätigkeit zugeordnet – Dauer einer Tätigkeit erhöhen oder „Rest“ zuweisen.` });
  if (multi && left < 0) todo.push({ text: `Die Tätigkeiten sind zusammen ${hm(-left)} Std. länger als die Arbeitszeit – Dauer einer Tätigkeit verkürzen oder eine entfernen.` });
  if (!(toMin(end) > toMin(start))) todo.push({ text: 'Das Ende muss nach dem Beginn liegen – Beginn/Ende oben anpassen.' });
  const targetProblem = todo.find((t) => !issues.some((m) => t.text.endsWith(m)))?.text ?? '';

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    setLocalErr('');
    const s = new Date(`${date}T${start}`);
    const en = new Date(`${date}T${end}`);
    if (!(en > s)) return setLocalErr('Das Ende muss nach dem Beginn liegen.');
    if (targetProblem) return setLocalErr(targetProblem);
    const used = brks.filter((b) => b.min > 0).sort((x, y) => toMin(x.at) - toMin(y.at));
    let prevEnd = s;
    for (const [i, b] of used.entries()) {
      const nr = used.length > 1 ? `Die ${i + 1}. Pause` : 'Die Pause';
      if (!b.at) return setLocalErr('Bitte angeben, wann die Pause beginnt.');
      const bs = new Date(`${date}T${b.at}`);
      if (bs <= prevEnd) return setLocalErr(`${nr} muss nach dem Beginn bzw. der vorherigen Pause starten.`);
      prevEnd = new Date(bs.getTime() + b.min * 60_000);
      if (prevEnd >= en) return setLocalErr(`${nr} muss vor dem Ende enden.`);
    }
    const breaks = used.map((b) => ({ at: new Date(`${date}T${b.at}`).toISOString(), minutes: b.min }));
    const times = { startedAt: s.toISOString(), endedAt: en.toISOString(), ...(breaks.length ? { breaks } : {}) };
    const first = rows[0]!;
    if (!multi) return onSave({ ...times, clientId: first.client!.id, serviceId: first.serviceId, description: first.desc, ...(people ? { aboutUserId: first.aboutUserId || null } : {}) }, more);
    onSave({ ...times, activities: rows.map((r, i) => ({ clientId: r.client!.id, serviceId: r.serviceId, description: r.desc, ...(people ? { aboutUserId: r.aboutUserId || null } : {}), ...(i < rows.length - 1 ? { minutes: r.minutes } : {}) })) }, more);
  };

  const blocked = todo.length > 0;

  return (
    <dialog
      ref={ref}
      className="modal tt-modal tt-wide"
      onClose={onClose}
      onClick={(ev) => ev.target === ref.current && onClose()}
      onKeyDown={(ev) => { if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') { ev.preventDefault(); ref.current?.querySelector<HTMLFormElement>('form')?.requestSubmit(); } }}
    >
      <form onSubmit={submit}>
        <div className="md-head">
          <span className="md-tab"><Clock size={15} /> {init.block ? 'Arbeitsblock bearbeiten' : e ? 'Eintrag bearbeiten' : 'Zeit erfassen'}</span>
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={() => ref.current?.close()}><X size={20} /></button>
        </div>

        <div className="md-blue md-4">
          <label className="c2">Datum<DateField required value={date} onChange={setDate} label="Datum" /></label>
          <label className="c1">Beginn<TimeField required value={start} onChange={setStart} label="Beginn" /></label>
          <label className="c1">Ende<TimeField required value={end} onChange={setEnd} label="Ende" /></label>
          {!e && (
            <div className="md-full presets" aria-label="Schnellwahl Zeit">
              {(() => {
                const t = standardDay?.(date) ?? { start: '08:00', end: '16:30', breakAt: '12:00', breakMin: 30 };
                const short = (v: string) => v.replace(/^0/, '').replace(/:00$/, '');
                return <button type="button" onClick={() => { setStart(t.start); setEnd(t.end); setBrks([t.breakMin > 0 ? { at: t.breakAt, min: t.breakMin } : { at: '', min: 0 }]); }} title="Standardtag für diesen Wochentag – in „Mein Konto“ änderbar">Standardtag {short(t.start)}–{short(t.end)}</button>;
              })()}
              <button type="button" onClick={() => { setStart('08:00'); setEnd('12:00'); setBrks([{ at: '', min: 0 }]); }}>Vormittag</button>
              <button type="button" onClick={() => { setStart('13:00'); setEnd('17:00'); setBrks([{ at: '', min: 0 }]); }}>Nachmittag</button>
              <button type="button" onClick={() => { const d = new Date(); setEnd(fromMin(Math.round((d.getHours() * 60 + d.getMinutes()) / 5) * 5)); }}>Ende = jetzt</button>
            </div>
          )}
          <div className="md-full pauses">
            <span className="pauses-label">{brks.length > 1 ? 'Pausen' : 'Pause'} (ab 6 Std. Pflicht)</span>
            {brks.map((b, i) => (
              <div key={i} className="pause-row">
                <span className="md-suffix pause">
                  <span>um</span><TimeField value={b.at} onChange={(v) => setBrk(i, { at: v })} label={`Pausenbeginn ${i + 1}`} />
                  <span>für</span><input type="number" min={0} max={600} step={5} value={b.min || ''} placeholder="0" onChange={(ev) => setBrk(i, { min: Math.max(0, Number(ev.target.value) || 0) })} aria-label={`Pausendauer ${i + 1} in Minuten`} />
                  <span>Min.</span>
                </span>
                {brks.length > 1 && <button type="button" className="pause-x" aria-label="Pause entfernen" onClick={() => setBrks((l) => l.filter((_, n) => n !== i))}><X size={16} /></button>}
              </div>
            ))}
            <div className="pause-quick">
              {[15, 30, 45, 60].map((m) => <button key={m} type="button" className={brks[0]?.min === m ? 'on' : ''} onClick={() => quickPause(m)}>{m} Min.</button>)}
              {brks.length < 5 && <button type="button" className="pause-add" onClick={() => setBrks((l) => [...l, { at: '', min: 0 }])}><Plus size={14} /> Weitere Pause</button>}
            </div>
          </div>
          <div className="md-net md-full" aria-live="polite">
            <label className="net-edit">Arbeitszeit
              <input type="text" inputMode="numeric" value={dur} onChange={(ev) => setDur(ev.target.value)} onBlur={(ev) => applyDuration(ev.target.value)} placeholder="H:MM" aria-label="Dauer" />
            </label>
            <span className="net-txt">{hm(netMin)} Std. netto{brk ? ` · ${brk} Min. Pause` : ''}</span>
          </div>
          {offDay?.(date) && <span className="md-full md-hint note">Laut Sollzeit ist an diesem Tag kein Arbeitstag. Zeit lässt sich trotzdem erfassen – bei Teilzeit zählt sie als Plusstunden.</span>}
          {notes.map((m) => <span key={m} className="md-full md-hint note">{m}</span>)}
          {issues.length === 0 && segs.length > 1 && !multi && <span className="md-full md-hint">Wird als {segs.length} Einträge erfasst: {segTxt}</span>}
        </div>

        <div className="md-body">
          <div className="act-head">
            <h3>Was hast du in dieser Zeit gemacht?</h3>
          </div>

          {netMin > 0 && (
            <div>
              <TimeBar
                gross={Math.max(1, toMin(end) - toMin(start))}
                pauses={brks.filter((b) => b.at && b.min > 0).map((b) => ({ off: toMin(b.at) - toMin(start), min: b.min }))}
                acts={rows.map((r) => ({ key: r.key, minutes: multi ? r.minutes : netMin, color: r.client ? `hsl(${hue(r.client.id)} 60% 48%)` : 'transparent', label: r.client ? (r.client.kind === 'internal' ? 'Intern' : r.client.name) : '' }))}
                editable={multi}
                onMove={moveSplit}
              />
              <div className="tscale"><span>{start}</span>{multi && <span>Trenner ziehen oder unten Dauer ändern</span>}<span>{end}</span></div>
            </div>
          )}

          {!e && recent.data && recent.data.length > 0 && (
            <div aria-label="Schnellwahl Mandanten">
              {(['recent', 'own'] as const).map((why) => {
                const list = recent.data!.filter((t) => (t.reason ?? 'recent') === why).slice(0, why === 'recent' ? 6 : 4);
                return list.length > 0 && (
                  <div key={why}>
                    <div className="tiles-lab">{why === 'recent' ? <><Zap size={13} /> Zuletzt gebucht – ein Klick</> : <>Meine Mandanten</>}</div>
                    <div className="tiles">
                      {list.map((t) => (
                        <button key={`${t.clientId}${t.serviceId}`} type="button" className="tile" style={{ ['--c' as string]: t.kind === 'internal' ? 'var(--muted)' : `hsl(${hue(t.clientId)} 60% 48%)` }} onClick={() => applyRecent(t)} title={`${clientText({ number: t.clientNumber, name: t.clientName })} · ${t.serviceName}`}>
                          <b>{t.kind === 'internal' ? 'Intern' : t.clientName}</b>
                          <span>{t.clientNumber ? `${t.clientNumber} · ` : ''}{t.serviceName}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {rows.map((r, i) => {
            const m = minutesOf(r);
            const h = hue(r.client?.id ?? null);
            return (
              <div key={r.key} className="act-row" style={r.client ? { ['--act' as string]: `hsl(${h} 60% 48%)` } : undefined}>
                <div className="act-top">
                  <div className="act-client">
                    <ClientPicker value={r.client} autoFocus={i === 0 && !e} onChange={(c) => { setRow(r.key, { client: c, serviceId: c.id === r.client?.id ? r.serviceId : '' }); setFocusSvc(r.key); }} />
                    {people && (
                      <select className="act-about" aria-label={`Betrifft Mitarbeiter ${i + 1}`} value={r.aboutUserId} onChange={(ev) => setRow(r.key, { aboutUserId: ev.target.value })}>
                        <option value="">Auf Mitarbeiter buchen (optional)</option>
                        {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    )}
                  </div>
                  {multi && spanTexts.get(r.key) && <span className="act-span muted small nowrap" title="Uhrzeit dieser Tätigkeit (Pausen ausgenommen)">{spanTexts.get(r.key)}</span>}
                  {multi && (
                    <div className={`act-dur ${m < 1 ? 'bad' : ''}`}>
                      <button type="button" aria-label="15 Minuten weniger" onClick={() => step(r, -15)}><Minus size={14} /></button>
                      <input aria-label={`Dauer Tätigkeit ${i + 1}`} defaultValue={hm(r.minutes)} key={r.minutes} onBlur={(ev) => { const v = parseDur(ev.target.value); if (v && v >= 1) setRow(r.key, { minutes: Math.min(v, 24 * 60) }); else ev.target.value = hm(r.minutes); }} onKeyDown={(ev) => ev.key === 'Enter' && (ev.preventDefault(), (ev.target as HTMLInputElement).blur())} />
                      <button type="button" aria-label="15 Minuten mehr" onClick={() => step(r, 15)}><Plus size={14} /></button>
                    </div>
                  )}
                  {multi && <button type="button" className="icon-btn act-x" aria-label={`Tätigkeit ${i + 1} entfernen`} onClick={() => removeRow(r.key)}><X size={16} /></button>}
                </div>
                {r.client && <ServiceChips clientId={r.client.id} value={r.serviceId} onChange={(id) => setRow(r.key, { serviceId: id })} focusFirst={focusSvc === r.key && !r.serviceId} onFocused={() => setFocusSvc(null)} includeId={e?.serviceId ?? undefined} />}
                <input className="act-desc" maxLength={1000} value={r.desc} onChange={(ev) => setRow(r.key, { desc: ev.target.value })} placeholder="Kurz beschreiben, was gemacht wurde (optional)" aria-label={rows.length > 1 ? `Beschreibung Tätigkeit ${i + 1}` : 'Beschreibung'} />
              </div>
            );
          })}

          {(
            <button type="button" className="act-add" disabled={!canAdd} onClick={addRow} title={canAdd ? 'Zeit auf mehrere Mandanten/Leistungen aufteilen' : undefined}>
              <Plus size={15} /> Weitere Tätigkeit in dieser Zeit
            </button>
          )}
          {multi && (
            <div className={`act-sum ${left === 0 ? 'ok' : 'bad'}`} aria-live="polite">
              <span>Verteilt {hm(netMin - left)} von {hm(netMin)} Std.</span>
              {left > 0 && rows.map((r, i) => <button key={r.key} type="button" onClick={() => setRow(r.key, { minutes: r.minutes + left })}>Rest ({hm(left)}) zu Tätigkeit {i + 1}</button>)}
              {left === 0 && <span>✓ alles zugeordnet</span>}
            </div>
          )}
          {todo.length > 0 && (
            <div className="todo" role="alert">
              <strong>Noch zu erledigen <span className="todo-n">{todo.length}</span></strong>
              <ul>{todo.map((t) => <li key={t.text}><span className="todo-dot" aria-hidden="true" /><span className="todo-t">{t.text}</span>{t.fix && <button type="button" className="fix-pause" onClick={t.fix.run}>{t.fix.label}</button>}</li>)}</ul>
            </div>
          )}
          {todo.length === 0 && <div className="todo ok" role="status"><strong>✓ Alles bereit</strong> <span className="muted small">Strg/⌘ + Enter speichert</span></div>}

          {e && (
            <div className="audit">
              <div><strong>Erstellt</strong> {dateTimeDE(e.createdAt)}{e.createdByName && <> · {e.createdByName}</>}</div>
              <div><strong>Zuletzt geändert</strong> {dateTimeDE(e.updatedAt)}{e.updatedByName && <> · {e.updatedByName}</>}</div>
            </div>
          )}

          <ErrorMsg error={localErr ? new Error(localErr) : error} />
          <div className="md-foot">
            {onDelete && <button type="button" className="btn ghost-danger" onClick={() => confirm(init.block ? `Den ganzen Arbeitsblock (${init.block.length} Teile) löschen?` : 'Eintrag löschen?') && onDelete()}><Trash2 size={16} /> Löschen</button>}
            <span className="spacer" />
            
            {!e && <label className="check"><input type="checkbox" checked={more} onChange={(ev) => setMore(ev.target.checked)} /> Weitere erstellen</label>}
            <button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button>
            <button className="btn primary" disabled={pending || blocked} title={todo.length ? 'Erst erledigen: ' + todo.map((t) => t.text).join(' ') : 'Speichern (Strg/⌘ + Enter)'}>Speichern</button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

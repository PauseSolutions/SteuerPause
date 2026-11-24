import { Clock, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { dateTimeDE, localISODate, type Entry, type Project } from '../../api';
import { DateField, ErrorMsg, TimeField } from '../../ui';

import { hhmm } from './helpers';
import { checkBreaks, fromMin, segmentsText, toMin } from './breaks';

/* ---------- Dialog zum Anlegen/Bearbeiten (nach Clockodo-Vorbild) ---------- */
export interface DialogState { entry?: Entry; start: Date; end: Date }

export function EntryDialog({ init, projects, offDay, onClose, onSave, onDelete, pending, error }: {
  init: DialogState; projects: Project[]; offDay?: (date: string) => boolean; onClose: () => void;
  onSave: (body: Record<string, unknown>, createMore: boolean) => void; onDelete?: () => void; pending: boolean; error: unknown;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const e = init.entry;

  const [date, setDate] = useState(localISODate(init.start));
  const [start, setStart] = useState(hhmm(init.start));
  const [end, setEnd] = useState(hhmm(init.end));
  const [brks, setBrks] = useState<{ at: string; min: number }[]>([{ at: '', min: 0 }]);
  const brk = brks.reduce((sum, b) => sum + (b.min || 0), 0); // Pausenminuten gesamt
  const setBrk = (i: number, patch: Partial<{ at: string; min: number }>) => setBrks((l) => l.map((b, n) => (n === i ? { ...b, ...patch } : b)));
  const [dur, setDur] = useState('');
  const DELETED = '__deleted__';
  const initialProject = e?.projectId ?? (e?.deletedProjectName ? DELETED : ''); // Standard: Kein Projekt
  const [project, setProject] = useState(initialProject);
  const [desc, setDesc] = useState(e?.description ?? '');
  const [more, setMore] = useState(false);
  const [localErr, setLocalErr] = useState('');

  const netMin = Math.max(0, toMin(end) - toMin(start) - brk);
  useEffect(() => setDur(fromMin(netMin)), [netMin]);
  const selectable = projects.filter((p) => p.active || p.id === project);

  const applyDuration = (v: string) => {
    if (!/^\d{1,2}:\d{2}$/.test(v)) return setDur(fromMin(netMin));
    const total = toMin(v) + brk;
    setEnd(fromMin(Math.min(total + toMin(start), 24 * 60 - 1)));
  };

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    setLocalErr('');
    const s = new Date(`${date}T${start}`);
    const en = new Date(`${date}T${end}`);
    if (!(en > s)) return setLocalErr('Das Ende muss nach dem Beginn liegen.');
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
    // Beim Bearbeiten wird das Projekt nur gesendet, wenn es geändert wurde (so bleibt „gelöscht“ erhalten, wenn man es nicht anfasst)
    const projectPart = !e || project !== initialProject ? { projectId: project === DELETED ? undefined : project || null } : {};
    onSave({ ...projectPart, description: desc, startedAt: s.toISOString(), endedAt: en.toISOString(), ...(breaks.length ? { breaks } : {}) }, more);
  };

  /**
   * Live-Prüfung (gleiche Regeln wie der Server): Fehler sperren das Speichern, Hinweise nicht.
   * Alles wird oben im roten Bereich als Kacheln angezeigt und verschwindet, sobald es behoben ist.
   */
  const { issues, notes, segs } = checkBreaks(start, end, brks);
  const segTxt = segmentsText(segs);

  return (
    <dialog ref={ref} className="modal tt-modal" onClose={onClose} onClick={(ev) => ev.target === ref.current && onClose()}>
      <form onSubmit={submit}>
        <div className="md-head">
          <span className="md-tab"><Clock size={15} /> {e ? 'Eintrag bearbeiten' : 'Zeit erfassen'}</span>
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={() => ref.current?.close()}><X size={20} /></button>
        </div>

        <div className="md-blue">
          <label>Datum<DateField required value={date} onChange={setDate} label="Datum" /></label>
          <label>Dauer
            <input type="text" inputMode="numeric" value={dur} onChange={(ev) => setDur(ev.target.value)} onBlur={(ev) => applyDuration(ev.target.value)} placeholder="H:MM" aria-label="Dauer" />
          </label>
          <label>Beginn<TimeField required value={start} onChange={setStart} label="Beginn" /></label>
          <label>Ende<TimeField required value={end} onChange={setEnd} label="Ende" /></label>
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
            {brks.length < 5 && <button type="button" className="pause-add" onClick={() => setBrks((l) => [...l, { at: '', min: 0 }])}><Plus size={14} /> Weitere Pause</button>}
          </div>
          {offDay?.(date) && <span className="md-full md-hint note">Laut Sollzeit ist an diesem Tag kein Arbeitstag. Zeit lässt sich trotzdem erfassen – bei Teilzeit zählt sie als Plusstunden.</span>}
          {issues.map((m) => <span key={m} className="md-full md-hint warn"><TriangleAlert size={15} /> {m}</span>)}
          {notes.map((m) => <span key={m} className="md-full md-hint note">{m}</span>)}
          {issues.length === 0 && segs.length > 1 && <span className="md-full md-hint">Wird als {segs.length} Einträge erfasst: {segTxt}</span>}
        </div>

        <div className="md-body">
          <label className="md-label">Projekt (optional)
            <select value={project} onChange={(ev) => setProject(ev.target.value)}>
              <option value="">Kein Projekt</option>
              {e?.deletedProjectName && <option value={DELETED}>{e.deletedProjectName} (gelöscht)</option>}
              {selectable.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? '' : ' (archiviert)'}</option>)}
            </select>
          </label>
          <label className="md-label">Beschreibung
            <textarea rows={3} maxLength={1000} value={desc} onChange={(ev) => setDesc(ev.target.value)} placeholder="Beschreibung eingeben …" autoFocus />
            <span className="md-count">{desc.length}/1000</span>
          </label>

          {e && (
            <div className="audit">
              <div><strong>Erstellt</strong> {dateTimeDE(e.createdAt)}{e.createdByName && <> · {e.createdByName}</>}</div>
              <div><strong>Zuletzt geändert</strong> {dateTimeDE(e.updatedAt)}{e.updatedByName && <> · {e.updatedByName}</>}</div>
            </div>
          )}

          <ErrorMsg error={localErr ? new Error(localErr) : error} />
          <div className="md-foot">
            {onDelete && <button type="button" className="btn ghost-danger" onClick={() => confirm('Eintrag löschen?') && onDelete()}><Trash2 size={16} /> Löschen</button>}
            <span className="spacer" />
            {!e && <label className="check"><input type="checkbox" checked={more} onChange={(ev) => setMore(ev.target.checked)} /> Weitere erstellen</label>}
            <button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button>
            <button className="btn primary" disabled={pending || issues.length > 0} title={issues.length ? 'Bitte erst die roten Hinweise beheben' : undefined}>Speichern</button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

/* ---------- Seite ---------- */

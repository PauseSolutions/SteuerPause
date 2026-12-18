import { TimeField } from '../ui';
import type { DayTemplate } from '../api';

export const FALLBACK_DAY: DayTemplate = { start: '08:00', end: '16:30', breakAt: '12:00', breakMin: 30 };

/** Eine Zeile „Beginn – Ende, Pause um … für … Min.“ – für den Standardtag der Firma und die eigenen Wochentage */
export function DayFields({ value, onChange, label }: { value: DayTemplate; onChange: (v: DayTemplate) => void; label: string }) {
  const set = (p: Partial<DayTemplate>) => onChange({ ...value, ...p });
  return (
    <div className="dayfields">
      <TimeField value={value.start} onChange={(v) => set({ start: v })} label={`${label}: Beginn`} />
      <span>–</span>
      <TimeField value={value.end} onChange={(v) => set({ end: v })} label={`${label}: Ende`} />
      <span className="dayfields-sep">Pause</span>
      <TimeField value={value.breakAt} onChange={(v) => set({ breakAt: v })} label={`${label}: Pause ab`} />
      <span>für</span>
      <input type="number" min={0} max={240} step={5} value={value.breakMin || ''} placeholder="0" aria-label={`${label}: Pausendauer in Minuten`} onChange={(e) => set({ breakMin: Math.max(0, Number(e.target.value) || 0) })} />
      <span>Min.</span>
    </div>
  );
}

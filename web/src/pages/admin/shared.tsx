/** Gemeinsame Bausteine der Administrations-Seiten */
import { useQuery } from '@tanstack/react-query';
import { api, parseWorkdays, WEEKDAY_SHORT } from '../../api';

export interface StateInfo { code: string; name: string }
export const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

export function StateSelect({ name, defaultValue, value, onChange, inheritLabel, label = 'Bundesland' }: { label?: string; name?: string; defaultValue?: string; value?: string; onChange?: (v: string) => void; inheritLabel?: string }) {
  const states = useQuery({ queryKey: ['states'], queryFn: () => api<StateInfo[]>('/states'), staleTime: Infinity });
  return (
    <select name={name} aria-label={label} {...(onChange ? { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) } : { defaultValue })}>
      {inheritLabel && <option value="">{inheritLabel}</option>}
      {states.data?.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
    </select>
  );
}

/** Arbeitstage wählen (Mo–So). Sind alle Tage abgewählt, arbeitet die Person nie (Freelancer): überall „nicht verfügbar“ */
export function WorkdayChips({ value, onChange, label = 'Arbeitstage' }: { value: string; onChange: (v: string) => void; label?: string }) {
  const on = parseWorkdays(value);
  return (
    <div className="wd-chips" role="group" aria-label={label}>
      {WEEKDAY_SHORT.map((n, i) => {
        const d = i + 1;
        return (
          <button key={d} type="button" className={on.has(d) ? 'on' : ''} aria-pressed={on.has(d)} onClick={() => { const next = new Set(on); if (next.has(d)) next.delete(d); else next.add(d); onChange([...next].sort().join('')); }}>{n}</button>
        );
      })}
    </div>
  );
}

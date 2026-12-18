import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type DayTemplate, type Me, type Settings } from '../api';
import { Card, ErrorMsg, SaveBar, useApiMutation } from '../ui';
import { DayFields, FALLBACK_DAY } from './DayFields';

const DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const txt = (t: DayTemplate) => `${t.start}–${t.end}${t.breakMin ? `, Pause ${t.breakAt} (${t.breakMin} Min.)` : ', keine Pause'}`;

/** „Meine Standardzeiten“: pro Wochentag eigene Zeiten – sonst gilt der Standardtag der Firma */
export function MyDays({ me }: { me: Me }) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const company = settings.data?.defaultDay ?? FALLBACK_DAY;
  const start = me.dayTemplates ?? {};
  const [own, setOwn] = useState<Record<string, DayTemplate>>(start);
  const dirty = JSON.stringify(own) !== JSON.stringify(start);
  const save = useApiMutation((templates: Record<string, DayTemplate | null>) => api('/auth/day-templates', { method: 'PUT', body: { templates } }), [['me']]);
  return (
    <>
      <Card title="Meine Standardzeiten">
        <p className="muted" style={{ marginTop: 0 }}>Die Schnellwahl „Standardtag“ beim Zeit erfassen füllt Beginn, Ende und Pause für dich aus. Standard ist die Zeit der Firma ({txt(company)}). Für einzelne Wochentage kannst du eigene Zeiten festlegen.</p>
        <div className="daygrid">
          {DAYS.map((name, i) => {
            const k = String(i + 1);
            const mine = own[k];
            return (
              <div key={k} className="dayrow">
                <span className="dayrow-lab">{name}</span>
                <div className="dayrow-own">
                  <label className="switch"><input type="checkbox" checked={!!mine} onChange={(e) => setOwn((o) => { const { [k]: _x, ...rest } = o; return e.target.checked ? { ...rest, [k]: { ...company } } : rest; })} /><span>{mine ? 'Eigene Zeiten' : 'Firmenstandard'}</span></label>
                  {mine ? <DayFields label={name} value={mine} onChange={(v) => setOwn((o) => ({ ...o, [k]: v }))} /> : <span className="muted small">{txt(company)}</span>}
                </div>
              </div>
            );
          })}
        </div>
        <ErrorMsg error={save.error} />
      </Card>
      <SaveBar dirty={dirty} pending={save.isPending} error={null} onSave={() => save.mutate(Object.fromEntries(DAYS.map((_, i) => [String(i + 1), own[String(i + 1)] ?? null])))} onReset={() => setOwn(start)} />
    </>
  );
}

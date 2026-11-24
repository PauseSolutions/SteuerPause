import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { api, type Holiday } from '../../api';
import { Card, DateField, ErrorMsg, formData, post, useApiMutation } from '../../ui';
import { YearPicker } from '../Absences';

import { StateSelect } from './shared';

/* ====================== Feiertage ====================== */
export function Holidays() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [state, setState] = useState('NW');
  const list = useQuery({ queryKey: ['holidays', year, state, 'admin'], queryFn: () => api<Holiday[]>(`/holidays?year=${year}&state=${state}`) });
  const add = useApiMutation((v: object) => post('/holidays/company', v), [['holidays'], ['preview']]);
  const del = useApiMutation((id: string) => api(`/holidays/company/${id}`, { method: 'DELETE' }), [['holidays'], ['preview']]);
  const byMonth = Object.entries(Object.groupBy(list.data ?? [], (h) => h.date.slice(0, 7)));

  return (
    <>
      <Card title="Feiertage" actions={<div className="row"><StateSelect value={state} onChange={setState} /><YearPicker year={year} setYear={setYear} /></div>}>
        {byMonth.map(([ym, items]) => (
          <div key={ym} className="hol-month">
            <h3>{new Date(ym + '-01T00:00:00').toLocaleDateString('de-DE', { month: 'long' })}</h3>
            {items!.map((h) => {
              const d = new Date(h.date + 'T00:00:00');
              return (
                <div key={h.date + h.name} className="hol-row">
                  <div className={`hol-date ${h.kind === 'company' ? 'company' : ''}`}><b>{d.getDate()}</b><span>{d.toLocaleDateString('de-DE', { weekday: 'short' })}</span></div>
                  <strong className="grow">{h.name}</strong>
                  {h.kind === 'company'
                    ? <><span className="badge brand">betrieblich</span><button className="link danger" onClick={() => del.mutate(h.id!)}>Entfernen</button></>
                    : <span className="badge">gesetzlich</span>}
                </div>
              );
            })}
          </div>
        ))}
        <p className="muted small">Regional begrenzte Feiertage (z. B. Mariä Himmelfahrt in Teilen Bayerns, Augsburger Friedensfest) sind nicht enthalten – dafür bitte betriebliche freie Tage nutzen.</p>
      </Card>
      <Card title="Betrieblichen freien Tag eintragen">
        <p className="muted" style={{ marginTop: 0 }}>Gilt für alle Mitarbeiter, z. B. ein Brückentag oder Betriebsferien. Der Tag zählt nicht als Urlaub und senkt das Soll.</p>
        <form className="row wrap" style={{ marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); add.mutate({ date: f.date, name: f.name }); e.currentTarget.reset(); }}>
          <div style={{ width: 170 }}><DateField name="date" required label="Datum" /></div>
          <input name="name" placeholder="Bezeichnung, z. B. Brückentag" required className="grow" />
          <button className="btn primary"><Plus size={16} /> Hinzufügen</button>
        </form>
        <ErrorMsg error={add.error ?? del.error} />
      </Card>
    </>
  );
}

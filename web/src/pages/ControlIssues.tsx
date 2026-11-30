import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, CircleCheckBig } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, dateDE, issueLabel, monthDE, type ComplianceIssue, type IssueCode, type User } from '../api';
import { useCompliance } from '../components/ComplianceList';
import { Card } from '../ui';
import { useUrlNumber, useUrlParam } from '../urlState';

const CODES = Object.keys(issueLabel) as IssueCode[];

/** Alle Auffälligkeiten (Arbeitszeitgesetz), nach Monaten gegliedert; filterbar nach Person, Zeitraum und Art */
export function ControlIssuesPage() {
  const [days, setDays] = useUrlNumber('tage', 365);
  const [person, setPerson] = useUrlParam('person', 'alle');
  const [art, setArt] = useUrlParam('art', 'alle');
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'archived'>[]>('/users') });
  const q = useCompliance(days, person === 'alle' ? undefined : person);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const issues = useMemo(() => (q.data?.issues ?? []).filter((i) => art === 'alle' || i.code === art), [q.data, art]);
  const byMonth = useMemo(() => {
    const m = new Map<string, ComplianceIssue[]>();
    for (const i of issues) { const k = i.date.slice(0, 7); m.set(k, [...(m.get(k) ?? []), i]); }
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [issues]);
  const counts = useMemo(() => {
    const c: Partial<Record<IssueCode, number>> = {};
    for (const i of q.data?.issues ?? []) c[i.code] = (c[i.code] ?? 0) + 1;
    return c;
  }, [q.data]);
  const total = q.data?.issues.length ?? 0;
  // Standard: der neueste Monat ist offen, bei wenigen Treffern alle
  const isOpen = (k: string, idx: number) => open[k] ?? (idx === 0 || issues.length <= 12);
  const setAllOpen = (v: boolean) => setOpen(Object.fromEntries(byMonth.map(([k]) => [k, v])));
  const showUser = person === 'alle';

  return (
    <>
      <Card
        title="Auffälligkeiten – Arbeitszeitgesetz"
        actions={
          <div className="row">
            <select value={person} onChange={(e) => setPerson(e.target.value)} aria-label="Mitarbeiter">
              <option value="alle">Alle Mitarbeiter</option>
              {(users.data ?? []).filter((u) => !u.archived).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Zeitraum">
              <option value={30}>Letzte 30 Tage</option><option value={90}>Letzte 90 Tage</option><option value={365}>Letzte 12 Monate</option><option value={730}>Letzte 24 Monate</option>
            </select>
          </div>
        }
      >
        <div className="abs-filter" role="group" aria-label="Art filtern">
          <button type="button" className={art === 'alle' ? 'on' : ''} aria-pressed={art === 'alle'} onClick={() => setArt('alle')}>Alle <span className="n">{total}</span></button>
          {CODES.filter((c) => counts[c]).map((c) => (
            <button key={c} type="button" className={art === c ? 'on' : ''} aria-pressed={art === c} onClick={() => setArt(c)}>{issueLabel[c]} <span className="n">{counts[c]}</span></button>
          ))}
        </div>
        {q.data && issues.length === 0 ? (
          <div className="empty"><CircleCheckBig size={30} /><span>Keine Auffälligkeiten in dieser Auswahl.</span></div>
        ) : (
          <>
            {byMonth.length > 1 && (
              <div className="row" style={{ justifyContent: 'flex-end', marginBottom: '0.4rem' }}>
                <button type="button" className="link" onClick={() => setAllOpen(true)}>Alle Monate aufklappen</button>
                <button type="button" className="link" onClick={() => setAllOpen(false)}>Alle zuklappen</button>
              </div>
            )}
            <div className="month-groups">
              {byMonth.map(([ym, list], idx) => {
                const o = isOpen(ym, idx);
                const byCode: Partial<Record<IssueCode, number>> = {};
                for (const i of list) byCode[i.code] = (byCode[i.code] ?? 0) + 1;
                return (
                  <section key={ym} className={`month-group ${o ? 'open' : ''}`}>
                    <button type="button" className="month-head" aria-expanded={o} onClick={() => setOpen((s) => ({ ...s, [ym]: !o }))}>
                      {o ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                      <strong>{monthDE(ym)}</strong>
                      <span className="n">{list.length} {list.length === 1 ? 'Auffälligkeit' : 'Auffälligkeiten'}</span>
                      <span className="mini-badges">{(Object.entries(byCode) as [IssueCode, number][]).map(([c, n]) => <span key={c} className="badge rejected">{issueLabel[c]} · {n}</span>)}</span>
                    </button>
                    {o && (
                      <div className="table-wrap">
                        <table>
                          <thead><tr><th>Datum</th>{showUser && <th>Mitarbeiter</th>}<th>Auffälligkeit</th><th className="num">Arbeitszeit</th></tr></thead>
                          <tbody>
                            {list.map((i, n) => (
                              <tr key={`${i.userId}-${i.date}-${i.code}-${n}`}>
                                <td className="nowrap">{dateDE(i.date)}</td>
                                {showUser && <td><strong>{i.userName}</strong></td>}
                                <td><span className="badge rejected">{issueLabel[i.code]}</span> <span className="muted small">{i.message}</span></td>
                                <td className="num nowrap">{i.workHours.toLocaleString('de-DE')} h</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          </>
        )}
      </Card>
    </>
  );
}

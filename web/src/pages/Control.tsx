import { useQuery } from '@tanstack/react-query';
import { ShieldAlert, TriangleAlert } from 'lucide-react';
import { useUrlNumber } from '../urlState';
import { Link, Route, Routes } from 'react-router';
import { api, hm, issueLabel, monthDE, type IssueCode, type TeamOverview } from '../api';
import { ComplianceList } from '../components/ComplianceList';
import { GreyedValue, NoBindingTag } from '../components/NoBinding';
import { Card, SubNav } from '../ui';
import { ControlIssuesPage } from './ControlIssues';

const signed = (n: number) => `${n > 0 ? '+' : ''}${n.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
const num = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 1 });
const shortMonth = (ym: string) => monthDE(ym).split(' ')[0]!.slice(0, 3);

/** Chef-Kontrolle: Überstunden, Resturlaub, ausstehende AUs und Zeitverstöße aller Mitarbeiter */
/** Kontrolle: Reiter „Überblick“ und „Auffälligkeiten“ (alle Zeitverstöße nach Monaten) */
export function ControlRoutes() {
  return (
    <>
      <SubNav label="Kontrolle" items={[{ to: '/kontrolle', label: 'Überblick', icon: ShieldAlert, end: true }, { to: '/kontrolle/auffaelligkeiten', label: 'Auffälligkeiten', icon: TriangleAlert }]} />
      <Routes>
        <Route index element={<ControlPage />} />
        <Route path="auffaelligkeiten" element={<ControlIssuesPage />} />
      </Routes>
    </>
  );
}

function ControlPage() {
  const q = useQuery({ queryKey: ['overview'], queryFn: () => api<TeamOverview>('/overview/team?months=6') });
  const [days, setDays] = useUrlNumber('tage', 90);
  const users = q.data?.users ?? [];
  const withIssues = users.filter((u) => u.issueCount > 0).length;
  const missing = users.reduce((s, u) => s + u.sickNotesMissing, 0);
  const total = users.reduce((s, u) => s + u.issueCount, 0);
  const minus = users.filter((u) => u.timeBinding !== false && u.overtime.balanceHours < 0).length;

  return (
    <>
      <div className="kpis">
        <div className="kpi"><div className="muted small">Zeitverstöße (90 Tage)</div><div className={`big ${total ? 'neg' : 'pos'}`}>{total}</div></div>
        <div className="kpi"><div className="muted small">Mitarbeiter mit Auffälligkeiten</div><div className={`big ${withIssues ? 'neg' : 'pos'}`}>{withIssues}</div></div>
        <div className="kpi"><div className="muted small">AU ausstehend</div><div className={`big ${missing ? 'neg' : 'pos'}`}>{missing}</div></div>
        <div className="kpi"><div className="muted small">Mitarbeiter im Minus</div><div className={`big ${minus ? 'neg' : ''}`}>{minus}</div></div>
      </div>

      <Card title="Mitarbeiter im Überblick">
        <div className="table-wrap" style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Mitarbeiter</th>
                <th className="num">Überstunden-Konto</th>
                <th>Entwicklung (Monatssaldo)</th>
                <th className="num">Resturlaub Ende {q.data?.year}</th>
                <th>Hinweise</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const v = u.vacation;
                const total = v.entitlement + v.carryover;
                return (
                  <tr key={u.id}>
                    <td><Link to={`/team/${u.id}`} className="link"><strong>{u.name}</strong></Link>{u.timeBinding === false && <div><NoBindingTag /></div>}</td>
                    {u.timeBinding === false ? <td className="num"><span className="nb-greyed"><strong><GreyedValue /></strong></span><div className="muted small">Monat: {hm(u.monthHours)} h</div></td> : <td className={`num ${u.overtime.balanceHours < 0 ? 'neg' : 'pos'}`}><strong>{signed(u.overtime.balanceHours)} h</strong></td>}
                    <td className={u.timeBinding === false ? 'nb-greyed' : undefined}>
                      {u.timeBinding === false ? <GreyedValue /> : <>
                      <div className="row wrap" style={{ gap: '0.3rem' }}>
                        {u.overtime.months.map((m) => (
                          <span key={m.month} className={`badge ${m.balanceHours < 0 ? 'rejected' : m.balanceHours > 0 ? 'approved' : ''}`} title={`${monthDE(m.month)}: ${signed(m.balanceHours)} h (Konto ${signed(m.cumulativeHours)} h)`}>
                            {shortMonth(m.month)} {signed(m.balanceHours)}
                          </span>
                        ))}
                        {u.overtime.months.length === 0 && <span className="muted small">–</span>}
                      </div>
                      </>}
                    </td>
                    <td className="num">
                      <strong>{num(v.remaining)}</strong> <span className="muted small">von {num(total)} Tagen</span>
                      {v.pending > 0 && <div className="muted small">{num(v.pending)} beantragt</div>}
                    </td>
                    <td>
                      <div className="row wrap" style={{ gap: '0.3rem' }}>
                        {u.sickNotesMissing > 0 && <span className="badge rejected"><ShieldAlert size={12} /> AU ausstehend{u.sickNotesMissing > 1 ? ` (${u.sickNotesMissing})` : ''}</span>}
                        {(Object.entries(u.issuesByCode) as [IssueCode, number][]).map(([c, n]) => <span key={c} className="badge rejected"><TriangleAlert size={12} /> {issueLabel[c]} ({n})</span>)}
                        {u.sickNotesMissing === 0 && u.issueCount === 0 && <span className="badge approved">in Ordnung</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {q.data && users.length === 0 && <tr><td colSpan={5} className="muted">Keine Mitarbeiter.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="muted small">Monatssaldo = Ist minus Soll des Monats; das Konto enthält den Anfangssaldo. Resturlaub = Anspruch + Übertrag − genommene und beantragte Tage des Jahres.</p>
      </Card>

      <Card
        title="Zeiteinträge prüfen – Arbeitszeitgesetz"
        actions={
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Zeitraum">
            <option value={30}>Letzte 30 Tage</option><option value={90}>Letzte 90 Tage</option><option value={365}>Letzte 12 Monate</option>
          </select>
        }
      >
        <p className="muted small">Geprüft werden: Pause (mehr als 6 h → 30 Min., mehr als 9 h → 45 Min., Pausen ab 15 Min.), höchstens 10 h Arbeit pro Tag und 11 h Ruhezeit zwischen zwei Arbeitstagen. Pausen ergeben sich aus den Lücken zwischen den Zeiteinträgen eines Tages.</p>
        <ComplianceList days={days} showUser moreTo={`/kontrolle/auffaelligkeiten?tage=${days}`} />
      </Card>
    </>
  );
}

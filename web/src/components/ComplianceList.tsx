import { useQuery } from '@tanstack/react-query';
import { CircleCheckBig } from 'lucide-react';
import { api, dateDE, issueLabel, localISODate, type ComplianceIssue } from '../api';

const ago = (days: number) => { const d = new Date(); d.setDate(d.getDate() - days); return localISODate(d); };

/** Hinweise zu Zeiten, die nach dem Arbeitszeitgesetz problematisch sind (Pausen, 10-Stunden-Grenze, Ruhezeit) */
export function ComplianceList({ days = 90, userId, showUser }: { days?: number; userId?: string; showUser?: boolean }) {
  const q = useQuery({
    queryKey: ['compliance', days, userId ?? 'all'],
    queryFn: () => api<{ issues: ComplianceIssue[] }>(`/compliance?from=${ago(days)}&to=${localISODate(new Date())}${userId ? `&userId=${userId}` : ''}`),
  });
  const issues = q.data?.issues ?? [];
  if (q.data && issues.length === 0)
    return <div className="empty"><CircleCheckBig size={30} /><span>Keine Auffälligkeiten – alle Zeiten der letzten {days} Tage sind in Ordnung.</span></div>;
  return (
    <table>
      <thead><tr><th>Datum</th>{showUser && <th>Mitarbeiter</th>}<th>Auffälligkeit</th><th className="num">Arbeitszeit</th></tr></thead>
      <tbody>
        {issues.map((i, n) => (
          <tr key={`${i.userId}-${i.date}-${i.code}-${n}`}>
            <td>{dateDE(i.date)}</td>
            {showUser && <td><strong>{i.userName}</strong></td>}
            <td><span className="badge rejected">{issueLabel[i.code]}</span> <span className="muted small">{i.message}</span></td>
            <td className="num">{i.workHours.toLocaleString('de-DE')} h</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

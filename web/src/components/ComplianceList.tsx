import { useQuery } from '@tanstack/react-query';
import { ChevronDown, CircleCheckBig } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, dateDE, issueLabel, localISODate, type ComplianceIssue } from '../api';

const ago = (days: number) => { const d = new Date(); d.setDate(d.getDate() - days); return localISODate(d); };
const shortDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });

/** Auffälligkeiten laden (Hinweise zu Zeiten, die nach dem Arbeitszeitgesetz problematisch sind: Pausen, 10-Stunden-Grenze, Ruhezeit) */
export function useCompliance(days: number, userId?: string) {
  return useQuery({
    queryKey: ['compliance', days, userId ?? 'all'],
    queryFn: () => api<{ issues: ComplianceIssue[] }>(`/compliance?from=${ago(days)}&to=${localISODate(new Date())}${userId ? `&userId=${userId}` : ''}`),
  });
}

/**
 * Kurzliste: zeigt zuerst nur wenige Einträge (`limit`, Standard 5), damit sie nie endlos wird.
 * Mit `moreTo` führt „Alle ansehen“ auf die Detailseite (nach Monaten gegliedert); ohne `moreTo` klappt die Liste an Ort und Stelle auf
 * (begrenzte Höhe, scrollbar).
 */
export function ComplianceList({ days = 90, userId, showUser, limit = 5, moreTo }: { days?: number; userId?: string; showUser?: boolean; limit?: number; moreTo?: string }) {
  const q = useCompliance(days, userId);
  const [all, setAll] = useState(false);
  const issues = q.data?.issues ?? [];
  if (q.data && issues.length === 0)
    return <div className="empty"><CircleCheckBig size={30} /><span>Keine Auffälligkeiten – alle Zeiten der letzten {days} Tage sind in Ordnung.</span></div>;
  const shown = all ? issues : issues.slice(0, limit);
  const rest = issues.length - shown.length;
  return (
    <div className="issue-list">
      <ul className={`issues ${all ? 'scrolling' : ''}`}>
        {shown.map((i, n) => (
          <li key={`${i.userId}-${i.date}-${i.code}-${n}`} title={i.message}>
            <span className="d">{shortDate(i.date)}</span>
            {showUser && <strong className="who">{i.userName}</strong>}
            <span className="badge rejected">{issueLabel[i.code]}</span>
            <span className="h">{i.workHours.toLocaleString('de-DE')} h</span>
          </li>
        ))}
      </ul>
      {issues.length > limit && (
        <div className="issue-more">
          {moreTo
            ? <Link className="btn sm" to={moreTo}>Alle {issues.length} Auffälligkeiten ansehen →</Link>
            : <button type="button" className="btn sm" onClick={() => setAll((v) => !v)}>{all ? 'Weniger anzeigen' : <>Alle {issues.length} anzeigen <ChevronDown size={14} /></>}</button>}
          {!all && rest > 0 && <span className="muted small">{moreTo ? `${rest} weitere` : `${rest} weitere in den letzten ${days} Tagen`}</span>}
        </div>
      )}
    </div>
  );
}

export { dateDE };

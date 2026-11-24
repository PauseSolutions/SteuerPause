import { useQuery } from '@tanstack/react-query';
import { api, dateDE, typeLabel, type Absence } from '../api';
import { Card, ErrorMsg, post, useApiMutation } from '../ui';

export function ApprovalsPage() {
  const pending = useQuery({ queryKey: ['pending'], queryFn: () => api<Absence[]>('/absences?all=true&status=pending') });
  const decide = useApiMutation((v: { id: string; approve: boolean; note?: string }) => post(`/absences/${v.id}/decision`, { approve: v.approve, note: v.note || null }), [['pending'], ['absences'], ['balance'], ['team']]);
  return (
    <Card title="Offene Anträge">
      {pending.data?.length === 0 && <p className="muted">Keine offenen Anträge. 🎉</p>}
      <table>
        <tbody>
          {(pending.data ?? []).map((a) => (
            <tr key={a.id}>
              <td><strong>{a.userName}</strong></td>
              <td>{typeLabel[a.type]}</td>
              <td>{dateDE(a.startDate)}{a.endDate !== a.startDate && ` – ${dateDE(a.endDate)}`}{a.halfDay && ' (halber Tag)'}{a.note && <div className="muted">{a.note}</div>}</td>
              <td className="num">{a.days} Tage</td>
              <td className="nowrap">
                <button className="btn primary" onClick={() => decide.mutate({ id: a.id, approve: true })}>Genehmigen</button>{' '}
                <button className="btn danger" onClick={() => decide.mutate({ id: a.id, approve: false, note: prompt('Begründung (optional)') ?? undefined })}>Ablehnen</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorMsg error={decide.error} />
    </Card>
  );
}

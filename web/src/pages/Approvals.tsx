import { useQuery } from '@tanstack/react-query';
import { Calendar, CalendarOff, Check, CircleCheckBig, MessageSquare, Palmtree, ShieldAlert, ShieldCheck, Thermometer, X } from 'lucide-react';
import { useState } from 'react';
import { api, dateDE, statusLabel, typeLabel, type Absence, type Balance, type SickTodo } from '../api';
import { Card, ErrorMsg, post, useApiMutation } from '../ui';

const typeIcon = { vacation: Palmtree, sick: Thermometer, other: CalendarOff } as const;
const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

function Remaining({ userId, year }: { userId: string; year: number }) {
  const b = useQuery({ queryKey: ['balance', year, userId], queryFn: () => api<Balance>(`/absences/balance?year=${year}&userId=${userId}`) });
  return b.data ? <span><Palmtree size={14} /> Resturlaub {year}: <strong>{b.data.remaining} Tage</strong></span> : null;
}

export function ApprovalsPage() {
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const sick = useQuery({ queryKey: ['sicknotes'], queryFn: () => api<SickTodo[]>('/absences/sick-notes') });
  const pending = useQuery({ queryKey: ['pending'], queryFn: () => api<Absence[]>('/absences?all=true&status=pending') });
  const done = useQuery({
    queryKey: ['decided'],
    queryFn: async () => {
      const [a, r] = await Promise.all([api<Absence[]>('/absences?all=true&status=approved'), api<Absence[]>('/absences?all=true&status=rejected')]);
      return [...a, ...r].filter((x) => x.type !== 'sick').sort((x, y) => (y.decidedAt ?? '').localeCompare(x.decidedAt ?? '')).slice(0, 8);
    },
  });
  // Genehmigte, noch nicht vorbei: der Chef kann sie zurücknehmen (z. B. auf Bitte des Mitarbeiters)
  const upcoming = useQuery({
    queryKey: ['upcoming-approved'],
    queryFn: async () => {
      const today = new Date().toISOString().slice(0, 10);
      const list = await api<Absence[]>('/absences?all=true&status=approved');
      return list.filter((x) => x.type !== 'sick' && x.endDate >= today).sort((x, y) => x.startDate.localeCompare(y.startDate));
    },
  });
  const cancel = useApiMutation((id: string) => post(`/absences/${id}/cancel`), [['upcoming-approved'], ['decided'], ['pending'], ['absences'], ['balance'], ['team']]);
  const decide = useApiMutation(
    (v: { id: string; approve: boolean; note?: string }) => post(`/absences/${v.id}/decision`, { approve: v.approve, note: v.note || null }),
    [['pending'], ['decided'], ['absences'], ['balance'], ['team']],
    () => { setRejecting(null); setReason(''); },
  );
  const confirmNote = useApiMutation((id: string) => post(`/absences/${id}/sick-note`, { received: true }), [['sicknotes'], ['absences'], ['team']]);

  return (
    <>
      {!!sick.data?.length && (
        <Card title={`AU ausstehend (${sick.data.length})`}>
          <p className="muted" style={{ marginTop: 0 }}>Diese Mitarbeiter sind länger krank gemeldet, als es ohne ärztliche Bescheinigung (AU = Arbeitsunfähigkeitsbescheinigung) erlaubt ist. Sobald die AU vorliegt, bestätige den Eingang – dann steht dort „AU bestätigt“.</p>
          <div className="approvals">
            {sick.data.map((t) => (
              <div key={t.absenceId} className="approval sick">
                <span className="avatar lg">{initials(t.userName)}</span>
                <div>
                  <strong>{t.userName}</strong> <span className="badge rejected"><Thermometer size={13} /> Krank gemeldet</span>
                  <div className="approval-meta">
                    <span><Calendar size={14} /> {dateDE(t.start)} – {dateDE(t.end)}</span>
                    <span><strong>{t.calendarDays} Kalendertage</strong></span>
                    <span className="neg"><ShieldAlert size={14} /> AU nötig ab dem {(t.afterDays ?? 0) + 1}. Krankheitstag</span>
                  </div>
                </div>
                <div className="approval-actions">
                  <button className="btn success" disabled={confirmNote.isPending} onClick={() => confirmNote.mutate(t.absenceId)}><ShieldCheck size={16} /> AU bestätigen</button>
                </div>
              </div>
            ))}
          </div>
          <ErrorMsg error={confirmNote.error} />
        </Card>
      )}

      <Card title={`Offene Anträge${pending.data?.length ? ` (${pending.data.length})` : ''}`}>
        {pending.data?.length === 0 && (
          <div className="empty"><CircleCheckBig size={34} /><strong>Alles erledigt</strong><span>Es gibt keine offenen Anträge.</span></div>
        )}
        <div className="approvals">
          {(pending.data ?? []).map((a) => {
            const Icon = typeIcon[a.type];
            return (
              <div key={a.id} className="approval">
                <span className="avatar lg">{initials(a.userName)}</span>
                <div>
                  <strong>{a.userName}</strong> <span className="badge brand"><Icon size={13} /> {typeLabel[a.type]}{a.halfDay && ' · halber Tag'}</span>
                  <div className="approval-meta">
                    <span><Calendar size={14} /> {a.startDate === a.endDate ? dateDE(a.startDate) : `${dateDE(a.startDate)} – ${dateDE(a.endDate)}`}</span>
                    <span><strong>{a.days.toLocaleString('de-DE')} {a.days === 1 ? 'Tag' : 'Tage'}</strong></span>
                    {a.type === 'vacation' && <Remaining userId={a.userId} year={Number(a.startDate.slice(0, 4))} />}
                    {a.note && <span><MessageSquare size={14} /> {a.note}</span>}
                  </div>
                </div>
                <div className="approval-actions">
                  <button className="btn ghost-danger" onClick={() => { setRejecting(rejecting === a.id ? null : a.id); setReason(''); }}><X size={16} /> Ablehnen</button>
                  <button className="btn success" disabled={decide.isPending} onClick={() => decide.mutate({ id: a.id, approve: true })}><Check size={16} /> Genehmigen</button>
                </div>
                {rejecting === a.id && (
                  <form className="reject-box" onSubmit={(e) => { e.preventDefault(); decide.mutate({ id: a.id, approve: false, note: reason }); }}>
                    <input autoFocus placeholder="Begründung (optional)" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
                    <button className="btn danger">Ablehnung senden</button>
                  </form>
                )}
              </div>
            );
          })}
        </div>
        <ErrorMsg error={decide.error} />
      </Card>

      {!!upcoming.data?.length && (
        <Card title="Genehmigt – bevorstehend">
          <p className="muted" style={{ marginTop: 0 }}>Genehmigte Abwesenheiten kannst du zurücknehmen, zum Beispiel wenn der Mitarbeiter darum bittet. Die Tage werden dem Konto wieder gutgeschrieben.</p>
          <ul className="list">
            {upcoming.data.map((a) => (
              <li key={a.id} className="ri">
                <span className="avatar sm">{initials(a.userName)}</span>
                <span className="ri-text">
                  <strong>{a.userName}</strong>
                  <span className="muted">{typeLabel[a.type]} · {a.startDate === a.endDate ? dateDE(a.startDate) : `${dateDE(a.startDate)} – ${dateDE(a.endDate)}`} · {a.days} {a.days === 1 ? 'Tag' : 'Tage'}</span>
                </span>
                <span className="ri-actions"><button className="btn ghost-danger" disabled={cancel.isPending} onClick={() => confirm(`${typeLabel[a.type]} von ${a.userName} wirklich zurücknehmen?`) && cancel.mutate(a.id)}><X size={16} /> Zurücknehmen</button></span>
              </li>
            ))}
          </ul>
          <ErrorMsg error={cancel.error} />
        </Card>
      )}

      {!!done.data?.length && (
        <Card title="Zuletzt entschieden">
          <ul className="list">
            {done.data.map((a) => (
              <li key={a.id} className="ri">
                <span className="avatar sm">{initials(a.userName)}</span>
                <span className="ri-text">
                  <strong>{a.userName}</strong>
                  <span className="muted">{typeLabel[a.type]} · {a.startDate === a.endDate ? dateDE(a.startDate) : `${dateDE(a.startDate)} – ${dateDE(a.endDate)}`} · {a.days} {a.days === 1 ? 'Tag' : 'Tage'}</span>
                </span>
                <span className="ri-actions"><span className={`badge ${a.status}`}>{statusLabel[a.status]}</span></span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

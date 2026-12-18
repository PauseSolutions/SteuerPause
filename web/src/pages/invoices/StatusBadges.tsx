import { AlertTriangle, Ban, CheckCircle2, ClipboardCheck, Clock, FilePen, Mail, Wallet } from 'lucide-react';
import { payOf, stageOf, type InvoiceStatus, type PayKey, type StageKey } from './shared';

const STAGE_ICON: Record<StageKey, typeof FilePen> = { draft: FilePen, review: ClipboardCheck, approved: CheckCircle2 };
const PAY_ICON: Record<Exclude<PayKey, 'none'>, typeof Clock> = { open: Clock, overdue: AlertTriangle, paid: Wallet, cancelled: Ban };
const deDate = (iso: string) => new Date(iso).toLocaleDateString('de-DE');

/** Bearbeitung (intern): Entwurf → Zur Freigabe → Freigegeben – mit Symbol, Farbe und Fortschrittsbalken (3 Schritte) */
export function StageBadge({ r, showSent = true }: { r: { status: InvoiceStatus; sentAt?: string | null; sentTo?: string }; showSent?: boolean }) {
  const st = stageOf(r);
  const Icon = STAGE_ICON[st.key];
  return (
    <span className="status-cell">
      <span className={`badge stage stage-${st.key}`}><Icon size={14} aria-hidden="true" />{st.label}</span>
      <span className={`steps steps-${st.step}`} aria-hidden="true"><i /><i /><i /></span>
      {showSent && st.key === 'approved' && (r.sentAt
        ? <span className="sent-mark done" title={`Versendet am ${deDate(r.sentAt)}${r.sentTo ? ` an ${r.sentTo}` : ''}`}><Mail size={14} aria-hidden="true" /><span className="sr-only">Versendet am {deDate(r.sentAt)}</span></span>
        : <span className="sent-mark" title="Noch nicht versendet"><Mail size={14} aria-hidden="true" /><span className="sr-only">Noch nicht versendet</span></span>)}
    </span>
  );
}

/** Zahlung (Kundenseite): Offen · Überfällig · Bezahlt · Storniert – mit Symbol und Farbe */
export function PayBadge({ r }: { r: { status: InvoiceStatus; kind?: 'invoice' | 'storno'; dueDate: string | null; paidAt: string | null } }) {
  const pay = payOf(r);
  if (pay.key === 'none') return <span className="muted">–</span>;
  const Icon = PAY_ICON[pay.key];
  return (
    <span className="status-cell">
      <span className={`badge pay pay-${pay.key}`}><Icon size={14} aria-hidden="true" />{pay.label}</span>
      {pay.detail && <span className="muted small pay-detail">{pay.detail}</span>}
    </span>
  );
}

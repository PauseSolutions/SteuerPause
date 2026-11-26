import { localISODate } from '../../api';

export interface Person { id: string; name: string }
export interface BoardSummary {
  id: string; name: string; description: string; visibility: 'private' | 'public'; ownerId: string; ownerName: string;
  role: 'owner' | 'member' | 'public'; cardCount: number; openCount: number; memberCount: number; updatedAt: string;
}
export interface Column { id: string; name: string; position: number }
export interface CardT {
  id: string; columnId: string | null; title: string; description: string; dueDate: string | null; done: boolean; color: string | null;
  position: number; assigneeIds: string[];
}
export interface BoardData {
  board: { id: string; name: string; description: string; visibility: 'private' | 'public'; ownerId: string; ownerName: string; canManage: boolean };
  members: Person[]; people: Person[]; columns: Column[]; cards: CardT[];
}
export interface MyTask { id: string; title: string; dueDate: string | null; color: string | null; boardId: string; boardName: string; columnName: string | null }

export const CARD_COLORS: Record<string, string> = { red: '#d64545', amber: '#e0a100', green: '#2e9e6a', blue: '#3b82d6', violet: '#8b5cd6' };
export const COLOR_LABEL: Record<string, string> = { red: 'Rot', amber: 'Gelb', green: 'Grün', blue: 'Blau', violet: 'Violett' };

const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
/** Stabile Farbe je Person (aus der ID) – damit man Verantwortliche auf einen Blick unterscheidet */
const hue = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

/** Rundes Symbol einer Person (Initialen auf ihrer Farbe) */
export function UserDot({ user, size = 26 }: { user: Person; size?: number }) {
  return (
    <span className="user-dot" title={user.name} style={{ width: size, height: size, fontSize: size * 0.4, background: `hsl(${hue(user.id)} 55% 42%)` }}>
      {initials(user.name)}
    </span>
  );
}

/** Mehrere Personen überlappend; ab `max` „+n“ */
export function AvatarStack({ users, max = 4, size = 26 }: { users: Person[]; max?: number; size?: number }) {
  const shown = users.slice(0, max);
  return (
    <span className="avatar-stack" aria-label={users.map((u) => u.name).join(', ')}>
      {shown.map((u) => <UserDot key={u.id} user={u} size={size} />)}
      {users.length > max && <span className="user-dot more" style={{ width: size, height: size, fontSize: size * 0.38 }}>+{users.length - max}</span>}
    </span>
  );
}

const dayDiff = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - new Date(`${localISODate(new Date())}T00:00:00`).getTime()) / 86_400_000);

/** Frist als Text und Ton: überfällig (rot), heute/bald (gelb), sonst neutral; erledigte Karten sind immer neutral */
export function dueInfo(due: string | null, done: boolean): { label: string; tone: 'over' | 'soon' | 'ok' | 'done' } | null {
  if (!due) return null;
  const d = dayDiff(due);
  const date = new Date(`${due}T00:00:00`).toLocaleDateString('de-DE', { day: '2-digit', month: 'short' });
  if (done) return { label: date, tone: 'done' };
  if (d < 0) return { label: d === -1 ? 'gestern fällig' : `${-d} Tage überfällig`, tone: 'over' };
  if (d === 0) return { label: 'heute', tone: 'soon' };
  if (d === 1) return { label: 'morgen', tone: 'soon' };
  if (d <= 3) return { label: `in ${d} Tagen`, tone: 'soon' };
  return { label: date, tone: 'ok' };
}
export const daysUntil = dayDiff;

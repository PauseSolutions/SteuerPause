import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Globe, KanbanSquare, ListChecks, Lock, Plus, Users } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, Route, Routes, useNavigate } from 'react-router';
import { api, type Me } from '../../api';
import { useToast } from '../../ui';
import { BoardPage } from './BoardView';
import { dueInfo, type BoardSummary, type MyTask, CARD_COLORS } from './shared';

/** Aufgaben: Board-Liste, „Meine Aufgaben“ und die einzelnen Boards */
export function BoardsRoutes({ me }: { me: Me }) {
  if (!me.permissions?.includes('boards')) {
    return <div className="card"><p><strong>Kein Zugriff.</strong> Für die Aufgaben-Boards fehlt dir das Recht. Bitte die Teamleitung, es dir in den Einstellungen unter „Rechte“ zu geben.</p></div>;
  }
  return (
    <Routes>
      <Route index element={<BoardList />} />
      <Route path=":id/:cardId?" element={<BoardPage me={me} />} />
      <Route path="*" element={<Navigate to="/aufgaben" replace />} />
    </Routes>
  );
}

function BoardList() {
  const navigate = useNavigate();
  const toast = useToast();
  const boards = useQuery({ queryKey: ['boards'], queryFn: () => api<BoardSummary[]>('/boards') });
  const tasks = useQuery({ queryKey: ['boards', 'my-tasks'], queryFn: () => api<MyTask[]>('/boards/my-tasks') });
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);

  const create = async () => {
    const n = name.trim();
    if (!n) return;
    try {
      const b = await api<{ id: string }>('/boards', { method: 'POST', body: { name: n } });
      navigate(`/aufgaben/${b.id}`);
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  const list = boards.data ?? [];
  const mine = list.filter((b) => b.role === 'owner');
  const shared = list.filter((b) => b.role !== 'owner');

  const tile = (b: BoardSummary) => (
    <Link key={b.id} to={`/aufgaben/${b.id}`} className="board-tile">
      <span className="bt-top">
        <KanbanSquare size={18} />
        <span className={`badge vis ${b.visibility}`}>{b.visibility === 'public' ? <><Globe size={12} /> Öffentlich</> : <><Lock size={12} /> Privat</>}</span>
      </span>
      <strong>{b.name}</strong>
      {b.description && <span className="muted small bt-desc">{b.description}</span>}
      <span className="bt-foot muted small">
        <span><ListChecks size={13} /> {b.openCount} offen / {b.cardCount}</span>
        {b.visibility === 'private' && <span><Users size={13} /> {b.memberCount + 1}</span>}
        {b.role !== 'owner' && <span>von {b.ownerName}</span>}
      </span>
    </Link>
  );

  return (
    <div className="boards-home">
      <section className="my-tasks" aria-label="Meine Aufgaben">
        <h2><CalendarClock size={18} /> Meine Aufgaben</h2>
        {tasks.data && tasks.data.length === 0 && <p className="muted">Dir ist aktuell nichts zugewiesen. 🎉</p>}
        <ul>
          {(tasks.data ?? []).map((t) => {
            const due = dueInfo(t.dueDate, false);
            return (
              <li key={t.id}>
                <Link to={`/aufgaben/${t.boardId}`}>
                  {t.color && <span className="b-dot" style={{ background: CARD_COLORS[t.color] }} />}
                  <strong>{t.title}</strong>
                  <span className="muted small">{t.boardName} · {t.columnName ?? 'Ohne Zuordnung'}</span>
                  {due && <span className={`due ${due.tone}`}>{due.label}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      <div className="boards-bar">
        <h2>Boards</h2>
        {creating ? (
          <form className="row" onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <input autoFocus value={name} maxLength={120} placeholder="Name des Boards" aria-label="Name des neuen Boards" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setCreating(false)} />
            <button className="btn primary">Anlegen</button>
            <button type="button" className="btn" onClick={() => setCreating(false)}>Abbrechen</button>
          </form>
        ) : <button type="button" className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> Neues Board</button>}
      </div>

      {boards.data && list.length === 0 && <div className="card"><p className="muted" style={{ margin: 0 }}>Noch keine Boards. Lege dein erstes an – es ist zunächst privat und nur für dich sichtbar.</p></div>}
      {mine.length > 0 && <><h3 className="sub">Meine Boards</h3><div className="board-grid">{mine.map(tile)}</div></>}
      {shared.length > 0 && <><h3 className="sub">Mit mir geteilt &amp; öffentlich</h3><div className="board-grid">{shared.map(tile)}</div></>}
    </div>
  );
}

import { useQuery } from '@tanstack/react-query';
import { Globe, Lock, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { ErrorMsg, useApiMutation } from '../../ui';
import { UserDot, type BoardData, type Person } from './shared';

/** Board-Einstellungen: Name, Sichtbarkeit (privat/öffentlich), Mitarbeiter einladen oder entfernen, Board löschen (nur Besitzer) */
export function ShareDialog({ data, onClose, onDeleted }: { data: BoardData; onClose: () => void; onDeleted: () => void }) {
  const { board, members } = data;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const people = useQuery({ queryKey: ['boardPeople'], queryFn: () => api<Person[]>('/boards/people'), enabled: board.canManage });
  const [name, setName] = useState(board.name);
  const [description, setDescription] = useState(board.description);
  const [visibility, setVisibility] = useState(board.visibility);
  const [memberIds, setMemberIds] = useState(new Set(members.map((m) => m.id)));
  const [confirmDel, setConfirmDel] = useState(false);
  const save = useApiMutation(
    async () => {
      await api(`/boards/${board.id}`, { method: 'PATCH', body: { name, description, visibility } });
      await api(`/boards/${board.id}/members`, { method: 'PUT', body: { userIds: [...memberIds] } });
    },
    [['board', board.id], ['boards']],
    () => ref.current?.close(),
  );
  const del = useApiMutation(() => api(`/boards/${board.id}`, { method: 'DELETE' }), [['boards']], onDeleted);
  const toggle = (id: string) => setMemberIds((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const invitable = (people.data ?? []).filter((p) => p.id !== board.ownerId);

  if (!board.canManage) {
    return (
      <dialog ref={ref} className="modal" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
        <h2>{board.name}</h2>
        <p className="muted">Besitzer: <strong>{board.ownerName}</strong> · {board.visibility === 'public' ? 'öffentlich (alle mit dem Recht „Aufgaben-Boards“ dürfen bearbeiten)' : 'privat'}</p>
        <h3 className="sub">Mitarbeiter</h3>
        <div className="assignee-pick">{members.length === 0 ? <span className="muted small">Keine eingeladenen Mitarbeiter.</span> : members.map((m) => <span key={m.id} className="assignee-opt on"><UserDot user={m} size={24} /><span>{m.name}</span></span>)}</div>
        <p className="muted small">Nur der Besitzer kann Name, Sichtbarkeit und Mitarbeiter ändern.</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={() => ref.current?.close()}>Schließen</button></div>
      </dialog>
    );
  }
  return (
    <dialog ref={ref} className="modal" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <h2>Board-Einstellungen</h2>
        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></label>
        <label className="field"><span>Beschreibung</span><textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} /></label>
        <div className="field">
          <span>Sichtbarkeit</span>
          <div className="vis-pick" role="radiogroup" aria-label="Sichtbarkeit">
            <button type="button" role="radio" aria-checked={visibility === 'private'} className={visibility === 'private' ? 'on' : ''} onClick={() => setVisibility('private')}><Lock size={16} /><strong>Privat</strong><small>Nur du und die Eingeladenen</small></button>
            <button type="button" role="radio" aria-checked={visibility === 'public'} className={visibility === 'public' ? 'on' : ''} onClick={() => setVisibility('public')}><Globe size={16} /><strong>Öffentlich</strong><small>Alle mit dem Recht „Aufgaben-Boards“ dürfen bearbeiten</small></button>
          </div>
        </div>
        <div className="field">
          <span>Mitarbeiter am Board ({memberIds.size})</span>
          <div className="assignee-pick" role="group" aria-label="Mitarbeiter">
            {invitable.map((p) => (
              <label key={p.id} className={`assignee-opt ${memberIds.has(p.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={memberIds.has(p.id)} onChange={() => toggle(p.id)} />
                <UserDot user={p} size={24} /><span>{p.name}</span>
              </label>
            ))}
            {people.isSuccess && invitable.length === 0 && <span className="muted small">Niemand sonst hat das Recht „Aufgaben-Boards“ (Einstellungen → Rechte).</span>}
          </div>
          {visibility === 'public' && <small className="muted">Bei einem öffentlichen Board sind ohnehin alle mit dem Recht dabei.</small>}
        </div>
        <ErrorMsg error={save.error ?? del.error} />
        <div className="row" style={{ justifyContent: 'space-between', marginTop: '1rem' }}>
          {confirmDel
            ? <span className="row"><span className="muted small">Board mit allen Karten löschen?</span><button type="button" className="btn danger sm" disabled={del.isPending} onClick={() => del.mutate()}>Ja, löschen</button><button type="button" className="btn sm" onClick={() => setConfirmDel(false)}>Nein</button></span>
            : <button type="button" className="btn ghost-danger" onClick={() => setConfirmDel(true)}><Trash2 size={16} /> Board löschen</button>}
          <span className="row"><button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button><button className="btn primary" disabled={save.isPending}>Speichern</button></span>
        </div>
      </form>
    </dialog>
  );
}

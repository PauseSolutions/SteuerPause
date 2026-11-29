import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpDown, Columns3, LayoutList, ChevronLeft, ChevronRight, CircleCheck, Filter, Globe, GripVertical, Lock, MessageSquareText, MoreHorizontal, Plus, Settings2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useUrlParam } from '../../urlState';
import { api, ApiError, type Me } from '../../api';
import { ConfirmDialog, useToast } from '../../ui';
import { CardDialog, type CardPatch } from './CardDialog';
import { ShareDialog } from './ShareDialog';
import { AvatarStack, CARD_COLORS, dueInfo, daysUntil, type BoardData, type CardT, type Column, type Person } from './shared';

type Who = 'all' | 'me' | 'none' | string;
interface FilterState { q: string; who: Who; due: 'all' | 'overdue' | 'week' | 'none'; hideDone: boolean }
const NO_FILTER: FilterState = { q: '', who: 'all', due: 'all', hideDone: false };
const NONE = '__none'; // „Ohne Zuordnung“ (Karten ohne Spalte)
const keyOf = (c: CardT) => c.columnId ?? NONE;
const byPos = (a: { position: number }, b: { position: number }) => a.position - b.position;

/** Eine Board-Seite: Spalten und Karten, Drag & Drop, Filter, Teilen */
export function BoardPage({ me }: { me: Me }) {
  const { id = '', cardId } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['board', id],
    queryFn: () => api<BoardData>(`/boards/${id}`),
    refetchInterval: 10_000, // gemeinsame Boards: Änderungen anderer erscheinen von selbst
    retry: (n, e) => !(e instanceof ApiError && (e.status === 404 || e.status === 403)) && n < 2,
  });
  const data = q.data;

  // Filter wird pro Board gemerkt
  const storeKey = `board-filter-${id}`;
  const [filter, setFilter] = useState<FilterState>(() => { try { return { ...NO_FILTER, ...JSON.parse(localStorage.getItem(storeKey) ?? '{}') }; } catch { return NO_FILTER; } });
  useEffect(() => { try { localStorage.setItem(storeKey, JSON.stringify(filter)); } catch { /* ohne Speicher weiter */ } }, [filter, storeKey]);
  const filterOn = filter.q !== '' || filter.who !== 'all' || filter.due !== 'all' || filter.hideDone;

  // Ansicht (Board/Liste) steht in der Adresse: …/aufgaben/<Board>?ansicht=liste
  const [viewSlug, setViewSlug] = useUrlParam('ansicht', 'board');
  const view: 'board' | 'list' = viewSlug === 'liste' ? 'list' : 'board';
  const setView = (v: 'board' | 'list') => setViewSlug(v === 'list' ? 'liste' : 'board');
  // Die geöffnete Karte steckt in der Adresse (…/aufgaben/<Board>/<Karte>) und lässt sich so verschicken
  const openCard = cardId ?? null;
  const loc = useLocation();
  const setOpenCard = (c: string | null) => navigate({ pathname: c ? `/aufgaben/${id}/${c}` : `/aufgaben/${id}`, search: loc.search });
  const [showShare, setShowShare] = useState(false);
  const [showFilter, setShowFilter] = useState(false);
  const [delColumn, setDelColumn] = useState<Column | null>(null);
  const [drag, setDrag] = useState<{ kind: 'card' | 'col'; id: string } | null>(null);
  const [drop, setDrop] = useState<{ columnId: string; index: number } | null>(null);
  const [colDrop, setColDrop] = useState<number | null>(null);

  const update = (fn: (d: BoardData) => BoardData) => qc.setQueryData<BoardData>(['board', id], (d) => (d ? fn(d) : d));
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['board', id] }); void qc.invalidateQueries({ queryKey: ['boards'] }); };
  const run = async (p: Promise<unknown>) => { try { await p; } catch (e) { toast((e as Error).message, 'error'); } finally { refresh(); } };

  const people = data?.people ?? [];
  const personOf = (uid: string): Person => people.find((p) => p.id === uid) ?? { id: uid, name: 'Unbekannt' };
  const columns = useMemo(() => [...(data?.columns ?? [])].sort(byPos), [data]);

  const matches = (c: CardT) => {
    if (filter.hideDone && c.done) return false;
    if (filter.q && !`${c.title} ${c.description}`.toLowerCase().includes(filter.q.toLowerCase())) return false;
    if (filter.who === 'me' && !c.assigneeIds.includes(me.id)) return false;
    if (filter.who === 'none' && c.assigneeIds.length > 0) return false;
    if (!['all', 'me', 'none'].includes(filter.who) && !c.assigneeIds.includes(filter.who)) return false;
    if (filter.due === 'overdue' && !(c.dueDate && !c.done && daysUntil(c.dueDate) < 0)) return false;
    if (filter.due === 'week' && !(c.dueDate && !c.done && daysUntil(c.dueDate) >= 0 && daysUntil(c.dueDate) <= 7)) return false;
    if (filter.due === 'none' && c.dueDate) return false;
    return true;
  };
  const allCards = data?.cards ?? [];
  const shownCount = allCards.filter(matches).length;

  /* ---- Änderungen (sofort anzeigen, dann speichern) ---- */
  const moveCard = (cardId: string, columnKey: string, index: number) => {
    const columnId = columnKey === NONE ? null : columnKey;
    update((d) => {
      const card = d.cards.find((c) => c.id === cardId);
      if (!card) return d;
      const others = d.cards.filter((c) => c.id !== cardId);
      const target = others.filter((c) => keyOf(c) === columnKey).sort(byPos);
      target.splice(Math.min(index, target.length), 0, { ...card, columnId });
      const source = keyOf(card) !== columnKey ? others.filter((c) => keyOf(c) === keyOf(card)).sort(byPos) : [];
      const renum = (l: CardT[]) => l.map((c, i) => ({ ...c, position: i }));
      const rest = others.filter((c) => keyOf(c) !== columnKey && keyOf(c) !== keyOf(card));
      return { ...d, cards: [...rest, ...renum(target), ...renum(source)] };
    });
    void run(api(`/boards/${id}/cards/${cardId}/move`, { method: 'POST', body: { columnId, index } }));
  };
  const moveColumn = (colId: string, to: number) => {
    const ids = columns.map((c) => c.id);
    const from = ids.indexOf(colId);
    if (from < 0 || to < 0 || to > ids.length - 1 || from === to) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    update((d) => ({ ...d, columns: d.columns.map((c) => ({ ...c, position: ids.indexOf(c.id) })) }));
    void run(api(`/boards/${id}/columns/order`, { method: 'PUT', body: { ids } }));
  };
  const addCard = (columnKey: string | null, title: string) => run(api(`/boards/${id}/cards`, { method: 'POST', body: { columnId: columnKey === NONE ? null : columnKey, title } }));
  const addColumn = (name: string) => run(api(`/boards/${id}/columns`, { method: 'POST', body: { name } }));
  const renameColumn = (colId: string, name: string) => { update((d) => ({ ...d, columns: d.columns.map((c) => (c.id === colId ? { ...c, name } : c)) })); void run(api(`/boards/${id}/columns/${colId}`, { method: 'PATCH', body: { name } })); };
  const toggleDone = (c: CardT) => { update((d) => ({ ...d, cards: d.cards.map((x) => (x.id === c.id ? { ...x, done: !c.done } : x)) })); void run(api(`/boards/${id}/cards/${c.id}`, { method: 'PATCH', body: { done: !c.done } })); };
  const saveCard = async (cardId: string, p: CardPatch) => {
    const card = allCards.find((c) => c.id === cardId);
    setOpenCard(null);
    const { columnId, ...fields } = p;
    await run((async () => {
      await api(`/boards/${id}/cards/${cardId}`, { method: 'PATCH', body: fields });
      if (card && (card.columnId ?? null) !== (columnId ?? null)) await api(`/boards/${id}/cards/${cardId}/move`, { method: 'POST', body: { columnId, index: 9999 } });
    })());
  };

  /* ---- Ziehen: Karten ---- */
  const columnOver = (e: React.DragEvent<HTMLElement>, col: Column) => {
    if (drag?.kind !== 'card') return;
    e.preventDefault();
    const shown = allCards.filter((c) => keyOf(c) === col.id && c.id !== drag.id && matches(c)).sort(byPos);
    const els = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-card-id]')].filter((el) => el.dataset.cardId !== drag.id);
    let idx = 0;
    for (const el of els) { const r = el.getBoundingClientRect(); if (e.clientY > r.top + r.height / 2) idx += 1; }
    // Index in der sichtbaren (gefilterten) Liste → Index in der vollen Spalte
    const full = allCards.filter((c) => keyOf(c) === col.id && c.id !== drag.id).sort(byPos);
    const targetCard = shown[idx];
    const fullIndex = targetCard ? full.findIndex((c) => c.id === targetCard.id) : full.length;
    setDrop({ columnId: col.id, index: fullIndex < 0 ? full.length : fullIndex });
  };
  const columnDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    if (drag?.kind === 'card' && drop) moveCard(drag.id, drop.columnId, drop.index);
    setDrag(null); setDrop(null);
  };
  /* ---- Ziehen: Spalten ---- */
  const boardOver = (e: React.DragEvent<HTMLElement>) => {
    if (drag?.kind !== 'col') return;
    e.preventDefault();
    const els = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-col-id]')];
    let idx = 0;
    els.forEach((el, i) => { const r = el.getBoundingClientRect(); if (e.clientX > r.left + r.width / 2 && el.dataset.colId !== drag.id) idx = i + (columns.findIndex((c) => c.id === drag.id) < i ? 0 : 1); });
    setColDrop(Math.max(0, Math.min(columns.length - 1, idx)));
  };
  const boardDrop = (e: React.DragEvent<HTMLElement>) => {
    if (drag?.kind !== 'col') return;
    e.preventDefault();
    if (colDrop != null) moveColumn(drag.id, colDrop);
    setDrag(null); setColDrop(null);
  };

  const missing = !!data && !!openCard && !data.cards.some((c) => c.id === openCard);
  useEffect(() => {
    if (missing) { toast('Diese Karte gibt es nicht (mehr) oder du darfst sie nicht sehen.', 'error'); navigate(`/aufgaben/${id}`, { replace: true }); }
  }, [missing, id, navigate, toast]);

  if (q.isError) {
    return <div className="card"><p><strong>Board nicht gefunden.</strong> Es existiert nicht, oder du hast keinen Zugriff (private Boards sind nur für Besitzer und Eingeladene sichtbar).</p><Link className="btn" to="/aufgaben"><ArrowLeft size={16} /> Zu den Boards</Link></div>;
  }
  if (!data) return <p className="center">Lädt …</p>;
  const { board } = data;
  const card = openCard ? allCards.find((c) => c.id === openCard) : undefined;
  const allPeople = [...people];
  const memberUsers = [{ id: board.ownerId, name: board.ownerName }, ...data.members.filter((m) => m.id !== board.ownerId)];

  return (
    <div className="board-page">
      <div className="board-head">
        <Link to="/aufgaben" className="link emp-back"><ArrowLeft size={15} /> Alle Boards</Link>
        <div className="board-title-row">
          <div className="board-title">
            <h2>{board.name}</h2>
            <span className={`badge vis ${board.visibility}`}>{board.visibility === 'public' ? <><Globe size={12} /> Öffentlich</> : <><Lock size={12} /> Privat</>}</span>
          </div>
          <div className="board-actions">
            {board.visibility === 'private' && <AvatarStack users={memberUsers} max={5} size={30} />}
            <div className="view-switch" role="group" aria-label="Ansicht">
              <button type="button" className={view === 'board' ? 'on' : ''} aria-pressed={view === 'board'} onClick={() => setView('board')}><Columns3 size={15} /> Board</button>
              <button type="button" className={view === 'list' ? 'on' : ''} aria-pressed={view === 'list'} onClick={() => setView('list')}><LayoutList size={15} /> Liste</button>
            </div>
            <button type="button" className={`btn sm ${filterOn ? 'primary' : ''}`} aria-expanded={showFilter} onClick={() => setShowFilter((v) => !v)}><Filter size={15} /> Filter{filterOn ? ` (${shownCount}/${allCards.length})` : ''}</button>
            <button type="button" className="btn sm" onClick={() => setShowShare(true)}><Settings2 size={15} /> {board.canManage ? 'Teilen & Einstellungen' : 'Mitarbeiter'}</button>
          </div>
        </div>
        {board.description && <p className="muted board-desc">{board.description}</p>}
        <div className="filter-quick" role="group" aria-label="Schnellfilter">
          <button type="button" className={filter.who === 'me' ? 'on' : ''} aria-pressed={filter.who === 'me'} onClick={() => setFilter((f) => ({ ...f, who: f.who === 'me' ? 'all' : 'me' }))}>Nur meine Aufgaben</button>
          <button type="button" className={filter.due === 'overdue' ? 'on' : ''} aria-pressed={filter.due === 'overdue'} onClick={() => setFilter((f) => ({ ...f, due: f.due === 'overdue' ? 'all' : 'overdue' }))}>Überfällig</button>
          <button type="button" className={filter.hideDone ? 'on' : ''} aria-pressed={filter.hideDone} onClick={() => setFilter((f) => ({ ...f, hideDone: !f.hideDone }))}>Erledigte ausblenden</button>
          {filterOn && <button type="button" className="clear" onClick={() => setFilter(NO_FILTER)}><X size={13} /> Filter zurücksetzen</button>}
        </div>
        {showFilter && (
          <div className="filter-panel">
            <label className="field"><span>Suchen</span><input value={filter.q} onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))} placeholder="Titel oder Beschreibung" /></label>
            <label className="field"><span>Verantwortlich</span>
              <select value={filter.who} onChange={(e) => setFilter((f) => ({ ...f, who: e.target.value }))}>
                <option value="all">Alle</option><option value="me">Nur ich</option><option value="none">Niemand zugewiesen</option>
                {allPeople.filter((p) => p.id !== me.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label className="field"><span>Frist</span>
              <select value={filter.due} onChange={(e) => setFilter((f) => ({ ...f, due: e.target.value as FilterState['due'] }))}>
                <option value="all">Alle</option><option value="overdue">Überfällig</option><option value="week">In den nächsten 7 Tagen</option><option value="none">Ohne Frist</option>
              </select>
            </label>
          </div>
        )}
      </div>

      {view === 'list' ? (
        <ListView cards={allCards.filter(matches)} columns={columns} people={allPeople} onOpen={setOpenCard} onToggle={toggleDone} onAdd={(t) => addCard(null, t)} />
      ) : (
      <div className="board-scroll" onDragOver={boardOver} onDrop={boardDrop} onDragEnd={() => { setDrag(null); setDrop(null); setColDrop(null); }}>
        <div className="board-cols">
          {[{ id: NONE, name: 'Ohne Zuordnung', position: -1 } as Column, ...columns].map((col) => {
            const virtual = col.id === NONE;
            const ci = columns.findIndex((c) => c.id === col.id);
            const cards = allCards.filter((c) => keyOf(c) === col.id).sort(byPos);
            const shown = cards.filter(matches);
            const dropHere = drag?.kind === 'card' && drop?.columnId === col.id ? drop.index : null;
            return (
              <section
                key={col.id}
                data-col-id={virtual ? undefined : col.id}
                className={`board-col ${virtual ? 'unassigned' : ''} ${drag?.kind === 'col' && drag.id === col.id ? 'dragging' : ''} ${colDrop === ci && drag?.kind === 'col' ? 'col-drop' : ''}`}
                aria-label={col.name}
                onDragOver={(e) => columnOver(e, col)}
                onDrop={columnDrop}
              >
                <div className="col-box">
                {virtual ? (
                  <header className="col-head static"><h3>Ohne Zuordnung</h3><span className="col-count">{filterOn ? `${shown.length}/${cards.length}` : String(cards.length)}</span></header>
                ) : (
                  <ColumnHeader col={col} count={filterOn ? `${shown.length}/${cards.length}` : String(cards.length)} index={ci} total={columns.length}
                    onRename={(n) => renameColumn(col.id, n)} onMove={(to) => moveColumn(col.id, to)} onDelete={() => setDelColumn(col)}
                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', col.id); e.dataTransfer.effectAllowed = 'move'; setDrag({ kind: 'col', id: col.id }); }} />
                )}
                <div className="col-cards">
                  {shown.map((c) => {
                    const fullIdx = cards.filter((x) => x.id !== drag?.id).findIndex((x) => x.id === c.id);
                    return (
                      <div key={c.id}>
                        {dropHere !== null && drag?.id !== c.id && fullIdx === dropHere && <div className="drop-line" />}
                        <CardTile card={c} dragging={drag?.id === c.id} people={allPeople} onOpen={() => setOpenCard(c.id)} onToggle={() => toggleDone(c)}
                          onDragStart={(e) => { e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'move'; setDrag({ kind: 'card', id: c.id }); }} />
                      </div>
                    );
                  })}
                  {dropHere !== null && dropHere >= cards.filter((x) => x.id !== drag?.id).length && <div className="drop-line" />}
                  {shown.length === 0 && dropHere === null && <p className="col-empty">{cards.length ? 'Keine Treffer' : virtual ? 'Neue Aufgaben ohne Spalte landen hier' : 'Keine Karten'}</p>}
                </div>
                <Composer onAdd={(t) => addCard(col.id, t)} />
                </div>
              </section>
            );
          })}
          <AddColumn onAdd={addColumn} />
        </div>
      </div>
      )}

      {card && <CardDialog key={card.id} card={card} link={`${window.location.origin}/aufgaben/${id}/${card.id}`} columns={columns} people={people.length ? people : [personOf(me.id)]} onClose={() => setOpenCard(null)} onSave={(p) => saveCard(card.id, p)}
        onDelete={() => { setOpenCard(null); void run(api(`/boards/${id}/cards/${card.id}`, { method: 'DELETE' })); }} />}
      {showShare && <ShareDialog data={data} onClose={() => setShowShare(false)} onDeleted={() => navigate('/aufgaben')} />}
      {delColumn && (
        <ConfirmDialog title={`Spalte „${delColumn.name}“ löschen?`} confirmLabel="Spalte löschen" onCancel={() => setDelColumn(null)}
          onConfirm={() => { const c = delColumn; setDelColumn(null); void run(api(`/boards/${id}/columns/${c.id}`, { method: 'DELETE' })); }}>
          <p>Die <strong>{allCards.filter((c) => keyOf(c) === delColumn.id).length} Karten</strong> in dieser Spalte werden nicht gelöscht, sondern wandern nach <strong>„Ohne Zuordnung“</strong>.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function ColumnHeader({ col, count, index, total, onRename, onMove, onDelete, onDragStart }: {
  col: Column; count: string; index: number; total: number; onRename: (n: string) => void; onMove: (to: number) => void; onDelete: () => void; onDragStart: (e: React.DragEvent<HTMLElement>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(col.name);
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { setName(col.name); }, [col.name]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [menu]);
  const commit = () => { setEditing(false); const n = name.trim(); if (n && n !== col.name) onRename(n); else setName(col.name); };
  return (
    <header className="col-head" draggable={!editing} onDragStart={onDragStart}>
      <GripVertical size={15} className="grip" aria-hidden="true" />
      {editing
        ? <input className="col-name-input" value={name} autoFocus maxLength={120} aria-label="Spaltenname" onChange={(e) => setName(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setName(col.name); setEditing(false); } }} />
        : <h3 onDoubleClick={() => setEditing(true)} title="Doppelklick zum Umbenennen">{col.name}</h3>}
      <span className="col-count">{count}</span>
      <div className="col-menu" ref={ref}>
        <button type="button" className="icon-btn" aria-label={`Menü der Spalte ${col.name}`} aria-expanded={menu} onClick={() => setMenu((v) => !v)}><MoreHorizontal size={17} /></button>
        {menu && (
          <div className="menu-pop" role="menu">
            <button role="menuitem" onClick={() => { setMenu(false); setEditing(true); }}>Umbenennen</button>
            <button role="menuitem" disabled={index === 0} onClick={() => { setMenu(false); onMove(index - 1); }}><ChevronLeft size={14} /> Nach links</button>
            <button role="menuitem" disabled={index === total - 1} onClick={() => { setMenu(false); onMove(index + 1); }}>Nach rechts <ChevronRight size={14} /></button>
            <button role="menuitem" className="danger" onClick={() => { setMenu(false); onDelete(); }}>Spalte löschen</button>
          </div>
        )}
      </div>
    </header>
  );
}

function CardTile({ card, people, dragging, onOpen, onToggle, onDragStart }: {
  card: CardT; people: Person[]; dragging: boolean; onOpen: () => void; onToggle: () => void; onDragStart: (e: React.DragEvent<HTMLElement>) => void;
}) {
  const due = dueInfo(card.dueDate, card.done);
  const who = card.assigneeIds.map((i) => people.find((p) => p.id === i)).filter((p): p is Person => !!p);
  return (
    <article className={`b-card ${card.done ? 'done' : ''} ${dragging ? 'dragging' : ''}`} data-card-id={card.id} draggable onDragStart={onDragStart}>
      {card.color && <span className="b-stripe" style={{ background: CARD_COLORS[card.color] }} />}
      <button type="button" className="b-open" onClick={onOpen} aria-label={`Karte öffnen: ${card.title}`}>
        <span className="b-title">{card.title}</span>
        <span className="b-meta">
          {due && <span className={`due ${due.tone}`}>{due.label}</span>}
          {card.description && <MessageSquareText size={13} className="muted" aria-label="hat eine Beschreibung" />}
        </span>
      </button>
      <div className="b-foot">
        <button type="button" className={`b-check ${card.done ? 'on' : ''}`} onClick={onToggle} aria-pressed={card.done} aria-label={card.done ? 'Als offen markieren' : 'Als erledigt markieren'} title={card.done ? 'Erledigt' : 'Als erledigt markieren'}><CircleCheck size={17} /></button>
        {who.length > 0 && <AvatarStack users={who} max={4} size={24} />}
      </div>
    </article>
  );
}

function Composer({ onAdd }: { onAdd: (title: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const submit = () => { const t = text.trim(); if (t) onAdd(t); setText(''); };
  if (!open) return <button type="button" className="add-card" onClick={() => setOpen(true)}><Plus size={15} /> Karte hinzufügen</button>;
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <textarea autoFocus rows={2} value={text} maxLength={120} placeholder="Titel der Karte …" aria-label="Titel der neuen Karte" onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } if (e.key === 'Escape') { setOpen(false); setText(''); } }} />
      <div className="row"><button className="btn primary sm">Hinzufügen</button><button type="button" className="btn sm" onClick={() => { setOpen(false); setText(''); }}>Fertig</button></div>
    </form>
  );
}

function AddColumn({ onAdd }: { onAdd: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  if (!open) return <button type="button" className="add-col" onClick={() => setOpen(true)}><Plus size={16} /> Spalte hinzufügen</button>;
  return (
    <form className="add-col open" onSubmit={(e) => { e.preventDefault(); const n = name.trim(); if (n) onAdd(n); setName(''); setOpen(false); }}>
      <input autoFocus value={name} maxLength={120} placeholder="Name der Spalte" aria-label="Name der neuen Spalte" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); setName(''); } }} />
      <div className="row"><button className="btn primary sm">Anlegen</button><button type="button" className="btn sm" onClick={() => { setOpen(false); setName(''); }}>Abbrechen</button></div>
    </form>
  );
}


type SortKey = 'title' | 'column' | 'assignee' | 'due' | 'status';
const SORT_LABEL: Record<SortKey, string> = { title: 'Karte', column: 'Spalte', assignee: 'Verantwortlich', due: 'Frist', status: 'Status' };

/** Listenansicht: neue Aufgaben anlegen (ohne Spalte), öffnen (dort Spalte, Verantwortliche …), erledigen, sortieren */
function ListView({ cards, columns, people, onOpen, onToggle, onAdd }: {
  cards: CardT[]; columns: Column[]; people: Person[]; onOpen: (id: string) => void; onToggle: (c: CardT) => void; onAdd: (title: string) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'due', dir: 1 });
  const [text, setText] = useState('');
  const colIdx = new Map(columns.map((c, i) => [c.id, i]));
  const names = (c: CardT) => c.assigneeIds.map((i) => people.find((p) => p.id === i)?.name ?? '').filter(Boolean).sort((a, b) => a.localeCompare(b, 'de'));
  const rows = [...cards].sort((a, b) => {
    const cmp = (() => {
      switch (sort.key) {
        case 'title': return a.title.localeCompare(b.title, 'de');
        case 'column': return (a.columnId ? (colIdx.get(a.columnId) ?? 0) : -1) - (b.columnId ? (colIdx.get(b.columnId) ?? 0) : -1) || a.position - b.position;
        case 'assignee': return (names(a)[0] ?? '\uffff').localeCompare(names(b)[0] ?? '\uffff', 'de');
        case 'status': return Number(a.done) - Number(b.done);
        case 'due': if (!a.dueDate && !b.dueDate) return 0; if (!a.dueDate) return 1 * sort.dir; if (!b.dueDate) return -1 * sort.dir; return a.dueDate.localeCompare(b.dueDate);
      }
    })();
    return cmp * sort.dir || a.title.localeCompare(b.title, 'de');
  });
  const toggleSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  const th = (key: SortKey) => {
    const on = sort.key === key;
    return (
      <th aria-sort={on ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className="sort-btn" onClick={() => toggleSort(key)}>
          {SORT_LABEL[key]} {on ? (sort.dir === 1 ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : <ArrowUpDown size={13} className="muted" />}
        </button>
      </th>
    );
  };
  const submit = () => { const t = text.trim(); if (t) onAdd(t); setText(''); };
  return (
    <div className="card list-view">
      <form className="list-add" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Plus size={18} className="muted" aria-hidden="true" />
        <input value={text} maxLength={120} placeholder="Neue Aufgabe …" title="Neue Aufgaben landen unter „Ohne Zuordnung“" aria-label="Titel der neuen Aufgabe" onChange={(e) => setText(e.target.value)} />
        <button className="btn primary sm" disabled={!text.trim()}>Hinzufügen</button>
      </form>
      {cards.length === 0 ? <p className="muted" style={{ margin: '0.6rem 0 0' }}>Keine Karten.</p> : (
        <div className="table-wrap">
          <table className="cards-table">
            <thead><tr><th className="chk" aria-label="Erledigt" />{th('title')}{th('column')}{th('assignee')}{th('due')}{th('status')}</tr></thead>
            <tbody>
              {rows.map((c) => {
                const due = dueInfo(c.dueDate, c.done);
                const who = c.assigneeIds.map((i) => people.find((p) => p.id === i)).filter((p): p is Person => !!p);
                return (
                  <tr key={c.id} className={c.done ? 'done' : ''}>
                    <td className="chk"><button type="button" className={`b-check ${c.done ? 'on' : ''}`} onClick={() => onToggle(c)} aria-pressed={c.done} aria-label={c.done ? 'Als offen markieren' : 'Als erledigt markieren'}><CircleCheck size={20} /></button></td>
                    <td className="c-title"><button type="button" className="row-title" onClick={() => onOpen(c.id)} aria-label={`Karte öffnen: ${c.title}`}>{c.color && <span className="b-dot" style={{ background: CARD_COLORS[c.color] }} />}<span>{c.title}</span></button></td>
                    <td className="c-col">{c.columnId ? (columns.find((col) => col.id === c.columnId)?.name ?? '') : <span className="muted">Ohne Zuordnung</span>}</td>
                    <td className="c-who">{who.length ? <span className="who-cell"><AvatarStack users={who} max={4} size={24} /><span className="muted small">{who.map((p) => p.name).join(', ')}</span></span> : <span className="muted">–</span>}</td>
                    <td className="c-due">{due ? <span className={`due ${due.tone}`}>{due.label}</span> : <span className="muted">–</span>}</td>
                    <td className="c-state">{c.done ? <span className="badge approved">Erledigt</span> : <span className="badge">Offen</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

import { Check, Link2, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DateField, useToast } from '../../ui';
import { RichEditor } from './RichEditor';
import { CARD_COLORS, COLOR_LABEL, UserDot, type CardT, type Column, type Person } from './shared';

export interface CardPatch { title: string; description: string; dueDate: string | null; color: string | null; done: boolean; assigneeIds: string[]; columnId: string | null }

/** Karte bearbeiten: Titel, Beschreibung, Frist, Farbe, Spalte, Verantwortliche (beliebig viele), erledigt */
export function CardDialog({ card, link, columns, people, onClose, onSave, onDelete }: {
  card: CardT; link: string; columns: Column[]; people: Person[]; onClose: () => void; onSave: (p: CardPatch) => void; onDelete: () => void;
}) {
  const toast = useToast();
  const ref = useRef<HTMLDialogElement>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); toast('Link zur Karte kopiert. Wer das Board sehen darf, kann sie damit öffnen.'); } catch { window.prompt('Link zur Karte', link); }
  };
  useEffect(() => { ref.current?.showModal(); }, []);
  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description);
  const [due, setDue] = useState(card.dueDate ?? '');
  const [color, setColor] = useState<string | null>(card.color);
  const [done, setDone] = useState(card.done);
  const [columnId, setColumnId] = useState(card.columnId ?? '');
  const [who, setWho] = useState(new Set(card.assigneeIds));
  const [confirmDel, setConfirmDel] = useState(false);
  const toggle = (id: string) => setWho((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const save = () => onSave({ title: title.trim() || card.title, description, dueDate: due || null, color, done, assigneeIds: [...who], columnId: columnId || null });

  return (
    <dialog ref={ref} className="modal card-modal" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="card-head"><input className="card-title-input" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Titel" required maxLength={120} /><button type="button" className="btn sm" onClick={copy} title="Link zu dieser Karte kopieren"><Link2 size={15} /> Link kopieren</button></div>
        <div className="card-fields">
          <label className="field"><span>Spalte</span>
            <select value={columnId} onChange={(e) => setColumnId(e.target.value)}><option value="">Ohne Zuordnung</option>{columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </label>
          <div className="field"><span>Frist</span><DateField value={due} onChange={setDue} label="Frist" /></div>
        </div>
        <div className="field"><span>Beschreibung</span><RichEditor value={description} onChange={setDescription} /></div>
        <div className="field">
          <span>Farbe</span>
          <div className="color-pick" role="group" aria-label="Farbe">
            <button type="button" className={`color-dot none ${color === null ? 'on' : ''}`} aria-pressed={color === null} onClick={() => setColor(null)} title="Keine">–</button>
            {Object.entries(CARD_COLORS).map(([k, v]) => (
              <button key={k} type="button" className={`color-dot ${color === k ? 'on' : ''}`} style={{ background: v }} aria-pressed={color === k} aria-label={COLOR_LABEL[k]} title={COLOR_LABEL[k]} onClick={() => setColor(k)}>{color === k && <Check size={13} color="#fff" />}</button>
            ))}
          </div>
        </div>
        <div className="field">
          <span>Verantwortlich ({who.size})</span>
          <div className="assignee-pick" role="group" aria-label="Verantwortliche">
            {people.map((p) => (
              <label key={p.id} className={`assignee-opt ${who.has(p.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={who.has(p.id)} onChange={() => toggle(p.id)} />
                <UserDot user={p} size={24} /><span>{p.name}</span>
              </label>
            ))}
            {people.length === 0 && <span className="muted small">Niemand auswählbar.</span>}
          </div>
        </div>
        <label className="switch" style={{ marginBottom: '0.4rem' }}>
          <input type="checkbox" checked={done} onChange={(e) => setDone(e.target.checked)} />
          <span>Erledigt<small>Erledigte Karten werden ausgegraut und zählen nicht mehr als offen.</small></span>
        </label>
        <div className="row" style={{ justifyContent: 'space-between', marginTop: '1.1rem' }}>
          {confirmDel
            ? <span className="row"><span className="muted small">Wirklich löschen?</span><button type="button" className="btn danger sm" onClick={onDelete}>Ja, löschen</button><button type="button" className="btn sm" onClick={() => setConfirmDel(false)}>Nein</button></span>
            : <button type="button" className="btn ghost-danger" onClick={() => setConfirmDel(true)}><Trash2 size={16} /> Löschen</button>}
          <span className="row"><button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button><button className="btn primary">Speichern</button></span>
        </div>
      </form>
    </dialog>
  );
}

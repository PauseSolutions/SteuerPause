import { NavLink } from 'react-router';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';
import { createPortal } from 'react-dom';
import { DayPicker } from 'react-day-picker';
import { de } from 'react-day-picker/locale';
import 'react-day-picker/style.css';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from './api';

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <header className="card-head">
          <h2>{title}</h2>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

/** `invalid`: Pflichtangabe fehlt – rot markiert */
export const Field = ({ label, children, invalid }: { label: string; children: ReactNode; invalid?: boolean }) => (
  <label className={invalid ? 'field invalid' : 'field'}>
    <span>{label}</span>
    {children}
  </label>
);

export const ErrorMsg = ({ error }: { error: unknown }) =>
  error ? <p className="error" role="alert">{(error as Error).message}</p> : null;

/** Mutation, die nach Erfolg die genannten Query-Keys neu lädt */
export function useApiMutation<V = void, R = unknown>(fn: (v: V) => Promise<R>, invalidate: QueryKey[], onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation<R, Error, V>({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all(invalidate.map((queryKey) => qc.invalidateQueries({ queryKey })));
      onDone?.();
    },
  });
}

export const post = (path: string, body?: unknown) => api(path, { method: 'POST', body: body ?? {} });

export function formData(e: React.FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget).entries()) as Record<string, string>;
}

/* ---------- Toasts ---------- */
type Toast = { id: number; msg: string; kind: 'info' | 'error' };
const ToastCtx = createContext<(msg: string, kind?: Toast['kind']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((msg: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}

/* ---------- Deutsches Datum / 24-h-Uhrzeit (unabhängig von Browser-/Systemsprache) ---------- */
const pad2 = (n: number) => String(n).padStart(2, '0');
/** 2026-11-24 → 24.11.2026 */
export const isoToDE = (iso: string) => (iso ? iso.split('-').reverse().join('.') : '');
/** "24.11.2026", "24.11.26", "24112026", "24-11-2026" → "2026-11-24" (null = ungültig) */
export function parseDE(input: string): string | null {
  const t = input.trim();
  const m = t.match(/^(\d{1,2})[.\-/ ](\d{1,2})[.\-/ ](\d{4}|\d{2})$/) ?? t.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}
/** "9", "9:30", "930", "9.30" → "09:30" (null = ungültig) */
export function normTime(input: string): string | null {
  const m = input.trim().match(/^(\d{1,2})[:.,hH]?(\d{2})?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  return h < 24 && min < 60 ? `${pad2(h)}:${pad2(min)}` : null;
}

const isoOf = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const dateOf = (iso: string) => new Date(`${iso}T00:00:00`);

/** Kalender-Popover: erscheint direkt am Feld (auch innerhalb von Dialogen), schließt per Klick daneben oder Esc */
function CalendarPopover({ anchor, value, onPick, onClose, min, max, clearable }: {
  anchor: HTMLElement; value: string; onPick: (iso: string) => void; onClose: () => void; min?: string; max?: string; clearable?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [month, setMonth] = useState(value ? dateOf(value) : new Date());
  const root = anchor.closest('dialog') ?? document.body; // im Dialog muss das Popover im Dialog liegen (Top-Layer)

  useEffect(() => {
    const r = anchor.getBoundingClientRect();
    const h = box.current?.offsetHeight ?? 420;
    const w = box.current?.offsetWidth ?? 360;
    const below = r.bottom + 8 + h <= window.innerHeight;
    setPos({ top: below ? r.bottom + 8 : Math.max(8, r.top - h - 8), left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) });
  }, [anchor]);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key, true); };
  }, [anchor, onClose]);

  return createPortal(
    <div ref={box} className="cal-pop" style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }} role="dialog" aria-label="Datum wählen">
      <DayPicker
        mode="single" locale={de} weekStartsOn={1} showOutsideDays fixedWeeks navLayout="around"
        month={month} onMonthChange={setMonth}
        selected={value ? dateOf(value) : undefined}
        onSelect={(d) => d && onPick(isoOf(d))}
        disabled={[...(min ? [{ before: dateOf(min) }] : []), ...(max ? [{ after: dateOf(max) }] : [])]}
      />
      <div className="cal-pop-foot">
        <button type="button" className="link" onClick={() => onPick(isoOf(new Date()))}>Heute</button>
        {clearable && <button type="button" className="link danger" onClick={() => onPick('')}>Löschen</button>}
      </div>
    </div>,
    root,
  );
}

/**
 * Datumsfeld im Format TT.MM.JJJJ mit Kalender-Popover. Der Wert nach außen ist immer ISO (JJJJ-MM-TT).
 * Mit `name` wird der ISO-Wert in Formulare (FormData) übernommen.
 */
export function DateField({ value = '', onChange, name, required, min, max, disabled, label }: {
  value?: string; onChange?: (iso: string) => void; name?: string; required?: boolean; min?: string; max?: string; disabled?: boolean; label?: string;
}) {
  const [text, setText] = useState(isoToDE(value));
  const [touched, setTouched] = useState(false);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { setText((prev) => (parseDE(prev) === value ? prev : isoToDE(value))); }, [value]);
  const parsed = text.trim() === '' ? '' : parseDE(text);
  const invalid = parsed === null || (!!required && parsed === '');
  useEffect(() => { input.current?.setCustomValidity(invalid ? 'Bitte ein Datum im Format TT.MM.JJJJ eingeben.' : ''); }, [invalid]);

  const change = (v: string) => {
    setText(v);
    const p = v.trim() === '' ? '' : parseDE(v);
    if (p !== null) onChange?.(p);
  };
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="dfield" ref={wrap}>
      <input
        ref={input} type="text" inputMode="numeric" placeholder="TT.MM.JJJJ" autoComplete="off" value={text} disabled={disabled}
        aria-label={label ?? 'Datum'} className={touched && invalid ? 'bad' : ''}
        onChange={(e) => change(e.target.value)}
        onBlur={() => { setTouched(true); if (parsed) setText(isoToDE(parsed)); }}
      />
      {name && <input type="hidden" name={name} value={parsed ?? ''} />}
      <button type="button" className="pick" tabIndex={-1} aria-label="Kalender öffnen" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}><CalendarDays size={16} /></button>
      {open && wrap.current && (
        <CalendarPopover
          anchor={wrap.current} value={parsed || ''} min={min} max={max} clearable={!required} onClose={close}
          onPick={(iso) => { change(isoToDE(iso)); setTouched(true); setOpen(false); }}
        />
      )}
    </div>
  );
}

/** Uhrzeit im 24-Stunden-Format HH:MM (Wert nach außen immer "HH:MM") */
export function TimeField({ value, onChange, required, label }: { value: string; onChange: (v: string) => void; required?: boolean; label?: string }) {
  const [text, setText] = useState(value);
  const [touched, setTouched] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { setText((prev) => (normTime(prev) === value ? prev : value)); }, [value]);
  const norm = normTime(text);
  const invalid = norm === null && (!!required || text.trim() !== '');
  useEffect(() => { input.current?.setCustomValidity(invalid ? 'Bitte eine Uhrzeit im Format HH:MM eingeben.' : ''); }, [invalid]);
  return (
    <input
      ref={input} type="text" className={`tfield ${touched && invalid ? 'bad' : ''}`} inputMode="numeric" placeholder="HH:MM" autoComplete="off" value={text}
      aria-label={label ?? 'Uhrzeit'}
      onChange={(e) => { setText(e.target.value); const n = normTime(e.target.value); if (n) onChange(n); }}
      onBlur={() => { setTouched(true); if (norm) setText(norm); }}
    />
  );
}

/**
 * Ein Speichern-Balken für ein ganzes Formular: klebt am unteren Rand, zeigt „ungespeicherte Änderungen“.
 * Innerhalb eines <form> ist „Speichern“ der Submit-Knopf; sonst per `onSave`.
 */
export function SaveBar({ dirty, pending, error, onReset, onSave, resetLabel = 'Verwerfen' }: {
  dirty: boolean; pending?: boolean; error?: unknown; onReset?: () => void; onSave?: () => void; resetLabel?: string;
}) {
  return (
    <div className={`savebar ${dirty ? 'dirty' : ''}`} role="region" aria-label="Speichern">
      <span className="savebar-state">{pending ? 'Speichert …' : dirty ? 'Ungespeicherte Änderungen' : 'Alles gespeichert'}</span>
      {!!error && <span className="error" style={{ margin: 0 }}>{(error as Error).message}</span>}
      <span className="spacer" />
      {onReset && <button type="button" className="btn" disabled={!dirty || pending} onClick={onReset}>{resetLabel}</button>}
      <button type={onSave ? 'button' : 'submit'} className="btn primary" disabled={!dirty || pending} onClick={onSave}>Speichern</button>
    </div>
  );
}

/** Bestätigungsdialog mit klarer Beschreibung der Folgen (statt des Browser-Popups) */
export function ConfirmDialog({ title, children, confirmLabel = 'Löschen', pending, error, onConfirm, onCancel }: {
  title: string; children: ReactNode; confirmLabel?: string; pending?: boolean; error?: unknown; onConfirm: () => void; onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="modal" onClose={onCancel} onClick={(e) => e.target === ref.current && onCancel()}>
      <h2>{title}</h2>
      <div className="confirm-body">{children}</div>
      {!!error && <p className="error">{(error as Error).message}</p>}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: '1.2rem' }}>
        <button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button>
        <button type="button" className="btn danger" disabled={pending} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  );
}

/** Unterseiten-Leiste (Reiter) – jede Unterseite hat eine eigene Adresse */
export function SubNav({ items, label }: { items: { to: string; label: string; icon: React.ComponentType<{ size?: number }>; end?: boolean }[]; label: string }) {
  return (
    <nav className="subnav" aria-label={label}>
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} end={i.end} className="subnav-item"><i.icon size={17} /><span>{i.label}</span></NavLink>
      ))}
    </nav>
  );
}

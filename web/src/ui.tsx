import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';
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

export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="field">
    <span>{label}</span>
    {children}
  </label>
);

export const ErrorMsg = ({ error }: { error: unknown }) =>
  error ? <p className="error" role="alert">{(error as Error).message}</p> : null;

/** Mutation, die nach Erfolg die genannten Query-Keys neu lädt */
export function useApiMutation<V = void>(fn: (v: V) => Promise<unknown>, invalidate: QueryKey[], onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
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

/**
 * Datumsfeld im Format TT.MM.JJJJ mit Kalender-Auswahl. Der Wert nach außen ist immer ISO (JJJJ-MM-TT).
 * Mit `name` wird der ISO-Wert in Formulare (FormData) übernommen.
 */
export function DateField({ value = '', onChange, name, required, min, max, disabled, label }: {
  value?: string; onChange?: (iso: string) => void; name?: string; required?: boolean; min?: string; max?: string; disabled?: boolean; label?: string;
}) {
  const [text, setText] = useState(isoToDE(value));
  const [touched, setTouched] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const native = useRef<HTMLInputElement>(null);
  useEffect(() => { setText((prev) => (parseDE(prev) === value ? prev : isoToDE(value))); }, [value]);
  const parsed = text.trim() === '' ? '' : parseDE(text);
  const invalid = parsed === null || (!!required && parsed === '');
  useEffect(() => { input.current?.setCustomValidity(invalid ? 'Bitte ein Datum im Format TT.MM.JJJJ eingeben.' : ''); }, [invalid]);

  const change = (v: string) => {
    setText(v);
    const p = v.trim() === '' ? '' : parseDE(v);
    if (p !== null) onChange?.(p);
  };
  const openPicker = () => {
    try { native.current?.showPicker(); } catch { native.current?.click(); }
  };
  return (
    <div className="dfield">
      <input
        ref={input} type="text" inputMode="numeric" placeholder="TT.MM.JJJJ" autoComplete="off" value={text} disabled={disabled}
        aria-label={label ?? 'Datum'} className={touched && invalid ? 'bad' : ''}
        onChange={(e) => change(e.target.value)}
        onBlur={() => { setTouched(true); if (parsed) setText(isoToDE(parsed)); }}
      />
      {name && <input type="hidden" name={name} value={parsed ?? ''} />}
      <button type="button" className="pick" tabIndex={-1} aria-label="Kalender öffnen" disabled={disabled} onClick={openPicker}><CalendarDays size={16} /></button>
      <input ref={native} className="native" type="date" tabIndex={-1} aria-hidden value={parsed || ''} min={min} max={max} onChange={(e) => change(isoToDE(e.target.value))} />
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

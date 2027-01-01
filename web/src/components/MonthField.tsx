import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const LONG = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const label = (v: string) => (/^\d{4}-\d{2}$/.test(v) ? `${LONG[Number(v.slice(5)) - 1]} ${v.slice(0, 4)}` : '');

/** Monatsauswahl (JJJJ-MM) mit eigenem Kalender – funktioniert in jedem Browser, auch ohne natives Monatsfeld (Safari, Firefox) */
export function MonthField({ value, onChange, label: aria = 'Monat', min = '2000-01', max = '2100-12' }: { value: string; onChange: (v: string) => void; label?: string; min?: string; max?: string }) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => Number(value.slice(0, 4)) || new Date().getFullYear());
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (/^\d{4}-\d{2}$/.test(value)) setYear(Number(value.slice(0, 4))); }, [value]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const pick = (m: number) => { onChange(`${year}-${String(m + 1).padStart(2, '0')}`); setOpen(false); };
  const off = (m: number) => { const v = `${year}-${String(m + 1).padStart(2, '0')}`; return v < min || v > max; };
  return (
    <div className="mfield" ref={box}>
      <button type="button" className="mfield-btn" aria-label={aria} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>{label(value) || 'Monat wählen'}</span><CalendarDays size={16} />
      </button>
      {open && (
        <div className="mfield-pop" role="dialog" aria-label={`${aria} auswählen`}>
          <div className="mfield-year">
            <button type="button" aria-label="Vorheriges Jahr" disabled={year <= Number(min.slice(0, 4))} onClick={() => setYear((y) => y - 1)}><ChevronLeft size={16} /></button>
            <strong>{year}</strong>
            <button type="button" aria-label="Nächstes Jahr" disabled={year >= Number(max.slice(0, 4))} onClick={() => setYear((y) => y + 1)}><ChevronRight size={16} /></button>
          </div>
          <div className="mfield-grid">
            {MONTHS.map((m, i) => (
              <button key={m} type="button" className={value === `${year}-${String(i + 1).padStart(2, '0')}` ? 'on' : ''} disabled={off(i)} aria-label={`${LONG[i]} ${year}`} onClick={() => pick(i)}>{m}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

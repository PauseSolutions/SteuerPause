import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Building2, Check, ChevronDown, Home, Loader2, Search } from 'lucide-react';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { api, type Client, type Service } from '../../api';

export type PickedClient = Pick<Client, 'id' | 'kind' | 'number' | 'name'>;
interface Page { items: Client[]; total: number; hasMore: boolean }

/** Kurzbezeichnung eines Mandanten: „10050 · Müller GmbH“ bzw. „Intern“ */
export const clientText = (c: { number: string | null; name: string }) => (c.number ? `${c.number} · ${c.name}` : c.name);

/**
 * Auswahlfeld für Mandanten (auch bei 800+): Tippen sucht auf dem Server (Name und Nummer), die Liste lädt beim Scrollen nach.
 * Bedienung ohne Maus: Pfeiltasten wählen, Enter übernimmt, Esc schließt. „Intern“ steht immer oben.
 */
export function ClientPicker({ value, onChange, autoFocus, label = 'Mandant' }: { value: PickedClient | null; onChange: (c: PickedClient) => void; autoFocus?: boolean; label?: string }) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const root = useRef<HTMLDivElement>(null);
  // Die Liste liegt „fixed“ über allem (auch über Dialogen, die sonst Überstehendes abschneiden) und sitzt am Eingabefeld
  const [pos, setPos] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = root.current?.getBoundingClientRect();
      if (!r) return;
      const below = window.innerHeight - r.bottom - 12, above = r.top - 12;
      const up = below < 240 && above > below; // zu wenig Platz unten: nach oben aufklappen
      setPos({ left: r.left, width: r.width, ...(up ? { bottom: window.innerHeight - r.top + 4, maxHeight: Math.min(340, above) } : { top: r.bottom + 4, maxHeight: Math.min(340, below) }) });
    };
    place();
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open]);

  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 160); return () => clearTimeout(t); }, [q]);
  const quiet = useRef(false); // Fokus per Programm (Dialog öffnet): Liste bleibt zu, bis man klickt oder tippt
  useEffect(() => { if (!autoFocus) return; const t = setTimeout(() => { const a = document.activeElement; if (a && a !== document.body && a.tagName !== 'DIALOG' && a !== input.current && a.closest('dialog')) return; /* man tippt schon woanders */ quiet.current = true; input.current?.focus(); quiet.current = false; }, 60); return () => clearTimeout(t); }, [autoFocus]);

  const res = useInfiniteQuery({
    queryKey: ['clients-search', term],
    enabled: open,
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    queryFn: ({ pageParam }) => api<Page>(`/clients?limit=30&offset=${pageParam}${term ? `&q=${encodeURIComponent(term)}` : ''}`),
    getNextPageParam: (last, all) => (last.hasMore ? all.reduce((n, p) => n + p.items.length, 0) : undefined),
  });
  const items = res.data?.pages.flatMap((p) => p.items) ?? [];
  const total = res.data?.pages[0]?.total ?? 0;
  useEffect(() => setActive(0), [term]);
  useEffect(() => { list.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [active]);

  const pick = (c: Client) => { onChange({ id: c.id, kind: c.kind, number: c.number, name: c.name }); setOpen(false); setQ(''); };
  const onScroll = (e: React.UIEvent<HTMLUListElement>) => {
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 80 && res.hasNextPage && !res.isFetchingNextPage) void res.fetchNextPage();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => { const n = Math.min(a + 1, items.length - 1); if (n >= items.length - 3 && res.hasNextPage) void res.fetchNextPage(); return Math.max(0, n); }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter' && open && items[active]) { e.preventDefault(); pick(items[active]!); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
  };

  return (
    <div className="cpick" ref={root} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
      <div className={`cpick-box ${value ? 'has' : ''}`}>
        {value ? (value.kind === 'internal' ? <Home size={16} aria-hidden="true" /> : <Building2 size={16} aria-hidden="true" />) : <Search size={16} aria-hidden="true" />}
        <input
          ref={input}
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={`${uid}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && items[active] ? `${uid}-o${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={value ? '' : 'Mandant oder Nummer suchen …'}
          value={open ? q : value ? clientText(value) : ''}
          onFocus={(e) => { if (!quiet.current) setOpen(true); e.currentTarget.select(); }}
          onClick={() => setOpen(true)}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onKeyDown={onKey}
        />
        <button type="button" tabIndex={-1} className="cpick-toggle" aria-label="Liste öffnen" onMouseDown={(e) => e.preventDefault()} onClick={() => { setOpen((o) => !o); input.current?.focus(); }}><ChevronDown size={16} /></button>
      </div>
      {open && (
        <div className="cpick-pop" style={pos}>
          <ul id={`${uid}-list`} ref={list} role="listbox" aria-label={`${label} auswählen`} className="cpick-list" onScroll={onScroll} onMouseDown={(e) => e.preventDefault()}>
            {items.map((c, i) => (
              <Fragment key={c.id}>
                {c.kind !== 'internal' && !q && c.mine && !items[i - 1]?.mine && <li role="presentation" className="cpick-head">Meine Mandanten</li>}
                {c.kind !== 'internal' && !q && !c.mine && items[i - 1]?.mine && <li role="presentation" className="cpick-head">Alle Mandanten</li>}
              <li id={`${uid}-o${i}`} role="option" aria-selected={value?.id === c.id} data-active={i === active} className={`cpick-opt ${i === active ? 'on' : ''} ${c.kind === 'internal' ? 'internal' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => pick(c)}>
                {c.kind === 'internal' ? <Home size={15} aria-hidden="true" /> : <span className="cpick-no">{c.number ?? '–'}</span>}
                <span className="cpick-name">{c.kind === 'internal' ? 'Intern' : c.name}{c.kind === 'internal' && <span className="muted small"> · Schulung, Verwaltung …</span>}</span>
                {c.mine && <span className="cpick-mine">Meine</span>}
                {value?.id === c.id && <Check size={15} aria-hidden="true" />}
              </li>
              </Fragment>
            ))}
            {res.isFetching && items.length === 0 && <li className="cpick-info"><Loader2 size={14} className="spin" /> Suche …</li>}
            {!res.isFetching && items.length === 0 && <li className="cpick-info">Kein Mandant gefunden</li>}
            {res.isFetchingNextPage && <li className="cpick-info"><Loader2 size={14} className="spin" /> Lädt weitere …</li>}
          </ul>
          {items.length > 0 && <div className="cpick-foot muted small">{items.length < total ? `${items.length} von ${total} – nach unten scrollen oder weitertippen` : `${total} ${total === 1 ? 'Treffer' : 'Treffer'}`}</div>}
        </div>
      )}
    </div>
  );
}

/** Leistungen (bzw. interne Kategorien) des gewählten Mandanten als Auswahl-Chips – ein Klick oder Ziffer 1–9 */
export function ServiceChips({ clientId, value, onChange, focusFirst, onFocused, includeId }: { clientId: string; value: string; onChange: (id: string) => void; focusFirst?: boolean; onFocused?: () => void; includeId?: string }) {
  const q = useQuery({ queryKey: ['client-services', clientId], queryFn: () => api<Service[]>(`/clients/${clientId}/services`), staleTime: 60_000 });
  const ref = useRef<HTMLDivElement>(null);
  const list = (q.data ?? []).filter((s) => s.active || s.id === includeId).sort((a, b) => Number(!!a.extra) - Number(!!b.extra)); // „Extra Arbeit“ immer zuletzt
  /** Tastenkürzel: Ziffern 1–8 der Reihe nach, „Extra Arbeit“ immer auf der 9 */
  const keyOf = (s: Service, i: number) => (s.extra ? 9 : i + 1);
  useEffect(() => {
    if (focusFirst && list.length) { ref.current?.querySelector<HTMLButtonElement>('button')?.focus(); onFocused?.(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nur beim Wechsel/Laden
  }, [focusFirst, list.length]);
  if (q.isLoading) return <div className="svc-chips muted small"><Loader2 size={14} className="spin" /> Leistungen laden …</div>;
  if (!list.length) return <div className="svc-chips muted small">Dieser Mandant hat noch keine Leistungen (Einstellungen → Mandanten).</div>;
  return (
    <div
      ref={ref}
      className={`svc-chips ${value ? '' : 'need'}`}
      role="radiogroup"
      aria-label="Leistung"
      onKeyDown={(e) => { const n = Number(e.key); const hit = list.find((s, i) => keyOf(s, i) === n); if (n >= 1 && hit) { e.preventDefault(); onChange(hit.id); } }}
    >
      {list.map((s, i) => (
        <button key={s.id} type="button" role="radio" aria-checked={value === s.id} className={`svc-chip ${value === s.id ? 'on' : ''} ${s.extra ? 'extra' : ''}`} title={s.extra ? 'Extra Arbeit – wird später gesondert abgerechnet' : undefined} onClick={() => onChange(s.id)}>
          <kbd aria-hidden="true">{keyOf(s, i)}</kbd>{s.name}{!s.active && ' (archiviert)'}
        </button>
      ))}
    </div>
  );
}

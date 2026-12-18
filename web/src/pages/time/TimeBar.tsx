import { useRef } from 'react';

export interface BarAct { key: number; minutes: number; color: string; label: string }

/**
 * Zeitleiste von Beginn bis Ende: Tätigkeiten farbig, Pausen schraffiert.
 * Die Trenner zwischen zwei Tätigkeiten lassen sich ziehen (Raster 15 Min.).
 * Alle Angaben in Minuten; `pauses` sind Abstände ab Beginn.
 */
export function TimeBar({ gross, pauses, acts, editable, onMove }: {
  gross: number; pauses: { off: number; min: number }[]; acts: BarAct[]; editable: boolean; onMove: (i: number, newMinutes: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const ps = [...pauses].filter((p) => p.min > 0).sort((a, b) => a.off - b.off);
  /** Minuten ab Beginn (brutto) → Netto-Minuten (ohne Pausen davor) */
  const toNet = (x: number) => ps.reduce((n, p) => (x > p.off ? n - Math.min(p.min, x - p.off) : n), x);

  // Segmente der Reihe nach aufbauen: Tätigkeiten verbrauchen Netto-Zeit und springen über Pausen
  type Seg = { len: number; pause?: boolean; act?: BarAct; grip?: number };
  const segs: Seg[] = [];
  let cursor = 0;
  const pending = [...ps];
  const eat = (act: BarAct | undefined, minutes: number, idx: number) => {
    let left = minutes;
    while (left > 0) {
      const p = pending[0];
      if (p && cursor >= p.off) { segs.push({ len: p.min, pause: true }); cursor += p.min; pending.shift(); continue; }
      const room = p ? p.off - cursor : left;
      const take = Math.min(left, room);
      segs.push({ len: take, act, grip: undefined });
      cursor += take; left -= take;
      if (!left) { const s = segs[segs.length - 1]!; s.grip = idx; }
    }
  };
  if (acts.length) acts.forEach((a, i) => eat(a, a.minutes, i));
  else eat(undefined, Math.max(0, gross - ps.reduce((s, p) => s + p.min, 0)), -1);
  for (const p of pending) segs.push({ len: p.min, pause: true });

  const start = (e: React.PointerEvent, i: number) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const before = acts.slice(0, i).reduce((s, a) => s + a.minutes, 0);
    const move = (ev: PointerEvent) => {
      const r = bar.current!.getBoundingClientRect();
      const x = ((ev.clientX - r.left) / r.width) * gross;
      const net = toNet(Math.max(0, Math.min(gross, x)));
      onMove(i, Math.round((net - before) / 15) * 15);
    };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
  };

  return (
    <div className="tbar" ref={bar} aria-hidden={!editable ? true : undefined}>
      {segs.map((s, ix) => (
        <div key={ix} className={`tseg ${s.pause ? 'pause' : ''} ${!s.act && !s.pause ? 'empty' : ''}`} style={{ flex: `${s.len} 0 0`, background: s.act?.color }} title={s.pause ? `Pause ${s.len} Min.` : s.act?.label}>
          <span className="tlab">{s.pause ? (s.len >= 20 ? `Pause ${s.len}′` : '') : s.act ? (s.len >= 50 ? s.act.label : '') : 'noch nichts zugeordnet'}</span>
          {editable && s.grip !== undefined && s.grip >= 0 && s.grip < acts.length - 1 && <span className="tgrip" role="separator" aria-label="Trenner ziehen" onPointerDown={(e) => start(e, s.grip!)} />}
        </div>
      ))}
    </div>
  );
}

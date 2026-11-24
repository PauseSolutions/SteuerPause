/**
 * Pausen-Prüfung des Erfassungs-Dialogs (Arbeitszeitgesetz) – reine Logik ohne Oberfläche, damit sie sich testen lässt.
 * Dieselben Regeln prüft der Server beim Speichern (Antwort 422 „break_required“ bei mehr als 6 Stunden am Stück ohne Pause).
 */
export interface BreakInput { at: string; min: number }
export interface Segment { from: number; to: number; gapAfter: number }
export interface BreakCheck {
  /** Fehler: sperren das Speichern */
  issues: string[];
  /** Hinweise: Speichern bleibt möglich */
  notes: string[];
  /** Arbeitsabschnitte (Minuten seit 0:00) zwischen den Pausen */
  segs: Segment[];
}

export const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0); };
export const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const hmm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

/** Beginn/Ende als „HH:MM“, Pausen als Liste (Beginn „HH:MM“ + Minuten) */
export function checkBreaks(start: string, end: string, brks: BreakInput[]): BreakCheck {
  const sMin = toMin(start);
  const eMin = toMin(end);
  const issues: string[] = [];
  const notes: string[] = [];
  const segs: { from: number; to: number; gapAfter: number }[] = [];
  if (!(eMin > sMin)) issues.push('Das Ende muss nach dem Beginn liegen.');
  else {
    const list = brks.filter((b) => b.min > 0).sort((x, y) => toMin(x.at) - toMin(y.at));
    let cursor = sMin;
    let ok = true;
    list.forEach((b, i) => {
      if (!ok) return;
      const label = list.length > 1 ? `${i + 1}. Pause` : 'Pause';
      if (!b.at) { issues.push(`${label}: Bitte angeben, wann sie beginnt.`); ok = false; return; }
      const bs = toMin(b.at);
      const be = bs + b.min;
      if (bs <= cursor) { issues.push(`${label} (${b.at}–${fromMin(Math.min(be, 1439))}) muss nach ${i ? 'der vorherigen Pause' : `dem Beginn (${start})`} starten.`); ok = false; return; }
      if (be >= eMin) { issues.push(`${label} (${b.at}–${fromMin(Math.min(be, 1439))}) muss vor dem Ende (${end}) enden.`); ok = false; return; }
      segs.push({ from: cursor, to: bs, gapAfter: b.min });
      cursor = be;
    });
    if (ok) {
      segs.push({ from: cursor, to: eMin, gapAfter: 0 });
      // Pausen unter 15 Minuten unterbrechen die Arbeit nicht (Arbeitszeitgesetz)
      const stretches: { from: number; to: number }[] = [];
      segs.forEach((sg, i) => {
        const prev = segs[i - 1];
        if (prev && prev.gapAfter < 15) stretches[stretches.length - 1]!.to = sg.to;
        else stretches.push({ from: sg.from, to: sg.to });
      });
      for (const st of stretches)
        if (st.to - st.from > 360)
          issues.push(`${fromMin(st.from)}–${fromMin(st.to)}: ${hmm(st.to - st.from)} Std. am Stück ohne Pause – höchstens 6 Stunden sind erlaubt. Bitte eine Pause einplanen (mind. 15 Minuten).`);
      const work = segs.reduce((sum, sg) => sum + (sg.to - sg.from), 0);
      const valid = segs.reduce((sum, sg) => sum + (sg.gapAfter >= 15 ? sg.gapAfter : 0), 0);
      const need = work > 540 ? 45 : work > 360 ? 30 : 0;
      if (issues.length === 0 && valid < need) notes.push(`Bei ${hmm(work)} Std. Arbeitszeit sind mindestens ${need} Minuten Pause vorgeschrieben (eingetragen: ${valid}). Du kannst speichern, deine Vorgesetzten sehen den Hinweis.`);
      if (issues.length === 0 && work > 600) notes.push(`Mehr als 10 Stunden Arbeitszeit am Tag (${hmm(work)} Std.) – das ist gesetzlich nicht zulässig. Du kannst speichern, deine Vorgesetzten sehen den Hinweis.`);
    }
  }
  return { issues, notes, segs };
}

/** „07:00–12:00 und 12:30–17:00“ */
export const segmentsText = (segs: Segment[]) => segs.map((sg) => `${fromMin(sg.from)}–${fromMin(sg.to)}`).join(' und ');

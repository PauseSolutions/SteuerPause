import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Settings } from '../../api';
import { Card, DateField, Field, SaveBar, useApiMutation } from '../../ui';

import { DayFields, FALLBACK_DAY } from '../../components/DayFields';
import { StateSelect } from './shared';

/* ====================== Allgemein & Sperren ====================== */
export function SettingsTab() {
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  if (!q.data) return null;
  return <SettingsForm key={JSON.stringify(q.data)} st={q.data} />;
}

/** Ein Formular für alle Einstellungen – ein Speichern */
function SettingsForm({ st }: { st: Settings }) {
  const init = {
    companyName: st.companyName, companyState: st.companyState, defaultDay: st.defaultDay ?? FALLBACK_DAY,
    limitOn: st.pastDaysLimit !== null, limitDays: String(st.pastDaysLimit ?? 7),
    futureOn: st.futureDaysLimit !== null, futureDays: String(st.futureDaysLimit ?? 0),
    lockedUntil: st.lockedUntil ?? '', overtimeStart: st.overtimeStart ?? '', bypass: st.chefBypassLock,
    sickOn: st.sickNoteAfterDays !== null, sickDays: String(st.sickNoteAfterDays ?? 3),
  };
  const [d, setD] = useState(init);
  const dirty = JSON.stringify(d) !== JSON.stringify(init);
  const upd = (patch: Partial<typeof init>) => setD((x) => ({ ...x, ...patch }));
  const save = useApiMutation(
    (body: object) => api('/settings', { method: 'PUT', body }),
    [['settings'], ['entries'], ['sicknotes'], ['absences'], ['team'], ['me'], ['users'], ['holidays'], ['preview'], ['overtime']],
  );
  const lockDate = st.effectiveLockedUntil ? new Date(st.effectiveLockedUntil + 'T00:00:00').toLocaleDateString('de-DE') : null;

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({
          companyName: d.companyName.trim(),
          defaultDay: d.defaultDay,
          companyState: d.companyState,
          pastDaysLimit: d.limitOn ? Number(d.limitDays) : null,
          futureDaysLimit: d.futureOn ? Number(d.futureDays) : null,
          lockedUntil: d.lockedUntil || null,
          overtimeStart: d.overtimeStart || null,
          chefBypassLock: d.bypass,
          sickNoteAfterDays: d.sickOn ? Number(d.sickDays) : null,
        });
      }}
    >
      <Card title="Eigene Firma">
        <div className="settings-block">
          <p className="muted">Bei jeder Zeit wählt man Mandant (oder „Intern“) und Leistung – das pflegst du unter Mandanten.</p>
          <Field label="Firmenname"><input value={d.companyName} required maxLength={120} onChange={(e) => upd({ companyName: e.target.value })} style={{ maxWidth: 420 }} /></Field>
          <Field label="Bundesland der Firma">
            <StateSelect value={d.companyState} onChange={(v) => upd({ companyState: v })} />
            <small className="muted">Standard für die Feiertage aller Mitarbeiter. Wer in einem anderen Bundesland arbeitet, bekommt es beim Mitarbeiter einzeln eingestellt.</small>
          </Field>
        </div>
      </Card>

      <Card title="Standardtag">
        <div className="settings-block">
          <p className="muted" style={{ marginTop: 0 }}>Gilt für alle Mitarbeiter als Schnellwahl „Standardtag“ beim Zeit erfassen. Jeder kann sich unter „Mein Konto“ pro Wochentag eigene Zeiten einstellen.</p>
          <DayFields label="Standardtag" value={d.defaultDay} onChange={(v) => upd({ defaultDay: v })} />
        </div>
      </Card>

      <Card title="Zeiträume sperren">
        <div className="settings-block">
          <p>
            {lockDate ? <>Aktuell gesperrt: alle Zeiten <strong>bis einschließlich {lockDate}</strong>.</> : <>Aktuell ist <strong>kein Zeitraum gesperrt</strong>.</>}
            {' '}Gesperrte Zeiten können weder angelegt noch geändert, gelöscht oder verschoben werden.
          </p>
        </div>
        <div className="settings-block">
          <h3>Rückwirkend erfassen</h3>
          <label className="switch">
            <input type="checkbox" checked={d.limitOn} onChange={(e) => upd({ limitOn: e.target.checked })} />
            <span>Zeiten nur begrenzt in die Vergangenheit erlauben<small>Ältere Zeiten sind gesperrt – die Grenze wandert jeden Tag mit.</small></span>
          </label>
          <Field label="Höchstens … Tage rückwirkend (0 = nur heute)">
            <input type="number" min={0} max={3650} required={d.limitOn} value={d.limitDays} disabled={!d.limitOn} onChange={(e) => upd({ limitDays: e.target.value })} style={{ width: 120 }} />
          </Field>
          <p className="muted small">Beispiel „7“: Heute und die 7 Tage davor sind bearbeitbar, alles davor ist gesperrt.</p>
        </div>
        <div className="settings-block">
          <h3>Im Voraus erfassen</h3>
          <label className="switch">
            <input type="checkbox" checked={d.futureOn} onChange={(e) => upd({ futureOn: e.target.checked })} />
            <span>Zeiten nur begrenzt im Voraus erlauben<small>Spätere Tage sind gesperrt – die Grenze wandert jeden Tag mit.</small></span>
          </label>
          <Field label="Höchstens … Tage im Voraus (0 = nur heute)">
            <input type="number" min={0} max={3650} required={d.futureOn} value={d.futureDays} disabled={!d.futureOn} onChange={(e) => upd({ futureDays: e.target.value })} style={{ width: 120 }} />
          </Field>
          <p className="muted small">Beispiel „0“: Zeit lässt sich nur für heute und früher eintragen. Gilt für Zeiten, nicht für Abwesenheiten.</p>
        </div>
        <div className="settings-block">
          <h3>Überstundenkonto</h3>
          <Field label="Überstundenkonto rechnet ab (leer = ab dem Eintrittsdatum jeder Person)"><div style={{ width: 170 }}><DateField value={d.overtimeStart} onChange={(v) => upd({ overtimeStart: v })} label="Überstundenkonto ab" /></div></Field>
          <p className="muted small">Für alle Mitarbeiter gibt es erst ab diesem Datum ein Soll, davor weder Plus- noch Minusstunden – z. B. der Tag, an dem das Portal eingeführt wurde. Eintrittsdaten und Urlaubsansprüche bleiben unverändert. Ein Anfangssaldo (Stammdaten) gilt zusätzlich.</p>
        </div>
        <div className="settings-block">
          <h3>Zusätzlich fest sperren (z. B. abgerechnete Monate)</h3>
          <Field label="Gesperrt bis einschließlich (leer = keine feste Sperre)"><div style={{ width: 170 }}><DateField value={d.lockedUntil} onChange={(v) => upd({ lockedUntil: v })} label="Gesperrt bis" /></div></Field>
          <p className="muted small">Es gilt immer das spätere Datum aus Rückwirkungsgrenze und fester Sperre.</p>
        </div>
        <div className="settings-block">
          <label className="switch">
            <input type="checkbox" checked={d.bypass} onChange={(e) => upd({ bypass: e.target.checked })} />
            <span>Chef darf gesperrte Zeiträume trotzdem bearbeiten<small>Mitarbeiter bleiben immer gesperrt.</small></span>
          </label>
        </div>
      </Card>

      <Card title="Krankmeldung">
        <div className="settings-block">
          <label className="switch">
            <input type="checkbox" checked={d.sickOn} onChange={(e) => upd({ sickOn: e.target.checked })} />
            <span>Ärztliche Bescheinigung (AU) ab einer bestimmten Dauer verlangen<small>Mitarbeiter melden sich selbst krank – das braucht keine Genehmigung. Dauert es länger, steht dort „AU ausstehend“, bis du den Eingang bestätigst („AU bestätigt“).</small></span>
          </label>
          <Field label="AU nötig, wenn länger als … Kalendertage">
            <input type="number" min={1} max={30} required={d.sickOn} value={d.sickDays} disabled={!d.sickOn} onChange={(e) => upd({ sickDays: e.target.value })} style={{ width: 120 }} />
          </Field>
          <p className="muted small">Beispiel „3“: Ab dem 4. Krankheitstag ist eine AU nötig. Zusammenhängende Meldungen (auch über Wochenenden/Feiertage hinweg) zählen als eine Krankheit.</p>
        </div>
      </Card>

      <SaveBar dirty={dirty} pending={save.isPending} error={save.error} onReset={() => setD(init)} />
    </form>
  );
}

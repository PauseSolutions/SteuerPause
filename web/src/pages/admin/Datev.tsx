import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { api, dateTimeDE } from '../../api';
import { Card, ErrorMsg, useToast } from '../../ui';

interface Status { enabled: boolean; baseUrl: string; username: string; hasPassword: boolean; verifyTls: boolean; clientsPath: string; employeesPath: string; responsibleField: string; lastSyncAt: string | null; lastError: string | null; lastSummary: Record<string, number> | null }
interface TestResult { ok: boolean; message: string; hints?: string[]; sample?: Record<string, unknown> | null; responsibleField?: string | null }
interface Overview {
  staff: { id: string; key: string; name: string; email: string | null; userId: string | null; manual: boolean; listed: boolean; clientCount: number }[];
  users: { id: string; name: string; email: string; active: boolean; inDatev: boolean }[];
  clients: { total: number; withoutResponsible: number; responsibleNotMapped: number };
}

/** DATEV-Server verbinden: Mandanten mit zuständigem Mitarbeiter holen und prüfen, ob alle DATEV-Mitarbeiter in der Zeiterfassung vorkommen */
export function DatevTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const st = useQuery({ queryKey: ['datev'], queryFn: () => api<Status>('/integrations/datev') });
  const ov = useQuery({ queryKey: ['datev-overview'], queryFn: () => api<Overview>('/integrations/datev/overview') });
  const [f, setF] = useState<(Status & { password: string }) | null>(null);
  const form = f ?? (st.data ? { ...st.data, password: '' } : null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [test, setTest] = useState<TestResult | null>(null);
  const set = (p: Partial<Status & { password: string }>) => form && setF({ ...form, ...p });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['datev'] }); void qc.invalidateQueries({ queryKey: ['datev-overview'] }); void qc.invalidateQueries({ queryKey: ['clients'] }); };

  const run = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(null); try { await fn(); } catch (e) { setErr(e); } finally { setBusy(''); } };
  const save = () => run('save', async () => {
    if (!form) return;
    await api('/integrations/datev', { method: 'PUT', body: { enabled: form.enabled, baseUrl: form.baseUrl, username: form.username, password: form.password || undefined, verifyTls: form.verifyTls, clientsPath: form.clientsPath, employeesPath: form.employeesPath, responsibleField: form.responsibleField } });
    setF(null); setTest(null); refresh(); toast('Gespeichert.');
  });
  const doTest = () => run('test', async () => setTest(await api<TestResult>('/integrations/datev/test', { method: 'POST', body: {} })));
  const sync = () => run('sync', async () => {
    const r = await api<{ summary: Record<string, number> }>('/integrations/datev/sync', { method: 'POST', body: {} });
    refresh(); toast(`Abgleich fertig: ${r.summary.clientsCreated} neu, ${r.summary.clientsUpdated} geändert.`);
  });
  const assign = (id: string, userId: string | null) => run('map', async () => { await api(`/integrations/datev/staff/${id}`, { method: 'PUT', body: { userId } }); refresh(); });

  const sum = st.data?.lastSummary;
  const o = ov.data;
  const missing = o?.users.filter((u) => u.active && !u.inDatev) ?? [];
  const unmapped = o?.staff.filter((s) => !s.userId) ?? [];

  return (
    <>
      <Card title="DATEV-Server">
        <p className="muted">Die Mandanten und Mitarbeiter kommen aus DATEV (DATEVconnect) und werden <strong>jede Stunde</strong> automatisch abgeglichen; neue Mandanten stehen danach in Zeiterfassung und Rechnungsstellung zur Verfügung. Mit „Jetzt abgleichen“ geht es sofort. DATEV liefert nicht, wer Betreuer eines Mandanten ist – den pflegst du unter Einstellungen → Mandanten oder per Liste (unten).</p>
        {form && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <label className="check" style={{ display: 'flex', gap: '.5rem' }}><input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> <strong>Anbindung aktiv</strong></label>
            <label className="field">Adresse von DATEVconnect
              <input value={form.baseUrl} placeholder="http://datev-server:58454/datev/api" onChange={(e) => set({ baseUrl: e.target.value })} />
              <span className="muted small">Der DATEV-Server muss vom Portal-Server aus erreichbar sein (gleiches Netz, Port freigeben).</span>
            </label>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <label className="field grow" style={{ minWidth: '14rem' }}>Benutzername<input value={form.username} autoComplete="off" onChange={(e) => set({ username: e.target.value })} /></label>
              <label className="field grow" style={{ minWidth: '14rem' }}>Passwort<input type="password" autoComplete="new-password" value={form.password} placeholder={form.hasPassword ? '•••••• (gespeichert)' : ''} onChange={(e) => set({ password: e.target.value })} /></label>
            </div>
            <label className="check" style={{ display: 'flex', gap: '.5rem' }}><input type="checkbox" checked={!form.verifyTls} onChange={(e) => set({ verifyTls: !e.target.checked })} /> Zertifikat nicht prüfen (nur bei https mit selbst signiertem Zertifikat im eigenen Netz)</label>
            <details>
              <summary>Erweitert: Pfade und Feld für den Zuständigen</summary>
              <div className="row" style={{ flexWrap: 'wrap', marginTop: '.5rem' }}>
                <label className="field grow" style={{ minWidth: '14rem' }}>Pfad Mandanten<input value={form.clientsPath} onChange={(e) => set({ clientsPath: e.target.value })} /></label>
                <label className="field grow" style={{ minWidth: '14rem' }}>Pfad Mitarbeiter<input value={form.employeesPath} onChange={(e) => set({ employeesPath: e.target.value })} /></label>
                <label className="field grow" style={{ minWidth: '14rem' }}>Feld für den Zuständigen<input value={form.responsibleField} placeholder="automatisch" onChange={(e) => set({ responsibleField: e.target.value })} /></label>
              </div>
            </details>
            <ErrorMsg error={err} />
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button className="btn primary" disabled={!!busy}>Speichern</button>
              <button type="button" className="btn" disabled={!!busy || !st.data?.baseUrl} onClick={() => void doTest()}>Verbindung testen</button>
              <button type="button" className="btn" disabled={!!busy || !st.data?.enabled} onClick={() => void sync()}><RefreshCw size={15} /> Jetzt abgleichen</button>
            </div>
          </form>
        )}
        {busy === 'test' && <p className="muted">Teste …</p>}
        {busy === 'sync' && <p className="muted">Gleiche ab – bei vielen Mandanten kann das etwas dauern …</p>}
        {test && (
          <div role="status" className="notice" style={{ marginTop: '.75rem', flexDirection: 'column', alignItems: 'flex-start' }}>
            <strong>{test.ok ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />} {test.message}</strong>
            {test.hints?.map((h) => <p key={h} className="small" style={{ margin: '.3rem 0' }}>{h}</p>)}
            {test.responsibleField && <p className="small" style={{ margin: '.3rem 0' }}>Zuständiger erkannt im Feld <code>{test.responsibleField}</code>.</p>}
            {test.sample && <details><summary>Rohdaten des ersten Mandanten</summary><pre className="small" style={{ overflow: 'auto', maxHeight: '18rem' }}>{JSON.stringify(test.sample, null, 2)}</pre></details>}
          </div>
        )}
        {st.data?.lastError && <p className="error">Letzter Abgleich fehlgeschlagen: {st.data.lastError}</p>}
        {st.data?.lastSyncAt && sum && <p className="muted small">Letzter Abgleich: {dateTimeDE(st.data.lastSyncAt)} – {sum.clientsCreated} neu, {sum.clientsUpdated} geändert, {sum.clientsArchived} archiviert.</p>}
      </Card>

      <Card title="Mitarbeiter-Abgleich: DATEV ↔ Zeiterfassung">
        {!o?.staff.length && <p className="muted" style={{ margin: 0 }}>Noch keine DATEV-Daten. Zuerst Verbindung einrichten und abgleichen.</p>}
        {!!o?.staff.length && (
          <>
            <p className={unmapped.length || missing.length ? undefined : 'muted'} style={unmapped.length || missing.length ? { color: 'var(--warn)', fontWeight: 600 } : undefined}>
              {unmapped.length ? <><AlertTriangle size={15} /> <strong>{unmapped.length}</strong> von {o.staff.length} DATEV-Mitarbeitern haben keinen Benutzer in der Zeiterfassung. </> : <><CheckCircle2 size={15} /> Alle {o.staff.length} DATEV-Mitarbeiter sind in der Zeiterfassung vorhanden. </>}
              {missing.length ? <><strong>{missing.length}</strong> aktive Benutzer kommen in DATEV nicht vor. </> : null}
              {o.clients.total} Mandanten, {o.clients.withoutResponsible} ohne Zuständigen, {o.clients.responsibleNotMapped} mit Zuständigem ohne Benutzer.
            </p>
            <div className="table-wrap">
              <table>
                <thead><tr><th>DATEV-Mitarbeiter</th><th>E-Mail</th><th className="num">Mandanten</th><th>Benutzer in der Zeiterfassung</th></tr></thead>
                <tbody>
                  {o.staff.map((s) => (
                    <tr key={s.id}>
                      <td><strong>{s.name}</strong>{!s.listed && <span className="muted small"> (nur an Mandanten genannt)</span>}</td>
                      <td>{s.email ?? <span className="muted">–</span>}</td>
                      <td className="num">{s.clientCount}</td>
                      <td>
                        <select aria-label={`Benutzer für ${s.name}`} value={s.userId ?? ''} disabled={!!busy} onChange={(e) => void assign(s.id, e.target.value || null)}>
                          <option value="">{s.userId || s.manual ? '– automatisch zuordnen –' : '⚠ nicht zugeordnet'}</option>
                          {o.users.map((u) => <option key={u.id} value={u.id}>{u.name}{u.active ? '' : ' (inaktiv)'}</option>)}
                        </select>
                        {s.manual && <span className="muted small"> von Hand</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!!missing.length && (
              <>
                <h4 style={{ marginBottom: '.25rem' }}>Benutzer ohne Gegenstück in DATEV</h4>
                <p className="muted small" style={{ marginTop: 0 }}>Weisen Sie diese oben dem passenden DATEV-Mitarbeiter zu, falls sie dort unter anderem Namen stehen.</p>
                <ul>{missing.map((u) => <li key={u.id}>{u.name} <span className="muted small">({u.email})</span></li>)}</ul>
              </>
            )}
          </>
        )}
      </Card>

      <OwnersCard onDone={refresh} />
      <AccessCard onDone={refresh} />
    </>
  );
}

interface ListResult { dryRun: boolean; updated?: number; unchanged?: number; clients?: number; grants?: number; unknownClientCount: number; unknownClients: string[]; unknownUsers: string[] }

/** Zuordnung per Liste einlesen (Betreuer oder Zugriff): je Zeile „Mandantennummer;Name oder E-Mail“, erst prüfen, dann übernehmen */
function ListCard({ title, intro, placeholder, endpoint, extra, summary, onDone }: {
  title: string; intro: React.ReactNode; placeholder: string; endpoint: string; extra?: object;
  summary: (r: ListResult) => string; onDone: () => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [res, setRes] = useState<ListResult | null>(null);
  const go = async (dryRun: boolean) => {
    setBusy(true); setErr(null);
    try { setRes(await api<ListResult>(endpoint, { method: 'POST', body: { text, dryRun, ...extra } })); if (!dryRun) onDone(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Card title={title}>
      <p className="muted">{intro}</p>
      <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} aria-label={title} placeholder={placeholder} style={{ width: '100%' }} />
      <ErrorMsg error={err} />
      <div className="row" style={{ marginTop: '.5rem' }}>
        <button type="button" className="btn" disabled={busy || !text.trim()} onClick={() => void go(true)}>Prüfen</button>
        <button type="button" className="btn primary" disabled={busy || !text.trim()} onClick={() => void go(false)}>Übernehmen</button>
      </div>
      {res && (
        <p role="status" className="small" style={{ marginBottom: 0 }}>
          {res.dryRun ? 'Prüfung: ' : 'Übernommen: '}{summary(res)}
          {res.unknownClientCount > 0 && <> Unbekannte Mandantennummern ({res.unknownClientCount}): {res.unknownClients.join(', ')}{res.unknownClientCount > res.unknownClients.length ? ' …' : ''}.</>}
          {res.unknownUsers.length > 0 && <> Kein Benutzer gefunden für: {res.unknownUsers.join(', ')}.</>}
        </p>
      )}
    </Card>
  );
}

export function OwnersCard({ onDone }: { onDone: () => void }) {
  return (
    <ListCard
      title="Betreuer der Mandanten per Liste setzen" endpoint="/integrations/datev/owners" onDone={onDone} placeholder={'10001;Anna Beispiel\n10002;max@kanzlei.de'}
      intro={<>Eine Zeile je Mandant: <code>Mandantennummer;Name oder E-Mail des Betreuers</code> (z. B. aus Excel kopiert, Name auch als „Nachname, Vorname“). Der Betreuer sieht den Mandanten immer.</>}
      summary={(r) => `${r.updated} Mandanten ${r.dryRun ? 'würden geändert' : 'geändert'}, ${r.unchanged} unverändert.`}
    />
  );
}

export function AccessCard({ onDone }: { onDone: () => void }) {
  const [replace, setReplace] = useState(false);
  return (
    <ListCard
      title="Zugriff auf Mandanten per Liste setzen" endpoint="/clients/access/bulk" extra={{ mode: replace ? 'replace' : 'add' }} onDone={onDone} placeholder={'10001;Anna Beispiel|max@kanzlei.de\n10002;Anna Beispiel'}
      intro={<>Wer einen Mandanten sehen darf (zusätzlich zum Betreuer). Eine Zeile je Mandant: <code>Mandantennummer;Person|Person</code>, Person = Name oder E-Mail. Gilt nur, wenn unter Einstellungen → Allgemein „Mitarbeiter sehen nur ihre eigenen Mandanten“ an ist. Dieselbe Liste geht auch per API: <code>POST /api/clients/access/bulk</code> mit API-Schlüssel.
        <label className="switch" style={{ display: 'flex', marginTop: '.5rem' }}><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /><span>Bisherige Freigaben der genannten Mandanten ersetzen (sonst ergänzen)</span></label></>}
      summary={(r) => `${r.grants} Freigaben für ${r.clients} Mandanten ${r.dryRun ? 'würden gesetzt' : 'gesetzt'}.`}
    />
  );
}

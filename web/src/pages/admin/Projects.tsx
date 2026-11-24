import { useQuery } from '@tanstack/react-query';
import { FolderKanban, Info, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, type Project } from '../../api';
import { Card, ConfirmDialog, ErrorMsg, SaveBar, formData, post, useApiMutation } from '../../ui';

/* ====================== Projekte ====================== */
export function Projects() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/projects') });
  const [draft, setDraft] = useState<Record<string, { name?: string; active?: boolean }>>({});
  const [toDelete, setToDelete] = useState<Project | null>(null);
  const list = projects.data ?? [];
  const eff = (p: Project) => ({ name: draft[p.id]?.name ?? p.name, active: draft[p.id]?.active ?? p.active });
  const changes = list
    .map((p) => ({ id: p.id, ...(eff(p).name !== p.name ? { name: eff(p).name.trim() } : {}), ...(eff(p).active !== p.active ? { active: eff(p).active } : {}) }))
    .filter((c) => Object.keys(c).length > 1);
  const empty = list.some((p) => !eff(p).name.trim());

  const add = useApiMutation((name: string) => post('/projects', { name }), [['projects']]);
  const save = useApiMutation(() => api('/projects', { method: 'PUT', body: { changes } }), [['projects'], ['entries']], () => setDraft({}));
  const remove = useApiMutation(
    (id: string) => api(`/projects/${id}`, { method: 'DELETE' }),
    [['projects'], ['entries'], ['summary']],
    () => { if (toDelete) setDraft((d) => { const { [toDelete.id]: _gone, ...rest } = d; return rest; }); setToDelete(null); },
  );
  const set = (id: string, patch: { name?: string; active?: boolean }) => setDraft((d) => ({ ...d, [id]: { ...d[id], ...patch } }));

  return (
    <>
      <Card title="Neues Projekt">
        <p className="muted" style={{ marginTop: 0 }}>Projekte sind optional. Bei jeder Zeit kann man ein Projekt wählen – Standard ist immer „Kein Projekt“.</p>
        <p className="muted small" style={{ display: 'flex', gap: '0.5rem' }}><Info size={16} style={{ flex: 'none', marginTop: 2 }} /><span><strong>Archiviert</strong> = nicht mehr buchbar, bleibt aber bei alten Zeiten erhalten. <strong>Gelöscht</strong> = Projekt ist komplett weg; bereits gebuchte Zeiten bleiben, erscheinen in Auswertungen aber als „Name (gelöscht)“.</span></p>
        <form className="row wrap" style={{ marginBottom: 0 }} onSubmit={(e) => { const f = formData(e); add.mutate(f.name!); e.currentTarget.reset(); }}>
          <input name="name" placeholder="Projektname" required maxLength={120} className="grow" />
          <button className="btn primary"><Plus size={16} /> Projekt anlegen</button>
        </form>
        <ErrorMsg error={add.error} />
      </Card>

      <Card title={`Projekte (${list.length})`}>
        {list.length === 0 && <div className="empty"><FolderKanban size={34} /><strong>Noch keine Projekte</strong><span>Das ist in Ordnung – Zeiten lassen sich auch ohne Projekt erfassen.</span></div>}
        <div style={{ margin: '0 -1.35rem -1.15rem' }}>
          {list.map((p) => {
            const e = eff(p);
            return (
              <div key={p.id} className={`user-row ${e.active ? '' : 'inactive'}`}>
                <span className="cust-ico"><FolderKanban size={19} /></span>
                <input className="grow" value={e.name} maxLength={120} aria-label="Projektname" onChange={(ev) => set(p.id, { name: ev.target.value })} />
                {draft[p.id] && (e.name !== p.name || e.active !== p.active) && <span className="pending-note">geändert</span>}
                {!!p.entryCount && <span className="muted small nowrap">{p.entryCount} {p.entryCount === 1 ? 'Zeit' : 'Zeiten'}</span>}
                <label className="switch">
                  <input type="checkbox" checked={e.active} onChange={(ev) => set(p.id, { active: ev.target.checked })} />
                  <span>{e.active ? 'Aktiv' : 'Archiviert'}</span>
                </label>
                <button type="button" className="btn sm ghost-danger" onClick={() => { remove.reset(); setToDelete(p); }}><Trash2 size={14} /> Löschen</button>
              </div>
            );
          })}
        </div>
      </Card>
      {toDelete && (
        <ConfirmDialog title={`Projekt „${toDelete.name}“ löschen?`} confirmLabel="Endgültig löschen" pending={remove.isPending} error={remove.error} onConfirm={() => remove.mutate(toDelete.id)} onCancel={() => setToDelete(null)}>
          <p>Das Projekt wird <strong>endgültig gelöscht</strong>. Es ist danach nirgends mehr auswählbar und auch nicht archiviert.</p>
          {toDelete.entryCount
            ? <p><strong>{toDelete.entryCount} bereits gebuchte {toDelete.entryCount === 1 ? 'Zeit bleibt' : 'Zeiten bleiben'} erhalten</strong> – die Stunden ändern sich nicht. In Auswertungen erscheinen sie weiter als <strong>„{toDelete.name} (gelöscht)“</strong>.</p>
            : <p>Auf dieses Projekt wurde noch nichts gebucht.</p>}
          <p className="muted small">Wenn du es nur nicht mehr buchen möchtest, ist <strong>Archivieren</strong> die sanftere Wahl.</p>
        </ConfirmDialog>
      )}
      {list.length > 0 && <SaveBar dirty={changes.length > 0 && !empty} pending={save.isPending} error={save.error} onSave={() => save.mutate()} onReset={() => setDraft({})} />}
    </>
  );
}

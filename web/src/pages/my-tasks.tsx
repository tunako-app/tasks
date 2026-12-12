import { isAppId } from '@tunako/contracts/apps';
import { AppMark } from '@tunako/react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  dueText,
  Empty,
  ErrorLine,
  fmtLong,
  Loading,
  lateText,
  type MyTasks,
  PageHead,
  PriorityPill,
  SOURCE_LABEL,
  StatusPill,
  type Task,
  Tick,
  today,
  useAct,
  useGet,
  useProjects,
} from '../lib';
import { QuickAdd } from '../quickadd';

/** Where a task comes from: the app's mark and name, or "Saisie à la main". */
export function SourceCell({ task }: { task: Pick<Task, 'source'> }) {
  const app = task.source?.app;
  if (!app) {
    return (
      <span className="ts-source">
        <span aria-hidden="true">☺</span> Saisie à la main
      </span>
    );
  }
  return (
    <span className="ts-source" title={task.source?.label ?? undefined}>
      {isAppId(app) ? <AppMark app={app} size={16} /> : null}
      {SOURCE_LABEL[app] ?? app}
    </span>
  );
}

/** Completing or reopening, the same call everywhere. */
export function useToggle() {
  const complete = useAct<unknown, Task>(
    'POST',
    (t) => `/api/tasks/${t.id}/${t.status === 'done' ? 'reopen' : 'complete'}`,
  );
  return complete;
}

/** The table of tasks: the same columns in every group so they line up from one group to the next. */
export function TaskTable({
  children,
  showProject = true,
}: {
  children: React.ReactNode;
  showProject?: boolean;
}) {
  return (
    <table className="ts-table ts-table--tasks">
      <thead>
        <tr>
          <th className="ts-sr">Fait</th>
          <th scope="col">Tâche</th>
          <th scope="col" className="ts-c-source">
            Source
          </th>
          {showProject ? (
            <th scope="col" className="ts-c-project">
              Projet
            </th>
          ) : null}
          <th scope="col" className="ts-c-due">
            Échéance
          </th>
          <th scope="col" className="ts-c-priority">
            Priorité
          </th>
          <th scope="col" className="ts-c-status">
            Statut
          </th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

export function TaskRow({
  task,
  showProject = true,
  showSource = true,
}: {
  task: Task;
  showProject?: boolean;
  showSource?: boolean;
}) {
  const [, setParams] = useSearchParams();
  const toggle = useToggle();
  const late = lateText(task);
  return (
    <tr
      className={`ts-row${task.status === 'done' ? ' ts-row--done' : ''}`}
      onClick={() => setParams((p) => ({ ...Object.fromEntries(p), task: task.id }))}
    >
      <td className="ts-row__tick">
        <Tick
          task={task}
          disabled={!task.can.edit || toggle.isPending}
          onToggle={() => toggle.mutate(task)}
        />
      </td>
      <th scope="row" className="ts-row__title">
        <button
          type="button"
          className="ts-linkbtn"
          onClick={(e) => {
            e.stopPropagation();
            setParams((p) => ({ ...Object.fromEntries(p), task: task.id }));
          }}
        >
          {task.title}
        </button>
        {task.assigneeDisabled ? <span className="ts-note"> · compte désactivé</span> : null}
      </th>
      {showSource ? (
        <td className="ts-c-source">
          <SourceCell task={task} />
        </td>
      ) : null}
      {showProject ? (
        <td className="ts-c-project">
          {task.projectName ? (
            <span className="ts-source">{task.projectName}</span>
          ) : (
            <span className="ts-note">Aucun projet</span>
          )}
        </td>
      ) : null}
      <td className={task.overdue ? 'ts-c-due ts-due ts-due--late' : 'ts-c-due ts-due'}>
        {dueText(task)}
        {late ? <small>{late}</small> : null}
      </td>
      <td className="ts-c-priority">
        <PriorityPill priority={task.priority} />
      </td>
      <td className="ts-c-status">
        <StatusPill task={task} />
      </td>
    </tr>
  );
}

const GROUPS: Array<{ key: 'overdue' | 'today' | 'upcoming' | 'noDate' | 'doneToday'; title: string }> = [
  { key: 'overdue', title: 'En retard' },
  { key: 'today', title: "Aujourd'hui" },
  { key: 'upcoming', title: 'À venir' },
  { key: 'noDate', title: 'Sans date' },
  { key: 'doneToday', title: "Terminées aujourd'hui" },
];

export function MyTasksPage() {
  const [source, setSource] = useState<string[]>([]);
  const [projectId, setProjectId] = useState('');
  const projects = useProjects().data?.items ?? [];
  const query = [...source.map((s) => `source=${s}`), ...(projectId ? [`projectId=${projectId}`] : [])].join(
    '&',
  );
  const mine = useGet<MyTasks>(`/api/my/tasks${query ? `?${query}` : ''}`);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ doneToday: true });
  const data = mine.data;
  const sources = Object.keys(data?.counts.bySource ?? {}).sort((a, b) =>
    a === 'manual' ? -1 : b === 'manual' ? 1 : a.localeCompare(b),
  );
  const toggleSource = (s: string) =>
    setSource((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  return (
    <>
      <PageHead
        title="Mes tâches"
        sub={`${fmtLong(today())} · ${data?.counts.open ?? 0} tâche${(data?.counts.open ?? 0) > 1 ? 's' : ''} ouverte${(data?.counts.open ?? 0) > 1 ? 's' : ''}, dont ${data?.counts.overdue ?? 0} en retard`}
      />
      <section className="ts-panel ts-panel--pad" aria-label="Ajouter une tâche">
        <h2 className="ts-h3">Ajouter une tâche</h2>
        <QuickAdd placeholder="Relancer Verdier pour la pose demain @Karim #Chantier Verdier 2027" />
      </section>
      <div className="ts-filters">
        <label className="ts-field">
          <span>Projet</span>
          <select className="ts-input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Tous les projets</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="ts-chips">
          <legend>Source</legend>
          <button
            type="button"
            className="ts-chip"
            aria-pressed={source.length === 0}
            onClick={() => setSource([])}
          >
            {source.length === 0 ? '✓ ' : ''}Toutes
          </button>
          {sources.map((s) => (
            <button
              key={s}
              type="button"
              className="ts-chip"
              aria-pressed={source.includes(s)}
              onClick={() => toggleSource(s)}
            >
              {source.includes(s) ? '✓ ' : ''}
              {SOURCE_LABEL[s] ?? s}
              <small> {data?.counts.bySource[s]}</small>
            </button>
          ))}
        </fieldset>
      </div>
      <ErrorLine error={mine.error} />
      {mine.isLoading ? <Loading /> : null}
      {data
        ? GROUPS.map((g) => {
            const items = data[g.key];
            if (g.key === 'doneToday' && items.length === 0) return null;
            if (items.length === 0 && g.key !== 'today') return null;
            const open = !collapsed[g.key];
            return (
              <section key={g.key} className="ts-group" aria-label={g.title}>
                <button
                  type="button"
                  className="ts-group__head"
                  aria-expanded={open}
                  onClick={() => setCollapsed((c) => ({ ...c, [g.key]: open }))}
                >
                  <span aria-hidden="true">{open ? '⌄' : '›'}</span>
                  <strong>{g.title}</strong> <span className="ts-note">{items.length}</span>
                </button>
                {open ? (
                  items.length === 0 ? (
                    <Empty>Rien pour aujourd'hui.</Empty>
                  ) : (
                    <TaskTable>
                      {items.map((t) => (
                        <TaskRow key={t.id} task={t} />
                      ))}
                    </TaskTable>
                  )
                ) : null}
              </section>
            );
          })
        : null}
    </>
  );
}

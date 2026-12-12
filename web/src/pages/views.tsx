import { useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  Avatar,
  addDays,
  fmtDay,
  fmtMonth,
  fmtShort,
  lateText,
  type Page,
  Pill,
  type Project,
  type Section,
  STATUSES,
  type Task,
  today,
  useAct,
  useGet,
  useNames,
} from '../lib';
import { QuickAdd } from '../quickadd';
import { TaskRow, TaskTable } from './my-tasks';

// ---- the list: tasks by section ----

export function ListView({ project, tasks }: { project: Project; tasks: Task[] }) {
  const sections = project.sections ?? [];
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const addSection = useAct<unknown, string>('POST', `/api/projects/${project.id}/sections`, (name) => ({
    name,
  }));
  const [name, setName] = useState('');
  const editor = project.role !== 'reader' && project.status !== 'archived';
  const groups: Array<{ id: string | null; name: string; tasks: Task[] }> = [
    ...sections.map((s) => ({
      id: s.id as string | null,
      name: s.name,
      tasks: tasks.filter((t) => t.sectionId === s.id),
    })),
  ];
  const loose = tasks.filter((t) => !t.sectionId || !sections.some((s) => s.id === t.sectionId));
  if (loose.length || sections.length === 0)
    groups.unshift({ id: null, name: sections.length ? 'Sans section' : 'Tâches', tasks: loose });
  return (
    <div>
      {groups.map((g) => {
        const open = !collapsed[g.id ?? 'none'];
        const done = g.tasks.filter((t) => t.status === 'done').length;
        return (
          <section key={g.id ?? 'none'} className="ts-group" aria-label={g.name}>
            <button
              type="button"
              className="ts-group__head"
              aria-expanded={open}
              onClick={() => setCollapsed({ ...collapsed, [g.id ?? 'none']: open })}
            >
              <span aria-hidden="true">{open ? '⌄' : '›'}</span> <strong>{g.name}</strong>{' '}
              <span className="ts-note">
                {g.tasks.length} tâche{g.tasks.length > 1 ? 's' : ''}
                {done ? `, ${done} terminée${done > 1 ? 's' : ''}` : ''}
              </span>
            </button>
            {open ? (
              <>
                {g.tasks.length ? (
                  <TaskTable showProject={false}>
                    {g.tasks.map((t) => (
                      <TaskRow key={t.id} task={t} showProject={false} />
                    ))}
                  </TaskTable>
                ) : null}
                {editor ? (
                  <QuickAdd
                    compact
                    projectId={project.id}
                    sectionId={g.id ?? undefined}
                    placeholder={`Ajouter une tâche à ${g.name}`}
                  />
                ) : null}
              </>
            ) : null}
          </section>
        );
      })}
      {editor ? (
        <form
          className="ts-inline"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) addSection.mutate(name.trim(), { onSuccess: () => setName('') });
          }}
        >
          <input
            className="ts-input"
            aria-label="Nom de la nouvelle section"
            placeholder="Nouvelle section"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="tk-btn">
            + Nouvelle section
          </button>
        </form>
      ) : null}
    </div>
  );
}

// ---- the board: columns by status or by section, drag and drop, and a menu for the keyboard ----

export function BoardView({
  project,
  tasks,
  by,
}: {
  project: Project;
  tasks: Task[];
  by: 'status' | 'section';
}) {
  const [, setParams] = useSearchParams();
  const move = useAct<unknown, { id: string; body: Record<string, unknown> }>(
    'PATCH',
    (v) => `/api/tasks/${v.id}`,
    (v) => v.body,
  );
  const { nameOf } = useNames();
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const sections = project.sections ?? [];
  const editor = project.role !== 'reader' && project.status !== 'archived';
  const columns: Array<{
    key: string;
    title: string;
    limit?: number;
    tasks: Task[];
    patch: Record<string, unknown>;
  }> =
    by === 'status'
      ? STATUSES.map((s) => ({
          key: s,
          title: project.statusNames[s],
          limit: project.wipLimits[s],
          tasks: tasks.filter((t) => t.status === s),
          patch: { status: s },
        }))
      : [
          {
            key: 'none',
            title: 'Sans section',
            tasks: tasks.filter((t) => !t.sectionId),
            patch: { sectionId: null },
          },
          ...sections.map((s: Section) => ({
            key: s.id,
            title: s.name,
            limit: project.wipLimits[s.id],
            tasks: tasks.filter((t) => t.sectionId === s.id),
            patch: { sectionId: s.id },
          })),
        ];
  const open = (c: { tasks: Task[] }) => c.tasks.filter((t) => t.status !== 'done').length;
  const drop = (key: string) => {
    const col = columns.find((c) => c.key === key);
    const id = dragging;
    setDragging(null);
    setOver(null);
    if (!col || !id || (col.limit && open(col) >= col.limit)) return;
    move.mutate({ id, body: col.patch });
  };
  return (
    <div>
      <div className="ts-board">
        {columns.map((c) => {
          const full = !!c.limit && open(c) >= c.limit;
          return (
            <section
              key={c.key}
              className={`ts-col${over === c.key ? ' ts-col--over' : ''}`}
              aria-label={c.title}
              onDragOver={(e) => {
                if (editor) {
                  e.preventDefault();
                  setOver(c.key);
                }
              }}
              onDragLeave={() => setOver(null)}
              onDrop={() => drop(c.key)}
            >
              <header>
                <strong>{c.title}</strong>{' '}
                <span className="ts-note">{c.limit ? `${open(c)} sur ${c.limit}` : c.tasks.length}</span>
                {full ? <Pill tone="warning">⚠ Limite : {c.limit} au plus, atteinte</Pill> : null}
              </header>
              {c.tasks.map((t) => (
                <article
                  key={t.id}
                  className={`ts-cardtask${dragging === t.id ? ' ts-cardtask--drag' : ''}`}
                  draggable={editor && t.can.edit}
                  onDragStart={() => setDragging(t.id)}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                >
                  {t.source ? <small className="ts-source">{t.source.label ?? t.source.app}</small> : null}
                  <button
                    type="button"
                    className="ts-linkbtn ts-cardtask__title"
                    onClick={() => setParams({ task: t.id })}
                  >
                    {t.title}
                  </button>
                  {t.labels.length ? (
                    <div className="ts-tags">
                      {t.labels.map((l) => (
                        <span key={l.id} className="ts-tag">
                          <span className="ts-dot" style={{ background: l.color }} aria-hidden="true" />{' '}
                          {l.name}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {t.dueOn ? (
                    <small className={t.overdue ? 'ts-due ts-due--late' : 'ts-due'}>
                      {t.status === 'done' && t.completedAt
                        ? `✓ Terminée le ${fmtShort(t.completedAt)}`
                        : `Éch. ${fmtShort(t.dueOn)}`}
                      {lateText(t) ? ` · ${lateText(t)}` : ''}
                    </small>
                  ) : null}
                  {t.subtasks.total ? (
                    <small className="ts-note">
                      {t.subtasks.done} sur {t.subtasks.total} sous-tâches
                    </small>
                  ) : null}
                  <footer>
                    {t.assigneeId ? (
                      <span className="ts-source">
                        <Avatar userId={t.assigneeId} size={22} /> {nameOf(t.assigneeId).split(' ')[0]}
                      </span>
                    ) : (
                      <span />
                    )}
                    {editor && t.can.edit ? (
                      <select
                        className="ts-input ts-input--small ts-moveto"
                        aria-label={`Actions de la tâche ${t.title} : déplacer vers`}
                        value=""
                        onChange={(e) => {
                          const col = columns.find((x) => x.key === e.target.value);
                          if (col) move.mutate({ id: t.id, body: col.patch });
                        }}
                      >
                        <option value="">⋯</option>
                        {columns
                          .filter((x) => x.key !== c.key)
                          .map((x) => (
                            <option key={x.key} value={x.key}>
                              {x.title}
                            </option>
                          ))}
                      </select>
                    ) : null}
                  </footer>
                </article>
              ))}
              {editor ? (
                <QuickAdd
                  compact
                  projectId={project.id}
                  sectionId={by === 'section' && c.key !== 'none' ? c.key : undefined}
                  placeholder="Ajouter une tâche"
                />
              ) : null}
            </section>
          );
        })}
      </div>
      <p className="ts-note">
        Glissez une carte vers une autre colonne pour changer son {by === 'status' ? 'statut' : 'section'}. Au
        clavier : menu « Déplacer vers… » de la carte.
      </p>
    </div>
  );
}

// ---- the calendar: month or week, tasks dragged to another day ----

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
const mondayOf = (day: string) => {
  const dow = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(day, -dow);
};
const addMonths = (day: string, n: number) => {
  const d = new Date(`${monthStart(day)}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};

export function CalendarView({
  projectId,
  mine,
  editable = true,
}: {
  projectId?: string;
  mine?: boolean;
  editable?: boolean;
}) {
  const [, setParams] = useSearchParams();
  const [anchor, setAnchor] = useState(today());
  const [mode, setMode] = useState<'month' | 'week'>('month');
  const [team, setTeam] = useState(true);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const { me } = useNames();
  const move = useAct<unknown, { id: string; dueOn: string }>(
    'PATCH',
    (v) => `/api/tasks/${v.id}`,
    (v) => ({ dueOn: v.dueOn }),
  );
  const first = mode === 'month' ? mondayOf(monthStart(anchor)) : mondayOf(anchor);
  const days = Array.from({ length: mode === 'month' ? 42 : 7 }, (_, i) => addDays(first, i));
  const last = days[days.length - 1];
  const query = `dueFrom=${first}&dueTo=${last}&topLevel=true&limit=200`;
  const own = useGet<Page<Task>>(
    `/api/tasks?${query}${projectId ? `&projectId=${projectId}` : ''}${mine ? `&assigneeId=${me}` : ''}`,
  );
  const others = useGet<Page<Task>>(`/api/tasks?${query}&assigneeId=${me}`, { enabled: !!projectId && team });
  const ownTasks = own.data?.items ?? [];
  const ownIds = new Set(ownTasks.map((t) => t.id));
  const teamTasks = (others.data?.items ?? []).filter((t) => !ownIds.has(t.id) && t.projectId !== projectId);
  const step = mode === 'month' ? () => setAnchor(addMonths(anchor, 1)) : () => setAnchor(addDays(anchor, 7));
  const back =
    mode === 'month' ? () => setAnchor(addMonths(anchor, -1)) : () => setAnchor(addDays(anchor, -7));
  const title = mode === 'month' ? fmtMonth(anchor) : `Semaine du ${fmtShort(first)}`;
  const month = anchor.slice(0, 7);
  return (
    <div>
      <div className="ts-cal__bar">
        <div className="ts-actions">
          <button type="button" className="tk-btn" aria-label="Période précédente" onClick={back}>
            ‹
          </button>
          <h2 className="ts-cal__title">{title}</h2>
          <button type="button" className="tk-btn" aria-label="Période suivante" onClick={step}>
            ›
          </button>
          <button type="button" className="tk-btn" onClick={() => setAnchor(today())}>
            Aujourd’hui
          </button>
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: two toggle buttons, a fieldset would add a frame */}
        <div className="ts-seg" role="group" aria-label="Affichage">
          <button type="button" aria-pressed={mode === 'month'} onClick={() => setMode('month')}>
            Mois
          </button>
          <button type="button" aria-pressed={mode === 'week'} onClick={() => setMode('week')}>
            Semaine
          </button>
        </div>
      </div>
      {projectId ? (
        <label className="ts-switch">
          <input type="checkbox" checked={team} onChange={(e) => setTeam(e.target.checked)} />{' '}
          <strong>Échéances de l’équipe</strong>
          <span className="ts-note">
            {' '}
            Affiche en pointillés vos échéances des autres projets, sans les modifier.
          </span>
        </label>
      ) : null}
      <div className={`ts-cal ts-cal--${mode}`}>
        {['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Sam.', 'Dim.'].map((d) => (
          <div key={d} className="ts-cal__dow">
            {d}
          </div>
        ))}
        {days.map((d) => {
          const dayTasks = ownTasks.filter((t) => t.dueOn === d);
          const dayTeam = teamTasks.filter((t) => t.dueOn === d);
          const weekend = [5, 6].includes((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7);
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: a drop target for dragged tasks; the keyboard way is the task panel's date field
            <div
              key={d}
              className={`ts-cal__day${weekend ? ' ts-cal__day--we' : ''}${d.slice(0, 7) !== month && mode === 'month' ? ' ts-cal__day--out' : ''}${over === d ? ' ts-cal__day--over' : ''}`}
              onDragOver={(e) => {
                if (editable && dragging) {
                  e.preventDefault();
                  setOver(d);
                }
              }}
              onDragLeave={() => setOver(null)}
              onDrop={() => {
                if (dragging) move.mutate({ id: dragging, dueOn: d });
                setDragging(null);
                setOver(null);
              }}
            >
              <span className={`ts-cal__num${d === today() ? ' ts-cal__num--today' : ''}`}>
                <span className="ts-sr">{fmtDay(d)}</span>
                <span aria-hidden="true">{Number(d.slice(8))}</span>
              </span>
              {dayTasks.map((t) => (
                <button
                  type="button"
                  key={t.id}
                  className={`ts-calt${t.overdue ? ' ts-calt--late' : ''}${t.status === 'done' ? ' ts-calt--done' : ''}`}
                  draggable={editable && t.can.edit}
                  onDragStart={() => setDragging(t.id)}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                  onClick={() => setParams({ task: t.id })}
                >
                  <strong>{t.title}</strong>
                  <small>{t.overdue ? `⚠ En retard, ${t.statusLabel}` : t.statusLabel}</small>
                </button>
              ))}
              {dayTeam.map((t) => (
                <button
                  type="button"
                  key={t.id}
                  className="ts-calt ts-calt--team"
                  onClick={() => setParams({ task: t.id })}
                >
                  <strong>{t.title}</strong>
                  <small>{t.projectName}</small>
                </button>
              ))}
            </div>
          );
        })}
      </div>
      <p className="ts-note">
        Glissez une tâche vers un autre jour pour changer son échéance. L’échéance mise à jour apparaît aussi
        dans votre calendrier Mail.
      </p>
    </div>
  );
}

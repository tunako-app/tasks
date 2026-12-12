import { useConfig } from '@tunako/react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import {
  Avatar,
  Dot,
  Empty,
  ErrorLine,
  fmtFull,
  Loading,
  Notice,
  type Page,
  Pill,
  type Project,
  STATUSES,
  type Task,
  useAct,
  useGet,
  useNames,
} from '../lib';
import { QuickAdd } from '../quickadd';
import { BoardView, CalendarView, ListView } from './views';

type ViewId = 'liste' | 'tableau' | 'calendrier';
const VIEWS: Array<{ id: ViewId; label: string }> = [
  { id: 'liste', label: 'Liste' },
  { id: 'tableau', label: 'Tableau' },
  { id: 'calendrier', label: 'Calendrier' },
];

interface SavedView {
  id: string;
  name: string;
  scope: 'personal' | 'project';
  layout?: ViewId extends never ? never : string;
  filter: { assigneeId?: string; status?: string[]; labelId?: string; overdue?: boolean };
  groupBy?: string;
}

const STATUS_PILL = { active: 'Actif', paused: 'En pause', done: 'Terminé', archived: 'Archivé' } as const;

/** The link to a Chat channel or a Drive folder: a neutral link when the app is off. */
function Linked({ urn, label, app }: { urn: string | null; label: string; app: 'chat' | 'drive' }) {
  const config = useConfig();
  if (!urn) return null;
  const enabled = config.enabled.includes(app);
  const text = `${label}`;
  return enabled ? (
    <a className="tk-btn" href={`${config.apps[app]}/r/${urn}`}>
      {text}
    </a>
  ) : (
    <span className="tk-btn" aria-disabled="true">
      {text}
    </span>
  );
}

export function ProjectPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const view = (params.get('view') as ViewId) || 'liste';
  const project = useGet<Project>(`/api/projects/${id}`);
  const p = project.data;
  const { nameOf, me } = useNames();
  const [assigneeId, setAssigneeId] = useState('');
  const [labelId, setLabelId] = useState('');
  const [status, setStatus] = useState('');
  const [groupBy, setGroupBy] = useState<'status' | 'section'>('status');
  const [overdue, setOverdue] = useState(false);
  const query = [
    `projectId=${id}`,
    'topLevel=true',
    'limit=200',
    ...(assigneeId ? [`assigneeId=${assigneeId}`] : []),
    ...(labelId ? [`labelId=${labelId}`] : []),
    ...(status ? [`status=${status}`] : []),
    ...(overdue ? ['overdue=true'] : []),
  ].join('&');
  const tasks = useGet<Page<Task>>(`/api/tasks?${query}`);
  const views = useGet<SavedView[]>(`/api/views?projectId=${id}`);
  const saveView = useAct<unknown, { name: string; scope: 'personal' | 'project' }>(
    'POST',
    '/api/views',
    (v) => ({
      ...v,
      projectId: id,
      layout: view === 'tableau' ? 'board' : view === 'calendrier' ? 'calendar' : 'list',
      groupBy: view === 'tableau' ? groupBy : undefined,
      filter: {
        ...(assigneeId ? { assigneeId } : {}),
        ...(labelId ? { labelId } : {}),
        ...(status ? { status: [status] } : {}),
        ...(overdue ? { overdue: true } : {}),
      },
    }),
  );
  const [savedMenu, setSavedMenu] = useState(false);
  const apply = (v: SavedView | null) => {
    setAssigneeId(v?.filter.assigneeId ?? '');
    setLabelId(v?.filter.labelId ?? '');
    setStatus(v?.filter.status?.[0] ?? '');
    setOverdue(!!v?.filter.overdue);
    if (v?.layout)
      setParams({
        view: v.layout === 'board' ? 'tableau' : v.layout === 'calendar' ? 'calendrier' : 'liste',
      });
    setSavedMenu(false);
  };

  if (project.isLoading) return <Loading />;
  if (!p) return <ErrorLine error={project.error} />;
  const items = tasks.data?.items ?? [];
  const peopleInProject = [...new Set([...items.map((t) => t.assigneeId).filter(Boolean)])] as string[];
  const owner = p.ownerId;
  return (
    <>
      <nav className="ts-crumbs" aria-label="Fil d’Ariane">
        <Link to="/projects">Projets</Link> › <strong>{p.name}</strong>
      </nav>
      <header className="ts-phead">
        <div>
          <h1 className="ts-title">
            <Dot color={p.color} /> {p.name}{' '}
            <Pill tone={p.status === 'active' ? 'success' : 'neutral'}>{STATUS_PILL[p.status]}</Pill>
          </h1>
          {p.description ? <p className="ts-sub">{p.description}</p> : null}
          <dl className="ts-facts">
            <div>
              <dt>Responsable</dt>
              <dd>
                {owner ? <Avatar userId={owner} size={22} /> : null} {owner ? nameOf(owner) : '—'}
              </dd>
            </div>
            {p.startDate || p.endDate ? (
              <div>
                <dt>Dates</dt>
                <dd>
                  {p.startDate ? fmtFull(p.startDate) : '…'} → {p.endDate ? fmtFull(p.endDate) : '…'}
                </dd>
              </div>
            ) : null}
            <div>
              <dt>Avancement</dt>
              <dd>
                {p.progress.done} tâches sur {p.progress.total} terminées
              </dd>
            </div>
            <div>
              <dt>Membres</dt>
              <dd className="ts-avatars">
                {p.memberPreview.map((u) => (
                  <Avatar key={u} userId={u} size={24} />
                ))}
                {p.memberCount ? <span className="ts-note"> {p.memberCount} accès</span> : null}
              </dd>
            </div>
          </dl>
          <div className="ts-actions">
            <Linked
              urn={p.chatChannelUrn}
              label={p.chatChannelArchived ? 'Canal Chat (archivé)' : 'Canal Chat'}
              app="chat"
            />
            <Linked urn={p.driveFolderUrn} label="Dossier Drive" app="drive" />
            {p.role === 'owner' ? (
              <Link className="tk-btn" to={`/projects/${p.id}/settings`}>
                Réglages du projet
              </Link>
            ) : null}
          </div>
        </div>
      </header>
      {p.status === 'archived' ? (
        <Notice tone="warning">
          Ce projet est archivé : il est en lecture seule
          {p.purgeAt ? ` jusqu’à sa purge, le ${fmtFull(p.purgeAt)}` : ''}.
        </Notice>
      ) : null}
      {p.warnings?.map((w) => (
        <Notice key={w} tone="warning">
          {w}
        </Notice>
      ))}

      <div className="ts-tabs" role="tablist" aria-label="Affichage du projet">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={view === v.id}
            onClick={() => setParams({ view: v.id })}
          >
            {v.label}
          </button>
        ))}
        <button type="button" role="tab" aria-selected={false} disabled>
          Chronologie <Pill>V2</Pill>
        </button>
      </div>

      {view !== 'calendrier' ? (
        <div className="ts-toolbar">
          <label className="ts-field">
            <span>Responsable</span>
            <select className="ts-input" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
              <option value="">Tous les responsables</option>
              <option value={me}>Moi</option>
              {peopleInProject
                .filter((u) => u !== me)
                .map((u) => (
                  <option key={u} value={u}>
                    {nameOf(u)}
                  </option>
                ))}
            </select>
          </label>
          <label className="ts-field">
            <span>Étiquette</span>
            <select className="ts-input" value={labelId} onChange={(e) => setLabelId(e.target.value)}>
              <option value="">Toutes les étiquettes</option>
              {(p.labels ?? []).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          {view === 'liste' ? (
            <label className="ts-field">
              <span>Statut</span>
              <select className="ts-input" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">Tous les statuts</option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {p.statusNames[s]}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="ts-field">
              <span>Regrouper par</span>
              <select
                className="ts-input"
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value as 'status' | 'section')}
              >
                <option value="status">Statut</option>
                <option value="section">Section</option>
              </select>
            </label>
          )}
          <label className="ts-check ts-toolbar__check">
            <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} /> En
            retard seulement
          </label>
          <div className="ts-saved">
            <button
              type="button"
              className="tk-btn"
              aria-expanded={savedMenu}
              onClick={() => setSavedMenu(!savedMenu)}
            >
              ☆ Vue : {views.data?.length ? 'enregistrées' : 'Toute l’équipe'} ⌄
            </button>
            {savedMenu ? (
              <div className="ts-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => apply(null)}>
                  Toute l’équipe <small>Partagée · aucun filtre</small>
                </button>
                {(views.data ?? []).map((v) => (
                  <button key={v.id} type="button" role="menuitem" onClick={() => apply(v)}>
                    {v.name} <small>{v.scope === 'project' ? 'Partagée' : 'Personnelle'}</small>
                  </button>
                ))}
                <hr />
                <SaveView
                  onSave={(name, scope) =>
                    saveView.mutate({ name, scope }, { onSuccess: () => setSavedMenu(false) })
                  }
                  canShare={p.role !== 'reader'}
                />
                <ErrorLine error={saveView.error} />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <ErrorLine error={tasks.error} />
      {view === 'liste' ? <ListView project={p} tasks={items} /> : null}
      {view === 'tableau' ? <BoardView project={p} tasks={items} by={groupBy} /> : null}
      {view === 'calendrier' ? (
        <CalendarView projectId={p.id} editable={p.role !== 'reader' && p.status !== 'archived'} />
      ) : null}
      {items.length === 0 && view === 'liste' && !tasks.isLoading && (p.sections ?? []).length === 0 ? (
        <>
          <Empty>Aucune tâche dans ce projet.</Empty>
          <QuickAdd projectId={p.id} />
        </>
      ) : null}
    </>
  );
}

function SaveView({
  onSave,
  canShare,
}: {
  onSave: (name: string, scope: 'personal' | 'project') => void;
  canShare: boolean;
}) {
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  return (
    <form
      className="ts-saveview"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSave(name.trim(), shared && canShare ? 'project' : 'personal');
      }}
    >
      <input
        className="ts-input"
        aria-label="Nom de la vue"
        placeholder="Enregistrer la vue actuelle"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {canShare ? (
        <label className="ts-check">
          <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Partager
          avec l’équipe
        </label>
      ) : null}
      <button type="submit" className="tk-btn tk-btn--primary tk-btn--small">
        Enregistrer
      </button>
    </form>
  );
}

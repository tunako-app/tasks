import { AppMark, type CreateAction, TunakoBar, useIsAdmin } from '@tunako/react';
import { useState } from 'react';
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import {
  Dot,
  Modal,
  type MyTasks,
  type Page,
  type Project,
  useAct,
  useGet,
  useNames,
  useTasksConfig,
} from './lib';
import { AdminPage } from './pages/admin';
import { MyTasksPage } from './pages/my-tasks';
import { ProjectPage } from './pages/project';
import { NewProject, ProjectsPage } from './pages/projects';
import { ProjectSettings } from './pages/settings';
import { TaskPanel } from './pages/task-panel';
import { TemplatesPage } from './pages/templates';
import { CalendarView } from './pages/views';
import { QuickAdd } from './quickadd';

const TABS = [
  { to: '/', label: 'Mes tâches', match: (p: string) => p === '/' },
  { to: '/projects', label: 'Projets', match: (p: string) => p.startsWith('/projects') },
  { to: '/calendar', label: 'Calendrier', match: (p: string) => p.startsWith('/calendar') },
  { to: '/templates', label: 'Modèles', match: (p: string) => p.startsWith('/templates') },
  { to: '/admin', label: 'Administration', match: (p: string) => p.startsWith('/admin'), admin: true },
];

function Header({ onNew }: { onNew: () => void }) {
  const { pathname } = useLocation();
  const admin = useIsAdmin();
  return (
    <div className="ts-appbar">
      <Link to="/" className="ts-appbar__name">
        <AppMark app="tasks" size={28} />
        Tasks
      </Link>
      <nav aria-label="Tasks">
        {TABS.filter((t) => !t.admin || admin).map((t) => (
          <Link key={t.to} to={t.to} aria-current={t.match(pathname) ? 'page' : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
      <button type="button" className="tk-btn tk-btn--primary ts-appbar__new" onClick={onNew}>
        + Nouvelle tâche
      </button>
    </div>
  );
}

/** Lists on the left: "Mes tâches", the personal list, the team lists, then the projects. */
function Sidebar() {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const projects = useGet<Page<Project>>('/api/projects?status=active&limit=100').data?.items ?? [];
  const mine = useGet<MyTasks>('/api/my/tasks').data;
  const personal = projects.find((p) => p.kind === 'personal');
  const createPersonal = useAct<Project, void>('POST', '/api/projects', () => ({
    name: 'Liste personnelle',
    kind: 'personal',
  }));
  const [query, setQuery] = useState('');
  const teams = projects.filter((p) => p.kind === 'team');
  const boards = projects.filter((p) => p.kind === 'project');
  return (
    <nav className="ts-side" aria-label="Listes">
      {/* biome-ignore lint/a11y/useSemanticElements: a form with the search role is the pattern the other apps use */}
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) nav(`/search?q=${encodeURIComponent(query.trim())}`);
        }}
      >
        <input
          className="ts-input"
          type="search"
          aria-label="Rechercher une tâche"
          placeholder="Rechercher une tâche"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </form>
      <p className="ts-side__title">Mes listes</p>
      <Link to="/" className={pathname === '/' ? 'active' : ''}>
        ☑ Mes tâches {mine?.counts.open ? <span className="ts-badge">{mine.counts.open}</span> : null}
      </Link>
      {personal ? (
        <Link
          to={`/projects/${personal.id}`}
          className={pathname === `/projects/${personal.id}` ? 'active' : ''}
        >
          🔒 Liste personnelle <small>Privée</small>
        </Link>
      ) : (
        <button type="button" className="ts-linkbtn" onClick={() => createPersonal.mutate()}>
          + Créer ma liste personnelle
        </button>
      )}
      {teams.map((p) => (
        <Link
          key={p.id}
          to={`/projects/${p.id}`}
          className={pathname === `/projects/${p.id}` ? 'active' : ''}
        >
          {p.name} <small>Liste d’équipe</small>
        </Link>
      ))}
      <p className="ts-side__title">Projets</p>
      {boards.map((p) => (
        <Link
          key={p.id}
          to={`/projects/${p.id}`}
          className={pathname.startsWith(`/projects/${p.id}`) ? 'active' : ''}
        >
          <Dot color={p.color} /> {p.name}
        </Link>
      ))}
    </nav>
  );
}

/** `/r/<urn>` is where the cards of this app point: forward to the page of the object. */
function Reference() {
  const { '*': rest } = useParams();
  const urn = rest ?? '';
  const id = urn.split(':').pop() ?? '';
  const type = urn.split(':')[4];
  if (type === 'task') return <Navigate to={`/?task=${id}`} replace />;
  if (type === 'project') return <Navigate to={`/projects/${id}`} replace />;
  return <Navigate to="/" replace />;
}

function SearchPage() {
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  const hits = useGet<
    Array<{
      urn: string;
      type: 'task' | 'project';
      title: string;
      excerpt?: string;
      projectName?: string | null;
    }>
  >(q ? `/api/search?q=${encodeURIComponent(q)}` : null);
  const [, setParams] = useSearchParams();
  return (
    <>
      <h1 className="ts-title">Recherche : {q}</h1>
      <ul className="ts-results">
        {(hits.data ?? []).map((h) => (
          <li key={h.urn}>
            {h.type === 'project' ? (
              <Link to={`/projects/${h.urn.split(':').pop()}`}>{h.title}</Link>
            ) : (
              <button
                type="button"
                className="ts-linkbtn"
                onClick={() => setParams({ q, task: h.urn.split(':').pop() as string })}
              >
                {h.title}
              </button>
            )}{' '}
            <small className="ts-note">
              {h.type === 'project' ? 'Projet' : (h.projectName ?? 'Sans projet')}
            </small>
            {h.excerpt ? <p className="ts-note">{h.excerpt}</p> : null}
          </li>
        ))}
      </ul>
      {hits.data?.length === 0 ? <p className="ts-empty">Aucun résultat.</p> : null}
    </>
  );
}

function Shell() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const config = useTasksConfig().data;
  const { isAdmin } = useNames();
  const [adding, setAdding] = useState(false);
  const [creating, setCreating] = useState(false);
  const task = params.get('task');
  const create: CreateAction[] = [
    { app: 'tasks', label: 'Tâche', onSelect: () => setAdding(true) },
    ...(config?.canCreateProject || isAdmin
      ? [{ app: 'tasks', label: 'Projet', onSelect: () => setCreating(true) } as CreateAction]
      : []),
  ];
  return (
    <div className="tk-page ts-shell">
      <TunakoBar create={create} paths={{ profile: '/account/profile' }} />
      <Header onNew={() => setAdding(true)} />
      <div className="ts-layout">
        <Sidebar />
        <main className="ts-main" id="main">
          <Routes>
            <Route path="/" element={<MyTasksPage />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/projects/:id" element={<ProjectPage />} />
            <Route path="/projects/:id/settings" element={<ProjectSettings />} />
            <Route path="/calendar" element={<CalendarPage />} />
            <Route path="/templates" element={<TemplatesPage />} />
            <Route path="/admin" element={<AdminPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/r/*" element={<Reference />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
        {task ? <TaskPanel id={task} key={task} /> : null}
      </div>
      {adding ? (
        <Modal title="Nouvelle tâche" onClose={() => setAdding(false)}>
          <QuickAdd
            onCreated={() => {
              setAdding(false);
              nav('.', { replace: true });
            }}
            placeholder="Relancer Verdier demain @Karim #Projet"
          />
        </Modal>
      ) : null}
      {creating ? <NewProject onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function CalendarPage() {
  return (
    <>
      <h1 className="ts-title">Calendrier</h1>
      <p className="ts-sub">
        Vos tâches à leur échéance. Glissez une tâche vers un autre jour pour la déplacer.
      </p>
      <CalendarView mine />
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  );
}

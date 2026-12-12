import { useQuery } from '@tanstack/react-query';
import { useApi, useConfig } from '@tunako/react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  Avatar,
  COLORS,
  Dot,
  ErrorLine,
  fmtFull,
  Loading,
  type Member,
  Notice,
  PageHead,
  Panel,
  Pill,
  type Project,
  STATUSES,
  type Status,
  useAct,
  useGet,
  useNames,
  useTasksApi,
  useTasksConfig,
} from '../lib';

const ROLE_LABEL = { owner: 'Propriétaire', editor: 'Éditeur', reader: 'Lecteur' } as const;
const DEFAULT: Record<Status, string> = {
  todo: 'À faire',
  in_progress: 'En cours',
  blocked: 'Bloquée',
  done: 'Terminée',
};
const STATE_PILL: Record<Status, 'neutral' | 'info' | 'warning' | 'success'> = {
  todo: 'neutral',
  in_progress: 'info',
  blocked: 'warning',
  done: 'success',
};

function Members({ project }: { project: Project }) {
  const members = useGet<Member[]>(`/api/projects/${project.id}/members`);
  const save = useAct<unknown, Member[]>('PUT', `/api/projects/${project.id}/members`, (m) => m);
  const { nameOf, people } = useNames();
  const idApi = useApi('id');
  const teams =
    useQuery({
      queryKey: ['id-teams'],
      queryFn: () => idApi.get<Array<{ id: string; name: string }>>('/api/teams'),
      staleTime: 300_000,
    }).data ?? [];
  const list = members.data ?? [];
  const label = (m: Member) =>
    m.subjectType === 'team'
      ? `Groupe ID : ${m.name ?? teams.find((t) => t.id === m.subjectId)?.name ?? m.subjectId}`
      : (m.name ?? nameOf(m.subjectId));
  const change = (m: Member, role: Member['role'] | null) =>
    save.mutate(role ? list.map((x) => (x === m ? { ...x, role } : x)) : list.filter((x) => x !== m));
  const add = (v: string) => {
    if (!v) return;
    const [subjectType, subjectId] = v.split(':') as ['user' | 'team', string];
    if (!list.some((m) => m.subjectType === subjectType && m.subjectId === subjectId))
      save.mutate([...list, { subjectType, subjectId, role: 'editor' }]);
  };
  return (
    <Panel
      title="Membres et rôles"
      note="Un groupe d’ID donne l’accès au tableau à toutes ses personnes. Un nouveau membre du groupe le reçoit sans autre geste."
    >
      <ul className="ts-members">
        {list.map((m) => (
          <li key={`${m.subjectType}:${m.subjectId}`}>
            {m.subjectType === 'user' ? (
              <Avatar userId={m.subjectId} size={32} />
            ) : (
              <span className="ts-avatar ts-avatar--team" aria-hidden="true">
                G
              </span>
            )}
            <span>
              <strong>{label(m)}</strong>
              <br />
              <small className="ts-note">
                {m.subjectType === 'team'
                  ? 'Groupe ID'
                  : m.role === 'owner'
                    ? 'Responsable du projet'
                    : 'Ajouté directement'}
              </small>
            </span>
            <select
              className="ts-input"
              aria-label={`Rôle de ${label(m)}`}
              value={m.role}
              onChange={(e) => change(m, e.target.value as Member['role'])}
            >
              {(['owner', 'editor', 'reader'] as const).map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="tk-btn tk-btn--ghost"
              aria-label={`Retirer ${label(m)}`}
              onClick={() => change(m, null)}
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
      <select
        className="ts-input ts-input--small"
        aria-label="Ajouter un groupe ou une personne"
        value=""
        onChange={(e) => add(e.target.value)}
      >
        <option value="">+ Ajouter un groupe ou une personne</option>
        <optgroup label="Groupes ID">
          {teams.map((t) => (
            <option key={t.id} value={`team:${t.id}`}>
              {t.name}
            </option>
          ))}
        </optgroup>
        <optgroup label="Personnes">
          {people.map((p) => (
            <option key={p.id} value={`user:${p.id}`}>
              {p.name}
            </option>
          ))}
        </optgroup>
      </select>
      <p className="ts-note">
        Propriétaire : réglages et archivage. Éditeur : crée et modifie les tâches. Lecteur : consulte et
        commente.
      </p>
      <ErrorLine error={save.error ?? members.error} />
    </Panel>
  );
}

function Statuses({ project }: { project: Project }) {
  const config = useTasksConfig().data;
  const [names, setNames] = useState<Record<Status, string>>(project.statusNames);
  useEffect(() => setNames(project.statusNames), [project.statusNames]);
  const save = useAct<unknown, Record<string, string>>(
    'PATCH',
    `/api/projects/${project.id}`,
    (statusNames) => ({ statusNames }),
  );
  const limit = useAct<unknown, Record<string, number | null>>(
    'PATCH',
    `/api/projects/${project.id}`,
    (wipLimits) => ({ wipLimits }),
  );
  if (!config?.customStatuses)
    return (
      <Panel title="Statuts">
        <Notice>
          Les statuts personnalisés sont désactivés par l’administration : tous les projets gardent les noms
          par défaut.
        </Notice>
      </Panel>
    );
  return (
    <Panel title="Statuts" note="Les noms propres à ce projet, et l’état logique auquel chacun correspond.">
      {STATUSES.map((s) => (
        <div key={s} className="ts-statusrow">
          <Pill tone={STATE_PILL[s]}>{DEFAULT[s]}</Pill>
          <span aria-hidden="true">›</span>
          <label>
            <span className="ts-note">s’appelle ici</span>
            <input
              className="ts-input"
              value={names[s]}
              onChange={(e) => setNames({ ...names, [s]: e.target.value })}
              onBlur={() =>
                names[s].trim() &&
                names[s] !== project.statusNames[s] &&
                save.mutate({ [s]: names[s].trim() })
              }
            />
          </label>
        </div>
      ))}
      <div className="ts-field">
        <span>Limite de tâches ouvertes par colonne du tableau (optionnelle)</span>
        <div className="ts-limits">
          {STATUSES.map((s) => (
            <label key={s} className="ts-limit">
              <span className="ts-note">{names[s]}</span>
              <input
                className="ts-input"
                type="number"
                min={1}
                aria-label={`Limite de la colonne ${names[s]}`}
                defaultValue={project.wipLimits[s] ?? ''}
                onBlur={(e) => limit.mutate({ [s]: e.target.value === '' ? null : Number(e.target.value) })}
              />
            </label>
          ))}
        </div>
      </div>
      <Notice>
        Le projet renomme les statuts mais garde ses quatre états logiques. Les filtres, « Mes tâches » et les
        rappels de retard continuent de s’appuyer sur l’état logique, même si une autre équipe utilise
        d’autres noms.
      </Notice>
      <ErrorLine error={save.error ?? limit.error} />
    </Panel>
  );
}

function Labels({ project }: { project: Project }) {
  const labels = project.labels ?? [];
  const create = useAct<unknown, { name: string; color: string }>(
    'POST',
    `/api/projects/${project.id}/labels`,
    (v) => v,
  );
  const update = useAct<unknown, { id: string; name: string; color: string }>(
    'PATCH',
    (v) => `/api/labels/${v.id}`,
    (v) => ({ name: v.name, color: v.color }),
  );
  const remove = useAct<unknown, string>('DELETE', (id) => `/api/labels/${id}`);
  const [name, setName] = useState('');
  return (
    <Panel
      title="Étiquettes"
      note="Propres à ce projet, filtrables dans toutes les vues. Chaque étiquette garde son nom en plus de sa couleur."
    >
      {labels.map((l) => (
        <div key={l.id} className="ts-labelrow">
          <input
            type="color"
            aria-label={`Couleur de ${l.name}`}
            value={l.color}
            onChange={(e) => update.mutate({ id: l.id, name: l.name, color: e.target.value })}
          />
          <input
            className="ts-input"
            aria-label="Nom de l’étiquette"
            defaultValue={l.name}
            onBlur={(e) =>
              e.target.value.trim() &&
              e.target.value !== l.name &&
              update.mutate({ id: l.id, name: e.target.value.trim(), color: l.color })
            }
          />
          <button
            type="button"
            className="tk-btn tk-btn--ghost"
            aria-label={`Supprimer ${l.name}`}
            onClick={() => remove.mutate(l.id)}
          >
            ✕
          </button>
        </div>
      ))}
      <form
        className="ts-inline"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim())
            create.mutate(
              { name: name.trim(), color: COLORS[labels.length % COLORS.length].hex },
              { onSuccess: () => setName('') },
            );
        }}
      >
        <input
          className="ts-input"
          aria-label="Nouvelle étiquette"
          placeholder="+ Nouvelle étiquette"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </form>
      <ErrorLine error={create.error ?? update.error ?? remove.error} />
    </Panel>
  );
}

export function ProjectSettings() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const api = useTasksApi();
  const config = useConfig();
  const project = useGet<Project>(`/api/projects/${id}`);
  const p = project.data;
  const retention = useTasksConfig().data?.archiveRetentionMonths;
  const update = useAct<unknown, Record<string, unknown>>('PATCH', `/api/projects/${id}`);
  const archive = useAct('POST', `/api/projects/${id}/archive`);
  const [includeDone, setIncludeDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!p) return project.isLoading ? <Loading /> : <ErrorLine error={project.error} />;
  if (p.role !== 'owner')
    return <Notice tone="warning">Les réglages sont réservés au propriétaire du projet.</Notice>;
  async function duplicate() {
    try {
      const copy = await api.send<Project>('POST', `/api/projects/${id}/duplicate`, { includeDone });
      nav(`/projects/${copy.id}`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <>
      <nav className="ts-crumbs" aria-label="Fil d’Ariane">
        <Link to="/projects">Projets</Link> › <Link to={`/projects/${p.id}`}>{p.name}</Link> ›{' '}
        <strong>Réglages</strong>
      </nav>
      <PageHead
        title={
          <>
            <Dot color={p.color} /> {p.name}
          </>
        }
        sub="Réglages du projet. Réservés au propriétaire."
        actions={
          <Link className="tk-btn" to={`/projects/${p.id}`}>
            ← Retour au projet
          </Link>
        }
      />
      <Members project={p} />
      <Statuses project={p} />
      <Labels project={p} />
      <Panel
        title="Modèle d’origine et applis liées"
        note="Le dossier Drive et le canal Chat sont des options choisies à la création du projet."
      >
        <p>
          {p.templateId
            ? 'Ce projet a été créé depuis un modèle. Le projet ne suit pas le modèle ensuite.'
            : 'Ce projet n’a pas été créé depuis un modèle.'}
          {p.templateId ? (
            <>
              {' '}
              <Link to="/templates">Voir les modèles</Link>
            </>
          ) : null}
        </p>
        {(['drive', 'chat'] as const).map((app) => {
          const urn = app === 'drive' ? p.driveFolderUrn : p.chatChannelUrn;
          return (
            <div key={app} className="ts-linkrow">
              <strong>{app === 'drive' ? 'Dossier Drive' : 'Canal Chat'}</strong>
              {urn ? (
                <>
                  <span className="ts-note">
                    {urn}
                    {app === 'chat' && p.chatChannelArchived ? ' (archivé)' : ''}
                  </span>
                  {config.enabled.includes(app) ? (
                    <a className="tk-btn tk-btn--small" href={`${config.apps[app]}/r/${urn}`}>
                      Ouvrir dans {app === 'drive' ? 'Drive' : 'Chat'}
                    </a>
                  ) : (
                    <span className="ts-note">{app === 'drive' ? 'Drive désactivé' : 'Chat désactivé'}</span>
                  )}
                  <button
                    type="button"
                    className="tk-btn tk-btn--small"
                    onClick={() =>
                      update.mutate({ [app === 'drive' ? 'driveFolderUrn' : 'chatChannelUrn']: null })
                    }
                  >
                    Délier
                  </button>
                </>
              ) : (
                <span className="ts-note">Aucun lien</span>
              )}
            </div>
          );
        })}
        <ErrorLine error={update.error} />
      </Panel>
      <div className="ts-grid2">
        <Panel title="Dupliquer">
          <p className="ts-note">
            Crée « {p.name} (copie) » avec sections, étiquettes, statuts et tâches ouverts. Membres, Drive et
            Chat ne sont pas copiés.
          </p>
          <fieldset className="ts-field">
            <legend>Tâches à reprendre</legend>
            <label className="ts-check">
              <input type="radio" name="done" checked={!includeDone} onChange={() => setIncludeDone(false)} />{' '}
              Sans les tâches terminées
            </label>
            <label className="ts-check">
              <input type="radio" name="done" checked={includeDone} onChange={() => setIncludeDone(true)} />{' '}
              Avec les tâches terminées
            </label>
          </fieldset>
          <button type="button" className="tk-btn" onClick={duplicate}>
            Dupliquer le projet
          </button>
          <ErrorLine error={error} />
        </Panel>
        <Panel title="Archiver" tone="danger">
          <p className="ts-note">
            Clôt le projet sans le perdre tout de suite. Il devient en lecture seule et sort de la recherche
            courante.
          </p>
          {retention !== undefined && retention !== null ? (
            <Notice tone="warning">
              <strong>Purge automatique.</strong> Un projet archivé est purgé définitivement {retention} mois
              après son archivage, durée réglée par l’administration. Exportez-le avant si besoin.
            </Notice>
          ) : (
            <Notice>Un projet archivé n’est jamais purgé dans cette organisation.</Notice>
          )}
          {p.status === 'archived' ? (
            <p>Archivé{p.purgeAt ? `, purgé le ${fmtFull(p.purgeAt)}` : ''}.</p>
          ) : (
            <button
              type="button"
              className="tk-btn tk-btn--primary"
              onClick={() => archive.mutate(undefined, { onSuccess: () => nav('/projects') })}
            >
              Archiver le projet
            </button>
          )}
          <ErrorLine error={archive.error} />
        </Panel>
      </div>
      <Panel
        title={
          <>
            Export <Pill>V2</Pill>
          </>
        }
      >
        <p className="ts-note">Récupérer les tâches du projet dans un format ouvert. Disponible en V2.</p>
        <button type="button" className="tk-btn" disabled>
          Exporter en CSV
        </button>{' '}
        <button type="button" className="tk-btn" disabled>
          Exporter en JSON
        </button>
      </Panel>
    </>
  );
}

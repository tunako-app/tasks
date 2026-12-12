import { useQuery } from '@tanstack/react-query';
import { useApi } from '@tunako/react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  Avatar,
  COLORS,
  Dot,
  Empty,
  ErrorLine,
  Field,
  fmtShort,
  Loading,
  type Member,
  Modal,
  type Page,
  PageHead,
  Pill,
  type Project,
  type Template,
  useGet,
  useNames,
  useTasksApi,
  useTasksConfig,
} from '../lib';

const TABS = [
  { id: 'active', label: 'Actifs' },
  { id: 'archived', label: 'Archivés' },
] as const;

function ProjectCard({ p }: { p: Project }) {
  const pct = p.progress.total ? Math.round((p.progress.done / p.progress.total) * 100) : 0;
  return (
    <Link to={`/projects/${p.id}`} className="ts-card">
      <div className="ts-card__top">
        <Dot color={p.color} />
        <strong>{p.name}</strong>
        <Pill tone={p.status === 'active' ? 'success' : 'neutral'}>
          {{ active: 'Actif', paused: 'En pause', done: 'Terminé', archived: 'Archivé' }[p.status]}
        </Pill>
      </div>
      {p.description ? <p className="ts-card__desc">{p.description}</p> : null}
      <div className="ts-card__meta">
        <span>Avancement</span>
        <span>{pct} %</span>
      </div>
      <progress
        className="ts-progress"
        value={p.progress.done}
        max={Math.max(1, p.progress.total)}
        aria-label={`Avancement de ${p.name}`}
      />
      <div className="ts-card__foot">
        <span className="ts-note">{p.nextDueOn ? `Échéance ${fmtShort(p.nextDueOn)}` : 'Sans échéance'}</span>
        <span className="ts-avatars">
          {p.memberPreview.map((u) => (
            <Avatar key={u} userId={u} size={24} />
          ))}
        </span>
      </div>
      {p.status === 'archived' && p.purgeAt ? (
        <p className="ts-note">Purge le {fmtShort(p.purgeAt)}</p>
      ) : null}
    </Link>
  );
}

export function ProjectsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('active');
  const list = useGet<Page<Project>>(`/api/projects?status=${tab}&limit=100`);
  const config = useTasksConfig().data;
  const [creating, setCreating] = useState(false);
  const items = (list.data?.items ?? []).filter((p) => p.kind !== 'personal');
  return (
    <>
      <PageHead
        title="Projets"
        sub="Les projets et les listes d’équipe auxquels vous avez accès."
        actions={
          config?.canCreateProject ? (
            <button type="button" className="tk-btn tk-btn--primary" onClick={() => setCreating(true)}>
              + Nouveau projet
            </button>
          ) : null
        }
      />
      <div className="ts-tabs" role="tablist" aria-label="Projets">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
        <Link to="/templates" role="tab" aria-selected={false}>
          Modèles
        </Link>
      </div>
      <ErrorLine error={list.error} />
      {list.isLoading ? <Loading /> : null}
      {list.data && items.length === 0 ? (
        <Empty>{tab === 'active' ? 'Aucun projet pour le moment.' : 'Aucun projet archivé.'}</Empty>
      ) : null}
      <div className="ts-cards">
        {items.map((p) => (
          <ProjectCard key={p.id} p={p} />
        ))}
      </div>
      {creating ? <NewProject onClose={() => setCreating(false)} /> : null}
    </>
  );
}

interface TeamOption {
  id: string;
  name: string;
}

export function NewProject({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const api = useTasksApi();
  const { people, me } = useNames();
  const config = useTasksConfig().data;
  const templates = useGet<Template[]>('/api/templates?purpose=project').data ?? [];
  const idApi = useApi('id');
  const teams =
    useQuery({
      queryKey: ['id-teams'],
      queryFn: () => idApi.get<TeamOption[]>('/api/teams'),
      staleTime: 300_000,
    }).data ?? [];
  const [form, setForm] = useState({
    name: '',
    description: '',
    color: 'terracotta',
    ownerId: me,
    startDate: '',
    endDate: '',
    templateId: '',
    createDriveFolder: true,
    createChatChannel: true,
  });
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const addMember = (value: string) => {
    if (!value) return;
    const [subjectType, subjectId] = value.split(':') as ['user' | 'team', string];
    if (!members.some((m) => m.subjectId === subjectId && m.subjectType === subjectType))
      setMembers([...members, { subjectType, subjectId, role: 'editor' }]);
  };
  async function create() {
    setBusy(true);
    setError(null);
    try {
      const color = COLORS.find((c) => c.id === form.color)?.hex;
      const body: Record<string, unknown> = {
        name: form.name,
        ...(form.description ? { description: form.description } : {}),
        color,
        ownerId: form.ownerId,
        members,
        ...(form.startDate ? { startDate: form.startDate } : {}),
        ...(form.endDate ? { endDate: form.endDate } : {}),
        ...(form.templateId ? { templateId: form.templateId } : {}),
        createDriveFolder: !!config?.offerDriveFolder && form.createDriveFolder,
        createChatChannel: !!config?.offerChatChannel && form.createChatChannel,
      };
      const p = await api.send<Project>('POST', '/api/projects', body);
      onClose();
      nav(`/projects/${p.id}`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Nouveau projet"
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" onClick={onClose}>
            Annuler
          </button>
          <button
            type="button"
            className="tk-btn tk-btn--primary"
            disabled={!form.name.trim() || busy}
            onClick={create}
          >
            Créer le projet
          </button>
        </>
      }
    >
      <div className="ts-form">
        <Field label="Nom du projet" wide>
          <input className="ts-input" value={form.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Description" wide>
          <textarea
            className="ts-input ts-textarea"
            value={form.description}
            onChange={(e) => set('description', e.target.value)}
            rows={3}
          />
        </Field>
        <fieldset className="ts-field ts-field--wide">
          <legend>Couleur</legend>
          <div className="ts-colors">
            {COLORS.map((c) => (
              <label key={c.id} className="ts-color">
                <input
                  type="radio"
                  name="color"
                  checked={form.color === c.id}
                  onChange={() => set('color', c.id)}
                />
                <span className="ts-dot" style={{ background: c.hex }} aria-hidden="true" /> {c.name}
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="Responsable">
          <select className="ts-input" value={form.ownerId} onChange={(e) => set('ownerId', e.target.value)}>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Membres, par groupe ou par personne">
          <select className="ts-input" value="" onChange={(e) => addMember(e.target.value)}>
            <option value="">+ Ajouter un groupe ID ou une personne</option>
            <optgroup label="Groupes">
              {teams.map((t) => (
                <option key={t.id} value={`team:${t.id}`}>
                  Groupe {t.name}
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
        </Field>
        <div className="ts-field ts-field--wide">
          <div className="ts-tags">
            {members.map((m) => (
              <span key={`${m.subjectType}:${m.subjectId}`} className="ts-tag">
                {m.subjectType === 'team'
                  ? `Groupe ${teams.find((t) => t.id === m.subjectId)?.name ?? m.subjectId}`
                  : (people.find((p) => p.id === m.subjectId)?.name ?? m.subjectId)}
                <button
                  type="button"
                  aria-label="Retirer"
                  onClick={() => setMembers(members.filter((x) => x !== m))}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        </div>
        <Field label="Date de début">
          <input
            className="ts-input"
            type="date"
            value={form.startDate}
            onChange={(e) => set('startDate', e.target.value)}
          />
        </Field>
        <Field label="Date de fin">
          <input
            className="ts-input"
            type="date"
            value={form.endDate}
            onChange={(e) => set('endDate', e.target.value)}
          />
        </Field>
        <Field label="Partir d’un modèle">
          <select
            className="ts-input"
            value={form.templateId}
            onChange={(e) => set('templateId', e.target.value)}
          >
            <option value="">Aucun</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
        {form.templateId ? (
          <p className="ts-note ts-field--wide">
            Le modèle apporte ses sections et ses tâches, avec les échéances calculées depuis la date de
            début.
          </p>
        ) : null}
        {config?.offerDriveFolder ? (
          <label className="ts-option ts-field--wide">
            <input
              type="checkbox"
              checked={form.createDriveFolder}
              onChange={(e) => set('createDriveFolder', e.target.checked)}
            />
            <span>
              <strong>Créer un dossier Drive aux droits de l’équipe</strong>
              <small>Les membres du projet y ont accès, et le lien est sur la page du projet.</small>
            </span>
          </label>
        ) : null}
        {config?.offerChatChannel ? (
          <label className="ts-option ts-field--wide">
            <input
              type="checkbox"
              checked={form.createChatChannel}
              onChange={(e) => set('createChatChannel', e.target.checked)}
            />
            <span>
              <strong>Créer un canal Chat avec les membres</strong>
              <small>Il reçoit les annonces de tâches du projet.</small>
            </span>
          </label>
        ) : null}
      </div>
      <ErrorLine error={error} />
    </Modal>
  );
}

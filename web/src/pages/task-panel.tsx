import { useQueryClient } from '@tanstack/react-query';
import { MENTION_RE } from '@tunako/contracts/urn';
import { RefCard, urlToUrn, useConfig } from '@tunako/react';
import { type ReactNode, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  Avatar,
  ErrorLine,
  errorText,
  fmtFull,
  fmtMoment,
  Loading,
  Modal,
  Notice,
  PersonSelect,
  Pill,
  PRIORITIES,
  PRIORITY_LABEL,
  type Project,
  STATUSES,
  StatusPill,
  type Task,
  type TaskDetail,
  Tick,
  useAct,
  useGet,
  useNames,
  useProjects,
  useTasksApi,
} from '../lib';

const REMINDERS: Array<[string, { minutesBefore?: number; daysBefore?: number; atTime?: string } | null]> = [
  ['Aucun rappel', null],
  ['À l’heure de l’échéance', { minutesBefore: 0 }],
  ['1 heure avant', { minutesBefore: 60 }],
  ['1 jour avant, à 10 h 00', { daysBefore: 1, atTime: '10:00' }],
  ['2 jours avant, à 9 h 00', { daysBefore: 2, atTime: '09:00' }],
];
const FREQ: Array<[string, string]> = [
  ['', 'Ne se répète pas'],
  ['daily', 'Tous les jours'],
  ['weekly', 'Toutes les semaines'],
  ['monthly', 'Tous les mois'],
  ['quarterly', 'Tous les trimestres'],
  ['yearly', 'Tous les ans'],
];
const ACTIONS: Record<string, string> = {
  created: 'a créé la tâche',
  'created-from-source': 'a créé la tâche depuis un autre objet',
  assigned: 'a changé le responsable',
  'status-changed': 'a changé le statut',
  'due-changed': 'a changé l’échéance',
  'priority-changed': 'a changé la priorité',
  renamed: 'a renommé la tâche',
  attached: 'a ajouté une pièce jointe',
  detached: 'a retiré une pièce jointe',
  linked: 'a lié un objet',
  'watcher-added': 'a ajouté un observateur',
  'watcher-removed': 'a retiré un observateur',
  moved: 'a déplacé la tâche',
  completed: 'a terminé la tâche',
  reopened: 'a rouvert la tâche',
  commented: 'a commenté',
};

// The database keeps JSON keys in its own order: compare them sorted.
const reminderKey = (r: TaskDetail['reminder']) =>
  r ? JSON.stringify(Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)))) : '';

/** Text with `<@userId>` shown as @Name. */
export function WithMentions({ text }: { text: string }) {
  const { nameOf } = useNames();
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(MENTION_RE)) {
    parts.push(text.slice(last, m.index));
    parts.push(
      <span key={m.index} className="ts-mention">
        @{nameOf(m[1])}
      </span>,
    );
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
}

function MentionPicker({ onPick }: { onPick: (token: string) => void }) {
  const { people } = useNames();
  return (
    <select
      className="ts-input ts-input--small"
      aria-label="Mentionner quelqu’un"
      value=""
      onChange={(e) => e.target.value && onPick(`<@${e.target.value}> `)}
    >
      <option value="">@ Mentionner…</option>
      {people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}

export function TaskPanel({ id }: { id: string }) {
  const [, setParams] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { nameOf, people } = useNames();
  const api = useTasksApi();
  const task = useGet<TaskDetail>(`/api/tasks/${id}`);
  const t = task.data;
  const projects = useProjects().data?.items ?? [];
  const project = useGet<Project>(t?.projectId ? `/api/projects/${t.projectId}` : null);
  const labelsOf = project.data?.labels ?? [];
  const patch = useAct<unknown, Record<string, unknown>>('PATCH', `/api/tasks/${id}`);
  const [description, setDescription] = useState('');
  const [title, setTitle] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const config = useConfig();
  useEffect(() => {
    if (t) {
      setTitle(t.title);
      setDescription(t.description ?? '');
    }
  }, [t?.id, t?.title, t?.description, t]);

  const close = () =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.delete('task');
      return next;
    });
  const edit = !!t?.can.edit;

  if (task.isLoading || !t) {
    return (
      <aside className="ts-drawer" aria-label="Fiche tâche">
        <header className="ts-drawer__head">
          <span />
          <button type="button" className="tk-btn tk-btn--ghost" aria-label="Fermer" onClick={close}>
            ✕
          </button>
        </header>
        {task.error ? <ErrorLine error={task.error} /> : <Loading />}
      </aside>
    );
  }

  const set = (body: Record<string, unknown>) => patch.mutate(body);
  const sections = project.data?.sections ?? [];
  const tree = (parent: string | null): Task[] => t.subtaskList.filter((x) => x.parentId === parent);
  const sub = (x: Task, depth: number): ReactNode => (
    <li key={x.id} className={`ts-st ts-st--${depth}`}>
      <SubTick task={x} />
      <button type="button" className="ts-linkbtn" onClick={() => setParams({ task: x.id })}>
        {x.title}
      </button>
      <span className="ts-st__who">
        {x.assigneeId ? <Avatar userId={x.assigneeId} size={20} /> : null}
        <small>{x.dueOn ? fmtFull(x.dueOn) : ''}</small>
        {depth < 2 && x.can.edit ? <AddSub parentId={x.id} compact /> : null}
      </span>
      {tree(x.id).length ? <ul className="ts-sublist">{tree(x.id).map((y) => sub(y, depth + 1))}</ul> : null}
    </li>
  );

  return (
    <aside className="ts-drawer" aria-label="Fiche tâche">
      <header className="ts-drawer__head">
        <nav className="ts-crumbs" aria-label="Fil d’Ariane">
          {t.projectName ? (
            <>
              <button type="button" className="ts-linkbtn" onClick={() => nav(`/projects/${t.projectId}`)}>
                {t.projectName}
              </button>
              {t.sectionId ? ` › ${sections.find((s) => s.id === t.sectionId)?.name ?? ''}` : ''}
            </>
          ) : (
            'Sans projet'
          )}
        </nav>
        <div className="ts-actions">
          {t.can.edit ? (
            <button type="button" className="tk-btn tk-btn--ghost" onClick={() => setConfirmDelete(true)}>
              Supprimer
            </button>
          ) : null}
          <button type="button" className="tk-btn tk-btn--ghost" aria-label="Fermer la fiche" onClick={close}>
            ✕
          </button>
        </div>
      </header>
      <div className="ts-drawer__body">
        <div className="ts-drawer__main">
          <input
            className="ts-title-input"
            aria-label="Titre de la tâche"
            value={title}
            readOnly={!edit}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() && title !== t.title && set({ title })}
          />
          <p className="ts-meta">
            <StatusPill task={t} />{' '}
            {t.source ? <Pill tone="info">{t.source.label ?? t.source.app}</Pill> : null} Créée par{' '}
            {nameOf(t.createdBy)} le {fmtMoment(t.createdAt)}
          </p>
          {t.assigneeDisabled ? (
            <Notice tone="warning">
              Le compte du responsable est désactivé : la tâche attend un nouveau responsable.
            </Notice>
          ) : null}
          <ErrorLine error={patch.error} />

          <section aria-labelledby="ts-desc">
            <h3 id="ts-desc" className="ts-h4">
              Description
            </h3>
            <textarea
              className="ts-input ts-textarea"
              aria-labelledby="ts-desc"
              value={description}
              readOnly={!edit}
              onChange={(e) => setDescription(e.target.value)}
              onBlur={() =>
                description !== (t.description ?? '') && set({ description: description || null })
              }
              rows={5}
            />
            {edit ? <MentionPicker onPick={(tok) => setDescription((d) => `${d}${tok}`)} /> : null}
          </section>

          <section aria-labelledby="ts-sub">
            <h3 id="ts-sub" className="ts-h4">
              Sous-tâches{' '}
              <small className="ts-note">
                2 niveaux · {t.subtasks.done} sur {t.subtasks.total} terminée{t.subtasks.done > 1 ? 's' : ''}
              </small>
            </h3>
            <ul className="ts-sublist">{tree(t.id).map((x) => sub(x, 1))}</ul>
            {edit ? <AddSub parentId={t.id} /> : null}
          </section>

          <Checklist task={t} edit={edit} />

          <section aria-labelledby="ts-files">
            <h3 id="ts-files" className="ts-h4">
              Pièces jointes <small className="ts-note">Les fichiers restent dans Drive</small>
            </h3>
            {t.attachments.map((a) => (
              <div key={a.id} className="ts-attach">
                <RefCard urn={a.fileUrn} />
                {a.shareWarning ? <Notice tone="warning">{a.shareWarning}</Notice> : null}
                {edit ? (
                  <button
                    type="button"
                    className="tk-btn tk-btn--small"
                    onClick={() =>
                      api
                        .send('DELETE', `/api/tasks/${id}/attachments/${a.id}`)
                        .then(() => qc.invalidateQueries({ queryKey: ['tasks'] }))
                    }
                  >
                    Détacher
                  </button>
                ) : null}
              </div>
            ))}
            {edit && config.enabled.includes('drive') ? <AttachFile taskId={id} /> : null}
            {!config.enabled.includes('drive') && t.attachments.length > 0 ? (
              <Notice>Drive désactivé : les fichiers déjà joints restent des références.</Notice>
            ) : null}
          </section>

          <section aria-labelledby="ts-comments">
            <h3 id="ts-comments" className="ts-h4">
              Commentaires
            </h3>
            <Comments task={t} />
          </section>
        </div>

        <div className="ts-drawer__side">
          <label className="ts-field">
            <span>Statut</span>
            <select
              className="ts-input"
              disabled={!edit}
              value={t.status}
              onChange={(e) => set({ status: e.target.value })}
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {project.data?.statusNames[s] ??
                    { todo: 'À faire', in_progress: 'En cours', blocked: 'Bloquée', done: 'Terminée' }[s]}
                </option>
              ))}
            </select>
          </label>
          <div className="ts-field">
            <span>Responsable</span>
            <PersonSelect
              label="Responsable"
              value={t.assigneeId}
              onChange={(v) => edit && set({ assigneeId: v })}
            />
          </div>
          <div className="ts-field">
            <span>Observateurs</span>
            <div className="ts-tags">
              {t.watcherIds.map((w) => (
                <span key={w} className="ts-tag">
                  <Avatar userId={w} size={20} /> {nameOf(w)}
                  {edit ? (
                    <button
                      type="button"
                      aria-label={`Retirer ${nameOf(w)}`}
                      onClick={() => set({ watcherIds: t.watcherIds.filter((x) => x !== w) })}
                    >
                      ✕
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
            {edit ? (
              <select
                className="ts-input ts-input--small"
                aria-label="Ajouter un observateur"
                value=""
                onChange={(e) => e.target.value && set({ watcherIds: [...t.watcherIds, e.target.value] })}
              >
                <option value="">+ Ajouter</option>
                {people
                  .filter((p) => !t.watcherIds.includes(p.id))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            ) : null}
          </div>
          <div className="ts-field">
            <span>Échéance et heure</span>
            <div className="ts-pair">
              <input
                className="ts-input"
                type="date"
                aria-label="Échéance"
                disabled={!edit}
                value={t.dueOn ?? ''}
                onChange={(e) => set({ dueOn: e.target.value || null })}
              />
              <input
                className="ts-input"
                type="time"
                aria-label="Heure"
                disabled={!edit || !t.dueOn}
                value={t.dueTime ?? ''}
                onChange={(e) => set({ dueTime: e.target.value || null })}
              />
            </div>
          </div>
          <label className="ts-field">
            <span>Rappel</span>
            <select
              className="ts-input"
              disabled={!edit || !t.dueOn}
              value={reminderKey(t.reminder)}
              onChange={(e) => set({ reminder: e.target.value ? JSON.parse(e.target.value) : null })}
            >
              {REMINDERS.map(([label, value]) => (
                <option key={label} value={reminderKey(value)}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="ts-field">
            <span>Récurrence</span>
            <select
              className="ts-input"
              disabled={!edit}
              value={t.recurrence?.freq ?? ''}
              onChange={(e) => set({ recurrence: e.target.value ? { freq: e.target.value } : null })}
            >
              {FREQ.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="ts-field">
            <span>Priorité</span>
            <select
              className="ts-input"
              disabled={!edit}
              value={t.priority}
              onChange={(e) => set({ priority: e.target.value })}
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABEL[p]}
                </option>
              ))}
            </select>
          </label>
          {t.projectId ? (
            <div className="ts-field">
              <span>Étiquettes</span>
              <div className="ts-tags">
                {t.labels.map((l) => (
                  <span key={l.id} className="ts-tag">
                    <span className="ts-dot" style={{ background: l.color }} aria-hidden="true" /> {l.name}
                    {edit ? (
                      <button
                        type="button"
                        aria-label={`Retirer ${l.name}`}
                        onClick={() =>
                          set({ labelIds: t.labels.filter((x) => x.id !== l.id).map((x) => x.id) })
                        }
                      >
                        ✕
                      </button>
                    ) : null}
                  </span>
                ))}
              </div>
              {edit ? (
                <select
                  className="ts-input ts-input--small"
                  aria-label="Ajouter une étiquette"
                  value=""
                  onChange={(e) =>
                    e.target.value && set({ labelIds: [...t.labels.map((x) => x.id), e.target.value] })
                  }
                >
                  <option value="">+ Ajouter</option>
                  {labelsOf
                    .filter((l) => !t.labels.some((x) => x.id === l.id))
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                </select>
              ) : null}
            </div>
          ) : null}
          <label className="ts-field">
            <span>Projet</span>
            <select
              className="ts-input"
              disabled={!edit || !!t.parentId}
              value={t.projectId ?? ''}
              onChange={(e) => set({ projectId: e.target.value || null })}
            >
              <option value="">Aucun projet</option>
              {projects
                .filter((p) => p.role !== 'reader' || p.id === t.projectId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
          {t.projectId ? (
            <label className="ts-field">
              <span>Section</span>
              <select
                className="ts-input"
                disabled={!edit}
                value={t.sectionId ?? ''}
                onChange={(e) => set({ sectionId: e.target.value || null })}
              >
                <option value="">Aucune</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="ts-field">
            <span>
              Dépendances <Pill>V2</Pill>
            </span>
            <button type="button" className="tk-btn" disabled>
              Bloquée par une autre tâche
            </button>
          </div>
          {t.links.length || t.source ? (
            <div className="ts-field">
              <span>Liée à</span>
              {t.source ? <RefCard urn={t.source.urn} /> : null}
              {t.links
                .filter((l) => l.urn !== t.source?.urn)
                .map((l) => (
                  <RefCard key={l.id} urn={l.urn} />
                ))}
            </div>
          ) : null}
          <Activity id={id} />
          <div className="ts-field">
            <span>Identifiant de la tâche (URN)</span>
            <code className="ts-urn">{t.urn}</code>
            <button type="button" className="tk-btn" onClick={() => navigator.clipboard?.writeText(t.urn)}>
              Copier le lien
            </button>
            <small className="ts-note">Collé dans Chat ou Notes, le lien devient une carte vivante.</small>
          </div>
        </div>
      </div>
      {confirmDelete ? (
        <Modal
          title="Supprimer la tâche ?"
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <button type="button" className="tk-btn" onClick={() => setConfirmDelete(false)}>
                Annuler
              </button>
              <button
                type="button"
                className="tk-btn tk-btn--primary"
                onClick={() =>
                  api.send('DELETE', `/api/tasks/${id}`).then(() => {
                    qc.invalidateQueries({ queryKey: ['tasks'] });
                    close();
                  })
                }
              >
                Supprimer
              </button>
            </>
          }
        >
          <p>La tâche et ses sous-tâches seront supprimées. Le fil de commentaires reste dans Chat.</p>
        </Modal>
      ) : null}
    </aside>
  );
}

function SubTick({ task }: { task: Task }) {
  const toggle = useAct<unknown, Task>(
    'POST',
    (x) => `/api/tasks/${x.id}/${x.status === 'done' ? 'reopen' : 'complete'}`,
  );
  return <Tick task={task} disabled={!task.can.edit} onToggle={() => toggle.mutate(task)} />;
}

function AddSub({ parentId, compact }: { parentId: string; compact?: boolean }) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const add = useAct<unknown, string>('POST', '/api/tasks', (title) => ({ title, parentId }));
  if (compact && !open)
    return (
      <button
        type="button"
        className="ts-linkbtn ts-st__add"
        onClick={() => setOpen(true)}
        aria-label="Ajouter une sous-tâche ici"
      >
        +
      </button>
    );
  return (
    <form
      className="ts-inline"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim())
          add.mutate(text.trim(), {
            onSuccess: () => {
              setText('');
              setOpen(false);
            },
          });
      }}
    >
      <input
        className="ts-input"
        aria-label="Nouvelle sous-tâche"
        placeholder="Ajouter une sous-tâche"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {add.error ? <span className="tk-error">{errorText(add.error)}</span> : null}
    </form>
  );
}

function Checklist({ task, edit }: { task: TaskDetail; edit: boolean }) {
  const [text, setText] = useState('');
  const qc = useQueryClient();
  const api = useTasksApi();
  const refresh = () => qc.invalidateQueries({ queryKey: ['tasks'] });
  const { done, total } = task.checklist;
  return (
    <section aria-labelledby="ts-check">
      <h3 id="ts-check" className="ts-h4">
        Checklist{' '}
        <small className="ts-note">
          {done} sur {total}
        </small>
      </h3>
      {total > 0 ? (
        <progress className="ts-progress" value={done} max={total} aria-label="Avancement de la checklist" />
      ) : null}
      <ul className="ts-checks">
        {task.checklistItems.map((i) => (
          <li key={i.id}>
            <label>
              <input
                type="checkbox"
                checked={i.done}
                disabled={!edit}
                onChange={(e) =>
                  api.send('PATCH', `/api/checklist-items/${i.id}`, { done: e.target.checked }).then(refresh)
                }
              />
              <span className={i.done ? 'ts-struck' : ''}>{i.text}</span>
            </label>
            {edit ? (
              <button
                type="button"
                className="ts-linkbtn"
                aria-label={`Supprimer la case ${i.text}`}
                onClick={() => api.send('DELETE', `/api/checklist-items/${i.id}`).then(refresh)}
              >
                ✕
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {edit ? (
        <form
          className="ts-inline"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim())
              api.send('POST', `/api/tasks/${task.id}/checklist`, { text: text.trim() }).then(() => {
                setText('');
                refresh();
              });
          }}
        >
          <input
            className="ts-input"
            aria-label="Nouvelle case"
            placeholder="Ajouter une case"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </form>
      ) : null}
    </section>
  );
}

/** Pastes a Drive link: the file stays in Drive, the task keeps the reference. */
function AttachFile({ taskId }: { taskId: string }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const config = useConfig();
  const [error, setError] = useState<unknown>(null);
  const qc = useQueryClient();
  const api = useTasksApi();
  async function attach() {
    const urn = urlToUrn(value, { org: config.org, apps: config.apps });
    if (!urn) return setError(new Error('Ce n’est pas un lien Drive.'));
    try {
      await api.send('POST', `/api/tasks/${taskId}/attachments`, { fileUrn: urn });
      setValue('');
      setOpen(false);
      setError(null);
      qc.invalidateQueries({ queryKey: ['tasks'] });
    } catch (err) {
      setError(err);
    }
  }
  if (!open)
    return (
      <button type="button" className="tk-btn" onClick={() => setOpen(true)}>
        Joindre depuis Drive
      </button>
    );
  return (
    <div className="ts-inline">
      <input
        className="ts-input"
        aria-label="Lien du fichier Drive"
        placeholder="Collez le lien du fichier Drive"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="button" className="tk-btn tk-btn--primary" onClick={attach}>
        Joindre
      </button>
      <ErrorLine error={error} />
    </div>
  );
}

interface CommentPage {
  backend: 'chat' | 'internal';
  threadUrn: string | null;
  items: Array<{
    id: string;
    authorId: string;
    text: string;
    createdAt: string;
    former?: boolean;
    editedAt?: string | null;
  }>;
}

function Comments({ task }: { task: TaskDetail }) {
  const { nameOf } = useNames();
  const config = useConfig();
  const list = useGet<CommentPage>(`/api/tasks/${task.id}/comments`);
  const add = useAct<unknown, string>('POST', `/api/tasks/${task.id}/comments`, (text) => ({ text }));
  const [text, setText] = useState('');
  const chat = list.data?.backend === 'chat';
  return (
    <div>
      {chat && list.data?.threadUrn ? (
        <p className="ts-thread">
          <strong>Fil Chat lié</strong>{' '}
          <span className="ts-note">Les commentaires sont des messages de ce fil</span>{' '}
          <a className="tk-btn tk-btn--small" href={`${config.apps.chat}/r/${list.data.threadUrn}`}>
            Ouvrir dans Chat
          </a>
        </p>
      ) : null}
      <ErrorLine error={list.error} />
      <ul className="ts-comments">
        {(list.data?.items ?? []).map((c) => (
          <li key={c.id}>
            <Avatar userId={c.authorId} size={32} />
            <div>
              <strong>{c.former ? 'Ancien salarié' : nameOf(c.authorId)}</strong>{' '}
              <small className="ts-note">{fmtMoment(c.createdAt)}</small>
              <p>
                <WithMentions text={c.text} />
              </p>
            </div>
          </li>
        ))}
      </ul>
      <textarea
        className="ts-input ts-textarea"
        aria-label="Commenter"
        placeholder={chat ? 'Commenter dans le fil, @ pour mentionner' : 'Commenter, @ pour mentionner'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
      />
      <div className="ts-inline">
        <MentionPicker onPick={(tok) => setText((x) => `${x}${tok}`)} />
        <button
          type="button"
          className="tk-btn tk-btn--primary"
          disabled={!text.trim() || add.isPending}
          onClick={() => add.mutate(text.trim(), { onSuccess: () => setText('') })}
        >
          Commenter
        </button>
      </div>
      <ErrorLine error={add.error} />
    </div>
  );
}

function Activity({ id }: { id: string }) {
  const { nameOf } = useNames();
  const log = useGet<{ items: Array<{ id: string; at: string; actorId: string; action: string }> }>(
    `/api/tasks/${id}/activity?limit=8`,
  );
  return (
    <div className="ts-field">
      <span>Activité</span>
      <ul className="ts-activity">
        {(log.data?.items ?? []).map((a) => (
          <li key={a.id}>
            <Avatar userId={a.actorId} size={22} />
            <span>
              <strong>{a.actorId === 'system' ? 'Tunako' : nameOf(a.actorId)}</strong>{' '}
              {ACTIONS[a.action] ?? a.action}
              <br />
              <small className="ts-note">{fmtMoment(a.at)}</small>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

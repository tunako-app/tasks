import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Empty,
  ErrorLine,
  Field,
  fmtDay,
  Loading,
  Notice,
  PageHead,
  Panel,
  PersonSelect,
  Pill,
  type Project,
  type Template,
  useGet,
  useNames,
  useTasksApi,
  useTasksConfig,
} from '../lib';

type Body = Omit<Template, 'id' | 'usedCount'>;
const blank = (scope: Template['scope']): Body => ({
  name: '',
  scope,
  purpose: 'project',
  anchor: 'start',
  sections: ['Section 1'],
  roles: [],
  labels: [],
  tasks: [{ title: '', sectionName: 'Section 1', dueOffsetDays: 0 }],
});
const ANCHOR: Record<Template['anchor'], string> = {
  start: 'Date de début du projet',
  arrival: 'Date d’arrivée de la personne',
  departure: 'Dernier jour de la personne',
  stage: 'Date de l’étape',
};
const offsetLabel = (n: number | null | undefined, anchor: Template['anchor']) => {
  if (n === null || n === undefined) return 'Sans date';
  const ref = { start: 'du début', arrival: 'l’arrivée', departure: 'du départ', stage: 'de l’étape' }[
    anchor
  ];
  return n === 0
    ? `J+0 ${anchor === 'arrival' ? 'à l’arrivée' : ref}`
    : n < 0
      ? `J${n} avant ${anchor === 'arrival' ? 'l’arrivée' : ref}`
      : `J+${n} après ${anchor === 'arrival' ? 'l’arrivée' : ref}`;
};

interface Preview {
  roles: Array<{ key: string; label: string; userId: string | null }>;
  tasks: Array<{
    title: string;
    sectionName: string | null;
    dueOn: string | null;
    weekend?: boolean;
    assigneeId: string | null;
  }>;
}

export function TemplatesPage() {
  const list = useGet<Template[]>('/api/templates');
  const { isAdmin, nameOf, me } = useNames();
  const api = useTasksApi();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | 'new' | null>(null);
  const templates = list.data ?? [];
  const current = templates.find((t) => t.id === selected) ?? null;
  useEffect(() => {
    if (selected === null && templates.length) setSelected(templates[0].id);
  }, [selected, templates]);
  const [draft, setDraft] = useState<Body | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setError(null);
    if (selected === 'new') setDraft(blank(isAdmin ? 'organization' : 'personal'));
    else if (current) {
      const { id: _id, usedCount: _u, ...body } = current;
      setDraft(body);
    }
  }, [current, selected, isAdmin]);

  async function save() {
    if (!draft) return;
    try {
      const body = { ...draft, tasks: draft.tasks.filter((t) => t.title.trim()) };
      const saved =
        selected === 'new'
          ? await api.send<Template>('POST', '/api/templates', body)
          : await api.send<Template>('PUT', `/api/templates/${selected}`, body);
      await qc.invalidateQueries({ queryKey: ['tasks'] });
      setSelected(saved.id);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }
  async function remove() {
    if (!current) return;
    try {
      await api.send('DELETE', `/api/templates/${current.id}`);
      await qc.invalidateQueries({ queryKey: ['tasks'] });
      setSelected(null);
    } catch (err) {
      setError(err);
    }
  }
  const setTask = (i: number, patch: Partial<Body['tasks'][number]>) =>
    draft && setDraft({ ...draft, tasks: draft.tasks.map((t, k) => (k === i ? { ...t, ...patch } : t)) });
  const sections = draft
    ? ([
        ...new Set([...draft.sections, ...draft.tasks.map((t) => t.sectionName).filter(Boolean)]),
      ] as string[])
    : [];
  const canEdit = !!draft && (draft.scope === 'personal' || isAdmin);
  return (
    <>
      <PageHead
        title="Modèles"
        sub="Projets types réutilisables, avec échéances relatives."
        actions={
          <button type="button" className="tk-btn" onClick={() => setSelected('new')}>
            + Nouveau modèle
          </button>
        }
      />
      <ErrorLine error={list.error} />
      {list.isLoading ? <Loading /> : null}
      <p className="ts-h4">
        {templates.length} modèle{templates.length > 1 ? 's' : ''}
      </p>
      <div className="ts-cards ts-cards--small">
        {templates.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`ts-card${selected === t.id ? ' ts-card--on' : ''}`}
            onClick={() => setSelected(t.id)}
          >
            <strong>{t.name}</strong>
            {t.appliedBy ? <Pill tone="info">Utilisé par People</Pill> : null}
            <span className="ts-note">
              {t.sections.length} section{t.sections.length > 1 ? 's' : ''}, {t.tasks.length} tâche
              {t.tasks.length > 1 ? 's' : ''}
            </span>
          </button>
        ))}
      </div>
      {draft ? (
        <Panel
          title={selected === 'new' ? 'Nouveau modèle' : draft.name}
          note={draft.scope === 'organization' ? 'Modèle de l’organisation' : 'Modèle personnel'}
        >
          {current?.appliedBy ? (
            <Notice>
              <strong>Lié à People.</strong> People crée le projet automatiquement (
              {current.appliedBy === 'people.employee.joined' ? 'à la signature du contrat' : 'au départ'})
              avec ses sections et ses tâches. Tout changement ici ne touche pas les projets déjà créés.
            </Notice>
          ) : null}
          <div className="ts-form">
            <Field label="Nom du modèle">
              <input
                className="ts-input"
                value={draft.name}
                readOnly={!canEdit}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </Field>
            <Field label="Date de référence">
              <select
                className="ts-input"
                disabled={!canEdit}
                value={draft.anchor}
                onChange={(e) => setDraft({ ...draft, anchor: e.target.value as Template['anchor'] })}
              >
                {Object.entries(ANCHOR).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            {isAdmin && selected === 'new' ? (
              <Field label="Portée">
                <select
                  className="ts-input"
                  value={draft.scope}
                  onChange={(e) => setDraft({ ...draft, scope: e.target.value as Template['scope'] })}
                >
                  <option value="organization">Toute l’organisation</option>
                  <option value="personal">Moi seulement</option>
                </select>
              </Field>
            ) : null}
          </div>
          {sections.map((s) => (
            <div key={s} className="ts-tsection">
              <h3 className="ts-h4">{s}</h3>
              {draft.tasks.map((t, i) =>
                (t.sectionName ?? '') === s ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows of a form being edited have no id yet
                  <div key={`${s}-${i}`} className="ts-trow">
                    <input
                      className="ts-input"
                      aria-label="Titre de la tâche"
                      value={t.title}
                      readOnly={!canEdit}
                      onChange={(e) => setTask(i, { title: e.target.value })}
                    />
                    <label className="ts-trow__off">
                      <span className="ts-sr">Jours depuis la date de référence</span>
                      <input
                        className="ts-input"
                        type="number"
                        aria-label="Décalage en jours"
                        value={t.dueOffsetDays ?? ''}
                        readOnly={!canEdit}
                        onChange={(e) =>
                          setTask(i, { dueOffsetDays: e.target.value === '' ? null : Number(e.target.value) })
                        }
                      />
                      <small className="ts-note">{offsetLabel(t.dueOffsetDays, draft.anchor)}</small>
                    </label>
                    <select
                      className="ts-input"
                      aria-label="Pour qui"
                      disabled={!canEdit}
                      value={t.roleKey ?? ''}
                      onChange={(e) => setTask(i, { roleKey: e.target.value || null })}
                    >
                      <option value="">Personne</option>
                      {draft.roles.map((r) => (
                        <option key={r.key} value={r.key}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    {canEdit ? (
                      <button
                        type="button"
                        className="tk-btn tk-btn--ghost"
                        aria-label={`Supprimer ${t.title}`}
                        onClick={() => setDraft({ ...draft, tasks: draft.tasks.filter((_, k) => k !== i) })}
                      >
                        ✕
                      </button>
                    ) : null}
                  </div>
                ) : null,
              )}
              {canEdit ? (
                <button
                  type="button"
                  className="ts-linkbtn"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      tasks: [...draft.tasks, { title: '', sectionName: s, dueOffsetDays: 0 }],
                    })
                  }
                >
                  + Ajouter une tâche à {s}
                </button>
              ) : null}
            </div>
          ))}
          {canEdit ? (
            <form
              className="ts-inline"
              onSubmit={(e) => {
                e.preventDefault();
                const input = e.currentTarget.elements.namedItem('section') as HTMLInputElement;
                if (input.value.trim())
                  setDraft({ ...draft, sections: [...draft.sections, input.value.trim()] });
                input.value = '';
              }}
            >
              <input
                className="ts-input"
                name="section"
                aria-label="Nouvelle section"
                placeholder="+ Nouvelle section"
              />
            </form>
          ) : (
            <Empty>Seul son propriétaire ou un administrateur peut modifier ce modèle.</Empty>
          )}
          <ErrorLine error={error} />
          {canEdit ? (
            <div className="ts-actions">
              <button
                type="button"
                className="tk-btn tk-btn--primary"
                disabled={!draft.name.trim()}
                onClick={save}
              >
                Enregistrer
              </button>
              {current ? (
                <button type="button" className="tk-btn" onClick={remove}>
                  Supprimer
                </button>
              ) : null}
            </div>
          ) : null}
        </Panel>
      ) : null}
      {current ? <Apply template={current} me={me} nameOf={nameOf} /> : null}
    </>
  );
}

function Apply({ template, me, nameOf }: { template: Template; me: string; nameOf: (id: string) => string }) {
  const api = useTasksApi();
  const nav = useNavigate();
  const config = useTasksConfig().data;
  const [anchorDate, setAnchorDate] = useState('');
  const [subject, setSubject] = useState<string | null>(null);
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [name, setName] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<unknown>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: forget the preview when another template is picked
  useEffect(() => {
    setPreview(null);
    setError(null);
  }, [template.id]);
  const given = Object.fromEntries(Object.entries(roles).filter(([, v]) => v));
  async function show() {
    try {
      setPreview(
        await api.send<Preview>('POST', `/api/templates/${template.id}/preview`, {
          anchorDate,
          ...(subject ? { subjectUserId: subject } : {}),
          roles: given,
        }),
      );
      setError(null);
    } catch (err) {
      setPreview(null);
      setError(err);
    }
  }
  async function create() {
    try {
      const p = await api.send<Project>('POST', '/api/projects', {
        name,
        templateId: template.id,
        anchorDate,
        startDate: template.anchor === 'start' ? anchorDate : undefined,
        roles: given,
      });
      nav(`/projects/${p.id}`);
    } catch (err) {
      setError(err);
    }
  }
  const weekends = preview?.tasks.filter((t) => t.weekend) ?? [];
  return (
    <Panel
      title="Appliquer à…"
      note="Aperçu des dates réelles avant de créer le projet. Rien n’est créé tant que vous ne confirmez pas."
    >
      <div className="ts-form">
        <Field label="Date de référence">
          <input
            className="ts-input"
            type="date"
            value={anchorDate}
            onChange={(e) => setAnchorDate(e.target.value)}
          />
        </Field>
        {template.roles.some((r) => r.resolver.type === 'subject-manager') ? (
          <Field label="Personne concernée (son manager sera résolu)">
            <PersonSelect label="Personne concernée" value={subject} onChange={setSubject} />
          </Field>
        ) : null}
        {template.roles
          .filter(
            (r) =>
              r.resolver.type === 'ask' ||
              r.resolver.type === 'subject-manager' ||
              r.resolver.type === 'org-role',
          )
          .map((r) => (
            <Field key={r.key} label={`${r.label} (si différent du modèle)`}>
              <PersonSelect
                label={r.label}
                value={roles[r.key] ?? null}
                onChange={(v) => setRoles({ ...roles, [r.key]: v ?? '' })}
                none="Résolu par le modèle"
              />
            </Field>
          ))}
        <Field label="Nom du projet">
          <input
            className="ts-input"
            value={name}
            placeholder={template.name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
      </div>
      <button type="button" className="tk-btn" disabled={!anchorDate} onClick={show}>
        Voir l’aperçu
      </button>
      <ErrorLine error={error} />
      {preview ? (
        <>
          {weekends.length ? (
            <Notice tone="warning">
              {weekends.length} date{weekends.length > 1 ? 's tombent' : ' tombe'} un week-end : elle
              {weekends.length > 1 ? 's sont conservées' : ' est conservée'} telle quelle, jamais déplacée.
            </Notice>
          ) : null}
          <table className="ts-table">
            <thead>
              <tr>
                <th scope="col">Date calculée</th>
                <th scope="col">Tâche</th>
                <th scope="col">Responsable</th>
              </tr>
            </thead>
            <tbody>
              {[...preview.tasks]
                .sort((a, b) => (a.dueOn ?? '9').localeCompare(b.dueOn ?? '9'))
                .map((t, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a preview row has no id, only its place
                  <tr key={`${t.title}-${i}`}>
                    <td>
                      {t.dueOn ? fmtDay(t.dueOn) : 'Sans date'}{' '}
                      {t.weekend ? <Pill tone="warning">week-end</Pill> : null}
                    </td>
                    <th scope="row">{t.title}</th>
                    <td>{t.assigneeId ? nameOf(t.assigneeId) : '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          <p className="ts-note">
            {preview.tasks.length} tâches seront créées dans le projet « {name || template.name} ». Les
            responsables seront prévenus à la création.
          </p>
          {config?.canCreateProject ? (
            <button type="button" className="tk-btn tk-btn--primary" onClick={create}>
              Créer le projet
            </button>
          ) : null}
        </>
      ) : null}
      <span className="ts-sr">{me}</span>
    </Panel>
  );
}

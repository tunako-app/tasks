import { useQuery } from '@tanstack/react-query';
import { useApi } from '@tunako/react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  ErrorLine,
  fmtMoment,
  Loading,
  Notice,
  PageHead,
  Panel,
  PersonSelect,
  Pill,
  type Template,
  useGet,
  useNames,
  useTasksApi,
} from '../lib';

interface Settings {
  archiveRetentionMonths: number | null;
  customStatuses: boolean;
  projectVisibility: 'everyone' | 'invitation';
  projectCreation: { who: 'everyone' | 'groups'; teamIds?: string[] };
  offerChatChannel: boolean;
  offerDriveFolder: boolean;
  handoverOnDeparture: boolean;
  notifyOnDisabledAccounts: boolean;
}
interface Handover {
  id: string;
  fromUserId: string;
  toUserId: string;
  reason: string;
  count: number;
  at: string;
  tasks?: Array<{ taskUrn: string; title: string; projectName: string | null; dueOn: string | null }>;
}
interface HandoverPage {
  items: Handover[];
  pendingDisabled: Array<{
    userId: string;
    disabledAt?: string;
    openTasks: number;
    projectOwnerIds?: string[];
  }>;
}
interface Audit {
  items: Array<{
    id: string;
    at: string;
    type: string;
    actorId: string;
    subject: string | null;
    detail: Record<string, unknown>;
  }>;
}

const PRESETS = [12, 24, 60];
const AUDIT_LABEL: Record<string, string> = {
  'settings.changed': 'Réglages modifiés',
  'purge.run': 'Purge des archives',
  'handover.created': 'Tâches réaffectées',
  'task.deleted': 'Tâche supprimée',
  'project.deleted': 'Projet supprimé',
};

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="ts-option">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <strong>{label}</strong>
        {hint ? <small>{hint}</small> : null}
      </span>
    </label>
  );
}

export function AdminPage() {
  const { isAdmin, nameOf } = useNames();
  const api = useTasksApi();
  const stored = useGet<Settings>('/api/admin/settings', { enabled: isAdmin });
  const handovers = useGet<HandoverPage>('/api/admin/handovers', { enabled: isAdmin });
  const audit = useGet<Audit>('/api/admin/audit?limit=10', { enabled: isAdmin });
  const templates = useGet<Template[]>('/api/templates');
  const idApi = useApi('id');
  const teams =
    useQuery({
      queryKey: ['id-teams'],
      queryFn: () => idApi.get<Array<{ id: string; name: string }>>('/api/teams'),
      staleTime: 300_000,
    }).data ?? [];
  const [s, setS] = useState<Settings | null>(null);
  const [custom, setCustom] = useState('');
  const [wouldPurge, setWouldPurge] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [hand, setHand] = useState<{ from: string | null; to: string | null }>({ from: null, to: null });
  useEffect(() => {
    if (stored.data) {
      setS(stored.data);
      const m = stored.data.archiveRetentionMonths;
      setCustom(m !== null && !PRESETS.includes(m) ? String(m) : '');
    }
  }, [stored.data]);

  if (!isAdmin)
    return <Notice tone="warning">L’administration de Tasks est réservée aux administrateurs.</Notice>;
  if (!s) return stored.isLoading ? <Loading /> : <ErrorLine error={stored.error} />;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    setSaved(false);
    setS({ ...s, [k]: v });
  };
  const retention = s.archiveRetentionMonths;
  const mode = retention === null ? 'never' : PRESETS.includes(retention) ? String(retention) : 'custom';
  async function preview(next: Settings) {
    try {
      const r = await api.send<{ wouldPurge: number }>('PUT', '/api/admin/settings?dryRun=true', next);
      setWouldPurge(r.wouldPurge);
    } catch {
      setWouldPurge(null);
    }
  }
  const setRetention = (m: number | null) => {
    const next = { ...s, archiveRetentionMonths: m };
    setS(next);
    setSaved(false);
    if (m !== stored.data?.archiveRetentionMonths) preview(next);
  };
  async function save() {
    try {
      await api.send('PUT', '/api/admin/settings', s);
      setError(null);
      setSaved(true);
      stored.refetch();
      audit.refetch();
    } catch (err) {
      setError(err);
    }
  }
  async function handOver() {
    if (!hand.from || !hand.to) return;
    try {
      await api.send('POST', '/api/admin/handovers', { fromUserId: hand.from, toUserId: hand.to });
      setHand({ from: null, to: null });
      setError(null);
      handovers.refetch();
    } catch (err) {
      setError(err);
    }
  }
  const groupIds = s.projectCreation.teamIds ?? [];
  return (
    <div className="ts-admin">
      <PageHead
        title="Administration de Tasks"
        sub="Réglages pour toute l’organisation. Visible des administrateurs seulement."
      />

      <Panel
        title="Conservation des projets archivés"
        note="Combien de temps un projet archivé reste consultable avant sa purge définitive."
      >
        <div className="ts-radios" role="radiogroup" aria-label="Durée de conservation">
          {[
            ['12', '12 mois', () => setRetention(12)],
            ['24', '24 mois', () => setRetention(24)],
            ['60', '60 mois', () => setRetention(60)],
            ['custom', 'Durée libre', () => setRetention(Number(custom) || 36)],
            ['never', 'Jamais', () => setRetention(null)],
          ].map(([v, label, on]) => (
            <label key={v as string} className={`ts-radio${mode === v ? ' ts-radio--on' : ''}`}>
              <input type="radio" name="retention" checked={mode === v} onChange={on as () => void} />{' '}
              {label as string}
              {v === '24' ? <small>Par défaut</small> : null}
            </label>
          ))}
        </div>
        {mode === 'custom' ? (
          <label className="ts-field">
            <span>Durée libre, en mois</span>
            <input
              className="ts-input"
              type="number"
              min={1}
              value={retention ?? ''}
              onChange={(e) => {
                setCustom(e.target.value);
                setRetention(Number(e.target.value) || null);
              }}
            />
          </label>
        ) : null}
        {wouldPurge ? (
          <Notice tone="warning">
            Avec cette durée, {wouldPurge} projet
            {wouldPurge > 1 ? 's archivés seraient purgés' : ' archivé serait purgé'} à la prochaine purge de
            la nuit.
          </Notice>
        ) : null}
        <Notice>
          Un projet archivé est en lecture seule jusqu’à sa purge. Les projets et tâches actifs ne sont jamais
          purgés. Les tâches ne portent aucune copie des objets des autres applis : la purge ne touche pas
          Drive, Docs ni Chat.
        </Notice>
      </Panel>

      <Panel title="Statuts personnalisés">
        <Toggle
          label="Autoriser les statuts personnalisés par projet"
          hint="Désactivé, tous les projets reviennent aux noms par défaut."
          checked={s.customStatuses}
          onChange={(v) => set('customStatuses', v)}
        />
      </Panel>

      <Panel title="Visibilité des projets" note="Qui voit un projet dans la liste des projets.">
        <div className="ts-radios" role="radiogroup" aria-label="Visibilité des projets">
          {(
            [
              ['everyone', 'Visibles de tous', 'Chaque personne voit les projets et peut les rejoindre'],
              ['invitation', 'Sur invitation', 'Seuls les membres et les groupes invités voient le projet'],
            ] as const
          ).map(([v, label, hint]) => (
            <label key={v} className={`ts-radio${s.projectVisibility === v ? ' ts-radio--on' : ''}`}>
              <input
                type="radio"
                name="visibility"
                checked={s.projectVisibility === v}
                onChange={() => set('projectVisibility', v)}
              />{' '}
              {label}
              <small>{hint}</small>
            </label>
          ))}
        </div>
        <p className="ts-note">Ce réglage s’applique aux projets créés ensuite.</p>
      </Panel>

      <Panel title="Création de projet" note="Qui peut créer un projet.">
        <div className="ts-radios" role="radiogroup" aria-label="Création de projet">
          <label className={`ts-radio${s.projectCreation.who === 'everyone' ? ' ts-radio--on' : ''}`}>
            <input
              type="radio"
              name="creation"
              checked={s.projectCreation.who === 'everyone'}
              onChange={() => set('projectCreation', { who: 'everyone' })}
            />{' '}
            Tout le monde
          </label>
          <label className={`ts-radio${s.projectCreation.who === 'groups' ? ' ts-radio--on' : ''}`}>
            <input
              type="radio"
              name="creation"
              checked={s.projectCreation.who === 'groups'}
              onChange={() => set('projectCreation', { who: 'groups', teamIds: groupIds })}
            />{' '}
            Certains groupes seulement
            <small>Les groupes ID choisis ci-dessous</small>
          </label>
        </div>
        {s.projectCreation.who === 'groups' ? (
          <fieldset className="ts-field">
            <legend>Groupes autorisés</legend>
            {teams.map((t) => (
              <label key={t.id} className="ts-check">
                <input
                  type="checkbox"
                  checked={groupIds.includes(t.id)}
                  onChange={(e) =>
                    set('projectCreation', {
                      who: 'groups',
                      teamIds: e.target.checked ? [...groupIds, t.id] : groupIds.filter((x) => x !== t.id),
                    })
                  }
                />{' '}
                {t.name}
              </label>
            ))}
            <small className="ts-note">
              Les groupes viennent d’ID. Les autres personnes demandent un projet à un membre de ces groupes.
            </small>
          </fieldset>
        ) : null}
      </Panel>

      <Panel
        title="Modèles de l’organisation"
        note="Disponibles pour tous les chefs de projet, avec échéances relatives."
      >
        <table className="ts-table">
          <thead>
            <tr>
              <th scope="col">Modèle</th>
              <th scope="col">Sert à</th>
              <th scope="col">Utilisé</th>
            </tr>
          </thead>
          <tbody>
            {(templates.data ?? [])
              .filter((t) => t.scope === 'organization')
              .map((t) => (
                <tr key={t.id}>
                  <th scope="row">{t.name}</th>
                  <td>
                    {t.appliedBy === 'people.employee.joined'
                      ? 'People, à l’arrivée'
                      : t.appliedBy === 'people.employee.left'
                        ? 'People, au départ'
                        : 'Nouveau projet'}
                  </td>
                  <td>{t.usedCount} fois</td>
                </tr>
              ))}
          </tbody>
        </table>
        <Link className="tk-btn" to="/templates">
          Gérer les modèles
        </Link>
      </Panel>

      <Panel title="Applis liées proposées" note="Ce que la création d’un projet propose de relier.">
        <Toggle
          label="Proposer un canal Chat à la création du projet"
          hint="Un canal avec les membres du projet, qui reçoit les annonces de tâches. Demande que Chat soit actif."
          checked={s.offerChatChannel}
          onChange={(v) => set('offerChatChannel', v)}
        />
        <Toggle
          label="Proposer un dossier Drive à la création du projet"
          hint="Un dossier aux droits de l’équipe, lié depuis la page du projet. Demande que Drive soit actif."
          checked={s.offerDriveFolder}
          onChange={(v) => set('offerDriveFolder', v)}
        />
      </Panel>

      <Panel
        title="Départs"
        note="À la sortie d’une personne dans People, ses tâches ouvertes passent à son manager."
      >
        <Toggle
          label="Réassigner automatiquement les tâches ouvertes au manager"
          hint="La liste des tâches réassignées est envoyée au manager. Sans People, l’administrateur réassigne à la main."
          checked={s.handoverOnDeparture}
          onChange={(v) => set('handoverOnDeparture', v)}
        />
        {(handovers.data?.items ?? []).length ? (
          <table className="ts-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">De</th>
                <th scope="col">Vers</th>
                <th scope="col">Tâches</th>
              </tr>
            </thead>
            <tbody>
              {(handovers.data?.items ?? []).map((h) => (
                <tr key={h.id}>
                  <td>{fmtMoment(h.at)}</td>
                  <td>{nameOf(h.fromUserId)}</td>
                  <td>{nameOf(h.toUserId)}</td>
                  <td>
                    {h.count}{' '}
                    <Pill>
                      {{ departure: 'départ', disabled: 'compte désactivé', admin: 'à la main' }[h.reason] ??
                        h.reason}
                    </Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <div className="ts-pair">
          <PersonSelect
            label="Réaffecter les tâches de"
            value={hand.from}
            onChange={(v) => setHand({ ...hand, from: v })}
            none="Réaffecter les tâches de…"
          />
          <PersonSelect
            label="Vers"
            value={hand.to}
            onChange={(v) => setHand({ ...hand, to: v })}
            none="Vers…"
          />
        </div>
        <button type="button" className="tk-btn" disabled={!hand.from || !hand.to} onClick={handOver}>
          Réaffecter à la main
        </button>
      </Panel>

      <Panel
        title="Comptes désactivés"
        note="Les tâches d’un compte désactivé sont retirées de sa file et listées au chef de projet, qui les réassigne."
      >
        <Toggle
          label="Prévenir le chef de projet quand un compte désactivé laisse des tâches"
          hint="Les tâches ne sont pas réassignées toutes seules : le chef de projet décide."
          checked={s.notifyOnDisabledAccounts}
          onChange={(v) => set('notifyOnDisabledAccounts', v)}
        />
        {(handovers.data?.pendingDisabled ?? []).length ? (
          <table className="ts-table">
            <thead>
              <tr>
                <th scope="col">Compte</th>
                <th scope="col">Désactivé le</th>
                <th scope="col">Tâches ouvertes</th>
                <th scope="col">Listées à</th>
              </tr>
            </thead>
            <tbody>
              {(handovers.data?.pendingDisabled ?? []).map((d) => (
                <tr key={d.userId}>
                  <th scope="row">{nameOf(d.userId)}</th>
                  <td>{d.disabledAt ? fmtMoment(d.disabledAt) : ''}</td>
                  <td>{d.openTasks}</td>
                  <td>{(d.projectOwnerIds ?? []).map(nameOf).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </Panel>

      <Panel
        title={
          <>
            Invités externes <Pill>V2</Pill>
          </>
        }
      >
        <Toggle
          label="Autoriser l’assignation à des invités externes"
          hint="Disponible en V2."
          checked={false}
          onChange={() => undefined}
        />
      </Panel>
      <Panel
        title={
          <>
            Import depuis Microsoft Planner <Pill>V2</Pill>
          </>
        }
      >
        <button type="button" className="tk-btn" disabled>
          Choisir un export Planner
        </button>{' '}
        <span className="ts-note">Disponible en V2.</span>
      </Panel>

      <div className="ts-savebar">
        <button type="button" className="tk-btn tk-btn--primary" onClick={save}>
          Enregistrer les réglages
        </button>
        {saved ? <span role="status">Réglages enregistrés.</span> : null}
        <ErrorLine error={error} />
      </div>

      <Panel title="Journal" note="Derniers événements de Tasks.">
        <table className="ts-table">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Événement</th>
              <th scope="col">Par</th>
            </tr>
          </thead>
          <tbody>
            {(audit.data?.items ?? []).map((a) => (
              <tr key={a.id}>
                <td>{fmtMoment(a.at)}</td>
                <td>{AUDIT_LABEL[a.type] ?? a.type}</td>
                <td>{a.actorId === 'system' ? 'Système' : nameOf(a.actorId)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="ts-note">
          Création, assignation, changement de droits et suppression sont écrits dans le journal d’audit
          commun de Home.
        </p>
      </Panel>
    </div>
  );
}

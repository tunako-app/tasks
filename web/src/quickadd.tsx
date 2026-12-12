import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { errorText, fmtDay, Pill, useNames, useProjects, useTasksApi } from './lib';

interface Parsed {
  title: string;
  dueOn: string | null;
  dueTime: string | null;
  assigneeId: string | null;
  projectId: string | null;
  priority: string | null;
  ambiguous: Array<{ token: string; candidates: Array<{ id: string; name: string }> }>;
}

/**
 * The quick-add line: "Relancer Verdier demain @Karim #Chantier Verdier 2027". The server reads it (one parser for
 * the web, the phone and Chat), the screen shows what was recognised, Enter creates the task.
 */
export function QuickAdd({
  projectId,
  sectionId,
  placeholder = 'Ajouter une tâche',
  onCreated,
  compact,
}: {
  projectId?: string;
  sectionId?: string;
  placeholder?: string;
  onCreated?: () => void;
  compact?: boolean;
}) {
  const api = useTasksApi();
  const qc = useQueryClient();
  const { nameOf } = useNames();
  const projects = useProjects().data?.items ?? [];
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!text.trim()) return setParsed(null);
    const timer = setTimeout(() => {
      api.send<Parsed>('POST', '/api/tasks/parse', { text }).then(setParsed, () => setParsed(null));
    }, 250);
    return () => clearTimeout(timer);
  }, [text, api]);

  async function create() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const p = parsed ?? (await api.send<Parsed>('POST', '/api/tasks/parse', { text }));
      await api.send('POST', '/api/tasks', {
        title: p.title || text.trim(),
        ...(p.dueOn ? { dueOn: p.dueOn } : {}),
        ...(p.dueTime ? { dueTime: p.dueTime } : {}),
        ...(p.assigneeId ? { assigneeId: p.assigneeId } : {}),
        ...(p.priority ? { priority: p.priority } : {}),
        projectId: p.projectId ?? projectId ?? undefined,
        ...(p.projectId && p.projectId !== projectId ? {} : sectionId ? { sectionId } : {}),
      });
      setText('');
      setParsed(null);
      await qc.invalidateQueries({ queryKey: ['tasks'] });
      onCreated?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const project = parsed?.projectId ? projects.find((p) => p.id === parsed.projectId) : null;
  return (
    <div className={`ts-quick${compact ? ' ts-quick--compact' : ''}`}>
      <div className="ts-quick__line">
        <span aria-hidden="true">+</span>
        <input
          className="ts-quick__input"
          aria-label={placeholder}
          placeholder={placeholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && create()}
        />
        {!compact ? (
          <span className="ts-quick__hint">
            Appuyez sur <kbd>Entrée</kbd> pour créer
          </span>
        ) : null}
      </div>
      {parsed && !compact ? (
        <div className="ts-quick__read" aria-live="polite">
          <span>Reconnu :</span>
          <Pill tone="info">Titre {parsed.title}</Pill>
          {parsed.dueOn ? (
            <Pill tone="info">
              Échéance {fmtDay(parsed.dueOn)}
              {parsed.dueTime ? ` ${parsed.dueTime.replace(':', ' h ')}` : ''}
            </Pill>
          ) : null}
          {parsed.assigneeId ? <Pill tone="info">Responsable {nameOf(parsed.assigneeId)}</Pill> : null}
          {project ? <Pill tone="info">Projet {project.name}</Pill> : null}
          {parsed.priority ? <Pill tone="info">Priorité {parsed.priority}</Pill> : null}
          {parsed.ambiguous.map((a) => (
            <Pill key={a.token} tone="warning">
              {a.token} : {a.candidates.map((c) => c.name).join(' ou ')}
            </Pill>
          ))}
        </div>
      ) : null}
      {error ? (
        <p className="tk-error" role="alert">
          {errorText(error)}
        </p>
      ) : null}
    </div>
  );
}

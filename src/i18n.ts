// The few sentences the server writes itself (to do items, cards, handover lines). French is the default;
// an `Accept-Language: en` asks for English. Everything else on screen is the web's.
export type Lang = 'fr' | 'en';

export const langOf = (header?: string): Lang => (header?.toLowerCase().startsWith('en') ? 'en' : 'fr');

/** A calendar day as a person reads it ("14 décembre 2026"), never the ISO form. UTC so the day never shifts. */
export function day(lang: Lang, iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(d);
}

const TEXT = {
  done: { fr: 'Marquer comme fait', en: 'Mark as done' },
  open: { fr: 'Ouvrir', en: 'Open' },
  cardTask: { fr: 'Tâche', en: 'Task' },
  cardProject: { fr: 'Projet', en: 'Project' },
  due: { fr: (d: string) => `échéance ${day('fr', d)}`, en: (d: string) => `due ${day('en', d)}` },
  tasksCount: {
    fr: (n: number, done: number) => `${done} sur ${n} tâches terminées`,
    en: (n: number, done: number) => `${done} of ${n} tasks done`,
  },
  reassign: {
    fr: (n: number, who: string, project: string) =>
      `${n} ${n > 1 ? 'tâches' : 'tâche'} de ${who} à réaffecter dans ${project}`,
    en: (n: number, who: string, project: string) =>
      `${n} task${n > 1 ? 's' : ''} of ${who} to reassign in ${project}`,
  },
  arrivalProject: { fr: (name: string) => `Arrivée ${name}`, en: (name: string) => `Arrival ${name}` },
  departureProject: { fr: (name: string) => `Départ ${name}`, en: (name: string) => `Departure ${name}` },
} as const;

type Key = keyof typeof TEXT;
export function tr<K extends Key>(lang: Lang, key: K): (typeof TEXT)[K]['fr'] {
  return TEXT[key][lang] as (typeof TEXT)[K]['fr'];
}

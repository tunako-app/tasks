import { describe, expect, it } from 'vitest';
import { parseQuickAdd } from './quickadd';

// 2026-12-12 is a Saturday.
const TODAY = '2026-12-12';
const parse = (s: string) => parseQuickAdd(s, TODAY);

describe('quick add', () => {
  it('reads the example of the mockup', () => {
    expect(parse('Relancer Verdier pour la pose demain @Karim #Chantier Verdier 2027')).toEqual({
      title: 'Relancer Verdier pour la pose',
      dueOn: '2026-12-13',
      dueTime: null,
      priority: null,
      people: ['Karim'],
      project: 'Chantier Verdier 2027',
    });
  });

  it('keeps a plain title untouched', () => {
    const r = parse('Ranger le dossier des devis');
    expect(r.title).toBe('Ranger le dossier des devis');
    expect(r.dueOn).toBeNull();
    expect(r.people).toEqual([]);
    expect(r.project).toBeNull();
  });

  it.each([
    ['aujourd’hui', '2026-12-12'],
    ["aujourd'hui", '2026-12-12'],
    ['demain', '2026-12-13'],
    ['après-demain', '2026-12-14'],
    ['dans 3 jours', '2026-12-15'],
    ['dans 2 semaines', '2026-12-26'],
    ['dans 1 mois', '2027-01-12'],
    ['lundi', '2026-12-14'],
    ['samedi', '2026-12-19'],
    ['vendredi prochain', '2026-12-18'],
    ['17 décembre', '2026-12-17'],
    ['3 janvier', '2027-01-03'],
    ['le 1er février 2028', '2028-02-01'],
    ['17/12', '2026-12-17'],
    ['5/12', '2027-12-05'],
    ['17/12/2026', '2026-12-17'],
    ['2026-12-31', '2026-12-31'],
  ])('reads the date "%s"', (phrase, expected) => {
    const r = parse(`Appeler ${phrase}`);
    expect(r.dueOn).toBe(expected);
    expect(r.title).toBe('Appeler');
  });

  it('reads a time', () => {
    expect(parse('Appeler Morel demain à 17h')).toMatchObject({
      dueOn: '2026-12-13',
      dueTime: '17:00',
      title: 'Appeler Morel',
    });
    expect(parse('Point lundi 9h30')).toMatchObject({ dueTime: '09:30', title: 'Point' });
    expect(parse('Point demain 14:05')).toMatchObject({ dueTime: '14:05' });
  });

  it('does not take a number in the title for a time', () => {
    const r = parse('Commander 12 vis');
    expect(r.dueTime).toBeNull();
    expect(r.title).toBe('Commander 12 vis');
  });

  it('refuses an impossible date and leaves none', () => {
    expect(parse('Payer 31/02').dueOn).toBeNull();
  });

  it('reads several people and a priority', () => {
    const r = parse('Valider le plan @Karim @Thomas !urgent');
    expect(r.people).toEqual(['Karim', 'Thomas']);
    expect(r.priority).toBe('urgent');
    expect(r.title).toBe('Valider le plan');
  });

  it('stops a project name at the next token', () => {
    const r = parse('Envoyer le devis #Devis 2026 @Karim');
    expect(r.project).toBe('Devis 2026');
    expect(r.people).toEqual(['Karim']);
    expect(r.title).toBe('Envoyer le devis');
  });

  it('understands the English words too', () => {
    expect(parse('Call tomorrow')).toMatchObject({ dueOn: '2026-12-13', title: 'Call' });
  });
});

/**
 * Tests unitaires du calendrier de travail et du calcul en JOURS OUVRES
 * (jours-ouvres.ts — module pur, sans base de données).
 * Scénarios exigés (§8 de la demande) :
 *   - dossier traité en 1 jour ouvré / 2 jours ouvrés ;
 *   - dossier traversant un week-end (le week-end ne compte pas) ;
 *   - dossier traversant un jour férié (exclu du calendrier) ;
 *   - dossier suspendu puis repris (suspensions déduites en temps ouvré) ;
 *   - fuseaux horaires : frontières de jour au fuseau plateforme (+03 fixe) ;
 *   - calendrier configurable (samedi travaillé, minutes/jour différents).
 */

import { describe, it, expect } from 'vitest';
import {
  MoteurJoursOuvres, tempsActifOuvreMinutes, joursOuvres,
  isoLocal, jourSemaineIso, calendrierDepuisConfig, joursFeriesDepuisLignes,
  joursTravaillesDepuisChaine, CALENDRIER_DEFAUT, type CalendrierOuvre,
} from './jours-ouvres';

const MIN = 60_000;
const MS_JOUR = 86_400_000;

// 2026-06-01 est un LUNDI ; 2026-06-05 vendredi ; 2026-06-08 lundi.
const LUNDI = new Date('2026-06-01T08:00:00Z'); // 11:00 heure locale
const VENDREDI_16H = new Date('2026-06-05T13:00:00Z'); // 16:00 heure locale
const LUNDI_SUIVANT_10H = new Date('2026-06-08T07:00:00Z'); // 10:00 heure locale

function calendrierAvecFeries(datesIso: string[], joursTravailles: number[] = [1, 2, 3, 4, 5], minutes = 480): CalendrierOuvre {
  return {
    joursTravailles,
    joursFeries: new Set(datesIso),
    minutesParJourOuvre: minutes,
  };
}

describe('conventions de jours locaux (fuseau plateforme +03 fixe)', () => {
  it('isoLocal et jour de la semaine ISO', () => {
    expect(isoLocal(LUNDI)).toBe('2026-06-01');
    expect(jourSemaineIso(0)).toBe(4); // 1970-01-01 = jeudi
    // 2026-06-01 : lundi → index du jour = floor((08:00Z+3h)/24h) depuis 1970
    const idx = Math.floor((LUNDI.getTime() + 3 * 3_600_000) / MS_JOUR);
    expect(jourSemaineIso(idx)).toBe(1);
    expect(jourSemaineIso(idx + 5)).toBe(6); // samedi
    expect(jourSemaineIso(idx + 6)).toBe(7); // dimanche
  });

  it('joursTravaillesDepuisChaine déduplique et trie', () => {
    expect(joursTravaillesDepuisChaine('5,1,3,3')).toEqual([1, 3, 5]);
    expect(joursTravaillesDepuisChaine('1,2,3,4,5')).toEqual([1, 2, 3, 4, 5]);
  });

  it('joursFeriesDepuisLignes ignore les désactivés', () => {
    const set = joursFeriesDepuisLignes([
      { date: new Date('2026-06-29T00:00:00Z'), actif: true },
      { date: new Date('2026-06-26T00:00:00Z'), actif: false },
    ]);
    expect(set.has('2026-06-29')).toBe(true);
    expect(set.has('2026-06-26')).toBe(false);
  });
});

describe('minutesOuvreesEntre — jours ouvrés élémentaires', () => {
  it('un dossier traité en 1 jour ouvré (24 h lundi → mardi ouvrés = 1 j ouvré)', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    const minutes = m.minutesOuvreesEntre(LUNDI, new Date(LUNDI.getTime() + 24 * 60 * MIN));
    expect(joursOuvres(minutes, CALENDRIER_DEFAUT)).toBe(1);
  });

  it('un dossier traité en 2 jours ouvrés (48 h lundi → mercredi = 2 j ouvrés)', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    const minutes = m.minutesOuvreesEntre(LUNDI, new Date(LUNDI.getTime() + 48 * 60 * MIN));
    expect(joursOuvres(minutes, CALENDRIER_DEFAUT)).toBe(2);
  });

  it('un dossier traité en 3 jours ouvrés (72 h = 3 j ouvrés, tous ouvrés)', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    const minutes = m.minutesOuvreesEntre(LUNDI, new Date(LUNDI.getTime() + 72 * 60 * MIN));
    expect(joursOuvres(minutes, CALENDRIER_DEFAUT)).toBe(3);
  });

  it('une demi-journée intra-journée reste fractionnaire (12 h = 0,5 j ouvré)', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    const minutes = m.minutesOuvreesEntre(LUNDI, new Date(LUNDI.getTime() + 12 * 60 * MIN));
    expect(joursOuvres(minutes, CALENDRIER_DEFAUT)).toBe(0.5);
  });
});

describe('week-ends et jours fériés exclus', () => {
  it('dossier traversant un week-end : vendredi 16:00 → lundi 10:00 = 0,75 j ouvré', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    // Vendredi 16:00 → 24:00 = 8 h = 1/3 de journée ; lundi 00:00 → 10:00 = 10/24.
    // Vendredi : 8/24 × 480 = 160 ; lundi : 10/24 × 480 = 200 ; week-end : 0.
    const minutes = m.minutesOuvreesEntre(VENDREDI_16H, LUNDI_SUIVANT_10H);
    expect(minutes).toBeCloseTo(360, 0);
    expect(joursOuvres(minutes, CALENDRIER_DEFAUT)).toBe(0.75);
  });

  it('dossier traversant un jour férié : la journée fériée ne compte pas', () => {
    // Mardi 2026-06-02 férié : lundi 11:00 locale → mardi 11:00 locale
    // = 260 min ouvrées (lundi seulement) au lieu de 480 (1 j ouvré).
    const cal = calendrierAvecFeries(['2026-06-02']);
    const m = new MoteurJoursOuvres(cal);
    const minutes = m.minutesOuvreesEntre(LUNDI, new Date(LUNDI.getTime() + 24 * 60 * MIN));
    expect(minutes).toBeCloseTo(260, 0);
    expect(joursOuvres(minutes, cal)).toBe(0.54); // 260/480 = 0,5417 → 0,54
  });

  it('une semaine complète lundi 11:00 → lundi suivant 11:00 = 5 j ouvrés', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    const minutes = m.minutesOuvreesEntre(LUNDI, new Date(LUNDI.getTime() + 7 * MS_JOUR));
    // Lun 13/24×480=260 + Mar–Ven 4×480=1920 + week-end 0 + Lun suivant 11/24×480=220 → 2400
    expect(minutes).toBeCloseTo(2400, 0);
    expect(joursOuvres(minutes, CALENDRIER_DEFAUT)).toBe(5); // 7 jours écoulés, 5 jours ouvrés
  });

  it('calendrier configurable : samedi travaillé compte comme jour ouvré', () => {
    const cal = calendrierAvecFeries([], [1, 2, 3, 4, 5, 6]);
    const m = new MoteurJoursOuvres(cal);
    // Vendredi 16:00 → lundi 10:00 : vendredi 160 + SAMEDI 480 + lundi 200
    const minutes = m.minutesOuvreesEntre(VENDREDI_16H, LUNDI_SUIVANT_10H);
    expect(minutes).toBeCloseTo(840, 0);
    expect(joursOuvres(minutes, cal)).toBe(1.75);
  });

  it('calendrier configurable : minutes par jour différentes (240 = 4 h/jour)', () => {
    const cal = calendrierAvecFeries([], [1, 2, 3, 4, 5], 240);
    const m = new MoteurJoursOuvres(cal);
    const minutes = m.minutesOuvreesEntre(LUNDI, new Date(LUNDI.getTime() + 24 * 60 * MIN));
    expect(minutes).toBeCloseTo(240, 0);
    expect(joursOuvres(minutes, cal)).toBe(1); // 1 jour ouvré de 4 h
  });
});

describe('suspensions déduites en temps ouvré', () => {
  it('dossier suspendu puis repris : la suspension couvrant un week-end ne compte pas', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    // Traitement lundi 11:00 (locale) → lundi suivant 11:00 (5 j ouvrés bruts = 2400 min),
    // suspendu du mardi 11:00 locale au vendredi 11:00 locale :
    //   mar [11:00→24:00] 13/24×480=260 + mer 480 + jeu 480 + ven [00:00→11:00] 220 = 1440 min ouvrées (3 j ouvrés)
    const suspenduA = new Date(LUNDI.getTime() + MS_JOUR);
    const reprisA = new Date(LUNDI.getTime() + 4 * MS_JOUR);
    const actif = tempsActifOuvreMinutes(
      m,
      { dateAffectation: LUNDI, dateDebut: LUNDI, dateFin: new Date(LUNDI.getTime() + 7 * MS_JOUR) },
      [{ suspenduA, reprisA, motif: 'Attente pièce' }],
      new Date(LUNDI.getTime() + 7 * MS_JOUR),
    );
    expect(actif).toBeCloseTo(960, 0); // 2400 − 1440 = 960 min ouvrées
    expect(joursOuvres(actif, CALENDRIER_DEFAUT)).toBe(2); // 2 j ouvrés actifs
  });

  it('une suspension ouverte (reprisA null) est déduite jusqu\u2019à la fin de mesure', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    const finMesure = new Date(LUNDI.getTime() + 24 * 60 * MIN);
    const actif = tempsActifOuvreMinutes(
      m,
      { dateAffectation: LUNDI, dateDebut: LUNDI, dateFin: null },
      [{ suspenduA: new Date(LUNDI.getTime() + 6 * 60 * MIN), reprisA: null, motif: 'Validation externe' }],
      finMesure,
    );
    // 480 min ouvrées au total − [6 h après LUNDI → fin de mesure] :
    // suspension de 18 h → 18/24×480 = 360 min ouvrées déduites
    expect(actif).toBeCloseTo(480 - 360, 0);
    expect(joursOuvres(actif, CALENDRIER_DEFAUT)).toBe(0.25); // 120/480
  });

  it('le temps actif ouvré n\u2019est jamais négatif (suspension couvrant tout)', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    const actif = tempsActifOuvreMinutes(
      m,
      { dateAffectation: LUNDI, dateDebut: LUNDI, dateFin: new Date(LUNDI.getTime() + 24 * 60 * MIN) },
      [{ suspenduA: LUNDI, reprisA: null, motif: 'Total' }],
      new Date(LUNDI.getTime() + 24 * 60 * MIN),
    );
    expect(actif).toBe(0);
  });
});

describe('fuseau horaire : frontière de jour locale (+03)', () => {
  it('22:00 → 02:00 locale traverse minuit : fractions sur deux jours ouvrés', () => {
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    const debut = new Date('2026-06-01T19:00:00Z'); // 22:00 locale lundi
    const fin = new Date('2026-06-01T23:00:00Z');   // 02:00 locale mardi
    // lundi 2 h (2/24×480=40) + mardi 2 h (40) = 80 min ouvrées
    const minutes = m.minutesOuvreesEntre(debut, fin);
    expect(minutes).toBeCloseTo(80, 0);
    expect(joursOuvres(minutes, CALENDRIER_DEFAUT)).toBe(0.17); // 80/480 = 0,1667
  });

  it('22:00 → 02:00 avec mardi férié : seul le lundi compte', () => {
    const cal = calendrierAvecFeries(['2026-06-02']);
    const m = new MoteurJoursOuvres(cal);
    const debut = new Date('2026-06-01T19:00:00Z');
    const fin = new Date('2026-06-01T23:00:00Z');
    const minutes = m.minutesOuvreesEntre(debut, fin);
    expect(minutes).toBeCloseTo(40, 0);
    expect(joursOuvres(minutes, cal)).toBe(0.08);
  });
});

describe('calendrierDepuisConfig (miroir de la configuration en base)', () => {
  it('normalise une configuration DB avec fériés actifs', () => {
    const cal = calendrierDepuisConfig(
      { joursTravailles: '1,2,3,4,5', minutesParJourOuvre: 480 },
      [{ date: new Date('2026-06-26T00:00:00Z'), actif: true }],
    );
    expect(cal.joursTravailles).toEqual([1, 2, 3, 4, 5]);
    expect(cal.minutesParJourOuvre).toBe(480);
    expect(cal.joursFeries.has('2026-06-26')).toBe(true);
  });
});

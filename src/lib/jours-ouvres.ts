/**
 * jours-ouvres.ts — Calendrier de travail et mesure du temps OUVRÉ du module KPI.
 * ────────────────────────────────────────────────────────────────────────────
 * Bascule « délais cibles en jours ouvrés » (demande du 28/12/2026) :
 *   - le calendrier de travail est CONFIGURABLE (jours travaillés de la
 *     semaine + jours fériés + minutes ouvrées d'une journée complète) ;
 *   - les samedis, dimanches et jours fériés NON travaillés par l'entreprise
 *     ne consomment AUCUN temps ouvré ;
 *   - les périodes de suspension sont déduites (également mesurées en temps
 *     ouvré — déduire une suspension ne peut jamais rendre le temps actif
 *     négatif) ;
 *   - le temps de traitement de chaque service et de chaque collaborateur est
 *     mesuré séparément (les périodes de responsabilité restent attribuées à
 *     leur titulaire — règle du moteur kpi-performance inchangée).
 *
 * UNITÉ TECHNIQUE INTERNE : MINUTES OUVREES (précision conservée pour les
 * moyennes ; conversion en jours ouvrés appliquée UNE SEULE FOIS en fin
 * d'agrégation — même règle que l'ancienne conversion ms → jours). 1 jour
 * ouvré = minutesParJourOuvre minutes ouvrées (480 = 8 h par défaut).
 *
 * MODÈLE TEMPOREL : chaque jour travaillé s'écoule uniformément — une journée
 * complète (00:00 → 24:00 locale) vaut minutesParJourOuvre minutes ouvrées,
 * une fraction de journée vaut sa fraction proportionnelle (un dossier ouvert
 * vendredi 16:00 et clôturé lundi 10:00 = 8/24 + 10/24 = 0,75 jour ouvré :
 * le week-end ne compte pas). Le fuseau plateforme est Indian/Antananarivo
 * (UTC+3 FIXE, sans heure d'été) — même convention que cleMois du moteur et
 * les requêtes SQL AT TIME ZONE 'Indian/Antananarivo'.
 *
 * PERFORMANCE : agrégation KPI jusqu'à 150 000 étapes sur des périodes de
 * plusieurs années → les minutes ouvrées se calculent en O(1) par appel via
 * un préfixe cumulé de jours ouvrés (MoteurJoursOuvres), construit paresseuse-
 * ment sur l'étendue réellement demandée et étendu automatiquement.
 *
 * Ce module est PUR (aucune dépendance Prisma/base) : testable unitairement.
 */

// ─── Types ───────────────────────────────────────────────────────────────────

/** Calendrier de travail (miroir de la configuration CalendrierKpi + JourFerie). */
export interface CalendrierOuvre {
  /** Jours travaillés de la semaine — ISO : 1 = lundi … 7 = dimanche. */
  joursTravailles: number[];
  /** Dates fériées actives au format 'YYYY-MM-DD' (fuseau plateforme). */
  joursFeries: Set<string>;
  /** Minutes ouvrées d'une journée complète (480 = 8 h). */
  minutesParJourOuvre: number;
}

/** Calendrier par défaut : lundi au vendredi, 8 h/jour, aucun férié posé. */
export const CALENDRIER_DEFAUT: CalendrierOuvre = {
  joursTravailles: [1, 2, 3, 4, 5],
  joursFeries: new Set<string>(),
  minutesParJourOuvre: 480,
};

/** Décalage horaire plateforme (Indian/Antananarivo, UTC+3 fixe) — heures. */
export const DECALAGE_FUSEAU_HEURES = 3;
const MS_JOUR = 86_400_000;
const DECALAGE_MS = DECALAGE_FUSEAU_HEURES * 3_600_000;

/** Arrondi d'affichage à 2 décimales (module KPI — même règle que round2). */
export function roundJours(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

// ─── Jours locaux (fuseau plateforme, +3 fixe) ──────────────────────────────

/** Index du jour LOCAL d'un instant : jours écoulés depuis 1970-01-01 local. */
function jourLocalIndex(t: number): number {
  return Math.floor((t + DECALAGE_MS) / MS_JOUR);
}

/** Instant (UTC) du début du jour local d'index idx. */
function debutJourLocalMs(idx: number): number {
  return idx * MS_JOUR - DECALAGE_MS;
}

/** Date locale 'YYYY-MM-DD' d'un instant (fuseau plateforme). */
export function isoLocal(d: Date): string {
  return new Date(d.getTime() + DECALAGE_MS).toISOString().slice(0, 10);
}

/** Jour de la semaine ISO (1 = lundi … 7 = dimanche) d'un jour local. */
export function jourSemaineIso(indexJour: number): number {
  // 1970-01-01 (index 0) était un jeudi (ISO 4).
  return ((((indexJour + 3) % 7) + 7) % 7) + 1;
}

/** Analyse 'YYYY-MM-DD' → instant UTC minuit du jour local correspondant. */
export function dateDepuisIsoLocal(iso: string): Date {
  return new Date(Date.parse(`${iso}T00:00:00Z`) - DECALAGE_MS);
}

/** Construit le Set des dates fériées depuis des lignes JourFerie (DATE UTC). */
export function joursFeriesDepuisLignes(
  lignes: { date: Date; actif: boolean }[],
): Set<string> {
  const set = new Set<string>();
  for (const l of lignes) {
    if (!l.actif) continue;
    // Colonne @db.Date : minuit UTC exact → la date calendaire est l'ISO UTC.
    set.add(l.date.toISOString().slice(0, 10));
  }
  return set;
}

/** Jours travaillés depuis la chaîne CalendrierKpi ("1,2,3,4,5"). */
export function joursTravaillesDepuisChaine(chaine: string): number[] {
  const jours = chaine
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7);
  return [...new Set(jours)].sort((a, b) => a - b);
}

/** Normalise une configuration (DB ou défaut) en CalendrierOuvre. */
export function calendrierDepuisConfig(
  config: { joursTravailles: string; minutesParJourOuvre: number },
  feries: { date: Date; actif: boolean }[],
): CalendrierOuvre {
  const jours = joursTravaillesDepuisChaine(config.joursTravailles);
  const minutes = Math.max(1, Math.floor(config.minutesParJourOuvre));
  return {
    joursTravailles: jours.length > 0 ? jours : [...CALENDRIER_DEFAUT.joursTravailles],
    joursFeries: joursFeriesDepuisLignes(feries),
    minutesParJourOuvre: minutes,
  };
}

// ─── Moteur de mesure (préfixe cumulé — O(1) par appel) ─────────────────────

export class MoteurJoursOuvres {
  private readonly cal: CalendrierOuvre;
  /** Index du premier jour couvert par le préfixe. */
  private base = 0;
  /** prefix[i] = nombre de jours ouvrés parmi les jours [base, base+i). */
  private prefix: number[] = [0];
  /** Mémo du statut ouvré par jour (index local). */
  private ouvreMemo = new Map<number, boolean>();

  constructor(cal: CalendrierOuvre) {
    this.cal = cal;
    // Base paresseuse : jour local courant — le préfixe s'étend au fur et à
    // mesure (avant/arrière) selon l'étendue réellement demandée.
    this.base = jourLocalIndex(Date.now());
    this.prefix = [0];
  }

  /** Le jour local d'index idx est-il ouvré (semaine + fériés) ? */
  private estOuvre(idx: number): boolean {
    const memo = this.ouvreMemo.get(idx);
    if (memo !== undefined) return memo;
    const iso = new Date(debutJourLocalMs(idx) + DECALAGE_MS).toISOString().slice(0, 10);
    const estJourSemaine = this.cal.joursTravailles.includes(jourSemaineIso(idx));
    const ouvre = estJourSemaine && !this.cal.joursFeries.has(iso);
    this.ouvreMemo.set(idx, ouvre);
    return ouvre;
  }

  /** Étend le préfixe cumulé pour couvrir le jour local idx (deux sens). */
  private assurer(idx: number): void {
    if (idx >= this.base + this.prefix.length) {
      for (let j = this.base + this.prefix.length; j <= idx + 1; j++) {
        this.prefix.push(this.prefix[this.prefix.length - 1] + (this.estOuvre(j - 1) ? 1 : 0));
      }
    } else if (idx < this.base) {
      // Extension vers le passé : reconstruction depuis une nouvelle base.
      const nouvelleBase = idx - 1;
      const reconstruit: number[] = [0];
      for (let j = nouvelleBase + 1; j <= this.base + this.prefix.length; j++) {
        reconstruit.push(reconstruit[reconstruit.length - 1] + (this.estOuvre(j - 1) ? 1 : 0));
      }
      this.base = nouvelleBase;
      this.prefix = reconstruit;
    }
  }

  /** Nombre de jours ouvrés dans [a, b) (index locaux, a < b). */
  private compteOuvres(a: number, b: number): number {
    this.assurer(b);
    return this.prefix[b - this.base] - this.prefix[a - this.base];
  }

  /**
   * Minutes OUVREES écoulées entre deux instants (fin exclusive) : les jours
   * non ouvrés (week-end de l'entreprise, fériés) ne consomment rien ; les
   * journées ouvrées s'écoulent proportionnellement (journée complète =
   * minutesParJourOuvre minutes ouvrées).
   */
  minutesOuvreesEntre(debut: Date, fin: Date): number {
    const t0 = debut.getTime();
    const t1 = fin.getTime();
    if (t1 <= t0) return 0;
    const jourA = jourLocalIndex(t0);
    const jourB = jourLocalIndex(t1 - 1); // dernier jour touché
    this.assurer(jourA);
    this.assurer(jourB);
    const complet = this.cal.minutesParJourOuvre;
    let total = 0;
    // Fraction du jour de départ : [t0, début du jour suivant)
    const finJourA = debutJourLocalMs(jourA + 1);
    if (this.estOuvre(jourA)) {
      total += (Math.min(t1, finJourA) - t0) / MS_JOUR * complet;
    }
    if (jourB > jourA) {
      // Jours complets intermédiaires [jourA+1, jourB)
      total += this.compteOuvres(jourA + 1, jourB) * complet;
      // Fraction du jour final : [début du jour jourB, t1)
      const debutJourB = debutJourLocalMs(jourB);
      if (this.estOuvre(jourB)) {
        total += ((t1 - debutJourB) / MS_JOUR) * complet;
      }
    }
    return total;
  }
}

/**
 * Temps ACTIF OUVRÉ d'une étape (miroir exact de tempsActifMs, en minutes
 * ouvrées) : [dateDebut ?? dateAffectation → dateFin ?? finMesure], borné à
 * finMesure, MOINS les fenêtres de suspension intersectées.
 */
export function tempsActifOuvreMinutes(
  moteur: MoteurJoursOuvres,
  dates: { dateAffectation: Date; dateDebut: Date | null; dateFin: Date | null },
  suspensions: Array<{ suspenduA: Date; reprisA: Date | null; motif?: string }>,
  finMesure: Date,
): number {
  const debut = (dates.dateDebut ?? dates.dateAffectation).getTime();
  const fin = Math.min((dates.dateFin ?? finMesure).getTime(), finMesure.getTime());
  if (fin <= debut) return 0;
  const bornes = { debut: new Date(debut), fin: new Date(fin) };
  let actif = moteur.minutesOuvreesEntre(bornes.debut, bornes.fin);
  for (const s of suspensions) {
    const i0 = Math.max(debut, s.suspenduA.getTime());
    const i1 = Math.min(fin, (s.reprisA ?? new Date(fin + 1)).getTime());
    if (i1 > i0) {
      actif -= moteur.minutesOuvreesEntre(new Date(i0), new Date(i1));
    }
  }
  return Math.max(0, actif);
}

/** Conversion unique minutes ouvrées → JOURS OUVRES (2 décimales). */
export function joursOuvres(minutesOuvrees: number, cal: CalendrierOuvre): number {
  return roundJours(minutesOuvrees / Math.max(1, cal.minutesParJourOuvre));
}

/** Moyenne de durées (minutes ouvrées) exprimée en jours ouvrés (null si vide). */
export function moyenneJoursOuvres(minutesOuvrees: number[], cal: CalendrierOuvre): number | null {
  if (minutesOuvrees.length === 0) return null;
  return joursOuvres(minutesOuvrees.reduce((s, v) => s + v, 0) / minutesOuvrees.length, cal);
}

/** Médiane de durées (minutes ouvrées) exprimée en jours ouvrés (null si vide). */
export function medianeJoursOuvres(minutesOuvrees: number[], cal: CalendrierOuvre): number | null {
  if (minutesOuvrees.length === 0) return null;
  const tri = [...minutesOuvrees].sort((a, b) => a - b);
  const m = Math.floor(tri.length / 2);
  const med = tri.length % 2 === 1 ? tri[m] : (tri[m - 1] + tri[m]) / 2;
  return joursOuvres(med, cal);
}

/**
 * Jours OUVRES écoulés depuis la prise en charge d'une étape encore ouverte
 * (dateDebut si présente, sinon dateAffectation — dates manquantes gérées).
 */
export function joursOuvresDepuisPriseEnCharge(
  moteur: MoteurJoursOuvres,
  cal: CalendrierOuvre,
  dates: { dateAffectation: Date; dateDebut: Date | null },
  finMesure: Date,
): number {
  const debut = (dates.dateDebut ?? dates.dateAffectation).getTime();
  const minutes = moteur.minutesOuvreesEntre(new Date(debut), finMesure);
  return joursOuvres(minutes, cal);
}

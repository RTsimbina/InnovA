/**
 * kpi-performance.ts — Moteur de calcul des KPI de performance individuelle.
 * ────────────────────────────────────────────────────────────────────────────
 * SOURCE UNIQUE des chiffres : tableaux de bord, détail individuel, alertes et
 * exports (Excel/PDF) consomment tous les mêmes fonctions — la cohérence entre
 * surfaces est garantie par construction (exigence audit §11/§12).
 *
 * Formules (règle de non double comptage : une étape = une période de
 * responsabilité dossier × service ; un dossier traversant trois services
 * compte une fois PAR SERVICE dans les décomptes par service, une fois au
 * global grâce au distinct sur dossierId) :
 *
 *  attribués(S,C,P)    = étapes TRAVAIL de service S du collaborateur C dont
 *                        dateAffectation ∈ P
 *  traités(S,C,P)      = étapes TRAVAIL de S/C fermées (dateFin) dans P
 *                        — global : distinct dossierId
 *  enCours             = étapes TRAVAIL ouvertes (dateFin NULL) à la fin de P
 *  enRetard            = enCours dont le temps ouvré dépasse l'objectif du
 *                        (service, typeDossier)
 *  priseEnCharge       = dateDebut − dateAffectation, en TEMPS OUVRE
 *                        (étapes avec dateDebut)
 *  tempsActif          = (dateFin − dateDebut) − Σ suspensions, mesuré en
 *                        JOURS OUVRES du calendrier de travail (week-ends et
 *                        jours fériés non travaillés exclus, suspensions
 *                        déduites en temps ouvré) ; si dateDebut est NULL à
 *                        la fermeture, il est posé à dateFin (« traitement
 *                        instantané »)
 *  tempsMoyenTraitement= moyenne(tempsActif ouvré) des étapes fermées dans P
 *  délaiMédian         = médiane des mêmes tempsActif ouvrés
 *  tauxRespect         = étapes fermées dans P avec tempsActif ≤ objectif /
 *                        étapes fermées dans P (« éligibles et terminées » ;
 *                        les dossiers suspendus restent éligibles car leur
 *                        suspension est déjà exclue du temps actif ; une
 *                        étape réaffectée compte pour chaque responsable sur
 *                        sa propre période)
 *  tauxRetour          = distinct dossiers avec événement RETOUR_CORRECTION
 *                        daté dans P ÷ traités (distinct) × 100
 *
 * UNITÉ DES DURÉES EXPOSÉES : JOURS OUVRES — toutes les durées renvoyées par
 * le moteur (temps moyen/médian de traitement, prise en charge, responsabilité,
 * délai global, jours écoulés) sont exprimées en JOURS OUVRES fractionnaires
 * arrondis à 2 décimales (0,5 j ouvré = 4 h ouvrées ; 1 jour ouvré = une
 * journée travaillée du calendrier de l'entreprise), calculées à partir du
 * temps OUVRÉ réel (conversion unique minutes ouvrées → jours ouvrés en FIN
 * d'agrégation : aucune perte de précision sur les moyennes).
 *
 * DEUX ÈRES D'OBJECTIFS (bascule « jours ouvrés » 28/12/2026) :
 *   - ère ACTUELLE (delaiJoursOuvres) : comparaison en jours ouvrés —
 *     temps ouvré ÷ minutesParJourOuvre ≤ délai cible ;
 *   - ère HISTORIQUE (delaiMinutes, versions antérieures à la bascule) :
 *     comparaison en MINUTES CALENDARIES de temps actif — EXACTEMENT comme
 *     avant la bascule. Aucune conversion aveugle des anciennes données :
 *     les performances passées restent évaluées selon l'objectif applicable à
 *     leur période respective et dans SON unité d'origine.
 * La consommation d'objectif (ratio temps réel / cible) unifie les deux ères :
 * conforme ⟺ consommation ≤ 1, pourcentage d'objectif = consommation × 100.
 *
 * Identité du collaborateur C : le compte (userId) quand l'étape en porte un,
 * sinon le gestionnaire du référentiel (gestionnaireId). Le circuit
 * (kpi-etapes.ts) écrit TOUJOURS le gestionnaire responsable ; le userId n'est
 * posé que si un compte au rôle correspondant agit — sans ce repli, les étapes
 * historiques et celles posées par l'administration resteraient invisibles de
 * la performance individuelle. Une étape avec les deux est comptée une seule
 * fois, sous son compte (pas de fusion des deux identités).
 *
 * Distinction des quatre notions de délai (exigence §4) :
 *   1. délai d'attente avant prise en charge = dateDebut − dateAffectation
 *      (temps ouvré) ;
 *   2. temps de traitement actif = tempsActif ouvré ci-dessus ;
 *   3. délai total de responsabilité = dateFin − dateAffectation − suspensions
 *      (temps ouvré) ;
 *   4. délai global réception→clôture = dateFin de la dernière étape −
 *      dateReception du dossier (jours OUVRES écoulés, SANS déduction des
 *      suspensions : notion de délai global du dossier, distincte du temps de
 *      traitement des services — calculé hors moteur, delaiGlobalDossierJoursOuvres).
 */

import { Prisma, type EtapeTraitement, type EtapeSuspension } from '@prisma/client';
import { db } from './db';
import {
  SERVICES_KPI, OBJECTIFS_DEFAUT_JOURS_OUVRES, SEUILS_DEFAUT,
  type ServiceKpi,
} from './kpi-etapes';
import { round2 } from './kpi-queries';
import {
  CALENDRIER_DEFAUT, MoteurJoursOuvres, tempsActifOuvreMinutes,
  joursOuvres, moyenneJoursOuvres, medianeJoursOuvres, joursOuvresDepuisPriseEnCharge,
  calendrierDepuisConfig, type CalendrierOuvre,
} from './jours-ouvres';

type Tx = Prisma.TransactionClient;

// ─── Types ───────────────────────────────────────────────────────────────────

export interface PeriodeKpi { debut: Date; fin: Date; }

export interface FiltresKpi {
  service?: string;
  userId?: string;
  societeId?: string;
  typeDossier?: string;
  statut?: string;
}

export type EtapeChargee = EtapeTraitement & {
  suspensions: EtapeSuspension[];
  dossier: { id: string; typeDossier: string; societeId: string; statut: string; dateReception: Date; numeroDossier: string };
};

export interface KpiCollaborateur {
  /** Clé d'identité de la ligne : userId du compte, sinon gestionnaireId du référentiel. */
  userId: string;
  nom?: string;
  service?: string;
  attribues: number;
  traites: number;
  enCours: number;
  enRetard: number;
  delaiMoyenPriseEnChargeJoursOuvres: number | null;
  tempsMoyenTraitementJoursOuvres: number | null;
  delaiMedianTraitementJoursOuvres: number | null;
  tauxRespectDelais: number | null;
  tauxRetourCorrection: number | null;
  evolutionMensuelle: { mois: string; traites: number; tauxRespect: number | null }[];
}

export interface KpiService extends Omit<KpiCollaborateur, 'userId' | 'nom' | 'service' | 'evolutionMensuelle'> {
  service: string;
  /** Dossiers traités DANS les délais pour ce service (dossiers distincts — §7). */
  traitesDansLesDelais: number;
  /** Dossiers traités HORS délais pour ce service (dossiers distincts — §7). */
  traitesHorsDelais: number;
  evolutionMensuelle: { mois: string; traites: number; tauxRespect: number | null }[];
}

export interface KpiGlobal {
  totalTraites: number;
  totalAffectes: number;
  enCours: number;
  enRetard: number;
  /** Dossiers traités DANS les délais (distincts ; un dossier hors délais y est décompté prioritairement — §7). */
  traitesDansLesDelais: number;
  /** Dossiers traités HORS délais (≥ 1 étape fermée de la période dépassant l'objectif de son époque). */
  traitesHorsDelais: number;
  delaiMoyenTraitementJoursOuvres: number | null;
  delaiMedianTraitementJoursOuvres: number | null;
  delaiMoyenResponsabiliteJoursOuvres: number | null;
  tauxRespectDelais: number | null;
  tauxRetourCorrection: number | null;
  parService: KpiService[];
  parCollaborateur: KpiCollaborateur[];
  evolutionMensuelle: { mois: string; traites: number; tauxRespect: number | null }[];
  evolutionAnnuelle: { annee: string; traites: number; tauxRespect: number | null }[];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const MS_MIN = 60_000;

/**
 * Marge de flottant sur la consommation d'objectif : une durée EXACTEMENT
 * égale à la cible (ex. 480 min ouvrées / cible 1 jour = 1,0000000001 par
 * erreur d'arrondi binaire) reste CONFORME.
 */
const EPS_CONSOMMATION = 1e-9;

// ─── Objectifs et seuils (deux ères de mesure) ───────────────────────────────

/** Ligne d'objectif telle que stockée (une des deux unités renseignée). */
export interface ObjectifLigne {
  service: string;
  typeDossier: string | null;
  /** Ère historique : minutes calendaires (versions antérieures à la bascule). */
  delaiMinutes: number | null;
  /** Ère actuelle : jours ouvrés du calendrier de travail. */
  delaiJoursOuvres: number | null;
  /** Date d'entrée en vigueur de la version (absente = toujours applicable — tests). */
  valideDu?: Date;
  /** Date de fin de vigueur ; NULL/absente = version encore en vigueur. */
  valideAu?: Date | null;
}

export interface ObjectifEffectif {
  /** 'JOURS_OUVRES' = ère actuelle ; 'MINUTES' = ère historique (comparaison en minutes calendaires). */
  era: 'JOURS_OUVRES' | 'MINUTES';
  delaiMinutes: number | null;
  delaiJoursOuvres: number | null;
}

/** Une version d'objectif est applicable à une date de référence donnée. */
function objectifApplicableA(o: ObjectifLigne, dateRef: Date): boolean {
  if (o.valideDu && o.valideDu.getTime() > dateRef.getTime()) return false;
  if (o.valideAu && o.valideAu.getTime() <= dateRef.getTime()) return false;
  return true;
}

/**
 * Objectif effectif pour (service, typeDossier) à une DATE DE RÉFÉRENCE —
 * la version applicable à cette date (valideDu ≤ date < valideAu) : les
 * performances historiques restent évaluées avec l'objectif en vigueur à
 * leur époque (aucun recalcul rétroactif avec les cibles nouvelles).
 * Version spécifique au type de dossier prioritaire, sinon générale ; la
 * plus récente (valideDu max) gagne en cas de coexistence ; sans version
 * applicable → défaut de référence en jours ouvrés (§4 : ACCUEIL 0,5,
 * COMPTABILITE 2, CONTROLE_MEDICAL 4, TECHNIQUE 4).
 */
export function objectifPourDate(
  objectifs: ObjectifLigne[], service: string, typeDossier: string | null, dateRef: Date,
): ObjectifEffectif {
  const applicables = objectifs.filter((o) => o.service === service && objectifApplicableA(o, dateRef));
  const plusRecente = (liste: ObjectifLigne[]): ObjectifLigne | undefined =>
    liste.slice().sort((a, b) => (b.valideDu?.getTime() ?? 0) - (a.valideDu?.getTime() ?? 0))[0];
  let ligne: ObjectifLigne | undefined;
  if (typeDossier) {
    ligne = plusRecente(applicables.filter((o) => o.typeDossier === typeDossier));
  }
  ligne ??= plusRecente(applicables.filter((o) => o.typeDossier === null));
  if (ligne) {
    const enJoursOuvres = ligne.delaiJoursOuvres !== null && ligne.delaiJoursOuvres !== undefined;
    return {
      era: enJoursOuvres ? 'JOURS_OUVRES' : 'MINUTES',
      delaiMinutes: enJoursOuvres ? null : ligne.delaiMinutes,
      delaiJoursOuvres: enJoursOuvres ? ligne.delaiJoursOuvres : null,
    };
  }
  return {
    era: 'JOURS_OUVRES',
    delaiMinutes: null,
    delaiJoursOuvres: OBJECTIFS_DEFAUT_JOURS_OUVRES[service as ServiceKpi] ?? 1,
  };
}

/**
 * Objectif effectif à « maintenant » — appelé pour les dossiers EN COURS
 * (retard mesuré à l'instant présent) et conservé pour compatibilité avec
 * les surfaces qui raisonnent sur l'objectif en vigueur.
 */
export function objectifPour(
  objectifs: ObjectifLigne[], service: string, typeDossier: string | null,
): ObjectifEffectif {
  return objectifPourDate(objectifs, service, typeDossier, new Date());
}

/**
 * Consommation de l'objectif (ratio temps réel / cible, ≥ 1 = dépassé) :
 *   - ère JOURS_OUVRES : temps ouvré ÷ (cible en jours × minutesParJourOuvre) ;
 *   - ère MINUTES (historique) : temps actif CALENDRIER ÷ (cible en minutes) —
 *     règle inchangée des versions antérieures, sans conversion.
 */
export function consommationObjectif(
  obj: ObjectifEffectif, cal: CalendrierOuvre,
  actifs: { ouvreMinutes: number; calendaireMs: number },
): number {
  if (obj.era === 'JOURS_OUVRES') {
    const cibleMinutes = (obj.delaiJoursOuvres ?? 0) * cal.minutesParJourOuvre;
    if (cibleMinutes <= 0) return 0;
    return actifs.ouvreMinutes / cibleMinutes;
  }
  const cibleMs = (obj.delaiMinutes ?? 0) * MS_MIN;
  if (cibleMs <= 0) return 0;
  return actifs.calendaireMs / cibleMs;
}

/** Conforme ⟺ consommation ≤ 1 (marge de flottant absorbée). */
export function conformeSelonConsommation(consommation: number): boolean {
  return consommation <= 1 + EPS_CONSOMMATION;
}

/**
 * Versions d'objectifs applicables :
 *   - sans fenêtre → en vigueur À PRÉSENT (valideDu ≤ maintenant < valideAu,
 *     les versions à date d'entrée en vigueur future restent exclues) ;
 *   - avec fenêtre [debut, fin) → toutes les versions qui recouvrent la
 *     période analysée : le moteur évalue chaque étape avec la version en
 *     vigueur à la date de clôture de l'étape (évaluation par époque).
 */
export async function chargerObjectifs(tx?: Tx, fenetre?: PeriodeKpi): Promise<ObjectifLigne[]> {
  const maintenant = new Date();
  return (tx ?? db).objectifDelai.findMany({
    where: {
      valideDu: { lte: fenetre ? fenetre.fin : maintenant },
      OR: [{ valideAu: null }, { valideAu: { gt: fenetre ? fenetre.debut : maintenant } }],
    },
    select: { service: true, typeDossier: true, delaiMinutes: true, delaiJoursOuvres: true, valideDu: true, valideAu: true },
  });
}

export interface SeuilLigne { service: string; typeAlerte: string; valeur: number; }

export async function chargerSeuils(tx?: Tx): Promise<SeuilLigne[]> {
  return (tx ?? db).seuilAlerteKpi.findMany({
    select: { service: true, typeAlerte: true, valeur: true },
  });
}

/**
 * Calendrier de travail EFFECTIF (config singleton + jours fériés actifs).
 * Repli sur le calendrier par défaut (lun–ven, 8 h) si la configuration est
 * absente de la base — jamais d'erreur bloquante pour un calcul KPI.
 */
export async function chargerCalendrier(tx?: Tx): Promise<CalendrierOuvre> {
  try {
    const [config, feries] = await Promise.all([
      (tx ?? db).calendrierKpi.findUnique({ where: { id: 'calendrier-kpi' } }),
      (tx ?? db).jourFerie.findMany({ where: { actif: true }, select: { date: true, actif: true } }),
    ]);
    if (!config) return { ...CALENDRIER_DEFAUT };
    return calendrierDepuisConfig(config, feries);
  } catch {
    // Table pas encore migrée (démarrage avant migration) : calendrier par défaut.
    return { ...CALENDRIER_DEFAUT };
  }
}

export function seuilPour(seuils: SeuilLigne[], service: string, typeAlerte: keyof typeof SEUILS_DEFAUT): number {
  const s = seuils.find((x) => x.service === service && x.typeAlerte === typeAlerte)
    ?? seuils.find((x) => x.service === 'GLOBAL' && x.typeAlerte === typeAlerte);
  return s ? s.valeur : SEUILS_DEFAUT[typeAlerte];
}

// ─── Chargement des étapes ───────────────────────────────────────────────────

/**
 * Étapes chevauchant la période (affectation avant `fin`, sortie après `debut`
 * ou encore ouvertes), avec suspensions et dossier associé.
 * ────────────────────────────────────────────────────────────────────────────
 * Volume maximal d'étapes chargées en mémoire par une période du moteur KPI.
 * Le moteur agrège en JavaScript (multi-passes) : au-delà de ce seuil, la
 * requête est refusée AVANT le chargement (comptage SQL) avec une erreur
 * explicite au lieu d'épuiser la mémoire du processus. Historique : crash OOM
 * constaté sur /api/kpis avec 1 000 000 de dossiers, puis sur
 * /api/kpi/performance dont l'instance est tuée (Erreur 500 sans message)
 * dès qu'une fenêtre trimestrielle du jeu de démonstration est demandée —
 * l'ancien seuil de 500 000 dépassait largement la mémoire réelle d'une
 * fonction serverless (1024 Mo). À ~2-4 ko par ligne chargée (étape +
 * suspensions + dossier inclus), ~150 k lignes ≈ un mois d'activité de
 * démonstration tiennent en mémoire avec une marge confortable ; relever ce
 * seuil suppose d'augmenter la mémoire de la fonction (dashboard Vercel,
 * plan Pro) ou de basculer l'agrégation du moteur en SQL (GROUP BY).
 */
export const LIMITE_ETAPES_PERIODE = 150_000;

export class KpiVolumeEtapesDepasse extends Error {
  constructor(readonly total: number, readonly limite: number = LIMITE_ETAPES_PERIODE) {
    super(
      `Période trop large pour le moteur KPI : ${total} étapes à charger (limite ${limite}). ` +
      'Restreindre la période (mensuel) ou filtrer par service/utilisateur.',
    );
    this.name = 'KpiVolumeEtapesDepasse';
  }
}

export async function chargerEtapesPeriode(periode: PeriodeKpi, filtres: FiltresKpi = {}, tx?: Tx): Promise<EtapeChargee[]> {
  const where: Prisma.EtapeTraitementWhereInput = {
    dateAffectation: { lt: periode.fin },
    OR: [{ dateFin: null }, { dateFin: { gte: periode.debut } }],
  };
  if (filtres.service) where.service = filtres.service;
  if (filtres.userId) where.userId = filtres.userId;
  // ─── Garde anti-OOM : comptage SQL AVANT tout chargement mémoire ────
  const volume = await (tx ?? db).etapeTraitement.count({ where });
  if (volume > LIMITE_ETAPES_PERIODE) throw new KpiVolumeEtapesDepasse(volume);
  const dossier: Prisma.DossierWhereInput = {};
  if (filtres.societeId) dossier.societeId = filtres.societeId;
  if (filtres.typeDossier) dossier.typeDossier = filtres.typeDossier;
  if (filtres.statut) dossier.statut = filtres.statut;
  if (Object.keys(dossier).length > 0) where.dossier = dossier;

  return (tx ?? db).etapeTraitement.findMany({
    where,
    include: {
      suspensions: true,
      dossier: { select: { id: true, typeDossier: true, societeId: true, statut: true, dateReception: true, numeroDossier: true } },
    },
    orderBy: { dateAffectation: 'asc' },
  }) as Promise<EtapeChargee[]>;
}

// ─── Agrégations ─────────────────────────────────────────────────────────────

interface StatsBrutes {
  attribues: number;
  traites: number;
  dossiersTraites: Set<string>;
  /** Dossiers fermés dont au moins une étape de la période a dépassé l'objectif (hors délais : priorité sur « dans les délais »). */
  dossiersHorsDelais: Set<string>;
  enCours: number;
  enRetard: number;
  /** Temps actifs OUVRÉS des étapes fermées (minutes ouvrées brutes — conversion en jours ouvrés en fin d'agrégation). */
  temps: number[];
  /** Délais de prise en charge (minutes ouvrées brutes : dateAffectation → dateDebut). */
  priseEnCharge: number[];
  retoursDossiers: Set<string>;
  parMois: Map<string, { traites: number; conformes: number; total: number }>;
  parAnnee: Map<string, { traites: number; conformes: number; total: number }>;
}

function statsVides(): StatsBrutes {
  return {
    attribues: 0, traites: 0, dossiersTraites: new Set(), dossiersHorsDelais: new Set(),
    enCours: 0, enRetard: 0,
    temps: [], priseEnCharge: [], retoursDossiers: new Set(),
    parMois: new Map(), parAnnee: new Map(),
  };
}

function bucket(map: Map<string, { traites: number; conformes: number; total: number }>, cle: string) {
  return map.get(cle) ?? { traites: 0, conformes: 0, total: 0 };
}

/** Clé mensuelle (fuseau plateforme Indian/Antananarivo, +03 sans DST). */
function cleMois(d: Date): string {
  const t = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
}
function cleAnnee(d: Date): string {
  const t = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  return String(t.getUTCFullYear());
}

// ─── Primitives d'unité (exportées pour la fiche individuelle) ──────────────

/** Temps actif OUVRÉ d'une étape, en minutes ouvrées (moteur + suspensions). */
export function tempsActifEtapeOuvreMinutes(
  moteur: MoteurJoursOuvres,
  etape: Pick<EtapeTraitement, 'dateAffectation' | 'dateDebut' | 'dateFin'>,
  suspensions: Array<Pick<EtapeSuspension, 'suspenduA' | 'reprisA' | 'motif'>>,
  finMesure: Date,
): number {
  return tempsActifOuvreMinutes(moteur, etape, suspensions, finMesure);
}

/**
 * Agrège un sous-ensemble d'étapes (déjà filtrées par périmètre). Les événements
 * RETOUR_CORRECTION comptent pour les retours uniquement ; les étapes TRAVAIL
 * fermées forment les « traités » ; la mesure `finMesure` borne les étapes
 * ouvertes (now pour un tableau vivant, fin de période pour un historique).
 */
function agreger(
  etapes: EtapeChargee[], periode: PeriodeKpi, finMesure: Date,
  objectifs: ObjectifLigne[], inclureHistorique: boolean,
  moteur: MoteurJoursOuvres, cal: CalendrierOuvre,
): StatsBrutes {
  const s = statsVides();
  for (const e of etapes) {
    if (e.type === 'RETOUR_CORRECTION') {
      if (e.dateAffectation >= periode.debut && e.dateAffectation < periode.fin) {
        s.retoursDossiers.add(e.dossierId);
      }
      continue;
    }
    if (e.dateAffectation >= periode.debut && e.dateAffectation < periode.fin) s.attribues++;
    if (e.dateFin) {
      const finEtape = (e.dateFin as Date).getTime();
      if (finEtape >= periode.debut.getTime() && finEtape < periode.fin.getTime()) {
        s.traites++;
        s.dossiersTraites.add(e.dossierId);
        const actifOuvre = tempsActifOuvreMinutes(moteur, e, e.suspensions, finMesure);
        const actifCalendaireMs = tempsActifMs(e, e.suspensions, finMesure);
        s.temps.push(actifOuvre);
        if (e.dateDebut) {
          s.priseEnCharge.push(moteur.minutesOuvreesEntre(e.dateAffectation, e.dateDebut));
        }
        // Évaluation par époque : la version de l'objectif en vigueur à la
        // date de clôture de l'étape (pas le recalcul avec la cible actuelle).
        const conso = consommationObjectif(
          objectifPourDate(objectifs, e.service, e.dossier.typeDossier, e.dateFin as Date), cal,
          { ouvreMinutes: actifOuvre, calendaireMs: actifCalendaireMs },
        );
        const conforme = conformeSelonConsommation(conso);
        if (!conforme) s.dossiersHorsDelais.add(e.dossierId);
        for (const [map, cle] of [[s.parMois, cleMois(e.dateFin as Date)], [s.parAnnee, cleAnnee(e.dateFin as Date)]] as const) {
          if (inclureHistorique || map === s.parMois) {
            const b = bucket(map, cle);
            b.traites++; b.total++;
            if (conforme) b.conformes++;
            map.set(cle, b);
          }
        }
      }
    } else {
      // Ouverte à la mesure : « en cours » si affectée avant la fin de période
      s.enCours++;
      const actifOuvre = tempsActifOuvreMinutes(moteur, e, e.suspensions, finMesure);
      const actifCalendaireMs = tempsActifMs(e, e.suspensions, finMesure);
      const conso = consommationObjectif(
        objectifPourDate(objectifs, e.service, e.dossier.typeDossier, finMesure), cal,
        { ouvreMinutes: actifOuvre, calendaireMs: actifCalendaireMs },
      );
      if (!conformeSelonConsommation(conso)) s.enRetard++;
    }
  }
  return s;
}

/** Temps ACTIF d'une étape dans la fenêtre de mesure — MINUTES CALENDARIES
 * (horloge réelle, suspensions exclues). Conservé pour la comparaison avec les
 * objectifs de l'ère HISTORIQUE (versions antérieures en minutes) : les
 * performances de leur période restent évaluées exactement comme avant la
 * bascule, sans conversion aveugle. */
export function tempsActifMs(
  etape: Pick<EtapeTraitement, 'dateAffectation' | 'dateDebut' | 'dateFin'>,
  suspensions: Array<Pick<EtapeSuspension, 'suspenduA' | 'reprisA' | 'motif'>>,
  finMesure: Date,
): number {
  const debut = (etape.dateDebut ?? etape.dateAffectation).getTime();
  const fin = Math.min((etape.dateFin ?? finMesure).getTime(), finMesure.getTime());
  if (fin <= debut) return 0;
  let actif = fin - debut;
  for (const s of suspensions) {
    const i0 = Math.max(debut, s.suspenduA.getTime());
    const i1 = Math.min(fin, (s.reprisA ?? new Date(fin + 1)).getTime());
    if (i1 > i0) actif -= i1 - i0;
  }
  return Math.max(0, actif);
}

/**
 * Calcul complet : global + par service + par collaborateur.
 * `nomsUtilisateurs` map optionnelle userId → nom (UI/exports).
 * `calendrier` : calendrier de travail configurable (jours ouvrés) — défaut
 * lun–ven / 8 h / aucun férié (les routes chargent la configuration en base).
 */
export function calculerPerformance(
  etapes: EtapeChargee[], periode: PeriodeKpi, objectifs: ObjectifLigne[],
  options: { noms?: Map<string, string>; inclureAnnuel?: boolean; calendrier?: CalendrierOuvre } = {},
): KpiGlobal {
  const cal = options.calendrier ?? CALENDRIER_DEFAUT;
  const moteur = new MoteurJoursOuvres(cal);
  const finMesure = new Date(Math.min(periode.fin.getTime(), Date.now()));
  const inclureAnnuel = options.inclureAnnuel ?? true;

  // Global (toutes étapes du périmètre)
  const g = agreger(etapes, periode, finMesure, objectifs, inclureAnnuel, moteur, cal);
  const tempsMinutesBruts: { ouvreMinutes: number; calendaireMs: number; conforme: boolean }[] = [];
  for (const e of etapes) {
    if (e.type !== 'TRAVAIL' || !e.dateFin) continue;
    const finEtape = (e.dateFin as Date).getTime();
    if (finEtape < periode.debut.getTime() || finEtape >= periode.fin.getTime()) continue;
    const ouvreMinutes = tempsActifOuvreMinutes(moteur, e, e.suspensions, finMesure);
    const calendaireMs = tempsActifMs(e, e.suspensions, finMesure);
    // Évaluation par époque : objectif en vigueur à la date de clôture.
    const conso = consommationObjectif(
      objectifPourDate(objectifs, e.service, e.dossier.typeDossier, e.dateFin as Date), cal,
      { ouvreMinutes, calendaireMs },
    );
    tempsMinutesBruts.push({ ouvreMinutes, calendaireMs, conforme: conformeSelonConsommation(conso) });
  }
  // Délai total de responsabilité (3e notion) : dateFin − dateAffectation −
  // suspensions, en minutes OUVREES (conversion en jours ouvrés uniquement à
  // la moyenne finale).
  const responsabilite: number[] = etapes
    .filter((e) => e.type === 'TRAVAIL' && e.dateFin)
    .filter((e) => { const f = (e.dateFin as Date).getTime(); return f >= periode.debut.getTime() && f < periode.fin.getTime(); })
    .map((e) => tempsActifOuvreMinutes(
      moteur,
      { dateAffectation: e.dateAffectation, dateDebut: e.dateAffectation, dateFin: e.dateFin },
      e.suspensions, e.dateFin as Date,
    ));

  const globalKpi: KpiGlobal = {
    totalTraites: g.dossiersTraites.size,
    totalAffectes: etapes.filter((e) => e.type === 'TRAVAIL' && e.dateAffectation >= periode.debut && e.dateAffectation < periode.fin).length,
    enCours: g.enCours,
    enRetard: g.enRetard,
    // §7 — dossiers (distincts) dans les délais / hors délais : le « hors
    // délais » gagne pour un dossier avec au moins un dépassement dans la
    // période (objectif de son époque).
    traitesHorsDelais: g.dossiersHorsDelais.size,
    traitesDansLesDelais: g.dossiersTraites.size - g.dossiersHorsDelais.size,
    delaiMoyenTraitementJoursOuvres: moyenneJoursOuvres(tempsMinutesBruts.map((x) => x.ouvreMinutes), cal),
    delaiMedianTraitementJoursOuvres: medianeJoursOuvres(tempsMinutesBruts.map((x) => x.ouvreMinutes), cal),
    delaiMoyenResponsabiliteJoursOuvres: moyenneJoursOuvres(responsabilite, cal),
    tauxRespectDelais: tempsMinutesBruts.length > 0
      ? round2((tempsMinutesBruts.filter((x) => x.conforme).length / tempsMinutesBruts.length) * 100) : null,
    tauxRetourCorrection: g.dossiersTraites.size > 0
      ? round2((g.retoursDossiers.size / g.dossiersTraites.size) * 100) : null,
    parService: [],
    parCollaborateur: [],
    evolutionMensuelle: [],
    evolutionAnnuelle: [],
  };

  // Par service — les 4 services TOUJOURS présents (zéros affichés s'il n'y a
  // aucune activité : cohérence des tableaux entre les surfaces)
  for (const service of SERVICES_KPI) {
    const sous = etapes.filter((e) => e.service === service);
    const sg = agreger(sous, periode, finMesure, objectifs, inclureAnnuel, moteur, cal);
    const tempsService: { ouvreMinutes: number; calendaireMs: number; conforme: boolean }[] = sous
      .filter((e) => e.type === 'TRAVAIL' && e.dateFin
        && (e.dateFin as Date).getTime() >= periode.debut.getTime()
        && (e.dateFin as Date).getTime() < periode.fin.getTime())
      .map((e) => {
        const ouvreMinutes = tempsActifOuvreMinutes(moteur, e, e.suspensions, finMesure);
        const calendaireMs = tempsActifMs(e, e.suspensions, finMesure);
        const conso = consommationObjectif(
          objectifPourDate(objectifs, service, e.dossier.typeDossier, e.dateFin as Date), cal,
          { ouvreMinutes, calendaireMs },
        );
        return { ouvreMinutes, calendaireMs, conforme: conformeSelonConsommation(conso) };
      });
    globalKpi.parService.push({
      service,
      attribues: sg.attribues,
      traites: sg.traites,
      enCours: sg.enCours,
      enRetard: sg.enRetard,
      traitesHorsDelais: sg.dossiersHorsDelais.size,
      traitesDansLesDelais: sg.dossiersTraites.size - sg.dossiersHorsDelais.size,
      tempsMoyenTraitementJoursOuvres: moyenneJoursOuvres(tempsService.map((x) => x.ouvreMinutes), cal),
      delaiMedianTraitementJoursOuvres: medianeJoursOuvres(tempsService.map((x) => x.ouvreMinutes), cal),
      tauxRespectDelais: tempsService.length > 0 ? round2((tempsService.filter((x) => x.conforme).length / tempsService.length) * 100) : null,
      tauxRetourCorrection: sg.dossiersTraites.size > 0 ? round2((sg.retoursDossiers.size / sg.dossiersTraites.size) * 100) : null,
      delaiMoyenPriseEnChargeJoursOuvres: moyenneJoursOuvres(sg.priseEnCharge, cal),
      evolutionMensuelle: [...sg.parMois.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([mois, b]) => ({ mois, traites: b.traites, tauxRespect: b.total > 0 ? round2((b.conformes / b.total) * 100) : null })),
    });
  }

  // Par collaborateur — identité = le compte (userId) quand l'étape en porte
  // un, sinon le gestionnaire du référentiel (gestionnaireId) : cf. règle
  // d'identité en tête de fichier. Une étape avec les deux reste sous son
  // compte (aucune double attribution).
  const parCollab = new Map<string, EtapeChargee[]>();
  for (const e of etapes) {
    const cle = e.userId ?? e.gestionnaireId;
    if (!cle) continue;
    const list = parCollab.get(cle) ?? [];
    list.push(e);
    parCollab.set(cle, list);
  }
  for (const [collabId, list] of parCollab) {
    const su = agreger(list, periode, finMesure, objectifs, inclureAnnuel, moteur, cal);
    const tempsUser: { ouvreMinutes: number; calendaireMs: number; conforme: boolean }[] = list
      .filter((e) => e.type === 'TRAVAIL' && e.dateFin
        && (e.dateFin as Date).getTime() >= periode.debut.getTime()
        && (e.dateFin as Date).getTime() < periode.fin.getTime())
      .map((e) => {
        const ouvreMinutes = tempsActifOuvreMinutes(moteur, e, e.suspensions, finMesure);
        const calendaireMs = tempsActifMs(e, e.suspensions, finMesure);
        const conso = consommationObjectif(
          objectifPourDate(objectifs, e.service, e.dossier.typeDossier, e.dateFin as Date), cal,
          { ouvreMinutes, calendaireMs },
        );
        return { ouvreMinutes, calendaireMs, conforme: conformeSelonConsommation(conso) };
      });
    const servicesUser = [...new Set(list.filter((e) => e.type === 'TRAVAIL').map((e) => e.service))];
    globalKpi.parCollaborateur.push({
      userId: collabId,
      nom: options.noms?.get(collabId),
      service: servicesUser.length === 1 ? servicesUser[0] : servicesUser.join(', '),
      attribues: su.attribues,
      traites: su.traites,
      enCours: su.enCours,
      enRetard: su.enRetard,
      delaiMoyenPriseEnChargeJoursOuvres: moyenneJoursOuvres(su.priseEnCharge, cal),
      tempsMoyenTraitementJoursOuvres: moyenneJoursOuvres(tempsUser.map((x) => x.ouvreMinutes), cal),
      delaiMedianTraitementJoursOuvres: medianeJoursOuvres(tempsUser.map((x) => x.ouvreMinutes), cal),
      tauxRespectDelais: tempsUser.length > 0 ? round2((tempsUser.filter((x) => x.conforme).length / tempsUser.length) * 100) : null,
      tauxRetourCorrection: su.dossiersTraites.size > 0 ? round2((su.retoursDossiers.size / su.dossiersTraites.size) * 100) : null,
      evolutionMensuelle: [...su.parMois.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([mois, b]) => ({ mois, traites: b.traites, tauxRespect: b.total > 0 ? round2((b.conformes / b.total) * 100) : null })),
    });
  }

  // Évolutions globales
  globalKpi.evolutionMensuelle = [...g.parMois.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([mois, b]) => ({ mois, traites: b.traites, tauxRespect: b.total > 0 ? round2((b.conformes / b.total) * 100) : null }));
  if (inclureAnnuel) {
    globalKpi.evolutionAnnuelle = [...g.parAnnee.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([annee, b]) => ({ annee, traites: b.traites, tauxRespect: b.total > 0 ? round2((b.conformes / b.total) * 100) : null }));
  }

  return globalKpi;
}

// ─── Alertes (§7) ────────────────────────────────────────────────────────────

export interface AlerteDossier {
  dossierId: string;
  numeroDossier: string;
  service: string;
  pourcentageObjectif: number;
  /** Jours OUVRES écoulés depuis la prise en charge (dossier encore en cours). */
  joursOuvresEcoules: number;
}

export interface AlertesKpi {
  dossiersProches: AlerteDossier[];
  dossiersDepasses: AlerteDossier[];
  accumulations: { service: string; nbOuverts: number; seuil: number }[];
  degradations: { service: string; tauxActuel: number; tauxPrecedent: number; seuil: number }[];
  hausseRetours: { service: string; taux: number; seuil: number }[];
}

export function calculerAlertes(
  etapes: EtapeChargee[], periode: PeriodeKpi, objectifs: ObjectifLigne[], seuils: SeuilLigne[],
  calendrier?: CalendrierOuvre,
): AlertesKpi {
  const cal = calendrier ?? CALENDRIER_DEFAUT;
  const moteur = new MoteurJoursOuvres(cal);
  const finMesure = new Date(Math.min(periode.fin.getTime(), Date.now()));
  const alertes: AlertesKpi = { dossiersProches: [], dossiersDepasses: [], accumulations: [], degradations: [], hausseRetours: [] };

  const ouvertsParService = new Map<string, number>();
  for (const e of etapes) {
    if (e.type !== 'TRAVAIL' || e.dateFin) continue;
    const obj = objectifPourDate(objectifs, e.service, e.dossier.typeDossier, finMesure);
    const ouvreMinutes = tempsActifOuvreMinutes(moteur, e, e.suspensions, finMesure);
    const calendaireMs = tempsActifMs(e, e.suspensions, finMesure);
    const conso = consommationObjectif(obj, cal, { ouvreMinutes, calendaireMs });
    if (obj.era === 'JOURS_OUVRES' && (obj.delaiJoursOuvres ?? 0) <= 0) continue;
    if (obj.era === 'MINUTES' && (obj.delaiMinutes ?? 0) <= 0) continue;
    const pct = round2(conso * 100);
    const seuilProche = seuilPour(seuils, e.service, 'PROCHE_CIBLE');
    // Jours OUVRES écoulés depuis la prise en charge — dossiers encore en
    // cours : l'unité d'affichage est le jour ouvré, partout.
    const joursOuvresEcoules = joursOuvresDepuisPriseEnCharge(moteur, cal, e, finMesure);
    if (pct >= 100) {
      alertes.dossiersDepasses.push({ dossierId: e.dossierId, numeroDossier: e.dossier.numeroDossier, service: e.service, pourcentageObjectif: pct, joursOuvresEcoules });
    } else if (pct >= seuilProche) {
      alertes.dossiersProches.push({ dossierId: e.dossierId, numeroDossier: e.dossier.numeroDossier, service: e.service, pourcentageObjectif: pct, joursOuvresEcoules });
    }
    ouvertsParService.set(e.service, (ouvertsParService.get(e.service) ?? 0) + 1);
  }
  for (const [service, nb] of ouvertsParService) {
    const seuil = seuilPour(seuils, service, 'ACCUMULATION');
    if (nb > seuil) alertes.accumulations.push({ service, nbOuverts: nb, seuil });
  }

  // Dégradation du taux de respect : période courante vs période précédente
  const duree = periode.fin.getTime() - periode.debut.getTime();
  const precedente: PeriodeKpi = { debut: new Date(periode.debut.getTime() - duree), fin: periode.debut };
  const taux = (p: PeriodeKpi) => {
    const fermees = etapes.filter((e) => e.type === 'TRAVAIL' && e.dateFin
      && (e.dateFin as Date).getTime() >= p.debut.getTime() && (e.dateFin as Date).getTime() < p.fin.getTime());
    if (fermees.length === 0) return null;
    const conformes = fermees.filter((e) => conformeSelonConsommation(consommationObjectif(
      objectifPourDate(objectifs, e.service, e.dossier.typeDossier, e.dateFin as Date), cal,
      { ouvreMinutes: tempsActifOuvreMinutes(moteur, e, e.suspensions, finMesure), calendaireMs: tempsActifMs(e, e.suspensions, finMesure) },
    ))).length;
    return round2((conformes / fermees.length) * 100);
  };
  for (const service of SERVICES_KPI) {
    const actuel = taux({ ...periode });
    const avant = taux(precedente);
    if (actuel === null || avant === null) continue;
    const seuil = seuilPour(seuils, service, 'DEGRADATION');
    if (avant - actuel >= seuil) {
      alertes.degradations.push({ service, tauxActuel: actuel, tauxPrecedent: avant, seuil });
    }
  }

  // Hausse du taux de retour
  for (const service of SERVICES_KPI) {
    const sous = etapes.filter((e) => e.service === service);
    const traites = new Set(sous.filter((e) => e.type === 'TRAVAIL' && e.dateFin
      && (e.dateFin as Date).getTime() >= periode.debut.getTime()
      && (e.dateFin as Date).getTime() < periode.fin.getTime()).map((e) => e.dossierId));
    const retours = new Set(sous.filter((e) => e.type === 'RETOUR_CORRECTION'
      && e.dateAffectation >= periode.debut && e.dateAffectation < periode.fin).map((e) => e.dossierId));
    if (traites.size === 0) continue;
    const tauxRetour = round2((retours.size / traites.size) * 100);
    const seuil = seuilPour(seuils, service, 'HAUSSE_RETOURS');
    if (tauxRetour > seuil) alertes.hausseRetours.push({ service, taux: tauxRetour, seuil });
  }

  return alertes;
}

/** Délai global réception → clôture (dernière étape fermée) d'un dossier, en
 * JOURS OUVRES écoulés (sans déduction des suspensions : délai global du
 * dossier, distinct du temps de traitement des services — cf. en-tête). */
export function delaiGlobalDossierJoursOuvres(
  dateReception: Date,
  etapes: { dateFin: Date | null; service: string }[],
  calendrier?: CalendrierOuvre,
): number | null {
  const cal = calendrier ?? CALENDRIER_DEFAUT;
  const moteur = new MoteurJoursOuvres(cal);
  const fins = etapes.filter((e) => e.dateFin).map((e) => (e.dateFin as Date).getTime());
  if (fins.length === 0) return null;
  return joursOuvres(moteur.minutesOuvreesEntre(dateReception, new Date(Math.max(...fins))), cal);
}

// ─── Sécurité : périmètre autorisé (testable unitairement) ───────────────────

export type NiveauPerimetreKpi = 'GLOBAL' | 'SERVICE' | 'PERSONNEL';

export interface PerimetreKpi {
  niveau: NiveauPerimetreKpi;
  userIdEffective: string | null;
  /** Niveau SERVICE : service autorisé (forcé côté serveur) ; sinon null. */
  serviceEffective: string | null;
}

/**
 * Résout le périmètre autorisé d'une requête KPI. UN CÔTÉ SERVEUR uniquement :
 *   - ADMINISTRATEUR → GLOBAL (tous services, tout collaborateur) ;
 *   - DIRECTION_GENERALE (R1) → GLOBAL : consultation globale du module KPI,
 *     sans droit de paramétrage (objectifs/seuils restent admin, matrice) ;
 *   - RESPONSABLE_SERVICE (R2) → SERVICE : la consultation est BORNÉE au
 *     service associé au compte (Utilisateur.serviceResponsable). La route
 *     échoue (fail-closed) si le rôle n'a pas de service associé ; tout
 *     paramètre service contradictoire est écrasé par celui du compte ;
 *   - collaborateurs de service (ACCUEIL / TECHNIQUE / COMPTABILITE / SANTE)
 *     → SERVICE (matrice 14/12/2026 : module « kpi-collaborateurs » en
 *     MODIFICATION pour tous les rôles internes) : la consultation est BORNÉE
 *     au service du RÔLE (ACCUEIL → ACCUEIL, TECHNIQUE → TECHNIQUE,
 *     COMPTABILITE → COMPTABILITE, SANTE → CONTROLE_MEDICAL) — jamais les
 *     agrégats des autres services ni une consultation croisée
 *     d'identifiants ; fail-closed sans identité (PERSONNEL → refus route) ;
 *   - rôles externes → jamais autorisés ( filtrés en amont par la matrice).
 */
/** Service borné à chaque rôle de service (matrice KPI 14/12/2026). */
const SERVICE_PAR_ROLE: Record<string, string> = {
  ACCUEIL: 'ACCUEIL',
  TECHNIQUE: 'TECHNIQUE',
  COMPTABILITE: 'COMPTABILITE',
  SANTE: 'CONTROLE_MEDICAL',
};

export function resoudrePerimetreKpi(
  role: string | null, userIdAuth: string | null, userIdParametre?: string | null,
  serviceResponsable?: string | null,
): PerimetreKpi {
  if (role === 'ADMINISTRATEUR' || role === 'DIRECTION_GENERALE') {
    return { niveau: 'GLOBAL', userIdEffective: userIdParametre ?? null, serviceEffective: null };
  }
  if (role === 'RESPONSABLE_SERVICE') {
    return {
      niveau: 'SERVICE',
      userIdEffective: userIdParametre ?? null,
      serviceEffective: serviceResponsable ?? null,
    };
  }
  const serviceDuRole = SERVICE_PAR_ROLE[role ?? ''];
  if (userIdAuth && serviceDuRole) {
    return { niveau: 'SERVICE', userIdEffective: userIdParametre ?? null, serviceEffective: serviceDuRole };
  }
  return { niveau: 'PERSONNEL', userIdEffective: userIdAuth, serviceEffective: null };
}

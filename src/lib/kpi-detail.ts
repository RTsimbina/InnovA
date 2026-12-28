/**
 * kpi-detail.ts — Fiche de performance individuelle (bouton « Voir » du
 * tableau « Performance individuelle »).
 *
 * PRINCIPE (exigence audit §11/§12) : aucune règle métier nouvelle — la fiche
 * agrège les MÊMES étapes, sous la MÊME identité et les MÊMES règles que le
 * moteur kpi-performance (source unique des chiffres) :
 *   - identité chargée par la route : compte (userId) OU gestionnaire du
 *     référentiel sans compte (e.userId ?? e.gestionnaireId) ;
 *   - traités = étapes TRAVAIL fermées dans la période ; en cours = ouvertes ;
 *   - respect = consommation de l'objectif du (service, typeDossier) ≤ 1
 *     (ère actuelle : temps OUVRE vs cible en jours ouvrés ; ère historique :
 *     temps actif calendaire vs cible en minutes — cf. kpi-performance) ;
 *   - durées en JOURS OUVRES (conversion unique pour moyennes/médianes,
 *     conversion à la ligne pour les délais réels).
 *
 * Distinctions exigées :
 *   - « Délai de traitement » d'une ligne = temps du COLLABORATEUR sur SON
 *     étape (suspensions exclues, jours ouvrés) — distinct du délai global
 *     réception → clôture du dossier ;
 *   - un dossier transféré produit une ligne PAR période de responsabilité :
 *     chacun ne voit que la sienne (les indicateurs de la fiche portent sur
 *     les étapes du collaborateur — pas de double comptage).
 *
 * Unité d'affichage des cibles : les objectifs de l'ère ACTUELLE s'affichent
 * en jours ouvrés ; les objectifs de l'ère HISTORIQUE (delaiMinutes) gardent
 * leur unité d'origine (« cible historique en minutes calendaires ») — jamais
 * de conversion aveugle qui produirait une valeur artificielle : la limite est
 * signalée à l'affichage (exigence « signaler cette limite »).
 *
 * Les enrichissements (nom de société, assuré, nombre de retours du dossier,
 * dernière action) sont passés en options — requêtes GROUPÉES faites par la
 * route, jamais une requête par ligne (pas de N+1).
 */

import type { EtapeChargee, ObjectifLigne, PeriodeKpi, ObjectifEffectif } from './kpi-performance';
import { tempsActifMs, objectifPourDate, consommationObjectif, conformeSelonConsommation } from './kpi-performance';
import {
  MoteurJoursOuvres, tempsActifOuvreMinutes, joursOuvres,
  moyenneJoursOuvres, medianeJoursOuvres, joursOuvresDepuisPriseEnCharge,
  CALENDRIER_DEFAUT, type CalendrierOuvre,
} from './jours-ouvres';

/** Étape enrichie du nom du bénéficiaire/assuré (chargé par la route). */
export type EtapeDetail = EtapeChargee & {
  dossier: EtapeChargee['dossier'] & { beneficiaire: string | null; assureNom: string | null };
};

export interface FiltresDetail {
  service?: string;
  statut?: string;
  societeId?: string;
  /** Dossiers dépassés (traités hors délais) / en retard (en cours) uniquement. */
  retardSeulement?: boolean;
  /** Dossiers ayant fait l'objet d'au moins un retour dans la période. */
  retournesSeulement?: boolean;
  /** Pagination du tableau « dossiers traités » (1-based). */
  page: number;
  /** Pagination du tableau « dossiers en cours » (1-based). */
  pageEnCours: number;
  parPage: number;
}

export const PAR_PAGE_DEFAUT = 20;
export const PAR_PAGE_MAX = 100;

export interface LigneDossierTraite {
  dossierId: string;
  numeroDossier: string;
  societe: string | null;
  assure: string | null;
  service: string;
  dateAffectation: string;
  datePriseEnCharge: string | null;
  dateFinTraitement: string;
  /** Temps du collaborateur sur son étape, en JOURS OUVRES. */
  delaiJoursOuvres: number;
  /** Objectif du (service, typeDossier) — ère actuelle : en jours ouvrés. */
  delaiCibleJoursOuvres: number | null;
  /** Objectif ère HISTORIQUE : minutes calendaires (affichage tel quel). */
  delaiCibleHistoriqueMinutes: number | null;
  /** Ère de mesure de l'objectif applicable (affichage honnête des cibles). */
  era: ObjectifEffectif['era'];
  /** true = dans les délais (consommation ≤ 1 — règle du moteur). */
  respect: boolean;
  /** Retours pour correction du dossier dans la période (tous auteurs). */
  nbRetours: number;
  statut: string;
  /** Informations manquantes signalées (ex. prise en charge non datée). */
  donneesManquantes: string[];
}

export interface LigneDossierEnCours {
  dossierId: string;
  numeroDossier: string;
  societe: string | null;
  assure: string | null;
  service: string;
  dateAffectation: string;
  datePriseEnCharge: string | null;
  /** Jours OUVRES écoulés depuis la prise en charge. */
  joursOuvresEcoules: number;
  /** Objectif en jours ouvrés (null pour une cible ère historique). */
  delaiCibleJoursOuvres: number | null;
  /** Cible ère historique en minutes calendaires (affichage tel quel). */
  delaiCibleHistoriqueMinutes: number | null;
  /** Ère de mesure de l'objectif applicable. */
  era: ObjectifEffectif['era'];
  /** Dépassement réel de l'objectif (règle du moteur, quelle que soit l'ère). */
  enRetard: boolean;
  /** Jours OUVRES de retard au-delà de l'objectif (null si dans les délais ou cible historique). */
  joursRetardOuvres: number | null;
  statut: string;
  /** Dernière action sur le dossier (tous acteurs) — enrichissement route. */
  derniereAction: string | null;
  derniereActionDate: string | null;
  donneesManquantes: string[];
}

export interface LigneIntervention {
  dossierId: string;
  numeroDossier: string;
  /** Date et heure de l'intervention (entrée de responsabilité). */
  dateAffectation: string;
  action: string;
  service: string;
  statutAvant: string | null;
  statutApres: string | null;
  /** Durée passée dans l'étape (temps actif OUVRÉ, jours ouvrés) — null si encore ouverte. */
  dureeJoursOuvres: number | null;
  /** Motif du retour ou de la réaffectation, si disponible. */
  motif: string | null;
}

export interface IndicateursDetail {
  delaiMoyenJoursOuvres: number | null;
  delaiMedianJoursOuvres: number | null;
  delaiMinJoursOuvres: number | null;
  delaiMaxJoursOuvres: number | null;
  nbDansLesDelais: number;
  nbHorsDelais: number;
  nbEnRetardActuellement: number;
  nbDossiersRetournes: number;
  repartitionStatuts: { statut: string; nb: number }[];
}

export interface DetailCollaborateur {
  identite: { nom: string | null; services: string[] };
  indicateurs: IndicateursDetail;
  traites: { total: number; pages: number; page: number; parPage: number; lignes: LigneDossierTraite[] };
  enCours: { total: number; pages: number; page: number; parPage: number; lignes: LigneDossierEnCours[] };
  /** Historique des interventions du collaborateur, par dossier affiché. */
  interventionsParDossier: Record<string, LigneIntervention[]>;
  /** Sociétés présentes dans ses données (options du filtre société). */
  societesDisponibles: { id: string; nom: string }[];
}

export interface OptionsDetail {
  nom?: string;
  finMesure: Date;
  filtres: FiltresDetail;
  /** Calendrier de travail (jours ouvrés) — chargé par la route depuis la base. */
  calendrier?: CalendrierOuvre;
  /** Nb de retours pour correction par dossier dans la période (requête groupée). */
  retoursParDossier?: Map<string, number>;
  /** Dernière action sur le dossier (tous acteurs) — requête groupée. */
  derniereActionParDossier?: Map<string, { libelle: string; date: string }>;
  /** Noms des sociétés (requête groupée). */
  nomsSocietes?: Map<string, string>;
}

const iso = (d: Date) => d.toISOString();

/** Assuré affiché : fiche assurée structurée, sinon bénéficiaire du dossier. */
function labelAssure(e: EtapeDetail): string | null {
  return e.dossier.assureNom ?? e.dossier.beneficiaire ?? null;
}

/** Normalise la pagination (entiers + bornes 5..100). */
export function normaliserPagination(page: number | undefined, parPage: number | undefined) {
  const p = Math.max(1, Math.floor(Number(page) || 1));
  const pp = Math.min(PAR_PAGE_MAX, Math.max(5, Math.floor(Number(parPage) || PAR_PAGE_DEFAUT)));
  return { page: p, parPage: pp };
}

function paginer<T>(lignes: T[], page: number, parPage: number) {
  const total = lignes.length;
  const pages = Math.max(1, Math.ceil(total / parPage));
  const p = Math.min(page, pages);
  return {
    total, pages, page: p, parPage,
    lignes: lignes.slice((p - 1) * parPage, p * parPage),
  };
}

/**
 * Filtres de présentation (service, statut, société, retard, retournés).
 * `retard` est la valeur réelle de l'étape : hors délais pour un traité,
 * dépassement d'objectif pour un en cours.
 */
function passeFiltres(
  e: EtapeDetail, f: FiltresDetail,
  retard: boolean,
  retours: Map<string, number>,
): boolean {
  if (f.service && e.service !== f.service) return false;
  if (f.statut && e.dossier.statut !== f.statut) return false;
  if (f.societeId && e.dossier.societeId !== f.societeId) return false;
  if (f.retardSeulement && !retard) return false;
  if (f.retournesSeulement && (retours.get(e.dossierId) ?? 0) < 1) return false;
  return true;
}

/**
 * Construit la fiche complète du collaborateur à partir de ses étapes (déjà
 * chargées et scopées par la route) : indicateurs détaillés, dossiers traités,
 * dossiers en cours, historique des interventions, filtres et pagination.
 */
export function calculerDetailCollaborateur(
  etapes: EtapeDetail[],
  periode: PeriodeKpi,
  objectifs: ObjectifLigne[],
  options: OptionsDetail,
): DetailCollaborateur {
  const { finMesure, filtres: f } = options;
  const cal = options.calendrier ?? CALENDRIER_DEFAUT;
  const moteur = new MoteurJoursOuvres(cal);
  const retours = options.retoursParDossier ?? new Map<string, number>();
  const dernieresActions = options.derniereActionParDossier ?? new Map<string, { libelle: string; date: string }>();
  const nomsSocietes = options.nomsSocietes ?? new Map<string, string>();

  // Temps actif calculé UNE fois par étape (memo — aucune re-computation).
  const actifParEtape = new Map<EtapeDetail, number>();
  const actifOuvreDe = (e: EtapeDetail): number => {
    let a = actifParEtape.get(e);
    if (a === undefined) {
      a = tempsActifOuvreMinutes(moteur, e, e.suspensions, finMesure);
      actifParEtape.set(e, a);
    }
    return a;
  };
  const actifCalendaireDe = (e: EtapeDetail): number => tempsActifMs(e, e.suspensions, finMesure);
  // Évaluation par époque : la version de l'objectif en vigueur à la date de
  // clôture pour une étape fermée, à la fin de mesure pour une étape ouverte.
  const objDe = (e: EtapeDetail) => objectifPourDate(
    objectifs, e.service, e.dossier.typeDossier, e.dateFin ?? finMesure,
  );
  const consoDe = (e: EtapeDetail): number => consommationObjectif(
    objDe(e), cal,
    { ouvreMinutes: actifOuvreDe(e), calendaireMs: actifCalendaireDe(e) },
  );
  const depasseDe = (e: EtapeDetail): boolean => !conformeSelonConsommation(consoDe(e));

  // ─── Dossiers traités : étapes TRAVAIL fermées dans la période ─────────────
  const fermees = etapes.filter((e) => e.type === 'TRAVAIL' && e.dateFin
    && (e.dateFin as Date).getTime() >= periode.debut.getTime()
    && (e.dateFin as Date).getTime() < periode.fin.getTime());
  const fermeesFiltrees = fermees.filter((e) => passeFiltres(e, f, depasseDe(e), retours));
  const traitesLignes: LigneDossierTraite[] = fermeesFiltrees
    .map((e) => {
      const obj = objDe(e);
      const manquantes: string[] = [];
      if (!e.dateDebut) manquantes.push('date de prise en charge non renseignée (traitement instantané)');
      return {
        dossierId: e.dossierId,
        numeroDossier: e.dossier.numeroDossier,
        societe: nomsSocietes.get(e.dossier.societeId) ?? null,
        assure: labelAssure(e),
        service: e.service,
        dateAffectation: iso(e.dateAffectation),
        datePriseEnCharge: e.dateDebut ? iso(e.dateDebut) : null,
        dateFinTraitement: iso(e.dateFin as Date),
        delaiJoursOuvres: joursOuvres(actifOuvreDe(e), cal),
        delaiCibleJoursOuvres: obj.era === 'JOURS_OUVRES' ? obj.delaiJoursOuvres : null,
        delaiCibleHistoriqueMinutes: obj.era === 'MINUTES' ? obj.delaiMinutes : null,
        era: obj.era,
        respect: conformeSelonConsommation(consoDe(e)),
        nbRetours: retours.get(e.dossierId) ?? 0,
        statut: e.dossier.statut,
        donneesManquantes: manquantes,
      };
    })
    .sort((a, b) => b.dateFinTraitement.localeCompare(a.dateFinTraitement));

  // ─── Dossiers en cours : étapes TRAVAIL ouvertes ───────────────────────────
  const ouverts = etapes.filter((e) => e.type === 'TRAVAIL' && !e.dateFin);
  const ouvertsFiltres = ouverts.filter((e) => passeFiltres(e, f, depasseDe(e), retours));
  const enCoursLignes: LigneDossierEnCours[] = ouvertsFiltres
    .map((e) => {
      const obj = objDe(e);
      const manquantes: string[] = [];
      if (!e.dateDebut) manquantes.push('date de prise en charge non renseignée');
      const action = dernieresActions.get(e.dossierId);
      const retard = depasseDe(e);
      // Jours ouvrés de retard : ère actuelle uniquement — pour une cible ère
      // historique (minutes calendaires), la conversion produirait une valeur
      // artificielle : la limite est signalée (era) au lieu d'être inventée.
      const joursRetardOuvres = retard && obj.era === 'JOURS_OUVRES'
        ? joursOuvres(
            actifOuvreDe(e) - (obj.delaiJoursOuvres ?? 0) * cal.minutesParJourOuvre,
            cal,
          )
        : null;
      return {
        dossierId: e.dossierId,
        numeroDossier: e.dossier.numeroDossier,
        societe: nomsSocietes.get(e.dossier.societeId) ?? null,
        assure: labelAssure(e),
        service: e.service,
        dateAffectation: iso(e.dateAffectation),
        datePriseEnCharge: e.dateDebut ? iso(e.dateDebut) : null,
        joursOuvresEcoules: joursOuvresDepuisPriseEnCharge(moteur, cal, e, finMesure),
        delaiCibleJoursOuvres: obj.era === 'JOURS_OUVRES' ? obj.delaiJoursOuvres : null,
        delaiCibleHistoriqueMinutes: obj.era === 'MINUTES' ? obj.delaiMinutes : null,
        era: obj.era,
        enRetard: retard,
        joursRetardOuvres,
        statut: e.dossier.statut,
        derniereAction: action?.libelle ?? null,
        derniereActionDate: action?.date ?? null,
        donneesManquantes: manquantes,
      };
    })
    .sort((a, b) => (b.joursRetardOuvres ?? -1) - (a.joursRetardOuvres ?? -1) || b.joursOuvresEcoules - a.joursOuvresEcoules);

  // ─── Pagination (tableaux indépendants) ────────────────────────────────────
  const pagTraites = paginer(traitesLignes, f.page, f.parPage);
  const pagEnCours = paginer(enCoursLignes, f.pageEnCours, f.parPage);

  // ─── Historique des interventions : dossiers AFFICHÉS (les deux pages) ─────
  const dossiersAffiches = new Set<string>([
    ...pagTraites.lignes.map((l) => l.dossierId),
    ...pagEnCours.lignes.map((l) => l.dossierId),
  ]);
  const interventionsParDossier: Record<string, LigneIntervention[]> = {};
  for (const e of etapes
    .filter((e) => dossiersAffiches.has(e.dossierId))
    .sort((a, b) => a.dateAffectation.getTime() - b.dateAffectation.getTime())) {
    const liste = interventionsParDossier[e.dossierId] ?? [];
    liste.push({
      dossierId: e.dossierId,
      numeroDossier: e.dossier.numeroDossier,
      dateAffectation: iso(e.dateAffectation),
      action: e.type === 'RETOUR_CORRECTION' ? 'Retour pour correction' : 'Traitement',
      service: e.service,
      statutAvant: e.statutAvant ?? null,
      statutApres: e.statutApres ?? null,
      dureeJoursOuvres: e.dateFin
        ? joursOuvres(tempsActifOuvreMinutes(moteur, e, e.suspensions, e.dateFin as Date), cal)
        : null,
      motif: e.motifRetour ?? e.motifReaffectation ?? null,
    });
    interventionsParDossier[e.dossierId] = liste;
  }

  // ─── Indicateurs détaillés (sur les ensembles FILTRÉS, cohérents avec les tableaux) ──
  const actifsFiltres = fermeesFiltrees.map((e) => actifOuvreDe(e));
  const statuts = new Map<string, number>();
  for (const e of [...fermeesFiltrees, ...ouvertsFiltres]) {
    statuts.set(e.dossier.statut, (statuts.get(e.dossier.statut) ?? 0) + 1);
  }
  const indicateurs: IndicateursDetail = {
    delaiMoyenJoursOuvres: moyenneJoursOuvres(actifsFiltres, cal),
    delaiMedianJoursOuvres: medianeJoursOuvres(actifsFiltres, cal),
    delaiMinJoursOuvres: actifsFiltres.length > 0 ? joursOuvres(Math.min(...actifsFiltres), cal) : null,
    delaiMaxJoursOuvres: actifsFiltres.length > 0 ? joursOuvres(Math.max(...actifsFiltres), cal) : null,
    nbDansLesDelais: traitesLignes.filter((l) => l.respect).length,
    nbHorsDelais: traitesLignes.filter((l) => !l.respect).length,
    nbEnRetardActuellement: enCoursLignes.filter((l) => l.enRetard).length,
    nbDossiersRetournes: new Set(
      [...fermeesFiltrees, ...ouvertsFiltres]
        .filter((e) => (retours.get(e.dossierId) ?? 0) > 0)
        .map((e) => e.dossierId),
    ).size,
    repartitionStatuts: [...statuts.entries()]
      .map(([statut, nb]) => ({ statut, nb }))
      .sort((a, b) => b.nb - a.nb || a.statut.localeCompare(b.statut)),
  };

  // ─── Sociétés présentes dans ses données (options de filtre) ───────────────
  const societes = new Map<string, string>();
  for (const e of etapes) {
    const nom = nomsSocietes.get(e.dossier.societeId);
    if (nom) societes.set(e.dossier.societeId, nom);
  }

  const services = [...new Set(etapes.filter((e) => e.type === 'TRAVAIL').map((e) => e.service))]
    .sort((a, b) => a.localeCompare(b));

  return {
    identite: { nom: options.nom ?? null, services },
    indicateurs,
    traites: pagTraites,
    enCours: pagEnCours,
    interventionsParDossier,
    societesDisponibles: [...societes.entries()]
      .map(([id, nom]) => ({ id, nom }))
      .sort((a, b) => a.nom.localeCompare(b.nom)),
  };
}

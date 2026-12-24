import { db } from '@/lib/db';
import { Prisma } from '@prisma/client';
import type { ParamValeurs, QuestionDef } from '../types';
import {
  resultatNombre, resultatMontant, resultatTableau, resultatListe, resultatKpi, resultatVide,
  round2, enNombre, fmtAr, fmtNb, statutLabel, STATUTS_EN_COURS, LIMITE_LISTE,
} from '../results';
import { resolvePeriode } from '../periods';
import { extrairePeriode } from '../context';
import { serieMensuelle } from '../results';
import { STATUTS_CONSOMMATION, fenetreAnnuelle, PLAFOND_INDIVIDUEL_ANNUEL } from '@/lib/plafond-check';

// ─── Catalogue DIRECTION_GÉNÉRALE — 20 questions prédéfinies ─────────────────
// Périmètre : global en CONSULTATION (vision transversale, matrice 14/12).
// Aucune écriture : toutes les implémentations sont des lectures agrégées.

const T = (question: string) => ({ question });

/** Délais cibles par statut (source : src/lib/kpi-queries.ts findRetards) */
const SEUILS_RETARD: Record<string, number> = {
  RECU: 5,
  EN_ANALYSE: 10,
  VALIDE: 5,
  EN_COMPTABILITE: 5,
  EN_PAIEMENT: 5,
};

// ─── Indicateur DG plafonds — calcul pur par société (limitation B) ──────────

export interface SocietePlafondsEntree {
  nom: string;
  /** Cap individuel EFFECTIF : valeur dédiée de la société ou défaut général. */
  cap: number;
  /** Bénéficiaires actifs (assuré principal + ayants droit — chacun son plafond). */
  beneficiaires: number;
}

export interface LignePlafonds {
  nom: string;
  beneficiaires: number;
  /** Plafond cumulé = cap individuel × bénéficiaires actifs */
  plafond: number;
  /** Consommé RÉEL : dossiers PAYÉS de la fenêtre (chaîne canonique A-05) */
  reel: number;
  /** Engagé : dossiers en circuit consommateur non payés de la fenêtre */
  engage: number;
  /** Solde = plafond − (réel + engagé) ; négatif = plafond déjà dépassé */
  solde: number;
  /** Taux de consommation en % (plafond > 0, sinon 0) */
  tauxPct: number;
  /** Prévision de consommation à la fin de la fenêtre (annualisation du rythme
   *  réel observé ; fenêtre écoulée = consommation constatée ; jamais de
   *  donnée historique inventée) */
  prevision: number;
  /** DÉPASSEMENT PRÉVU / TENSION (≥ 80 %) / À SUIVRE (≥ 70 %, même seuil que
   *  les alertes du moteur plafond-check) / OK */
  risque: 'DÉPASSEMENT PRÉVU' | 'TENSION' | 'À SUIVRE' | 'OK';
}

/**
 * Ligne de consolidation des plafonds d'une société — FONCTION PURE.
 * Règles : plafond cumulé = cap individuel effectif × bénéficiaires actifs ;
 * consommation réelle vs engagée séparées (un dossier simplement reçu ne
 * compte pas — A-05) ; prévision = extrapolation linéaire du rythme observé
 * sur la fenêtre BIZ-2 ; seuils de risque alignés sur plafond-check (70 %).
 */
export function calculerLignePlafonds(
  soc: SocietePlafondsEntree,
  reel: number,
  engage: number,
  fenetre: { debut: Date; fin: Date },
  maintenant: Date,
): LignePlafonds {
  const plafond = Math.max(0, soc.cap * Math.max(0, soc.beneficiaires));
  const consomme = reel + engage;
  const solde = plafond - consomme;
  const tauxPct = plafond > 0 ? Math.round((consomme / plafond) * 1000) / 10 : 0;
  const dureeTotale = fenetre.fin.getTime() - fenetre.debut.getTime();
  const ecoule = Math.max(0, maintenant.getTime() - fenetre.debut.getTime());
  let prevision: number;
  if (ecoule <= 0 || consomme <= 0) {
    prevision = consomme; // rien d'observable → pas d'extrapolation
  } else if (ecoule >= dureeTotale) {
    prevision = consomme; // fenêtre écoulée : prévision = constaté
  } else {
    prevision = (consomme / ecoule) * dureeTotale;
  }
  const risque: LignePlafonds['risque'] =
    plafond > 0 && prevision >= plafond ? 'DÉPASSEMENT PRÉVU'
      : plafond > 0 && tauxPct >= 80 ? 'TENSION'
        : plafond > 0 && tauxPct >= 70 ? 'À SUIVRE'
          : 'OK';
  return { nom: soc.nom, beneficiaires: soc.beneficiaires, plafond, reel, engage, solde, tauxPct, prevision, risque };
}

export const questionsDirection: QuestionDef[] = [
  // ─── Vue d'ensemble ─────────────────────────────────────────────────────────
  {
    id: 'DG_VUE_ENSEMBLE',
    role: 'DIRECTION_GENERALE',
    categorie: "Vue d'ensemble",
    question: 'Quelle est la situation globale de la plateforme ?',
    params: [],
    presentation: 'KPI',
    note: 'Assurés actifs, dossiers ouverts, remboursements du mois, taux de rejet de l\'année — valeurs réelles du jour.',
    async impl() {
      const [assures, ouverts, mois, annee, rejets] = await Promise.all([
        db.assure.count({ where: { actif: true } }),
        db.dossier.count({ where: { statut: { in: STATUTS_EN_COURS } } }),
        db.dossier.aggregate({
          where: { statut: 'PAYE', datePaiement: { gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1) } },
          _sum: { montantPaye: true },
        }),
        db.dossier.count({ where: { dateReception: { gte: new Date(new Date().getFullYear(), 0, 1) } } }),
        db.dossier.count({ where: { statut: 'REJETE', dateReception: { gte: new Date(new Date().getFullYear(), 0, 1) } } }),
      ]);
      const tauxRejet = annee > 0 ? Math.round((rejets / annee) * 100) : 0;
      return resultatKpi(T('Situation globale de la plateforme'), [
        { label: 'Assurés actifs', valeur: assures, type: 'nombre' },
        { label: 'Dossiers ouverts', valeur: ouverts, type: 'nombre' },
        { label: 'Remboursements du mois (Ar)', valeur: round2(enNombre(mois._sum.montantPaye)), type: 'montant' },
        { label: 'Taux de rejet de l\'année (%)', valeur: tauxRejet, type: 'pourcentage' },
      ], `${fmtNb(assures)} assuré(s) actif(s), ${fmtNb(ouverts)} dossier(s) ouvert(s), ${fmtAr(round2(enNombre(mois._sum.montantPaye)))} remboursé(s) ce mois, taux de rejet ${tauxRejet}% sur l'année.`);
    },
  },
  {
    id: 'DG_DOSSIERS_OUVERTS',
    role: 'DIRECTION_GENERALE',
    categorie: "Vue d'ensemble",
    question: 'Combien de dossiers sont actuellement ouverts ?',
    params: [],
    presentation: 'NOMBRE',
    async impl() {
      const total = await db.dossier.count({ where: { statut: { in: STATUTS_EN_COURS } } });
      return resultatNombre(T('Dossiers ouverts'), total, `${fmtNb(total)} dossier(s) en cours de traitement (hors payés et rejetés).`, null, 'dossiers');
    },
  },
  {
    id: 'DG_REPARTITION_STATUT',
    role: 'DIRECTION_GENERALE',
    categorie: "Vue d'ensemble",
    question: 'Comment les dossiers ouverts se répartissent-ils par statut ?',
    params: [],
    presentation: 'KPI',
    async impl() {
      const rows = await db.dossier.groupBy({
        by: ['statut'],
        where: { statut: { in: STATUTS_EN_COURS } },
        _count: true,
      });
      if (rows.length === 0) return resultatVide(T('Répartition des dossiers par statut'));
      return resultatKpi(T('Répartition des dossiers ouverts par statut'),
        rows.map((r) => ({ label: statutLabel(r.statut), valeur: r._count, type: 'nombre' as const })),
        `${rows.map((r) => `${statutLabel(r.statut)} : ${fmtNb(r._count)}`).join(', ')}.`);
    },
  },
  {
    id: 'DG_ACTIVITE_PERIODE',
    role: 'DIRECTION_GENERALE',
    categorie: 'Activité',
    question: 'Quelle est l\'activité de la plateforme sur une période ?',
    params: [{ key: 'PERIODE', label: 'Période' }],
    presentation: 'KPI',
    async impl(_ctx, params) {
      const periode = resolvePeriode(extrairePeriode(params));
      const [recus, payes, rejetes] = await Promise.all([
        db.dossier.count({ where: { dateReception: { gte: periode.du, lte: periode.au } } }),
        db.dossier.count({ where: { statut: 'PAYE', datePaiement: { gte: periode.du, lte: periode.au } } }),
        db.dossier.count({ where: { statut: 'REJETE', dateReception: { gte: periode.du, lte: periode.au } } }),
      ]);
      return resultatKpi(T('Activité de la plateforme'), [
        { label: 'Dossiers reçus', valeur: recus, type: 'nombre' },
        { label: 'Dossiers payés', valeur: payes, type: 'nombre' },
        { label: 'Dossiers rejetés', valeur: rejetes, type: 'nombre' },
      ], `Sur ${periode.label.toLowerCase()} : ${fmtNb(recus)} reçu(s), ${fmtNb(payes)} payé(s), ${fmtNb(rejetes)} rejeté(s).`, periode);
    },
  },
  {
    id: 'DG_EVOLUTION_RECEPTIONS',
    role: 'DIRECTION_GENERALE',
    categorie: 'Activité',
    question: 'Comment évoluent les réceptions de dossiers par mois ?',
    params: [{ key: 'PERIODE', label: 'Période' }],
    presentation: 'GRAPHIQUE',
    async impl(_ctx, params) {
      const periode = resolvePeriode(extrairePeriode(params));
      const serie = await serieMensuelle({ champDate: 'dateReception', periode });
      if (serie.length === 0) return resultatVide(T('Évolution des réceptions'), periode);
      return {
        ...{
          type: 'GRAPHIQUE' as const,
          titre: 'Évolution mensuelle des réceptions de dossiers',
          serie,
          serieNom: 'Dossiers reçus',
          synthese: `${fmtNb(serie.reduce((s, p) => s + p.valeur, 0))} dossier(s) reçu(s) sur ${periode.label.toLowerCase()}.`,
        },
        periode: { du: periode.du.toISOString(), au: periode.au.toISOString(), label: periode.label },
        date: new Date().toISOString(),
      };
    },
  },
  {
    id: 'DG_DERNIERS_ENTRANTS',
    role: 'DIRECTION_GENERALE',
    categorie: 'Activité',
    question: 'Quels sont les derniers dossiers reçus ?',
    params: [],
    presentation: 'LISTE',
    async impl() {
      const dossiers = await db.dossier.findMany({
        orderBy: { dateReception: 'desc' },
        take: LIMITE_LISTE,
        select: { numeroDossier: true, beneficiaire: true, typeDossier: true, statut: true, dateReception: true, montantReclame: true },
      });
      if (dossiers.length === 0) return resultatVide(T('Derniers dossiers reçus'));
      return resultatListe(
        T('Derniers dossiers reçus'),
        [
          { key: 'numero', label: 'N° dossier', type: 'texte' },
          { key: 'beneficiaire', label: 'Bénéficiaire', type: 'texte' },
          { key: 'statut', label: 'Statut', type: 'statut' },
          { key: 'date', label: 'Reçu le', type: 'date' },
          { key: 'montant', label: 'Montant réclamé', type: 'montant' },
        ],
        dossiers.map((d) => ({
          numero: d.numeroDossier, beneficiaire: d.beneficiaire, statut: statutLabel(d.statut),
          date: d.dateReception.toISOString(), montant: round2(d.montantReclame),
        })),
        dossiers.length,
        `${dossiers.length} dernier(s) dossier(s) réceptionné(s).`
      );
    },
  },
  // ─── Remboursements ─────────────────────────────────────────────────────────
  {
    id: 'DG_TOTAL_REMBOURSEMENTS',
    role: 'DIRECTION_GENERALE',
    categorie: 'Remboursements',
    question: 'Quel est le montant total remboursé sur une période ?',
    params: [{ key: 'PERIODE', label: 'Période' }],
    presentation: 'MONTANT',
    async impl(_ctx, params) {
      const periode = resolvePeriode(extrairePeriode(params));
      const res = await db.dossier.aggregate({
        where: { statut: 'PAYE', datePaiement: { gte: periode.du, lte: periode.au } },
        _sum: { montantPaye: true },
        _count: true,
      });
      const montant = round2(enNombre(res._sum.montantPaye));
      return resultatMontant(T('Montant total remboursé'), montant,
        `${fmtAr(montant)} remboursé(s) sur ${fmtNb(res._count)} dossier(s) payé(s) — ${periode.label.toLowerCase()}.`, periode);
    },
  },
  {
    id: 'DG_EVOLUTION_REMBOURSEMENTS',
    role: 'DIRECTION_GENERALE',
    categorie: 'Remboursements',
    question: 'Comment évoluent les remboursements par mois ?',
    params: [{ key: 'PERIODE', label: 'Période' }],
    presentation: 'GRAPHIQUE',
    async impl(_ctx, params) {
      const periode = resolvePeriode(extrairePeriode(params));
      const serie = await serieMensuelle({ champDate: 'datePaiement', champSomme: 'montantPaye', periode, filtres: [Prisma.sql`AND "statut" = 'PAYE'`] });
      if (serie.length === 0) return resultatVide(T('Évolution des remboursements'), periode);
      return {
        ...{
          type: 'GRAPHIQUE' as const,
          titre: 'Évolution mensuelle des remboursements',
          serie,
          serieNom: 'Montant payé (Ar)',
          synthese: `Total remboursé : ${fmtAr(serie.reduce((s, p) => s + p.valeur, 0))} sur ${periode.label.toLowerCase()}.`,
        },
        periode: { du: periode.du.toISOString(), au: periode.au.toISOString(), label: periode.label },
        date: new Date().toISOString(),
      };
    },
  },
  {
    id: 'DG_DERNIERES_DECISIONS',
    role: 'DIRECTION_GENERALE',
    categorie: 'Remboursements',
    question: 'Quelles sont les dernières décisions (paiements et rejets) ?',
    params: [],
    presentation: 'LISTE',
    async impl() {
      const dossiers = await db.dossier.findMany({
        where: { statut: { in: ['PAYE', 'REJETE'] } },
        orderBy: { updatedAt: 'desc' },
        take: LIMITE_LISTE,
        select: { numeroDossier: true, beneficiaire: true, statut: true, montantPaye: true, montantReclame: true, datePaiement: true, updatedAt: true },
      });
      if (dossiers.length === 0) return resultatVide(T('Dernières décisions'));
      return resultatListe(
        T('Dernières décisions (payés et rejetés)'),
        [
          { key: 'numero', label: 'N° dossier', type: 'texte' },
          { key: 'beneficiaire', label: 'Bénéficiaire', type: 'texte' },
          { key: 'statut', label: 'Décision', type: 'statut' },
          { key: 'montant', label: 'Montant concerné', type: 'montant' },
          { key: 'date', label: 'Décidé le', type: 'date' },
        ],
        dossiers.map((d) => ({
          numero: d.numeroDossier,
          beneficiaire: d.beneficiaire,
          statut: statutLabel(d.statut),
          montant: round2(d.montantPaye ?? d.montantReclame),
          date: (d.datePaiement ?? d.updatedAt).toISOString(),
        })),
        dossiers.length,
        `${dossiers.length} dernière(s) décision(s) enregistrée(s) (montant payé si payé, réclamé si rejeté).`
      );
    },
  },
  // ─── Délais & qualité ───────────────────────────────────────────────────────
  {
    id: 'DG_DELAI_MOYEN_PAIEMENT',
    role: 'DIRECTION_GENERALE',
    categorie: 'Délais & qualité',
    question: 'Quel est le délai moyen entre réception et paiement ?',
    params: [{ key: 'PERIODE', label: 'Période (sur date de paiement)' }],
    presentation: 'NOMBRE',
    async impl(_ctx, params) {
      const periode = resolvePeriode(extrairePeriode(params));
      const rows = await db.dossier.findMany({
        where: { statut: 'PAYE', datePaiement: { gte: periode.du, lte: periode.au } },
        select: { dateReception: true, datePaiement: true },
        take: 1000,
      });
      if (rows.length === 0) return resultatVide(T('Délai moyen de traitement'), periode);
      const jours = rows.map((d) => (d.datePaiement!.getTime() - d.dateReception.getTime()) / 86_400_000);
      const moyen = Math.round((jours.reduce((s, j) => s + j, 0) / jours.length) * 10) / 10;
      return resultatNombre(T('Délai moyen réception → paiement'), moyen,
        `${String(moyen).replace('.', ',')} jour(s) en moyenne sur ${fmtNb(rows.length)} dossier(s) payé(s) — ${periode.label.toLowerCase()}.`, periode, 'jours');
    },
  },
  {
    id: 'DG_DOSSIERS_RETARD',
    role: 'DIRECTION_GENERALE',
    categorie: 'Délais & qualité',
    question: 'Quels dossiers sont en retard de traitement ?',
    params: [],
    presentation: 'LISTE',
    note: 'Retard = délai cible dépassé par étape (Réception 5 j, Analyse 10 j, Validation/Comptabilité 5 j) — mêmes seuils que les alertes KPI.',
    async impl() {
      const dossiers = await db.dossier.findMany({
        where: { statut: { in: STATUTS_EN_COURS } },
        select: { numeroDossier: true, beneficiaire: true, statut: true, dateReception: true },
        orderBy: { dateReception: 'asc' },
        take: 200,
      });
      const maintenant = Date.now();
      const enRetard = dossiers
        .map((d) => ({ ...d, jours: (maintenant - d.dateReception.getTime()) / 86_400_000 }))
        .filter((d) => d.jours > (SEUILS_RETARD[d.statut] ?? 10))
        .slice(0, LIMITE_LISTE);
      if (enRetard.length === 0) return resultatVide(T('Dossiers en retard'));
      return resultatListe(
        T('Dossiers en retard de traitement'),
        [
          { key: 'numero', label: 'N° dossier', type: 'texte' },
          { key: 'beneficiaire', label: 'Bénéficiaire', type: 'texte' },
          { key: 'statut', label: 'Étape', type: 'statut' },
          { key: 'jours', label: 'Jours depuis réception', type: 'nombre' },
        ],
        enRetard.map((d) => ({
          numero: d.numeroDossier, beneficiaire: d.beneficiaire, statut: statutLabel(d.statut),
          jours: Math.floor(d.jours),
        })),
        enRetard.length,
        `${enRetard.length} dossier(s) au-delà du délai cible de leur étape (analyse complète via les alertes KPI).`
      );
    },
  },
  {
    id: 'DG_TAUX_REJET',
    role: 'DIRECTION_GENERALE',
    categorie: 'Délais & qualité',
    question: 'Quel est le taux de rejet sur une période ?',
    params: [{ key: 'PERIODE', label: 'Période (sur date de réception)' }],
    presentation: 'NOMBRE',
    async impl(_ctx, params) {
      const periode = resolvePeriode(extrairePeriode(params));
      const [total, rejetes] = await Promise.all([
        db.dossier.count({ where: { dateReception: { gte: periode.du, lte: periode.au } } }),
        db.dossier.count({ where: { statut: 'REJETE', dateReception: { gte: periode.du, lte: periode.au } } }),
      ]);
      const taux = total > 0 ? Math.round((rejetes / total) * 1000) / 10 : 0;
      return resultatNombre(T('Taux de rejet'), taux,
        `${String(taux).replace('.', ',')} % de dossiers rejetés (${fmtNb(rejetes)} rejet(s) sur ${fmtNb(total)} dossier(s)) — ${periode.label.toLowerCase()}.`, periode, '%');
    },
  },
  // ─── Finance ────────────────────────────────────────────────────────────────
  {
    id: 'DG_DOSSIERS_EN_PAIEMENT',
    role: 'DIRECTION_GENERALE',
    categorie: 'Finance',
    question: 'Quels dossiers attendent un paiement ?',
    params: [],
    presentation: 'LISTE',
    async impl() {
      const dossiers = await db.dossier.findMany({
        where: { statut: { in: ['EN_COMPTABILITE', 'EN_PAIEMENT'] } },
        orderBy: { dateReception: 'asc' },
        take: LIMITE_LISTE,
        select: { numeroDossier: true, beneficiaire: true, statut: true, dateReception: true, montantValide: true, montantReclame: true },
      });
      if (dossiers.length === 0) return resultatVide(T('Dossiers en attente de paiement'));
      return resultatListe(
        T('Dossiers en attente de paiement'),
        [
          { key: 'numero', label: 'N° dossier', type: 'texte' },
          { key: 'beneficiaire', label: 'Bénéficiaire', type: 'texte' },
          { key: 'statut', label: 'Statut', type: 'statut' },
          { key: 'montant', label: 'Montant validé', type: 'montant' },
        ],
        dossiers.map((d) => ({
          numero: d.numeroDossier, beneficiaire: d.beneficiaire, statut: statutLabel(d.statut),
          montant: round2(d.montantValide ?? d.montantReclame),
        })),
        dossiers.length,
        `${dossiers.length} dossier(s) dans le circuit comptable (en comptabilité / en paiement).`
      );
    },
  },
  {
    id: 'DG_RESTE_A_PAYER',
    role: 'DIRECTION_GENERALE',
    categorie: 'Finance',
    question: 'Quel est le reste à payer sur les dossiers en cours ?',
    params: [],
    presentation: 'MONTANT',
    async impl() {
      const res = await db.dossier.aggregate({
        where: { statut: { in: STATUTS_EN_COURS } },
        _sum: { montantReclame: true, montantPaye: true },
        _count: true,
      });
      const montant = round2(enNombre(res._sum.montantReclame) - enNombre(res._sum.montantPaye));
      return resultatMontant(T('Reste à payer (dossiers ouverts)'), montant,
        `${fmtAr(montant)} restant sur ${fmtNb(res._count)} dossier(s) en cours (montants réclamés moins paiements déjà effectués).`);
    },
  },
  // ─── Contrats & sociétés ────────────────────────────────────────────────────
  {
    id: 'DG_CONTRATS_ACTIFS',
    role: 'DIRECTION_GENERALE',
    categorie: 'Contrats & sociétés',
    question: 'Combien de contrats sont actifs et quel est leur budget ?',
    params: [],
    presentation: 'KPI',
    async impl() {
      const res = await db.contrat.aggregate({
        where: { statut: 'ACTIF' },
        _count: true,
        _sum: { budgetAnnuel: true, budgetUtilise: true },
      });
      return resultatKpi(T('Contrats actifs'), [
        { label: 'Contrats actifs', valeur: res._count, type: 'nombre' },
        { label: 'Budget annuel total (Ar)', valeur: round2(enNombre(res._sum.budgetAnnuel)), type: 'montant' },
        { label: 'Budget utilisé (Ar)', valeur: round2(enNombre(res._sum.budgetUtilise)), type: 'montant' },
      ], `${fmtNb(res._count)} contrat(s) actif(s) — budget annuel ${fmtAr(round2(enNombre(res._sum.budgetAnnuel)))}, utilisé ${fmtAr(round2(enNombre(res._sum.budgetUtilise)))}.`);
    },
  },
  {
    id: 'DG_CONTRATS_ECHEANCE',
    role: 'DIRECTION_GENERALE',
    categorie: 'Contrats & sociétés',
    question: 'Quels contrats arrivent bientôt à échéance ?',
    params: [],
    presentation: 'LISTE',
    note: 'Contrats ACTIF dont la date de fin tombe dans les 90 prochains jours.',
    async impl() {
      const limite = new Date(Date.now() + 90 * 86_400_000);
      const contrats = await db.contrat.findMany({
        where: { statut: 'ACTIF', dateFin: { lte: limite, gte: new Date() } },
        orderBy: { dateFin: 'asc' },
        take: LIMITE_LISTE,
        select: { reference: true, dateFin: true, budgetAnnuel: true, societe: { select: { nom: true } } },
      });
      if (contrats.length === 0) return resultatVide(T('Contrats arrivant à échéance'));
      return resultatListe(
        T('Contrats arrivant à échéance (90 jours)'),
        [
          { key: 'reference', label: 'Référence', type: 'texte' },
          { key: 'societe', label: 'Société', type: 'texte' },
          { key: 'dateFin', label: 'Échéance', type: 'date' },
          { key: 'budget', label: 'Budget annuel', type: 'montant' },
        ],
        contrats.map((c) => ({
          reference: c.reference, societe: c.societe?.nom ?? '—', dateFin: c.dateFin.toISOString(), budget: round2(c.budgetAnnuel),
        })),
        contrats.length,
        `${contrats.length} contrat(s) expire(nt) dans les 90 prochains jours.`
      );
    },
  },
  {
    id: 'DG_SOCIETES_TOP_CONSO',
    role: 'DIRECTION_GENERALE',
    categorie: 'Contrats & sociétés',
    question: 'Quelles sociétés consomment le plus sur une période ?',
    params: [{ key: 'PERIODE', label: 'Période (sur date de paiement)' }],
    presentation: 'TABLEAU',
    async impl(_ctx, params) {
      const periode = resolvePeriode(extrairePeriode(params));
      const rows: { societe: string; total: bigint | number | null }[] = await db.$queryRaw`
        SELECT s."nom" AS societe, COALESCE(SUM(d."montantPaye"), 0) AS total
        FROM "Dossier" d
        JOIN "Societe" s ON s."id" = d."societeId"
        WHERE d."statut" = 'PAYE' AND d."datePaiement" >= ${periode.du} AND d."datePaiement" <= ${periode.au}
        GROUP BY s."nom"
        ORDER BY total DESC
        LIMIT ${LIMITE_LISTE}
      `;
      if (rows.length === 0) return resultatVide(T('Sociétés les plus consommatrices'), periode);
      return resultatTableau(
        T('Sociétés les plus consommatrices'),
        [
          { key: 'societe', label: 'Société', type: 'texte' },
          { key: 'rembourse', label: 'Montant remboursé', type: 'montant' },
        ],
        rows.map((r) => ({ societe: r.societe, rembourse: round2(enNombre(r.total)) })),
        rows.length,
        `Top ${rows.length} société(s) par remboursements payés — ${periode.label.toLowerCase()}.`,
        periode
      );
    },
  },
  // ─── Référentiels & plafonds ────────────────────────────────────────────────
  {
    id: 'DG_ASSURES_ACTIFS',
    role: 'DIRECTION_GENERALE',
    categorie: 'Référentiels & plafonds',
    question: 'Combien d\'assurés actifs compte la plateforme ?',
    params: [],
    presentation: 'NOMBRE',
    async impl() {
      const total = await db.assure.count({ where: { actif: true } });
      const societes = await db.societe.count({ where: { actif: true } });
      return resultatNombre(T('Assurés actifs'), total,
        `${fmtNb(total)} assuré(s) actif(s) rattaché(s) à ${fmtNb(societes)} société(s) active(s).`, null, 'assurés');
    },
  },
  {
    id: 'DG_UTILISATEURS_PAR_ROLE',
    role: 'DIRECTION_GENERALE',
    categorie: 'Référentiels & plafonds',
    question: 'Comment les comptes utilisateurs se répartissent-ils par rôle ?',
    params: [],
    presentation: 'TABLEAU',
    async impl() {
      const rows = await db.utilisateur.groupBy({ by: ['role'], _count: true, orderBy: { _count: { role: 'desc' } } });
      if (rows.length === 0) return resultatVide(T('Comptes utilisateurs par rôle'));
      return resultatTableau(
        T('Comptes utilisateurs par rôle'),
        [
          { key: 'role', label: 'Rôle', type: 'texte' },
          { key: 'nb', label: 'Nombre de comptes', type: 'nombre' },
        ],
        rows.map((r) => ({ role: r.role, nb: r._count })),
        rows.length,
        `${rows.length} rôle(s) représenté(s) dans les comptes de la plateforme.`
      );
    },
  },
  {
    id: 'DG_PLAFONDS_TENSION',
    role: 'DIRECTION_GENERALE',
    categorie: 'Référentiels & plafonds',
    question: 'Quels contrats et bénéficiaires risquent de dépasser leur plafond annuel ?',
    params: [],
    presentation: 'TABLEAU',
    note: 'Vision consolidée des plafonds individuels (limitation B — PR #26 §5.2). Fenêtre annuelle BIZ-2 (année de réception) ; statuts consommateurs A-05 (source unique plafond-check.ts). Consommé RÉEL = dossiers PAYÉS ; ENGAGÉ = dossiers en circuit consommateur (montants de la chaîne canonique montantPaye → montantValide → montantEligible → montantReclame) ; un dossier simplement reçu ne compte PAS. Prévision = annualisation du rythme réel observé (aucune donnée inventée). Estimation indicative : le contrôle exact par acte (min des deux reliquats) reste celui des routes de traitement.',
    async impl() {
      const fenetre = fenetreAnnuelle(new Date());
      const maintenant = new Date();
      const statuts = Prisma.join(STATUTS_CONSOMMATION.map((s) => Prisma.sql`${s}`), ', ');
      // 1. Sociétés actives avec contrat ACTIF : cap individuel + bénéficiaires actifs
      //    (chaque bénéficiaire — assuré principal ou ayant droit — consomme son
      //    PROPRE plafond annuel, audit §12).
      const societes: { id: string; nom: unknown; plafondIndividuelAnnuel: unknown; beneficiaires: unknown }[] = await db.$queryRaw`
        SELECT s."id", s."nom", s."plafondIndividuelAnnuel",
               (SELECT COUNT(*) FROM "Assure" a WHERE a."societeId" = s."id" AND a."actif" = true) AS beneficiaires
        FROM "Societe" s
        WHERE s."actif" = true
          AND EXISTS (SELECT 1 FROM "Contrat" c WHERE c."societeId" = s."id" AND c."statut" = 'ACTIF')
        ORDER BY s."nom"
        LIMIT 500
      `;
      if (societes.length === 0) return resultatVide(T('Consolidation des plafonds annuels'));
      // 2. Consommation par société — décomposition RÉEL (payés) / ENGAGÉ (en
      //    circuit consommateur), montants de la chaîne canonique A-05.
      const conso: { societeId: string; reel: unknown; engage: unknown }[] = await db.$queryRaw`
        SELECT d."societeId",
               COALESCE(SUM(CASE WHEN d."statut" = 'PAYE'
                 THEN COALESCE(d."montantPaye", d."montantValide", d."montantEligible", d."montantReclame", 0) ELSE 0 END), 0) AS reel,
               COALESCE(SUM(CASE WHEN d."statut" <> 'PAYE'
                 THEN COALESCE(d."montantPaye", d."montantValide", d."montantEligible", d."montantReclame", 0) ELSE 0 END), 0) AS engage
        FROM "Dossier" d
        WHERE d."dateReception" >= ${fenetre.debut} AND d."dateReception" <= ${fenetre.fin}
          AND d."statut" IN (${statuts})
        GROUP BY d."societeId"
      `;
      const consoParSociete = new Map(conso.map((c) => [c.societeId, { reel: enNombre(c.reel), engage: enNombre(c.engage) }]));
      // 3. Bénéficiaires individuels à ≥ 80 % de leur plafond (compte exact, borné par SQL).
      const capDefaut = PLAFOND_INDIVIDUEL_ANNUEL.toString();
      const tensionRows: { nb: unknown }[] = await db.$queryRaw`
        SELECT COUNT(*) AS nb FROM (
          SELECT a."id"
          FROM "Dossier" d
          JOIN "Assure" a ON a."id" = d."assureId" AND a."actif" = true
          LEFT JOIN "Societe" s ON s."id" = a."societeId"
          WHERE d."dateReception" >= ${fenetre.debut} AND d."dateReception" <= ${fenetre.fin}
            AND d."statut" IN (${statuts})
          GROUP BY a."id", s."plafondIndividuelAnnuel"
          HAVING COALESCE(SUM(COALESCE(d."montantPaye", d."montantValide", d."montantEligible", d."montantReclame", 0)), 0)
                 >= 0.8 * COALESCE(s."plafondIndividuelAnnuel", ${capDefaut}::numeric)
        ) t
      `;
      const nbBeneficiairesTension = enNombre(tensionRows[0]?.nb) ?? 0;
      // 4. Lignes par société (calcul pur testable : calculerLignePlafonds)
      const lignes = societes
        .map((s) => {
          const c = consoParSociete.get(s.id) ?? { reel: 0, engage: 0 };
          return calculerLignePlafonds(
            {
              nom: String(s.nom ?? '—'),
              cap: s.plafondIndividuelAnnuel != null ? enNombre(s.plafondIndividuelAnnuel) : enNombre(PLAFOND_INDIVIDUEL_ANNUEL),
              beneficiaires: enNombre(s.beneficiaires) ?? 0,
            },
            c.reel,
            c.engage,
            fenetre,
            maintenant,
          );
        })
        .sort((a, b) => b.tauxPct - a.tauxPct);
      const aRisque = lignes.filter((l) => l.risque === 'DÉPASSEMENT PRÉVU' || l.risque === 'TENSION').length;
      const affichees = lignes.slice(0, LIMITE_LISTE);
      return resultatTableau(
        T(`Consommation des plafonds par société — année ${fenetre.annee}`),
        [
          { key: 'societe', label: 'Société (contrat)', type: 'texte' },
          { key: 'beneficiaires', label: 'Bénéficiaires actifs', type: 'nombre' },
          { key: 'plafond', label: 'Plafond cumulé', type: 'montant' },
          { key: 'reel', label: 'Consommé réel (payés)', type: 'montant' },
          { key: 'engage', label: 'Engagé en circuit', type: 'montant' },
          { key: 'solde', label: 'Solde disponible', type: 'montant' },
          { key: 'taux', label: 'Taux (%)', type: 'nombre' },
          { key: 'prevision', label: 'Prévision fin de période', type: 'montant' },
          { key: 'risque', label: 'Risque', type: 'texte' },
        ],
        affichees.map((l) => ({
          societe: l.nom,
          beneficiaires: l.beneficiaires,
          plafond: round2(l.plafond),
          reel: round2(l.reel),
          engage: round2(l.engage),
          solde: round2(l.solde),
          taux: l.tauxPct,
          prevision: round2(l.prevision),
          risque: l.risque,
        })),
        lignes.length,
        `${lignes.length} société(s) sous contrat actif — ${aRisque} en tension (≥ 80 % ou dépassement prévu), ${fmtNb(nbBeneficiairesTension)} bénéficiaire(s) individuel(s) à 80 % ou plus de leur plafond. Réel = payés ; engagé = dossiers en circuit consommateur (un dossier simplement reçu ne compte pas) ; prévision = annualisation du rythme observé de l'année ${fenetre.annee} — aucune donnée historique inventée.`,
        null,
      );
    },
  },
];

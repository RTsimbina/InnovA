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
    question: 'Quels assurés approchent de leur plafond annuel ?',
    params: [],
    presentation: 'LISTE',
    note: 'Consommation estimée = montants validés/payés de l\'année civile (statuts consommateurs), comparée au plafond individuel (société ou défaut 3 500 000 Ar). Estimation indicative, différente du contrôle exact par acte.',
    async impl() {
      const fenetre = fenetreAnnuelle(new Date());
      const statuts = Prisma.join(STATUTS_CONSOMMATION.map((s) => Prisma.sql`${s}`), ', ');
      const rows: { assureId: string; nom: unknown; prenom: unknown; matricule: unknown; societe: unknown; consomme: unknown; plafond: unknown }[] = await db.$queryRaw`
        SELECT a."id" AS "assureId", a."nom", a."prenom", a."matricule", s."nom" AS societe,
               COALESCE(SUM(COALESCE(d."montantPaye", d."montantValide")), 0) AS consomme,
               COALESCE(s."plafondIndividuelAnnuel", ${PLAFOND_INDIVIDUEL_ANNUEL.toString()}) AS plafond
        FROM "Dossier" d
        JOIN "Assure" a ON a."id" = d."assureId"
        LEFT JOIN "Societe" s ON s."id" = a."societeId"
        WHERE d."dateReception" >= ${fenetre.debut} AND d."dateReception" <= ${fenetre.fin}
          AND d."statut" IN (${statuts}) AND d."assureId" IS NOT NULL
        GROUP BY a."id", a."nom", a."prenom", a."matricule", s."nom", s."plafondIndividuelAnnuel"
        LIMIT 500
      `;
      const enTension = rows
        .map((r) => ({ ...r, consomme: enNombre(r.consomme), plafond: enNombre(r.plafond) }))
        .filter((r) => r.plafond > 0 && r.consomme / r.plafond >= 0.8)
        .sort((a, b) => b.consomme / b.plafond - a.consomme / a.plafond)
        .slice(0, LIMITE_LISTE);
      if (enTension.length === 0) return resultatVide(T('Assurés proches du plafond annuel'));
      return resultatListe(
        T('Assurés proches du plafond annuel (≥ 80 %)'),
        [
          { key: 'assure', label: 'Assuré', type: 'texte' },
          { key: 'societe', label: 'Société', type: 'texte' },
          { key: 'consomme', label: 'Consommé (estimé)', type: 'montant' },
          { key: 'plafond', label: 'Plafond annuel', type: 'montant' },
          { key: 'taux', label: 'Utilisation (%)', type: 'nombre' },
        ],
        enTension.map((r) => ({
          assure: [r.nom, r.prenom].filter(Boolean).join(' ') || (r.matricule as string) || '—',
          societe: (r.societe as string) ?? '—',
          consomme: round2(r.consomme),
          plafond: round2(r.plafond),
          taux: Math.round((r.consomme / r.plafond) * 100),
        })),
        enTension.length,
        `${enTension.length} assuré(s) à 80 % ou plus de leur plafond annuel (consommation estimée sur l'année ${fenetre.annee}).`
      );
    },
  },
];

import { db } from '@/lib/db';
import { Prisma } from '@prisma/client';
import type { AssistantContext, ParamValeurs, QuestionDef } from '../types';
import {
  resultatNombre, resultatMontant, resultatTableau, resultatListe, resultatKpi, resultatVide,
  round2, enNombre, fmtAr, fmtNb, statutLabel, COLONNES_DOSSIER, lignesDossiers, LIMITE_LISTE,
} from '../results';
import { resolvePeriode } from '../periods';
import { extrairePeriode } from '../context';
import { tempsActifMs } from '@/lib/kpi-performance';

// ─── Catalogue RESPONSABLE_SERVICE — 20 questions prédéfinies ────────────────
// Périmètre : FORCÉ au service rattaché au compte (Utilisateur.serviceResponsable,
// relu en base à chaque question — jamais depuis le client). Le responsable
// consulte l'activité, la charge et la performance de SON service uniquement.

const T = (question: string) => ({ question });

const MS_JOUR = 86_400_000;

/** Délais cibles par statut (source : src/lib/kpi-queries.ts findRetards) */
const SEUILS_RETARD: Record<string, number> = {
  RECU: 5,
  EN_ANALYSE: 10,
  VALIDE: 5,
  EN_COMPTABILITE: 5,
  EN_PAIEMENT: 5,
};

/** Périmètre d'un service : statuts du circuit portés + champ d'assignation. */
export interface PerimetreService {
  service: string;
  roleCollaborateurs: string;
  statuts: string[];
  champGestionnaire: 'gestionnaireAccueilId' | 'gestionnaireTechniqueId' | 'gestionnaireControleMedicalId' | 'gestionnaireComptaId';
  retours: string[];
}

const PERIMETRES: Record<string, PerimetreService> = {
  ACCUEIL: {
    service: 'ACCUEIL',
    roleCollaborateurs: 'ACCUEIL',
    statuts: ['RECU'],
    champGestionnaire: 'gestionnaireAccueilId',
    retours: [],
  },
  TECHNIQUE: {
    service: 'TECHNIQUE',
    roleCollaborateurs: 'TECHNIQUE',
    statuts: ['VALIDE', 'RETOURNE_GESTIONNAIRE'],
    champGestionnaire: 'gestionnaireTechniqueId',
    retours: ['RETOURNE_GESTIONNAIRE'],
  },
  CONTROLE_MEDICAL: {
    service: 'CONTROLE_MEDICAL',
    roleCollaborateurs: 'SANTE',
    statuts: ['EN_ANALYSE'],
    champGestionnaire: 'gestionnaireControleMedicalId',
    retours: ['RETOURNE_DIRECTEUR_MEDICAL'],
  },
  COMPTABILITE: {
    service: 'COMPTABILITE',
    roleCollaborateurs: 'COMPTABILITE',
    statuts: ['EN_COMPTABILITE', 'EN_PAIEMENT'],
    champGestionnaire: 'gestionnaireComptaId',
    retours: [],
  },
};

/** Résout le périmètre du RS depuis la BASE (rattachement réel du compte).
 *  Exporté pour le moteur de suggestions (mesures du même périmètre). */
export async function perimetreDuContexte(ctx: AssistantContext): Promise<PerimetreService | null> {
  const moi = await db.utilisateur.findUnique({
    where: { id: ctx.userId },
    select: { serviceResponsable: true, actif: true },
  });
  if (!moi?.actif || !moi.serviceResponsable) return null;
  return PERIMETRES[moi.serviceResponsable] ?? null;
}

// ─── Délai moyen HORS SUSPENSIONS (limitation C du rapport PR #26 §5.3) ─────

/** Entrée pure : une étape et ses fenêtres de suspension horodatées. */
export interface EtapeDelaiEntree {
  dateAffectation: Date;
  dateDebut?: Date | null;
  dateFin?: Date | null;
  suspensions: Array<{ suspenduA: Date; reprisA: Date | null; motif: string }>;
}

export interface DelaiAggregat {
  /** Étapes effectivement mesurées (hors horodatages incohérents) */
  nbEtapes: number;
  /** Étapes encore ouvertes (dateFin null), arrêtées à finMesure */
  nbOuvertes: number;
  /** Étapes à horodatage incohérent (fin ≤ début) — exclues, jamais reconstruites */
  nbIncoherentes: number;
  /** Délai BRUT total moyen (jours, 2 décimales) */
  brutMoyenJours: number | null;
  /** Suspensions cumulées moyennes (jours, 2 décimales) */
  suspMoyenJours: number | null;
  /** Délai NET hors suspensions (jours, 2 décimales) */
  netMoyenJours: number | null;
}

/**
 * Délai moyen d'un service, brut et HORS SUSPENSIONS — règles identiques aux
 * KPI officiels (kpi-performance.ts, source unique des durées) :
 *   - début effectif = dateDebut (à défaut dateAffectation — « traitement
 *     instantané », même repli documenté du moteur KPI) ;
 *   - fin de mesure  = dateFin (à défaut la date du jour pour les étapes
 *     encore ouvertes) ;
 *   - temps actif    = tempsActifMs() du moteur — brut − Σ suspensions
 *     intersectées, borné à ≥ 0 ; les suspensions ouvertes (reprisA null)
 *     courent jusqu'à la fin de mesure.
 *
 * Les événements incohérents (fin ≤ début) sont COMPTEURS dans nbIncoherentes
 * et exclus du calcul — l'historique n'est jamais reconstruit artificiellement.
 */
export function delaiServiceHorsSuspensions(etapes: EtapeDelaiEntree[], finMesure: Date): DelaiAggregat {
  let nbIncoherentes = 0;
  let nbOuvertes = 0;
  const bruts: number[] = [];
  const susp: number[] = [];
  const nets: number[] = [];
  for (const e of etapes) {
    if (!e.dateFin) nbOuvertes += 1;
    const debut = (e.dateDebut ?? e.dateAffectation).getTime();
    const fin = Math.min((e.dateFin ?? finMesure).getTime(), finMesure.getTime());
    if (fin < debut) {
      // Historique incohérent : signalé et exclu — aucune reconstruction.
      // (fin == début est une fermeture instantanée légitime : durée nulle.)
      nbIncoherentes += 1;
      continue;
    }
    const brut = fin - debut;
    const net = tempsActifMs(
      { dateAffectation: e.dateAffectation, dateDebut: e.dateDebut ?? null, dateFin: e.dateFin ?? null },
      e.suspensions,
      new Date(fin),
    );
    const s = Math.max(0, brut - net);
    bruts.push(brut);
    susp.push(s);
    nets.push(brut - s);
  }
  // Moyennes en JOURS, 2 décimales — même convention d'unité que le moteur KPI
  // (jours() = round2(ms / MS_JOUR), conversion unique en fin d'agrégation).
  const moyenneJours = (arr: number[]) => {
    if (arr.length === 0) return null;
    const moyMs = arr.reduce((a, b) => a + b, 0) / arr.length;
    return Math.round((moyMs / MS_JOUR) * 100) / 100;
  };
  return {
    nbEtapes: bruts.length,
    nbOuvertes,
    nbIncoherentes,
    brutMoyenJours: moyenneJours(bruts),
    suspMoyenJours: moyenneJours(susp),
    netMoyenJours: moyenneJours(nets),
  };
}

/** Réponse explicite quand le compte n'est rattaché à aucun service connu. */
function resultatSansService(q: { question: string }) {
  return {
    type: 'TEXTE' as const,
    titre: q.question,
    synthese:
      "Votre compte n'est rattaché à aucun service de la plateforme (Accueil, Technique, Contrôle médical ou Comptabilité). Contactez votre administrateur pour définir votre serviceResponsable.",
    periode: null,
    date: new Date().toISOString(),
  };
}

export const questionsService: QuestionDef[] = [
  {
    id: 'RS_SERVICE_PERIMETRE',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Mon service',
    question: 'Quelle est la situation actuelle de mon service ?',
    params: [],
    presentation: 'KPI',
    note: 'Périmètre forcé : statuts du circuit portés par votre serviceResponsable.',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Situation de mon service'));
      const [actifs, etapesOuvertes, collaborateurs] = await Promise.all([
        db.dossier.count({ where: { statut: { in: p.statuts } } }),
        db.etapeTraitement.count({ where: { service: p.service, dateFin: null } }),
        db.etapeTraitement.groupBy({ by: ['userId'], where: { service: p.service, dateFin: null, userId: { not: null } } }),
      ]);
      return resultatKpi(T(`Situation du service ${p.service}`), [
        { label: 'Dossiers dans le circuit du service', valeur: actifs, type: 'nombre' },
        { label: 'Étapes de traitement ouvertes', valeur: etapesOuvertes, type: 'nombre' },
        { label: 'Collaborateurs chargés', valeur: collaborateurs.length, type: 'nombre' },
      ], `${fmtNb(actifs)} dossier(s) dans le périmètre du service ${p.service}, ${fmtNb(etapesOuvertes)} étape(s) ouverte(s) portée(s) par ${fmtNb(collaborateurs.length)} collaborateur(s).`);
    },
  },
  {
    id: 'RS_DOSSIERS_ATTENTE',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Mon service',
    question: 'Quels dossiers sont en attente dans mon service ?',
    params: [],
    presentation: 'LISTE',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Dossiers en attente de mon service'));
      const { total, lignes } = await lignesDossiers({ statut: { in: p.statuts } }, 'dateReception');
      if (total === 0) return resultatVide(T('Dossiers en attente de mon service'));
      return resultatListe(T(`Dossiers en attente — service ${p.service}`), COLONNES_DOSSIER, lignes, total,
        `${fmtNb(total)} dossier(s) actuellement dans le circuit du service ${p.service} (liste des ${LIMITE_LISTE} plus anciens).`);
    },
  },
  {
    id: 'RS_DOSSIERS_A_ASSIGNER',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Mon service',
    question: 'Quels dossiers de mon service restent à assigner ?',
    params: [],
    presentation: 'LISTE',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Dossiers à assigner'));
      const { total, lignes } = await lignesDossiers({ statut: { in: p.statuts }, [p.champGestionnaire]: null }, 'dateReception');
      if (total === 0) return resultatVide(T('Dossiers à assigner'));
      return resultatListe(T(`Dossiers à assigner — service ${p.service}`), COLONNES_DOSSIER, lignes, total,
        `${fmtNb(total)} dossier(s) du service sans collaborateur assigné.`);
    },
  },
  {
    id: 'RS_RETOURS_TRAITER',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Mon service',
    question: 'Quels dossiers retournés attendent mon service ?',
    params: [],
    presentation: 'LISTE',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Dossiers retournés'));
      if (p.retours.length === 0) {
        return resultatVide(T('Dossiers retournés'));
      }
      const { total, lignes } = await lignesDossiers({ statut: { in: p.retours } }, 'updatedAt');
      if (total === 0) return resultatVide(T('Dossiers retournés'));
      return resultatListe(T(`Dossiers retournés — service ${p.service}`), COLONNES_DOSSIER, lignes, total,
        `${fmtNb(total)} dossier(s) officiellement retourné(s) au traitement du service ${p.service}.`);
    },
  },
  {
    id: 'RS_DOSSIERS_RETARD',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Quels dossiers de mon service sont en retard ?',
    params: [],
    presentation: 'LISTE',
    note: 'Retard = délai cible de l\'étape dépassé (Réception 5 j, Analyse 10 j, Validation/Comptabilité 5 j) — mêmes seuils que les alertes KPI.',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Dossiers en retard de mon service'));
      const dossiers = await db.dossier.findMany({
        where: { statut: { in: p.statuts } },
        select: { numeroDossier: true, beneficiaire: true, statut: true, dateReception: true },
        orderBy: { dateReception: 'asc' },
        take: 200,
      });
      const maintenant = Date.now();
      const enRetard = dossiers
        .map((d) => ({ ...d, jours: (maintenant - d.dateReception.getTime()) / MS_JOUR }))
        .filter((d) => d.jours > (SEUILS_RETARD[d.statut] ?? 10))
        .slice(0, LIMITE_LISTE);
      if (enRetard.length === 0) return resultatVide(T('Dossiers en retard de mon service'));
      return resultatListe(
        T(`Dossiers en retard — service ${p.service}`),
        [
          { key: 'numero', label: 'N° dossier', type: 'texte' },
          { key: 'beneficiaire', label: 'Bénéficiaire', type: 'texte' },
          { key: 'statut', label: 'Étape', type: 'statut' },
          { key: 'jours', label: 'Jours depuis réception', type: 'nombre' },
        ],
        enRetard.map((d) => ({ numero: d.numeroDossier, beneficiaire: d.beneficiaire, statut: statutLabel(d.statut), jours: Math.floor(d.jours) })),
        enRetard.length,
        `${enRetard.length} dossier(s) au-delà du délai cible de l'étape (analyse complète via les alertes KPI).`
      );
    },
  },
  {
    id: 'RS_CHARGE_COLLABORATEURS',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Quelle est la charge de chaque collaborateur de mon service ?',
    params: [],
    presentation: 'TABLEAU',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Charge des collaborateurs'));
      const etapes = await db.etapeTraitement.findMany({
        where: { service: p.service, dateFin: null },
        select: { userId: true, user: { select: { id: true, nom: true, email: true } }, gestionnaire: { select: { nom: true } } },
        take: 500,
      });
      const charge = new Map<string, { nom: string; nb: number }>();
      for (const e of etapes) {
        const cle = e.user?.id ?? `g:${e.gestionnaire?.nom ?? 'non assigné'}`;
        const nom = e.user?.nom ?? e.gestionnaire?.nom ?? 'Non assigné';
        const entree = charge.get(cle) ?? { nom, nb: 0 };
        entree.nb += 1;
        charge.set(cle, entree);
      }
      if (charge.size === 0) return resultatVide(T('Charge des collaborateurs'));
      const lignes = [...charge.values()].sort((a, b) => b.nb - a.nb);
      return resultatTableau(
        T(`Charge actuelle des collaborateurs — service ${p.service}`),
        [
          { key: 'collaborateur', label: 'Collaborateur', type: 'texte' },
          { key: 'nb', label: 'Étapes ouvertes', type: 'nombre' },
        ],
        lignes.map((l) => ({ collaborateur: l.nom, nb: l.nb })),
        lignes.length,
        `${fmtNb(lignes.reduce((s, l) => s + l.nb, 0))} étape(s) ouverte(s) répartie(s) sur ${fmtNb(lignes.length)} responsable(s) de traitement.`
      );
    },
  },
  {
    id: 'RS_EQUIPE_COLLABORATEURS',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Qui sont les collaborateurs actifs de mon service ?',
    params: [],
    presentation: 'LISTE',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Collaborateurs du service'));
      const membres = await db.utilisateur.findMany({
        where: { role: p.roleCollaborateurs, actif: true },
        orderBy: { nom: 'asc' },
        select: { nom: true, email: true, serviceResponsable: true },
        take: LIMITE_LISTE * 2,
      });
      if (membres.length === 0) return resultatVide(T('Collaborateurs du service'));
      return resultatListe(
        T(`Collaborateurs actifs — service ${p.service}`),
        [
          { key: 'nom', label: 'Nom', type: 'texte' },
          { key: 'email', label: 'E-mail', type: 'texte' },
        ],
        membres.map((m) => ({ nom: m.nom, email: m.email })),
        membres.length,
        `${fmtNb(membres.length)} compte(s) actif(s) du service ${p.service}.`
      );
    },
  },
  {
    id: 'RS_PERFORMANCE_PERIODE',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Quelle est la performance de mon service sur une période ?',
    params: [{ key: 'PERIODE', label: 'Période (sur fin d\'étape)' }],
    presentation: 'KPI',
    async impl(ctx, params) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Performance du service'));
      const periode = resolvePeriode(extrairePeriode(params));
      const [fermees, retours, collaborateurs] = await Promise.all([
        db.etapeTraitement.count({ where: { service: p.service, dateFin: { gte: periode.du, lte: periode.au }, type: 'TRAVAIL' } }),
        db.etapeTraitement.count({ where: { service: p.service, dateFin: { gte: periode.du, lte: periode.au }, type: 'RETOUR_CORRECTION' } }),
        db.etapeTraitement.groupBy({ by: ['userId'], where: { service: p.service, dateFin: { gte: periode.du, lte: periode.au }, userId: { not: null } } }),
      ]);
      return resultatKpi(T(`Performance du service ${p.service}`), [
        { label: 'Étapes de traitement terminées', valeur: fermees, type: 'nombre' },
        { label: 'Retours pour correction émis', valeur: retours, type: 'nombre' },
        { label: 'Collaborateurs mobilisés', valeur: collaborateurs.length, type: 'nombre' },
      ], `Sur ${periode.label.toLowerCase()} : ${fmtNb(fermees)} étape(s) terminée(s), ${fmtNb(retours)} retour(s) pour correction, ${fmtNb(collaborateurs.length)} collaborateur(s) mobilisé(s).`, periode);
    },
  },
  {
    id: 'RS_DELAI_MOYEN',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Quel est le délai moyen de traitement de mon service ?',
    params: [{ key: 'PERIODE', label: 'Période (sur fin d\'étape)' }],
    presentation: 'KPI',
    note: 'Délai BRUT = fin − début effectif (dateDebut, sinon affectation). Délai NET = brut − suspensions horodatées (EtapeSuspension). Étapes encore ouvertes mesurées jusqu\'à la date du jour — règles identiques aux KPI Performance. Historiques incohérents exclus et signalés, jamais reconstruits.',
    async impl(ctx, params) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Délai moyen du service'));
      const periode = resolvePeriode(extrairePeriode(params));
      // Étapes TRAVAIL du service : fermées DANS la période, plus les étapes
      // encore ouvertes prises dans la période — les ouvertes sont mesurées
      // jusqu'à maintenant (règle des KPI officiels, fin de mesure = aujourd'hui).
      const etapes = await db.etapeTraitement.findMany({
        where: {
          service: p.service,
          type: 'TRAVAIL',
          OR: [
            { dateFin: { gte: periode.du, lte: periode.au } },
            { dateFin: null, dateAffectation: { lte: periode.au } },
          ],
        },
        select: {
          dateAffectation: true,
          dateDebut: true,
          dateFin: true,
          suspensions: { select: { suspenduA: true, reprisA: true, motif: true } },
        },
        orderBy: { dateAffectation: 'desc' },
        take: 1000,
      });
      if (etapes.length === 0) return resultatVide(T('Délai moyen du service'), periode);
      const agg = delaiServiceHorsSuspensions(etapes, new Date());
      if (agg.nbEtapes === 0) return resultatVide(T('Délai moyen du service'), periode);
      const enJours = (v: number | null) =>
        v === null ? '—' : `${v.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} jour(s)`;
      return resultatKpi(
        T(`Délai moyen de traitement — service ${p.service}`),
        [
          { label: 'Délai brut total moyen (jours)', valeur: agg.brutMoyenJours ?? 0, type: 'nombre' },
          { label: 'Suspensions cumulées moyennes (jours)', valeur: agg.suspMoyenJours ?? 0, type: 'nombre' },
          { label: 'Délai net hors suspensions (jours)', valeur: agg.netMoyenJours ?? 0, type: 'nombre' },
          { label: 'Étapes mesurées', valeur: agg.nbEtapes, type: 'nombre' },
          { label: 'Dont encore ouvertes (arrêtées à ce jour)', valeur: agg.nbOuvertes, type: 'nombre' },
        ],
        `Brut : ${enJours(agg.brutMoyenJours)} — suspensions horodatées : ${enJours(agg.suspMoyenJours)} — net imputable au traitement : ${enJours(agg.netMoyenJours)}, sur ${fmtNb(agg.nbEtapes)} étape(s) (${fmtNb(agg.nbOuvertes)} en cours) — ${periode.label.toLowerCase()}.` +
        (agg.nbIncoherentes > 0
          ? ` ${fmtNb(agg.nbIncoherentes)} étape(s) à horodatage incohérent exclue(s) du calcul et signalée(s) — aucun historique reconstruit.`
          : ''),
        periode
      );
    },
  },
  {
    id: 'RS_REPARTITION_STATUT',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Mon service',
    question: 'Comment les dossiers de mon service se répartissent-ils par statut ?',
    params: [],
    presentation: 'KPI',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Répartition par statut'));
      const rows = await db.dossier.groupBy({ by: ['statut'], where: { statut: { in: p.statuts } }, _count: true });
      if (rows.length === 0) return resultatVide(T('Répartition par statut'));
      return resultatKpi(T(`Répartition des dossiers — service ${p.service}`),
        rows.map((r) => ({ label: statutLabel(r.statut), valeur: r._count, type: 'nombre' as const })),
        `${rows.map((r) => `${statutLabel(r.statut)} : ${fmtNb(r._count)}`).join(', ')}.`);
    },
  },
  {
    id: 'RS_DERNIERS_ENTRANTS',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Mon service',
    question: 'Quels sont les derniers dossiers entrés dans mon service ?',
    params: [],
    presentation: 'LISTE',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Derniers dossiers du service'));
      const { total, lignes } = await lignesDossiers({ statut: { in: p.statuts } }, 'createdAt');
      if (total === 0) return resultatVide(T('Derniers dossiers du service'));
      return resultatListe(T(`Derniers dossiers — service ${p.service}`), COLONNES_DOSSIER, lignes, total,
        `${fmtNb(total)} dossier(s) dans le circuit du service (les ${LIMITE_LISTE} derniers mis à jour).`);
    },
  },
  {
    id: 'RS_SORTIES_PERIODE',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Quels dossiers sont sortis du circuit via mon service sur une période ?',
    params: [{ key: 'PERIODE', label: 'Période (sur fin d\'étape)' }],
    presentation: 'LISTE',
    async impl(ctx, params) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Sorties du circuit'));
      const periode = resolvePeriode(extrairePeriode(params));
      const etapes = await db.etapeTraitement.findMany({
        where: { service: p.service, dateFin: { gte: periode.du, lte: periode.au } },
        select: { dossierId: true },
        take: 500,
      });
      const ids = [...new Set(etapes.map((e) => e.dossierId))];
      if (ids.length === 0) return resultatVide(T('Sorties du circuit'), periode);
      const { total, lignes } = await lignesDossiers({ id: { in: ids }, statut: { in: ['PAYE', 'REJETE'] } }, 'updatedAt');
      if (total === 0) return resultatVide(T('Sorties du circuit'), periode);
      return resultatListe(T(`Dossiers clos après passage — service ${p.service}`), COLONNES_DOSSIER, lignes, total,
        `${fmtNb(total)} dossier(s) clos (payé ou rejeté) ayant transité par le service ${p.service} — ${periode.label.toLowerCase()}.`, periode);
    },
  },
  {
    id: 'RS_MONTANTS_EN_COURS',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Mon service',
    question: 'Quel montant représente les dossiers en cours de mon service ?',
    params: [],
    presentation: 'MONTANT',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Montants en cours'));
      const res = await db.dossier.aggregate({ where: { statut: { in: p.statuts } }, _sum: { montantReclame: true }, _count: true });
      const montant = round2(enNombre(res._sum.montantReclame));
      return resultatMontant(T(`Montants en cours — service ${p.service}`), montant,
        `${fmtAr(montant)} réclamé(s) sur ${fmtNb(res._count)} dossier(s) en cours dans le périmètre du service ${p.service}.`);
    },
  },
  {
    id: 'RS_MONTANTS_TRAITES_PERIODE',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Quel montant de dossiers payés a transité par mon service sur une période ?',
    params: [{ key: 'PERIODE', label: 'Période (sur fin d\'étape)' }],
    presentation: 'MONTANT',
    async impl(ctx, params) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Montants traités'));
      const periode = resolvePeriode(extrairePeriode(params));
      const etapes = await db.etapeTraitement.findMany({
        where: { service: p.service, dateFin: { gte: periode.du, lte: periode.au } },
        select: { dossierId: true },
        take: 500,
      });
      const ids = [...new Set(etapes.map((e) => e.dossierId))];
      if (ids.length === 0) return resultatMontant(T('Montants traités'), 0,
        `Aucune étape terminée pour le service ${p.service} sur ${periode.label.toLowerCase()}.`, periode);
      const res = await db.dossier.aggregate({ where: { id: { in: ids }, statut: 'PAYE' }, _sum: { montantPaye: true }, _count: true });
      const montant = round2(enNombre(res._sum.montantPaye));
      return resultatMontant(T(`Montants payés après passage — service ${p.service}`), montant,
        `${fmtAr(montant)} payé(s) sur ${fmtNb(res._count)} dossier(s) ayant transité par le service — ${periode.label.toLowerCase()}.`, periode);
    },
  },
  {
    id: 'RS_ACTIVITE_AUJOURDHUI',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Quelle est l\'activité de mon service aujourd\'hui ?',
    params: [],
    presentation: 'KPI',
    async impl(ctx) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Activité du jour'));
      const debutJour = new Date(); debutJour.setHours(0, 0, 0, 0);
      const finJour = new Date(); finJour.setHours(23, 59, 59, 999);
      const [affectees, fermees, actifs] = await Promise.all([
        db.etapeTraitement.count({ where: { service: p.service, dateAffectation: { gte: debutJour, lte: finJour } } }),
        db.etapeTraitement.count({ where: { service: p.service, dateFin: { gte: debutJour, lte: finJour } } }),
        db.dossier.count({ where: { statut: { in: p.statuts } } }),
      ]);
      return resultatKpi(T(`Activité du jour — service ${p.service}`), [
        { label: 'Affectations du jour', valeur: affectees, type: 'nombre' },
        { label: 'Étapes terminées du jour', valeur: fermees, type: 'nombre' },
        { label: 'Dossiers actuellement en circuit', valeur: actifs, type: 'nombre' },
      ], `Aujourd'hui : ${fmtNb(affectees)} affectation(s), ${fmtNb(fermees)} étape(s) terminée(s), ${fmtNb(actifs)} dossier(s) en circuit.`);
    },
  },
  {
    id: 'RS_EVOLUTION_MENSUELLE',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Comment évolue l\'activité de mon service par mois ?',
    params: [{ key: 'PERIODE', label: 'Période' }],
    presentation: 'GRAPHIQUE',
    async impl(ctx, params) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Évolution mensuelle du service'));
      const periode = resolvePeriode(extrairePeriode(params));
      const rows: { mois: string; valeur: bigint | number | null }[] = await db.$queryRaw`
        SELECT TO_CHAR("dateAffectation", 'YYYY-MM') AS mois, COUNT(*) AS valeur
        FROM "EtapeTraitement"
        WHERE "service" = ${p.service} AND "dateAffectation" >= ${periode.du} AND "dateAffectation" <= ${periode.au}
        GROUP BY mois ORDER BY mois
      `;
      const serie = rows.map((r) => ({ label: r.mois, valeur: Number(r.valeur ?? 0) }));
      if (serie.length === 0) return resultatVide(T('Évolution mensuelle du service'), periode);
      return {
        ...{
          type: 'GRAPHIQUE' as const,
          titre: `Affectations mensuelles — service ${p.service}`,
          serie,
          serieNom: 'Étapes affectées',
          synthese: `${fmtNb(serie.reduce((s, x) => s + x.valeur, 0))} affectation(s) sur ${periode.label.toLowerCase()}.`,
        },
        periode: { du: periode.du.toISOString(), au: periode.au.toISOString(), label: periode.label },
        date: new Date().toISOString(),
      };
    },
  },
  {
    id: 'RS_STATUT_DOSSIER',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Dossiers',
    question: 'Où en est un dossier précis dans mon circuit ?',
    params: [{ key: 'DOSSIER', label: 'Numéro de dossier', required: true }],
    presentation: 'LISTE',
    async impl(ctx, params) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Statut d\'un dossier'));
      const numero = params.DOSSIER?.trim();
      if (!numero) return resultatVide(T('Statut d\'un dossier'));
      const dossier = await db.dossier.findFirst({
        where: { numeroDossier: numero },
        select: { id: true, numeroDossier: true, beneficiaire: true, statut: true, dateReception: true, montantReclame: true },
      });
      // Le dossier doit être DANS le périmètre du service (statut courant ou
      // au moins une étape du service) : aucune fuite hors périmètre.
      if (!dossier) return resultatVide(T('Statut d\'un dossier'));
      const dansPerimetre =
        p.statuts.includes(dossier.statut) ||
        (await db.etapeTraitement.count({ where: { dossierId: dossier.id, service: p.service } })) > 0;
      if (!dansPerimetre) return resultatVide(T('Statut d\'un dossier'));
      const etapes = await db.etapeTraitement.findMany({
        where: { dossierId: dossier.id, service: p.service },
        orderBy: { dateAffectation: 'asc' },
        select: { service: true, dateAffectation: true, dateFin: true, type: true, user: { select: { nom: true } } },
        take: LIMITE_LISTE,
      });
      return resultatListe(
        T(`Dossier ${dossier.numeroDossier} — circuit ${p.service}`),
        [
          { key: 'etape', label: 'Étape', type: 'texte' },
          { key: 'collaborateur', label: 'Responsable', type: 'texte' },
          { key: 'type', label: 'Type', type: 'texte' },
          { key: 'affectation', label: 'Affecté le', type: 'date' },
          { key: 'fin', label: 'Terminé le', type: 'date' },
        ],
        etapes.map((e) => ({
          etape: e.service,
          collaborateur: e.user?.nom ?? '—',
          type: e.type === 'RETOUR_CORRECTION' ? 'Retour pour correction' : 'Traitement',
          affectation: e.dateAffectation.toISOString(),
          fin: e.dateFin?.toISOString() ?? null,
        })),
        etapes.length,
        `Dossier ${dossier.numeroDossier} (${dossier.beneficiaire}) : ${statutLabel(dossier.statut)}, reçu le ${dossier.dateReception.toLocaleDateString('fr-FR')} — ${etapes.length} étape(s) dans le circuit du service ${p.service}.`
      );
    },
  },
  {
    id: 'RS_ASSURES_SOCIETE',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Dossiers',
    question: 'Quels assurés sont rattachés à une société ?',
    params: [{ key: 'SOCIETE', label: 'Société', required: true }],
    presentation: 'LISTE',
    async impl(_ctx, params) {
      const societeId = params.SOCIETE?.trim();
      if (!societeId) return resultatVide(T('Assurés d\'une société'));
      const societe = await db.societe.findUnique({ where: { id: societeId }, select: { nom: true } });
      if (!societe) return resultatVide(T('Assurés d\'une société'));
      const assures = await db.assure.findMany({
        where: { societeId },
        orderBy: { nom: 'asc' },
        take: LIMITE_LISTE,
        select: { nom: true, prenom: true, matricule: true, actif: true },
      });
      const total = await db.assure.count({ where: { societeId } });
      if (assures.length === 0) return resultatVide(T('Assurés d\'une société'));
      return resultatListe(
        T(`Assurés de la société ${societe.nom}`),
        [
          { key: 'nom', label: 'Nom', type: 'texte' },
          { key: 'matricule', label: 'Matricule', type: 'texte' },
          { key: 'actif', label: 'Actif', type: 'texte' },
        ],
        assures.map((a) => ({ nom: [a.nom, a.prenom].filter(Boolean).join(' '), matricule: a.matricule ?? '—', actif: a.actif ? 'Oui' : 'Non' })),
        total,
        `${fmtNb(total)} assuré(s) rattaché(s) à ${societe.nom} (${assures.length} affiché(s)).`
      );
    },
  },
  {
    id: 'RS_PRESTATAIRES_TOP',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Dossiers',
    question: 'Quels prestataires sont les plus sollicités par les dossiers de mon service ?',
    params: [{ key: 'PERIODE', label: 'Période (sur réception)' }],
    presentation: 'TABLEAU',
    async impl(ctx, params) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Prestataires les plus sollicités'));
      const periode = resolvePeriode(extrairePeriode(params));
      const rows: { prestataire: string | null; nb: bigint | number | null }[] = await db.$queryRaw`
        SELECT pr."nom" AS prestataire, COUNT(*) AS nb
        FROM "Dossier" d
        LEFT JOIN "Prestataire" pr ON pr."id" = d."prestataireId"
        WHERE d."statut" IN (${Prisma.join(p.statuts.map((s) => Prisma.sql`${s}`), ', ')})
          AND d."dateReception" >= ${periode.du} AND d."dateReception" <= ${periode.au}
          AND d."prestataireId" IS NOT NULL
        GROUP BY pr."nom"
        ORDER BY nb DESC
        LIMIT ${LIMITE_LISTE}
      `;
      if (rows.length === 0) return resultatVide(T('Prestataires les plus sollicités'), periode);
      return resultatTableau(
        T(`Prestataires les plus sollicités — service ${p.service}`),
        [
          { key: 'prestataire', label: 'Prestataire', type: 'texte' },
          { key: 'nb', label: 'Dossiers', type: 'nombre' },
        ],
        rows.map((r) => ({ prestataire: r.prestataire ?? '—', nb: Number(r.nb ?? 0) })),
        rows.length,
        `Top ${rows.length} prestataire(s) sur les dossiers du service ${p.service} — ${periode.label.toLowerCase()}.`,
        periode
      );
    },
  },
  {
    id: 'RS_REJETS_PERIODE',
    role: 'RESPONSABLE_SERVICE',
    categorie: 'Charge & performance',
    question: 'Quels dossiers rejetés ont transité par mon service sur une période ?',
    params: [{ key: 'PERIODE', label: 'Période (sur fin d\'étape)' }],
    presentation: 'LISTE',
    async impl(ctx, params) {
      const p = await perimetreDuContexte(ctx);
      if (!p) return resultatSansService(T('Rejets après passage'));
      const periode = resolvePeriode(extrairePeriode(params));
      const etapes = await db.etapeTraitement.findMany({
        where: { service: p.service, dateFin: { gte: periode.du, lte: periode.au } },
        select: { dossierId: true },
        take: 500,
      });
      const ids = [...new Set(etapes.map((e) => e.dossierId))];
      if (ids.length === 0) return resultatVide(T('Rejets après passage'), periode);
      const { total, lignes } = await lignesDossiers({ id: { in: ids }, statut: 'REJETE' }, 'updatedAt');
      if (total === 0) return resultatVide(T('Rejets après passage'), periode);
      return resultatListe(T(`Dossiers rejetés après passage — service ${p.service}`), COLONNES_DOSSIER, lignes, total,
        `${fmtNb(total)} dossier(s) rejeté(s) ayant transité par le service ${p.service} — ${periode.label.toLowerCase()}.`, periode);
    },
  },
];

/**
 * Contrôles de réception TP/RD — cartographie des deux formulaires de
 * réception (Tiers payant / Règlement prestataire et Remboursement direct /
 * Remboursement assuré).
 *
 * Contrôles exigés par la spécification :
 *   TP — vérifier l'existence du numéro TP et éviter les doublons ;
 *        vérifier que le prestataire existe dans le référentiel ;
 *        vérifier l'unicité de la facture pour le prestataire concerné ;
 *        le montant global du dossier TP = SOMME de ses factures.
 *   RD — vérifier le rattachement du patient au souscripteur (société) et
 *        ses droits (assuré actif) ; le matricule patient est DÉRIVÉ de
 *        l'assuré sélectionné (source unique, pas de saisie libre).
 *
 * Chaque fonction renvoie un message d'erreur métier (string) ou null :
 * la route POST /api/dossiers les transforme en refus 422 motivé.
 */
import type { PrismaClient } from '@prisma/client';

/** Sous-ensemble du client Prisma utilisé par les contrôles (mockable). */
export type FacturesDb = Pick<
  PrismaClient,
  'dossier' | 'prestataire' | 'factureDossier' | 'assure'
>;

/** Facture individuelle regroupée sous un numéro TP (saisie/API). */
export interface FactureIndividuelle {
  numeroFacture: string;
  montant: number;
  // Refonte TP/RD (2026-12) : date propre de chaque facture (si disponible à
  // la réception). NULLable — les réceptions historiques n'en portent pas.
  // Accepte Date (sortie du schéma Zod) comme chaîne ISO (payloads directs).
  dateFacture?: Date | string | null;
  commentaire?: string | null;
}

/** Alerte NON bloquante (doublon potentiel, incohérence souple) renvoyée à l'appelant. */
export interface AlerteSaisie {
  type: 'warning' | 'info';
  message: string;
}

interface ControlesTpOptions {
  factures: FactureIndividuelle[];
  prestataireId?: string | null;
  numeroTP?: string | null;
}

/** Montant global du dossier TP = somme arrondie à 2 décimales de ses factures. */
export function sommeFactures(factures: FactureIndividuelle[]): number {
  return Math.round(factures.reduce((total, f) => total + f.montant, 0) * 100) / 100;
}

/** Contrôles de réception TP — renvoie le premier problème détecté ou null. */
export async function verifierFacturesTp(
  db: FacturesDb,
  { factures, prestataireId, numeroTP }: ControlesTpOptions
): Promise<string | null> {
  if (factures.length === 0) return null;

  // Chaque facture conserve sa propre identification : numéro obligatoire et
  // unique dans la saisie.
  const numerosVus = new Set<string>();
  for (const facture of factures) {
    const numero = facture.numeroFacture.trim();
    if (!numero) {
      return 'Chaque facture individuelle doit porter son numéro.';
    }
    const cle = numero.toLowerCase();
    if (numerosVus.has(cle)) {
      return `Le numéro de facture « ${numero} » apparaît plusieurs fois dans la saisie.`;
    }
    numerosVus.add(cle);
    if (!(facture.montant > 0)) {
      return `La facture « ${numero} » doit avoir un montant strictement positif.`;
    }
  }

  // Le prestataire doit exister dans le référentiel (flux TP : règlement direct).
  if (prestataireId) {
    const prestataire = await db.prestataire.findUnique({
      where: { id: prestataireId },
      select: { id: true, nom: true, actif: true },
    });
    if (!prestataire) {
      return 'Prestataire introuvable dans le référentiel.';
    }
    if (!prestataire.actif) {
      return `Le prestataire « ${prestataire.nom} » est inactif : impossible de lui rattacher un règlement.`;
    }
  }

  // Existence du numéro TP : éviter les doublons entre dossiers TP.
  const numeroTPTraite = numeroTP?.trim();
  if (numeroTPTraite) {
    const numeroTPExistant = await db.dossier.findFirst({
      where: { numeroTP: numeroTPTraite },
      select: { numeroDossier: true },
    });
    if (numeroTPExistant) {
      return `Le numéro TP « ${numeroTPTraite} » est déjà utilisé par le dossier ${numeroTPExistant.numeroDossier}.`;
    }
  }

  // Unicité de chaque facture pour le prestataire concerné : un même numéro
  // de facture ne peut pas être réglé deux fois (contraigne les doublons
  // entre dossiers du même prestataire).
  if (prestataireId) {
    const numeros = factures.map((f) => f.numeroFacture.trim());
    const factureExistante = await db.factureDossier.findFirst({
      where: {
        numeroFacture: { in: numeros },
        dossier: { prestataireId, categorieDossier: 'REGLEMENT_PRESTATAIRE' },
      },
      select: { numeroFacture: true, dossier: { select: { numeroDossier: true } } },
    });
    if (factureExistante) {
      return `La facture « ${factureExistante.numeroFacture} » existe déjà pour ce prestataire (dossier ${factureExistante.dossier.numeroDossier}).`;
    }
  }

  return null;
}

interface AffiliationOptions {
  assureId: string;
  societeId: string;
}

/**
 * Contrôle RD — unicité de la référence principale de la demande.
 * Spécification « Formulaire de réception – RD », champ Numéro demande :
 * « Vérifier l'unicité du numéro ». Un même numéro de demande ne peut pas
 * regrouper deux dépôts distincts — un doublon signe une resoumission.
 */
export async function verifierNumeroDemande(
  db: FacturesDb,
  numeroDemande: string
): Promise<string | null> {
  const numero = numeroDemande.trim();
  if (!numero) return null;
  const existant = await db.dossier.findFirst({
    where: { numeroDemande: numero },
    select: { numeroDossier: true },
  });
  if (existant) {
    return `Le numéro de demande « ${numero} » est déjà utilisé par le dossier ${existant.numeroDossier}.`;
  }
  return null;
}

/** Contrôle d'affiliation du patient (RD) — rattaché au souscripteur et couvert. */
export async function verifierAffiliationPatient(
  db: FacturesDb,
  { assureId, societeId }: AffiliationOptions
): Promise<string | null> {
  const patient = await db.assure.findUnique({
    where: { id: assureId },
    select: { id: true, nom: true, actif: true, societeId: true },
  });
  if (!patient) {
    return 'Assuré (patient) introuvable.';
  }
  if (!patient.actif) {
    return `Le patient « ${patient.nom} » est inactif : ses droits ne sont plus couverts.`;
  }
  if (patient.societeId !== societeId) {
    return 'Le patient sélectionné n\u2019est pas rattaché au souscripteur (société) du dossier.';
  }
  return null;
}

// ─── Refonte TP/RD (2026-12) — détection NON bloquante de doublons ──────────
// Spécification §7 : « Détecter les références et montants potentiellement
// dupliqués sans bloquer automatiquement les cas légitimes » — les contrôles
// existants bloquants (unicité facture/prestataire, numéro de demande) sont
// PRÉSERVÉS ; les fonctions ci-dessous produisent uniquement des ALERTES
// affichées à l'agent (et journalisables), jamais un refus de création.

interface DoublonsTpOptions {
  factures: FactureIndividuelle[];
  prestataireId?: string | null;
}

/** Doublons potentiels TP — montants identiques entre factures de la saisie, référence existant chez un AUTRE prestataire. */
export async function detecterDoublonsPotentielsTp(
  db: FacturesDb,
  { factures, prestataireId }: DoublonsTpOptions
): Promise<AlerteSaisie[]> {
  const alertes: AlerteSaisie[] = [];

  // Montants identiques au sein de la même saisie : souvent un copier-coller
  // ou une erreur de ligne — signaler sans bloquer (des montants réellement
  // identiques sont possibles entre deux factures).
  const parMontant = new Map<string, string[]>();
  for (const facture of factures) {
    const cle = facture.montant.toFixed(2);
    parMontant.set(cle, [...(parMontant.get(cle) ?? []), facture.numeroFacture.trim()]);
  }
  for (const [montant, numeros] of parMontant) {
    if (numeros.length > 1) {
      alertes.push({
        type: 'warning',
        message: `Montant identique (${montant} Ar) sur plusieurs factures : ${numeros.join(', ')} — vérifier qu'il ne s'agit pas d'une erreur de saisie.`,
      });
    }
  }

  // Référence de facture déjà réglée pour un AUTRE prestataire : le contrôle
  // bloquant existant est limité au même prestataire (règle historique) — ici
  // simple vigilance, la même référence peut légitimement exister ailleurs.
  if (prestataireId) {
    const numeros = factures.map((f) => f.numeroFacture.trim());
    const existantAilleur = await db.factureDossier.findFirst({
      where: {
        numeroFacture: { in: numeros },
        dossier: { prestataireId: { not: prestataireId }, categorieDossier: 'REGLEMENT_PRESTATAIRE' },
      },
      select: { numeroFacture: true, dossier: { select: { numeroDossier: true, prestataire: { select: { nom: true } } } } },
    });
    if (existantAilleur) {
      alertes.push({
        type: 'info',
        message: `La référence « ${existantAilleur.numeroFacture} » existe déjà dans le dossier ${existantAilleur.dossier.numeroDossier} (prestataire « ${existantAilleur.dossier.prestataire?.nom ?? 'inconnu'} ») — vérifier qu'il s'agit de factures distinctes.`,
      });
    }
  }

  return alertes;
}

interface DoublonsRdOptions {
  assureId?: string | null;
  dateSoins?: Date | null;
  montantReclame: number;
}

/** Doublons potentiels RD — même bénéficiaire + même date de soins + même montant : signe classique d'une resoumission. */
export async function detecterDoublonsPotentielsRd(
  db: FacturesDb,
  { assureId, dateSoins, montantReclame }: DoublonsRdOptions
): Promise<AlerteSaisie[]> {
  // Sans bénéficiaire rattaché au référentiel, aucune corrélation fiable :
  // ne pas alerter sur une correspondance approximative de nom.
  if (!assureId || !dateSoins) return [];

  const debutJour = new Date(dateSoins);
  debutJour.setHours(0, 0, 0, 0);
  const finJour = new Date(dateSoins);
  finJour.setHours(23, 59, 59, 999);

  const similaires = await db.dossier.findMany({
    where: {
      assureId,
      montantReclame,
      dateSoins: { gte: debutJour, lte: finJour },
      statut: { notIn: ['REJETE', 'ANNULE'] },
    },
    select: { numeroDossier: true, statut: true },
    take: 3,
    orderBy: { createdAt: 'desc' },
  });

  if (similaires.length === 0) return [];
  const numeros = similaires.map((d) => d.numeroDossier).join(', ');
  return [
    {
      type: 'warning',
      message: `Dossier(s) déjà enregistré(s) pour ce bénéficiaire avec la même date de soins et le même montant : ${numeros} — vérifier qu'il ne s'agit pas d'une resoumission.`,
    },
  ];
}

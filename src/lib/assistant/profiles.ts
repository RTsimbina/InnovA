import type { AssistantContext, RoleType } from './types';
import { isRoleExterne } from './context';

// ─── Profils IA de l'assistant conversationnel (présentation uniquement) ─────
//
// Le prompt du chantier définit 8 profils (Collaborateur, ACCUEIL, SANTÉ,
// TECHNIQUE, COMPTABILITÉ, Responsable de service, Direction Générale,
// Administrateur). Un profil :
//   • est DÉRIVÉ du rôle (token signé) et, pour le Responsable de service, du
//     service réellement géré (Utilisateur.serviceResponsable, relu en base
//     par la route — jamais depuis le client) ;
//   • décrit le périmètre et les capacités affichées à l'utilisateur ;
//   • n'est JAMAIS consulté pour l'autorisation : toute exécution reste
//     contrôlée par engine.executerQuestion (rôle + catalogue + périmètre).
//     Changer un profil n'ouvre donc aucun droit (testé).
//
// Les rôles externes (portails) ne font pas partie des 8 profils du prompt :
// ils conservent l'assistant à questions avec un profil dédié « EXTERNE ».

export type ProfilIaId =
  | 'COLLABORATEUR'
  | 'ACCUEIL'
  | 'SANTE'
  | 'TECHNIQUE'
  | 'COMPTABILITE'
  | 'RESPONSABLE_SERVICE'
  | 'DIRECTION_GENERALE'
  | 'ADMINISTRATEUR'
  | 'EXTERNE';

export interface ProfilIa {
  id: ProfilIaId;
  libelle: string;
  /** Périmètre et capacités (affichage — aucune incidence sur les droits) */
  description: string;
  capacites: string[];
  /** Ce que l'assistant ne fera jamais (rappel §8 du prompt) */
  limites: string[];
  /** Pour COLLABORATEUR / EXTERNE : variante par service ou rôle externe */
  variante?: string;
}

const CAPACITES_COMMUNES = [
  'Répondre à vos questions en français sur les données de votre périmètre',
  'Expliquer les statuts, les délais cibles et les blocages courants',
  'Proposer des suggestions justifiées, datées et traçables',
  'Préparer des brouillons (rapport, commentaire) — jamais d\u2019écriture automatique',
];

const LIMITES_COMMUNES = [
  'Aucune écriture, aucune décision automatique : toute action reste humaine',
  'Aucun chiffre inventé : chaque montant provient d\u2019une requête vérifiée côté serveur',
  'Aucun accès direct à la base de données par le modèle de langage',
];

function profilCollaborateur(variante: string, libelle: string, description: string): ProfilIa {
  return {
    id: 'COLLABORATEUR',
    libelle,
    description,
    capacites: CAPACITES_COMMUNES,
    limites: LIMITES_COMMUNES,
    variante,
  };
}

/** Profil « Responsable de service » — service réel géré relu en base. */
function profilResponsableService(service: string | null): ProfilIa {
  const nomService = service
    ? { ACCUEIL: 'Accueil', TECHNIQUE: 'Technique', CONTROLE_MEDICAL: 'Contrôle médical', COMPTABILITE: 'Comptabilité' }[service] ?? service
    : null;
  return {
    id: 'RESPONSABLE_SERVICE',
    libelle: nomService ? `Assistant Responsable de service (${nomService})` : 'Assistant Responsable de service',
    description: nomService
      ? `Périmètre : le service ${nomService} dont vous êtes responsable (dossiers, charge des collaborateurs, retours et retards du service). Vision transversale en consultation comme le reste de la plateforme.`
      : 'Périmètre : votre service. La résolution du service échoue (fail-closed) si aucun service n\u2019est associé à votre compte.',
    capacites: [
      ...CAPACITES_COMMUNES,
      'Prioriser les dossiers du service (sans gestionnaire, retours, retards) par niveau de priorité',
      'Comparer les écarts de performance de l\u2019équipe avec les délais cibles',
    ],
    limites: LIMITES_COMMUNES,
    variante: service ?? undefined,
  };
}

/**
 * Dérive le profil IA du contexte (rôle du token + service relu en base).
 * `serviceResponsable` est fourni par la route depuis la base — JAMAIS du client.
 */
export function profilIaDuContexte(ctx: AssistantContext, serviceResponsable?: string | null): ProfilIa {
  switch (ctx.role) {
    case 'ADMINISTRATEUR':
      return {
        id: 'ADMINISTRATEUR',
        libelle: 'Assistant Administrateur',
        description: 'Périmètre : administration globale de la plateforme (utilisateurs, permissions, paramétrage, supervision IA, journal d\u2019audit).',
        capacites: [...CAPACITES_COMMUNES, 'Superviser l\u2019état du canal IA (quota, catalogue, conversations)'],
        limites: LIMITES_COMMUNES,
      };
    case 'DIRECTION_GENERALE':
      return {
        id: 'DIRECTION_GENERALE',
        libelle: 'Assistant Direction Générale',
        description: 'Périmètre : vision transversale en consultation (dossiers, remboursements, contrats, plafonds, délais) — aucune écriture.',
        capacites: [...CAPACITES_COMMUNES, 'Analyser les écarts de performance par service et les tensions de plafonds'],
        limites: LIMITES_COMMUNES,
      };
    case 'RESPONSABLE_SERVICE':
      return profilResponsableService(serviceResponsable ?? null);
    case 'ACCUEIL':
      return profilCollaborateur(
        'ACCUEIL',
        'Assistant Accueil',
        'Périmètre : réception et vérification des dossiers (statut « Reçu »), assurés et contrats à l\u2019échéance.',
      );
    case 'SANTE':
      return profilCollaborateur(
        'SANTE',
        'Assistant Contrôle Santé',
        'Périmètre : contrôle médical des dossiers (statut « En analyse »), pièces justificatives, DIC.',
      );
    case 'TECHNIQUE':
      return profilCollaborateur(
        'TECHNIQUE',
        'Assistant Technique',
        'Périmètre : référentiels techniques (sociétés, barèmes, actes, prestataires), paramétrage sensible.',
      );
    case 'COMPTABILITE':
      return profilCollaborateur(
        'COMPTABILITE',
        'Assistant Comptabilité',
        'Périmètre : circuit comptable et paiements (factures, règlements, restes à payer) — la création de contrats reste interdite.',
      );
    case 'PORTAIL_CLIENT':
      return {
        id: 'EXTERNE',
        libelle: 'Assistant Assuré',
        description: 'Périmètre : vos propres dossiers et remboursements (isolation stricte par votre compte).',
        capacites: CAPACITES_COMMUNES,
        limites: LIMITES_COMMUNES,
        variante: 'PORTAIL_CLIENT',
      };
    case 'CONTACT_ENTREPRISE':
      return {
        id: 'EXTERNE',
        libelle: 'Assistant Entreprise',
        description: 'Périmètre : les dossiers, assurés et contrats de votre société uniquement.',
        capacites: CAPACITES_COMMUNES,
        limites: LIMITES_COMMUNES,
        variante: 'CONTACT_ENTREPRISE',
      };
    case 'PRESTATAIRE':
      return {
        id: 'EXTERNE',
        libelle: 'Assistant Prestataire',
        description: 'Périmètre : vos factures et prestations, sociétés conventionnées avec vous uniquement.',
        capacites: CAPACITES_COMMUNES,
        limites: LIMITES_COMMUNES,
        variante: 'PRESTATAIRE',
      };
    default: {
      // Rôle inconnu du profil : fail-closed sur l'affichage (aucun droit créé)
      const roleInconnu: RoleType = ctx.role;
      return {
        id: 'EXTERNE',
        libelle: 'Assistant',
        description: 'Périmètre dérivé de votre rôle, contrôlé côté serveur.',
        capacites: CAPACITES_COMMUNES,
        limites: LIMITES_COMMUNES,
        variante: roleInconnu,
      };
    }
  }
}

/** Garde explicite : un profil ne peut JAMAIS modifier l'autorisation d'une question. */
export const PROFIL_SANS_EFFET_AUTORISATION = true as const;

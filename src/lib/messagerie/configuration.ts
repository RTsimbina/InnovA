/**
 * messagerie/configuration.ts — Configuration centrale du service de messagerie.
 * ────────────────────────────────────────────────────────────────────────────
 * Singleton ConfigurationMessagerie (id fixe « messagerie ») créé
 * automatiquement au premier accès, lecture des serveurs SMTP et résolution
 * du chemin de livraison selon le mode administré :
 *
 *   POSTFIX           → [Postfix]
 *   ENTREPRISE        → [Entreprise]
 *   PRINCIPAL_SECOURS → [principal, secours] (ordre de bascule)
 *
 * Un serveur référencé mais désactivé (actif = false) est ignoré du chemin.
 * La liste de secours peut contenir un seul serveur : la fonction de routage
 * (routage.ts, pure) en fait la source de vérité testable.
 */

import { db } from '../db';
import { decrypt } from '../crypto';
import type { ServeurSmtp } from '@prisma/client';
import { ETATS_SANTE, MODES_LIVRAISON, type ModeLivraison } from './referentiels';

/** Lit (et crée si besoin) la configuration centrale. */
export async function obtenirConfiguration() {
  const existante = await db.configurationMessagerie.findUnique({
    where: { id: 'messagerie' },
  });
  if (existante) return existante;
  return db.configurationMessagerie.create({
    data: { id: 'messagerie' },
  });
}

/** Liste les serveurs SMTP actifs, serveur le plus récemment vérifié d'abord. */
export async function obtenirServeursActifs(): Promise<ServeurSmtp[]> {
  return db.serveurSmtp.findMany({
    where: { actif: true },
    orderBy: { createdAt: 'asc' },
  });
}

export interface ServeurAvecSecret extends ServeurSmtp {
  motDePasseClair: string | null;
}

/**
 * Prépare UN serveur pour l'envoi : déchiffre le mot de passe (fail-closed —
 * l'erreur explicite de crypto.ts remonte si SERVER_ENCRYPTION_KEY manque).
 */
export function preparerServeur(serveur: ServeurSmtp): ServeurAvecSecret {
  return {
    ...serveur,
    motDePasseClair:
      serveur.motDePasse && process.env.SERVER_ENCRYPTION_KEY
        ? decrypt(serveur.motDePasse, process.env.SERVER_ENCRYPTION_KEY)
        : null,
  };
}

/**
 * Résout l'ordre de livraison effectif pour la configuration courante :
 * liste de serveurs actifs dans l'ordre de tentative. Vide si l'interrupteur
 * général `actif` est à false ou si aucun serveur valide — le moteur de
 * livraison conserve alors le message en file (plus aucune chaîne de repli
 * depuis le retrait du service legacy).
 */
export async function resoudreCheminActif(): Promise<{
  mode: ModeLivraison;
  chemin: ServeurSmtp[];
}> {
  const config = await obtenirConfiguration();
  const mode = (MODES_LIVRAISON as Record<string, string>)[config.modeLivraison]
    ? (config.modeLivraison as ModeLivraison)
    : MODES_LIVRAISON.PRINCIPAL_SECOURS;
  // Interrupteur général : false → aucune livraison (messages conservés en
  // file d'attente jusqu'à réactivation).
  if (!config.actif) return { mode, chemin: [] };
  const serveurs = await obtenirServeursActifs();
  const parId = new Map(serveurs.map((s) => [s.id, s]));
  const chemin = ordonnerChemin(
    mode,
    config.serveurPrincipalId,
    config.serveurSecoursId,
    parId,
    config.basculeAutoSecours,
  );
  return { mode, chemin };
}
/**
 * Ordre de livraison (fonction PURE, testée) :
 *   - POSTFIX / ENTREPRISE : le serveur du type demandé s'il est actif ;
 *   - PRINCIPAL_SECOURS : [principal, secours] (secours retiré si la bascule
 *     automatique est désactivée — la bascule reste alors manuelle).
 */
export function ordonnerChemin(
  mode: ModeLivraison,
  principalId: string | null,
  secoursId: string | null,
  serveursActifs: Map<string, ServeurSmtp>,
  basculeAuto: boolean,
): ServeurSmtp[] {
  // Défense en profondeur : un serveur désactivé est ignoré même s'il a été
  // passé par erreur dans la carte (la source normale, obtenirServeursActifs,
  // filtre déjà).
  const principal = principalId ? serveursActifs.get(principalId) ?? null : null;
  const principalValide = principal && principal.actif ? principal : null;
  const secoursBrut = secoursId ? serveursActifs.get(secoursId) ?? null : null;
  const secours = secoursBrut && secoursBrut.actif ? secoursBrut : null;

  if (mode === MODES_LIVRAISON.POSTFIX) {
    return principalValide?.type === 'POSTFIX' ? [principalValide] : [];
  }
  if (mode === MODES_LIVRAISON.ENTREPRISE) {
    return principalValide?.type === 'ENTREPRISE' ? [principalValide] : [];
  }
  // PRINCIPAL_SECOURS — le principal d'abord, le secours derrière si
  // différent du principal et si la bascule automatique est autorisée.
  const chemin: ServeurSmtp[] = principalValide ? [principalValide] : [];
  if (secours && secours.id !== principalValide?.id) {
    if (basculeAuto || !principalValide) {
      // Bascule automatique autorisée, ou pas de principal valide (le secours
      // reste utilisable en repli — sinon la file se figerait sans aucune
      // infrastructure valide).
      chemin.push(secours);
    }
  }
  return chemin;
}

/** Serveur utilisable pour la bascule ? (santé ignorée si jamais vérifié) */
export function serveurCandidatBascule(serveur: ServeurSmtp): boolean {
  return serveur.actif && serveur.statutSante !== ETATS_SANTE.INDISPONIBLE;
}

/** Parse la liste JSON des destinataires d'administration (tolérant). */
export function lireDestinatairesAdministration(valeur: string): string[] {
  try {
    const parsed = JSON.parse(valeur);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim().toLowerCase())
      .filter((v) => /.+@.+\..+/.test(v));
  } catch {
    return [];
  }
}

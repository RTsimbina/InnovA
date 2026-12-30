/**
 * Adaptateur de compatibilité — Service de messagerie & Notifications.
 * ────────────────────────────────────────────────────────────────────
 * Depuis le 30/12/2026, le routage administré (ServeurSmtp +
 * ConfigurationMessagerie, administré dans « Messagerie & Notifications »)
 * est l'UNIQUE voie de livraison : les anciennes voies (Resend, relais SMTP
 * ConfigurationEmail / variables d'environnement) ont été retirées du moteur
 * de livraison (src/lib/mail/delivery.ts).
 *
 * Ce module ne conserve que les deux sondes utilisées par les crons, la
 * récupération de mot de passe et les rapports :
 *  - smtpEstConfigureAsync()   — au moins un serveur administré actif ;
 *  - getEmailRapportDestinataire() — premier destinataire d'administration
 *    (ConfigurationMessagerie.destinatairesAdministration), avec repli sur
 *    la variable EMAIL_RAPPORT_DESTINATAIRE.
 *
 * L'ancienne table ConfigurationEmail et les variables SMTP_* ne sont plus
 * lues nulle part (relique conservée en base, jamais interrogee).
 */

import { obtenirConfiguration, lireDestinatairesAdministration, resoudreCheminActif } from './messagerie/configuration';

/**
 * Le service de messagerie peut-il livrer ? Vrai si au moins un serveur
 * SMTP administré est actif et que l'interrupteur général est ouvert.
 * Utilisé comme garde par la récupération de mot de passe et les crons :
 * sans serveur actif, les messages resteraient de toute façon en file.
 */
export async function smtpEstConfigureAsync(): Promise<boolean> {
  try {
    const { chemin } = await resoudreCheminActif();
    return chemin.length > 0;
  } catch (e: unknown) {
    // Configuration illisible (DB indisponible…) : journaliser la cause
    // exacte plutôt que de répondre « non configuré » sans explication.
    console.error(
      '[EMAIL] Configuration de messagerie illisible :',
      e instanceof Error ? e.message : e
    );
    return false;
  }
}

/**
 * Destinataire administratif des rapports (BCC rapports mensuels, secours
 * alertes KPI) : premier destinataire d'administration de la configuration
 * de messagerie ; repli sur EMAIL_RAPPORT_DESTINATAIRE si la configuration
 * est indisponible ou vide.
 */
export async function getEmailRapportDestinataire(): Promise<string | null> {
  try {
    const config = await obtenirConfiguration();
    const premier = lireDestinatairesAdministration(config.destinatairesAdministration)[0];
    if (premier) return premier;
  } catch {
    // Configuration indisponible — repli environnement ci-dessous.
  }
  return process.env.EMAIL_RAPPORT_DESTINATAIRE || null;
}

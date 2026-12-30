/**
 * Service de messagerie centralisé — Module MOTEUR DE LIVRAISON
 * ─────────────────────────────────────────────────────────────
 * Remet physiquement le message au serveur SMTP (le « MAIL SERVICE » de
 * l'architecture cible délègue la remise finale à ce moteur) :
 *
 *   file d'attente (queue.ts)
 *        │  réclame un message
 *        ▼
 *   ce module : routage + SMTP + erreurs classées
 *        │
 *        ├─ succès        → messageId (traçabilité bout en bout)
 *        ├─ erreur tempo. → remise en file (retry + backoff, voir queue.ts)
 *        ├─ remise ambiguë → INCERTAIN (vérification humaine — anti-doublon)
 *        └─ erreur perm.  → abandon définitif (ECHEC), pas de spam de retries
 *
 * Deux chaînes de livraison :
 *   1. ROUTAGE ADMINISTRÉ (service de messagerie 30/12/2026) : Postfix
 *      autonome / messagerie entreprise / principal + secours — configuré
 *      dans Neon (ServeurSmtp + ConfigurationMessagerie), bascule contrôlée ;
 *   2. CHAÎNE LEGACY (repli) : Resend (API HTTPS) ou relais SMTP générique
 *      (ConfigurationEmail ou env) — inchangée pour la compatibilité.
 *
 * Types et classification vivent dans ./types.ts (module feuille — aucun
 * cycle d'imports avec messagerie/livraison) ; les constantes de la file
 * dans ./constantes.ts (aucun cycle avec queue.ts).
 */

import nodemailer from 'nodemailer';
import { getTransporter, getSmtpConfig } from '../email';
import { fournisseurActif, envoyerViaResend } from './resend';
import { resoudreCheminActif } from '../messagerie/configuration';
import { livrerViaServeur } from '../messagerie/livraison';
import { journaliserEvenement } from './journal';
import { TYPES_EVENEMENT } from './constantes';
import type { MessageLivraison, ResultatLivraison } from './types';
import { classerErreurSMTP } from './types';
import type { ServeurSmtp } from '@prisma/client';

// ─── Réexports pour la compatibilité (usages + tests) ────────────────────────
export type { MessageLivraison, ResultatLivraison };
export { classerErreurSMTP } from './types';

// ─── Livraison effective ─────────────────────────────────────────────────────

/**
 * Envoie UN message via la chaîne de livraison active :
 *
 *   1. SERVICE DE MESSAGERIE (ConfigurationMessagerie.actif + au moins un
 *      serveur actif) → routage administré : Postfix / Entreprise /
 *      principal + secours (bascule contrôlée, jamais pour une remise
 *      ambiguë — anti-doublon). Chaque tentative est journalisée.
 *   2. SINON (chaîne legacy inchangée) :
 *      - Resend actif (RESEND_API_KEY) → API HTTPS native (voir resend.ts) ;
 *      - sinon → relais SMTP (ConfigurationEmail ou env).
 * Ne décide PAS des retries : renvoie seulement le verdict au module file.
 */
export async function livrerMessage(msg: MessageLivraison): Promise<ResultatLivraison> {
  // ── Chaîne 1 : routage administré du service de messagerie ────────────
  try {
    const { chemin } = await resoudreCheminActif();
    if (chemin.length > 0) {
      return await livrerAvecRoutage(msg, chemin);
    }
    // Aucune infrastructure administrée valide → chaîne legacy (repli
    // garanti : la file ne se fige jamais tant que Resend ou le SMTP de
    // secours est configuré).
  } catch {
    // Erreur de résolution (DB indisponible…) → chaîne legacy.
  }

  // ── Chaîne 2 (legacy) : Resend puis relais SMTP générique ─────────────
  try {
    // ── Transport Resend (API native) — prioritaire ──────────────────────
    if (fournisseurActif() === 'resend') {
      const fromResend =
        msg.fromPersonnalise ||
        process.env.MAIL_FROM_EMAIL ||
        (await getSmtpConfig())?.from;
      if (!fromResend) {
        // Transitoire : le message RESTE en file dès que MAIL_FROM_EMAIL
        // sera défini (l'expéditeur est requis par l'API Resend).
        return {
          ok: false,
          temporaire: true,
          erreur: 'Expéditeur (MAIL_FROM_EMAIL) non défini — message conservé en file d\'attente.',
        };
      }
      return await envoyerViaResend({ ...msg, from: fromResend });
    }

    // ── Transport SMTP (relais générique) — fallback ──────────────────────
    const config = await getSmtpConfig();
    if (!config) {
      // Configuration absente = transitoire : le message RESTE en file et sera
      // livré dès que le SMTP sera configuré (page Configuration ou env).
      return { ok: false, temporaire: true, erreur: 'SMTP non configuré — message conservé en file d\'attente.' };
    }
    const transporter = await getTransporter();

    const options: nodemailer.SendMailOptions = {
      from: msg.fromPersonnalise || config.from,
      to: msg.destinataires.to.join(', '),
      cc: msg.destinataires.cc?.length ? msg.destinataires.cc.join(', ') : undefined,
      bcc: msg.destinataires.bcc?.length ? msg.destinataires.bcc.join(', ') : undefined,
      subject: msg.sujet,
      text: msg.texte || undefined,
      html: msg.html || undefined,
      replyTo: msg.replyTo || undefined,
      attachments: msg.piecesJointes?.map((p) => ({
        filename: p.nom,
        content: Buffer.from(p.contenuBase64, 'base64'),
        contentType: p.contentType || 'application/octet-stream',
      })),
    };

    const info = await transporter.sendMail(options);
    return { ok: true, messageId: info.messageId };
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    const { temporaire } = classerErreurSMTP(message);
    return { ok: false, erreur: message.slice(0, 1000), temporaire };
  }
}

/**
 * Livre via le chemin administré [principal, …secours] :
 *   - succès → verdict porteur du serveur utilisé (traçabilité) ;
 *   - remise ambiguë → arrêt immédiat (aucune bascule, aucun retry : le
 *     destinataire a peut-être reçu le message) ;
 *   - échec temporaire du principal → tentative secours si disponible
 *     (basculer n'est sûr que si le message n'a jamais été accepté).
 */
async function livrerAvecRoutage(
  msg: MessageLivraison,
  chemin: ServeurSmtp[],
): Promise<ResultatLivraison> {
  let dernierResultat: ResultatLivraison | null = null;

  for (let i = 0; i < chemin.length; i++) {
    const serveur: ServeurSmtp = chemin[i];
    const resultat = await livrerViaServeur(msg, serveur);
    dernierResultat = { ...resultat, serveurId: serveur.id };

    if (resultat.ok) {
      return { ...resultat, serveurId: serveur.id };
    }

    // Remise ambiguë : le message a pu être accepté par CE serveur — on
    // ne retransmet ni ici, ni sur le secours (règle anti-doublon).
    if (resultat.resultatAmbigu) {
      return { ...resultat, serveurId: serveur.id };
    }

    // Échec certain avant acceptation : bascule vers le serveur suivant.
    if (i < chemin.length - 1) {
      await journaliserEvenement(msg.id, TYPES_EVENEMENT.BASCULE_SECOURS, {
        fournisseur: serveur.nom,
        message: `Serveur « ${serveur.nom} » indisponible (${resultat.erreur?.slice(0, 200) ?? 'erreur'}) — bascule vers « ${chemin[i + 1].nom} »`,
      });
    }
  }

  return dernierResultat ?? { ok: false, erreur: 'Aucun serveur de livraison disponible.', temporaire: true };
}

// Purge code mort : verifierRelaisSMTP supprimé (jamais référencé) —
// la page Configuration passe déjà directement par verifierSMTP (email.ts).

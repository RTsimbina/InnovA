/**
 * Service de messagerie — Module MOTEUR DE LIVRAISON
 * ─────────────────────────────────────────────────────────────────
 * Remet physiquement le message au serveur SMTP administré. Le MAIL
 * SERVICE (façade index.ts) délègue la remise finale à ce moteur :
 *
 *   file d'attente (queue.ts)
 *        │  réclame un message
 *        ▼
 *   ce module : routage administré + SMTP + erreurs classées
 *        │
 *        ├─ succès        → messageId (traçabilité bout en bout)
 *        ├─ erreur tempo. → remise en file (retry + backoff, voir queue.ts)
 *        ├─ remise ambiguë → INCERTAIN (vérification humaine — anti-doublon)
 *        └─ erreur perm.  → abandon définitif (ECHEC), pas de spam de retries
 *
 * UNE SEULE chaîne de livraison (30/12/2026 — remplacement du service
 * legacy) : le routage administré du service de messagerie, configuré
 * dans Neon (ServeurSmtp + ConfigurationMessagerie) depuis la rubrique
 * « Messagerie & Notifications → Configuration SMTP » :
 *
 *   POSTFIX           → serveur Postfix autonome InnovA ;
 *   ENTREPRISE        → serveur de messagerie de l'entreprise ;
 *   PRINCIPAL_SECOURS → [principal, secours] avec bascule contrôlée.
 *
 * Sans serveur administré actif (ou interrupteur général `actif = false`),
 * aucun message ne part : il RESTE en file d'attente (échec temporaire) et
 * sera livré dès que l'infrastructure sera configurée — la file ne perd
 * jamais de message. Les anciennes voies (Resend, relais SMTP
 * ConfigurationEmail / env) ont été RETIRÉES : le service administré les
 * remplace, il ne les complète pas.
 *
 * Types et classification vivent dans ./types.ts (module feuille — aucun
 * cycle d'imports avec messagerie/livraison) ; les constantes de la file
 * dans ./constantes.ts (aucun cycle avec queue.ts).
 */

import { resoudreCheminActif } from '../messagerie/configuration';
import { livrerViaServeur } from '../messagerie/livraison';
import { journaliserEvenement } from './journal';
import { TYPES_EVENEMENT } from './constantes';
import type { MessageLivraison, ResultatLivraison } from './types';
import type { ServeurSmtp } from '@prisma/client';

// ─── Réexports pour la compatibilité (usages + tests) ────────────────────────
export type { MessageLivraison, ResultatLivraison };
export { classerErreurSMTP } from './types';

// ─── Livraison effective ─────────────────────────────────────────────────────

/**
 * Envoie UN message via la chaîne de livraison administrée :
 *
 *   ConfigurationMessagerie (mode + serveurs actifs) → chemin ordonné
 *     [principal, …secours] → livrerAvecRoutage().
 *
 * Aucun serveur administré valide (aucun créé, tous désactivés ou
 * interrupteur `actif = false`) → échec TEMPORAIRE : le message reste en
 * file d'attente et sera livré dès qu'un serveur sera actif. Ne décide PAS
 * des retries : renvoie seulement le verdict au module file.
 */
export async function livrerMessage(msg: MessageLivraison): Promise<ResultatLivraison> {
  try {
    const { chemin } = await resoudreCheminActif();
    if (chemin.length > 0) {
      return await livrerAvecRoutage(msg, chemin);
    }
    // Aucune infrastructure administrée valide → le message reste en file.
    return {
      ok: false,
      temporaire: true,
      erreur:
        'Aucun serveur SMTP administré actif — créez les serveurs et choisissez le mode dans Messagerie & Notifications → Configuration SMTP.',
    };
  } catch (e: unknown) {
    // Erreur de résolution (DB indisponible…) : transitoire — le message
    // reste en file, le retry automatique reprendra dès le retour de la base.
    const message = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      temporaire: true,
      erreur: `Résolution du chemin de livraison impossible (${message.slice(0, 200)}) — message conservé en file d'attente.`,
    };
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

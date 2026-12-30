/**
 * messagerie/livraison.ts — Moteur de livraison SMTP multi-infrastructures.
 * ────────────────────────────────────────────────────────────────────────────
 * Construit un transport nodemailer depuis une configuration ServeurSmtp
 * (Postfix autonome ou messagerie entreprise) et livre UN message.
 *
 * Anti-doublon (règle de la spécification) : quand le résultat d'une remise
 * est AMBIGU — connexion perdue après la soumission du message (timeout,
 * reset pendant l'échange DATA) — la livraison est déclarée INCERTAINE
 * (`resultatAmbigu: true`) : le message n'est ni retransmis, ni transmis à
 * l'autre serveur automatiquement. Une vérification humaine tranche.
 * En revanche, une erreur AVANT acceptation (connexion refusée, host
 * unreachable, auth) autorise la bascule vers le secours sans risque.
 *
 * La santé d'un serveur se vérifie par un handshake SMTP (verify()) —
 * aucun e-mail n'est envoyé par la surveillance.
 */

import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import type { MessageLivraison, ResultatLivraison } from '../mail/types';
import { classerErreurSMTP } from '../mail/types';
import type { ServeurSmtp } from '@prisma/client';
import { preparerServeur } from './configuration';

// ─── Fabrique de transport ───────────────────────────────────────────────────

/** Options nodemailer pour un ServeurSmtp (pure, testable). */
export function optionsTransport(serveur: ServeurSmtp, motDePasseClair: string | null) {
  const securite = serveur.securite;
  return {
    host: serveur.hote,
    port: serveur.port,
    secure: securite === 'SSL',
    ignoreTLS: securite === 'AUCUNE',
    requireTLS: securite === 'STARTTLS',
    // Un serveur sans authentification (relais interne Postfix) est légitime :
    // l'auth ne part que si un identifiant est configuré.
    auth:
      serveur.utilisateur && motDePasseClair
        ? { user: serveur.utilisateur, pass: motDePasseClair }
        : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  };
}

/** Crée un transporteur éphémère pour un serveur (déchiffre le mot de passe). */
export function creerTransporter(serveur: ServeurSmtp): Transporter {
  const prep = preparerServeur(serveur);
  return nodemailer.createTransport(optionsTransport(serveur, prep.motDePasseClair));
}

// ─── Détection des remises ambiguës (anti-doublon) ───────────────────────────

/**
 * Marqueurs d'une erreur dont le résultat de remise est inconnu : la
 * connexion s'est interrompue PENDANT l'échange (le message a pu être
 * accepté par le serveur avant la coupure). Les erreurs « avant »
 * (ECONNREFUSED, ENOTFOUND, auth, TLS handshake) restent de simples
 * échecs temporaires : le message n'a jamais quitté notre transport.
 */
const MARQUEURS_AMBIGUS = [
  'etimedout',
  'timeout',
  'econnreset',
  'econnaborted',
  'connection closed',
  'connection ended',
  'socket closed',
  'socket error',
];

export function estResultatAmbigu(messageErreur: string): boolean {
  const m = (messageErreur || '').toLowerCase();
  if (!m) return false;
  // TLS handshake / DNS / refus de connexion : le message n'a PAS été soumis.
  if (m.includes('tls handshake') || m.includes('econnrefused') || m.includes('enotfound') ||
      m.includes('eai_again') || m.includes('ehostunreach') || m.includes('enetunreach')) {
    return false;
  }
  return MARQUEURS_AMBIGUS.some((k) => m.includes(k));
}

// ─── Livraison effective via un serveur administré ───────────────────────────

/**
 * Livre UN message via le serveur SMTP administré donné.
 * Ne décide PAS des retries ni de la bascule : renvoie le verdict au
 * processeur de file (processeur.ts).
 */
export async function livrerViaServeur(
  msg: MessageLivraison,
  serveur: ServeurSmtp,
): Promise<ResultatLivraison> {
  try {
    const transporter = creerTransporter(serveur);
    const expediteur =
      msg.fromPersonnalise || serveur.emailExpediteur || serveur.utilisateur;
    if (!expediteur) {
      return {
        ok: false,
        temporaire: true,
        erreur: `Expéditeur non défini pour le serveur « ${serveur.nom} » — configurez emailExpediteur ou l'utilisateur SMTP.`,
        serveur: serveur.nom,
      };
    }

    const options: nodemailer.SendMailOptions = {
      from: expediteur,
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
    return { ok: true, messageId: info.messageId, serveur: serveur.nom };
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    const { temporaire } = classerErreurSMTP(message);
    return {
      ok: false,
      erreur: message.slice(0, 1000),
      temporaire,
      // Remise ambiguë : ni retry automatique ni bascule — vérification humaine.
      resultatAmbigu: estResultatAmbigu(message),
      serveur: serveur.nom,
    };
  }
}

// ─── Vérification de santé (surveillance, aucun envoi) ───────────────────────

export interface ResultatVerification {
  ok: boolean;
  latenceMs: number;
  erreur?: string;
}

/** Handshake SMTP complet (connect, EHLO, STARTTLS si requis, AUTH si défini). */
export async function verifierServeur(serveur: ServeurSmtp): Promise<ResultatVerification> {
  const debut = Date.now();
  try {
    const transporter = creerTransporter(serveur);
    await transporter.verify();
    return { ok: true, latenceMs: Date.now() - debut };
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, latenceMs: Date.now() - debut, erreur: message.slice(0, 500) };
  }
}

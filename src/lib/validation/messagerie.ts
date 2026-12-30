// ─── Schemas Zod du service de messagerie (30/12/2026) ──────────────────────
// Validation centralisée des routes d'administration /api/messagerie/* :
// serveurs SMTP (Postfix / Entreprise), configuration centrale (modes de
// livraison), actions sur les e-mails de la file et archivage des
// notifications internes.

import { z } from 'zod';

/** Types d'infrastructure acceptés (décision 3 — deux serveurs administrés). */
const typeServeurSchema = z.enum(['POSTFIX', 'ENTREPRISE']);
/** Sécurité de la connexion SMTP. */
const securiteSchema = z.enum(['AUCUNE', 'STARTTLS', 'SSL']);
/** Modes de livraison administrables sans modification du code. */
const modeLivraisonSchema = z.enum(['POSTFIX', 'ENTREPRISE', 'PRINCIPAL_SECOURS']);

/** Création d'un serveur SMTP administré. */
export const serveurSmtpCreateSchema = z.object({
  nom: z.string().trim().min(2, 'Nom trop court (2 caractères minimum)').max(60, 'Nom trop long (60 caractères maximum)'),
  type: typeServeurSchema,
  hote: z.string().trim().min(3, 'Hôte requis (ex. smtp.innovapp.mg)').max(255),
  port: z.coerce.number().int().min(1, 'Port invalide').max(65535, 'Port invalide'),
  securite: securiteSchema.default('STARTTLS'),
  utilisateur: z.string().trim().max(255).optional().nullable(),
  /** Mot de passe en clair à la saisie — chiffré AES-256-GCM avant stockage. */
  motDePasse: z.string().max(255).optional().nullable(),
  emailExpediteur: z.string().trim().max(255).optional().nullable(),
  actif: z.boolean().default(true),
});

/** Mise à jour d'un serveur — motDePasse absent ou vide = inchangé. */
export const serveurSmtpUpdateSchema = serveurSmtpCreateSchema.partial().extend({
  motDePasse: z.string().max(255).optional().nullable(),
});

/** Configuration centrale : mode, couple principal/secours, relances, admins. */
export const configurationMessagerieSchema = z.object({
  modeLivraison: modeLivraisonSchema,
  serveurPrincipalId: z.string().trim().max(64).optional().nullable(),
  serveurSecoursId: z.string().trim().max(64).optional().nullable(),
  basculeAutoSecours: z.boolean().default(true),
  /** Interrupteur général — false : la chaîne legacy reprend la main. */
  actif: z.boolean().default(true),
  /** Délai de relance des notifications non lues (heures, 1 à 168). */
  relanceApresHeures: z.coerce.number().int().min(1, 'Minimum 1 heure').max(168, 'Maximum 7 jours (168 h)').default(24),
  /** Destinataires des alertes et du rapport quotidien. */
  destinatairesAdministration: z
    .array(z.string().trim().regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'Adresse e-mail invalide'))
    .max(20, 'Maximum 20 destinataires')
    .default([]),
});

/** Actions administrateur sur un e-mail de la file (valeur anti-doublon). */
export const actionEmailSchema = z.object({
  /** REPLANIFIER : remettre EN_ATTENTE (retry) — BLOQUER : figer — ANNULER :
   *  abandon — MARQUER_ENVOYE : vérification humaine d'un INCERTAIN —
   *  RENVOYER : remettre EN_ATTENTE un INCERTAIN après confirmation humaine
   *  auprès du destinataire (clé d'idempotence conservée). */
  action: z.enum(['REPLANIFIER', 'BLOQUER', 'ANNULER', 'MARQUER_ENVOYE', 'RENVOYER']),
  motif: z.string().trim().max(500).optional(),
});

/** Archivage / restauration d'une notification interne (le propriétaire). */
export const archiveNotificationSchema = z.object({
  archivee: z.boolean(),
});

export type ServeurSmtpCreateInput = z.infer<typeof serveurSmtpCreateSchema>;
export type ServeurSmtpUpdateInput = z.infer<typeof serveurSmtpUpdateSchema>;
export type ConfigurationMessagerieInput = z.infer<typeof configurationMessagerieSchema>;
export type ActionEmailInput = z.infer<typeof actionEmailSchema>;

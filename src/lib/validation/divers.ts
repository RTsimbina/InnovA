// ─── Schémas Zod — emails, profil, auth, reporting, santé, ──────────────────
//     portail, chat, session
// ─────────────────────────────────────────────────────────────────────────────

import { z } from "zod";
import {
  avatarSchema,
  emailSchema,
  idOptionnel,
  idSchema,
  motDePasseSchema,
  texteCourt,
} from "./common";

// ─── Profil (/api/profil) ───────────────────────────────────────────────────

export const changerMotDePasseSchema = z.object({
  ancienMotDePasse: z.string().min(1, "L'ancien mot de passe est requis"),
  nouveauMotDePasse: motDePasseSchema,
});

export const avatarUpdateSchema = z.object({
  avatar: avatarSchema.nullable(),
});

// ─── Authentification (routes publiques) ────────────────────────────────────

export const forgotPasswordSchema = z.object({
  email: emailSchema,
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(1, "Le token de réinitialisation est requis"),
  newPassword: motDePasseSchema,
});

export const lockoutCheckSchema = z.object({
  email: emailSchema,
});

// ─── Reporting (/api/reporting/rapport) ─────────────────────────────────────

export const rapportMensuelSchema = z.object({
  mois: z.coerce
    .number()
    .int("Le mois doit être un entier")
    .min(1, "Le mois doit être compris entre 1 et 12")
    .max(12, "Le mois doit être compris entre 1 et 12"),
  annee: z.coerce
    .number()
    .int("L'année doit être un entier")
    .min(2000, "Année invalide")
    .max(2100, "Année invalide"),
  // Filtre entreprise optionnel (audit reporting 2026-12) : le PDF envoyé par
  // courriel peut couvrir une seule société — mêmes règles que le GET de la vue.
  societeId: idOptionnel,
  destinataires: z
    .array(emailSchema)
    .max(20, "20 destinataires maximum")
    .optional(),
});

// ─── Santé (/api/sante) ─────────────────────────────────────────────────────

export const simulerActeSchema = z.object({
  assureId: idSchema,
  typeActe: texteCourt(100, "Le type d'acte"),
  montantDemande: z.coerce
    .number()
    .finite("Le montant doit être un nombre valide")
    .positive("Le montant demandé doit être strictement positif"),
  prestataireId: idOptionnel,
});

export const verifierAssureSchema = z.object({
  identifiant: texteCourt(200, "L'identifiant de l'assuré"),
});

// ─── Portail public & chat ──────────────────────────────────────────────────

export const portailSearchSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2, "La recherche doit contenir au moins 2 caractères")
    .max(200, "La recherche ne peut pas dépasser 200 caractères"),
});

/**
 * messagerie/referentiels.ts — Référentiels du service de messagerie (PUR).
 * ────────────────────────────────────────────────────────────────────────────
 * Valeurs et libellés de l'architecture cible (spécification consolidée du
 * 30/12/2026) :
 *   - Neon PostgreSQL   = centre de gestion des notifications et des files ;
 *   - GitHub Actions    = exécution EXCLUSIVE des traitements automatiques ;
 *   - deux infrastructures SMTP administrées par InnovA (Postfix autonome +
 *     serveur de messagerie de l'entreprise), sélectionnables sans code.
 *
 * MODULE PUR : aucun import Node/Prisma — importable côté client, Edge et
 * tests. Les colonnes correspondantes sont des String documentées (aucun
 * enum Prisma dans ce schéma, convention du dépôt).
 */

// ─── Modes de livraison (décision 3 — trois modes) ───────────────────────────

export const MODES_LIVRAISON = {
  POSTFIX: 'POSTFIX',
  ENTREPRISE: 'ENTREPRISE',
  PRINCIPAL_SECOURS: 'PRINCIPAL_SECOURS',
} as const;

export type ModeLivraison = (typeof MODES_LIVRAISON)[keyof typeof MODES_LIVRAISON];

export const MODE_LIVRAISON_LABELS: Record<ModeLivraison, string> = {
  POSTFIX: 'Postfix (serveur autonome InnovA)',
  ENTREPRISE: 'Serveur de messagerie de l\u2019entreprise',
  PRINCIPAL_SECOURS: 'Principal + secours (bascule contrôlée)',
};

export const MODE_LIVRAISON_DESCRIPTIONS: Record<ModeLivraison, string> = {
  POSTFIX: 'Tous les e-mails passent par le serveur Postfix autonome d\u2019InnovA.',
  ENTREPRISE: 'Tous les e-mails passent par la messagerie existante de l\u2019entreprise.',
  PRINCIPAL_SECOURS:
    'Le serveur principal livre en temps normal ; en cas d\u2019indisponibilité confirmée, la bascule vers le secours est contrôlée (jamais pour un message dont la livraison est incertaine).',
};

// ─── Types d'infrastructure SMTP ──────────────────────────────────────────────

export const TYPES_SERVEUR_SMTP = {
  POSTFIX: 'POSTFIX',
  ENTREPRISE: 'ENTREPRISE',
} as const;

export type TypeServeurSmtp = (typeof TYPES_SERVEUR_SMTP)[keyof typeof TYPES_SERVEUR_SMTP];

export const TYPE_SERVEUR_LABELS: Record<TypeServeurSmtp, string> = {
  POSTFIX: 'Postfix (autonome InnovA)',
  ENTREPRISE: 'Messagerie entreprise',
};

// ─── Sécurité de la connexion SMTP ───────────────────────────────────────────

export const SECURITE_SMTP = {
  AUCUNE: 'AUCUNE',
  STARTTLS: 'STARTTLS',
  SSL: 'SSL',
} as const;

export type SecuriteSmtp = (typeof SECURITE_SMTP)[keyof typeof SECURITE_SMTP];

export const SECURITE_SMTP_LABELS: Record<SecuriteSmtp, string> = {
  AUCUNE: 'Aucune (non chiffré)',
  STARTTLS: 'STARTTLS (port 587)',
  SSL: 'SSL/TLS implicite (port 465)',
};

/** Ports usuels acceptés à la saisie (contrôle souple — un port libre est toléré). */
export const PORTS_SMTP_USUELS = [25, 465, 587, 2525, 2465, 9465];

// ─── Santé des serveurs (surveillance 30 min) ────────────────────────────────

export const ETATS_SANTE = {
  INCONNU: 'INCONNU',
  OK: 'OK',
  INDISPONIBLE: 'INDISPONIBLE',
} as const;

export type EtatSante = (typeof ETATS_SANTE)[keyof typeof ETATS_SANTE];

export const ETAT_SANTE_LABELS: Record<EtatSante, string> = {
  INCONNU: 'Non vérifié',
  OK: 'Opérationnel',
  INDISPONIBLE: 'Indisponible',
};

// ─── Statuts d'un e-mail de la file ──────────────────────────────────────────
// EN_ATTENTE / EN_COURS / ENVOYE / ECHEC : valeurs historiques de la file
// (src/lib/mail/queue.ts) — conservées à l'identique. INCERTAIN et BLOQUE
// sont les deux états ajoutés par le service de messagerie.

export const STATUTS_COURRIEL = {
  EN_ATTENTE: 'EN_ATTENTE',
  EN_COURS: 'EN_COURS',
  ENVOYE: 'ENVOYE',
  ECHEC: 'ECHEC',
  /** Remise ambiguë : vérification humaine requise avant tout renvoi (anti-doublon). */
  INCERTAIN: 'INCERTAIN',
  /** Bloqué par un administrateur ou par le contrôle des messages bloqués. */
  BLOQUE: 'BLOQUE',
} as const;

export type StatutCourriel = (typeof STATUTS_COURRIEL)[keyof typeof STATUTS_COURRIEL];

export const STATUT_COURRIEL_LABELS: Record<StatutCourriel, string> = {
  EN_ATTENTE: 'En attente',
  EN_COURS: 'En cours',
  ENVOYE: 'Envoyé',
  ECHEC: 'Échec',
  INCERTAIN: 'Livraison incertaine',
  BLOQUE: 'Bloqué',
};

/** Couleur Tailwind par statut (chips de la supervision). */
export const STATUT_COURRIEL_COULEURS: Record<StatutCourriel, string> = {
  EN_ATTENTE: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  EN_COURS: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300',
  ENVOYE: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  ECHEC: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  INCERTAIN: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  BLOQUE: 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300',
};

/** Nouveaux types d'événements du journal (CourrielEvenement.type). */
export const TYPES_EVENEMENT_MESSAGERIE = {
  /** Livraison remise au principal → journalisée avant une tentative secours. */
  BASCULE_SECOURS: 'BASCULE_SECOURS',
  /** Résultat ambigu : ni succès, ni échec certain — vérification requise. */
  INCERTAIN: 'INCERTAIN',
  /** Message bloqué (action administrateur ou contrôle automatique). */
  BLOQUE: 'BLOQUE',
  /** Débloqué / remis en file par un administrateur. */
  DEBLOQUE: 'DEBLOQUE',
  /** Vérification humaine : message marqué livré (idempotence respectée). */
  VERIFIE_ENVOYE: 'VERIFIE_ENVOYE',
  /** Surveillance SMTP : changement d'état de santé d'une infrastructure. */
  SANTE: 'SANTE',
} as const;

// ─── Catégories de notifications internes ────────────────────────────────────

export const CATEGORIES_NOTIFICATION = {
  DOSSIER: 'DOSSIER',
  DIC: 'DIC',
  TECHNIQUE: 'TECHNIQUE',
  COMPTABILITE: 'COMPTABILITE',
  REPORTING: 'REPORTING',
  ADMINISTRATION: 'ADMINISTRATION',
  MESSAGERIE: 'MESSAGERIE',
  ALERTE: 'ALERTE',
} as const;

export type CategorieNotification = (typeof CATEGORIES_NOTIFICATION)[keyof typeof CATEGORIES_NOTIFICATION];

export const CATEGORIE_LABELS: Record<CategorieNotification, string> = {
  DOSSIER: 'Dossiers',
  DIC: 'Demandes d\u2019informations complémentaires',
  TECHNIQUE: 'Service technique',
  COMPTABILITE: 'Comptabilité',
  REPORTING: 'Reporting',
  ADMINISTRATION: 'Administration',
  MESSAGERIE: 'Messagerie',
  ALERTE: 'Alertes',
};

/** Couleur Tailwind par catégorie (chips de l'interface). */
export const CATEGORIE_COULEURS: Record<CategorieNotification, string> = {
  DOSSIER: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300',
  DIC: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300',
  TECHNIQUE: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  COMPTABILITE: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  REPORTING: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300',
  ADMINISTRATION: 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-300',
  MESSAGERIE: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300',
  ALERTE: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
};

// ─── Priorités de notifications internes ─────────────────────────────────────

export const PRIORITES_NOTIFICATION = {
  BASSE: 'BASSE',
  NORMALE: 'NORMALE',
  HAUTE: 'HAUTE',
  URGENTE: 'URGENTE',
} as const;

export type PrioriteNotification = (typeof PRIORITES_NOTIFICATION)[keyof typeof PRIORITES_NOTIFICATION];

export const PRIORITE_LABELS: Record<PrioriteNotification, string> = {
  BASSE: 'Basse',
  NORMALE: 'Normale',
  HAUTE: 'Haute',
  URGENTE: 'Urgente',
};

/** Couleur Tailwind par priorité (chips + bordure de la cloche). */
export const PRIORITE_COULEURS: Record<PrioriteNotification, string> = {
  BASSE: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  NORMALE: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  HAUTE: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300',
  URGENTE: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
};

// ─── Types de rapports produits par les workers ──────────────────────────────

export const TYPES_RAPPORT = {
  ALERTE_MATIN: 'ALERTE_MATIN',
  RAPPORT_SOIR: 'RAPPORT_SOIR',
} as const;

export type TypeRapport = (typeof TYPES_RAPPORT)[keyof typeof TYPES_RAPPORT];

export const TYPE_RAPPORT_LABELS: Record<TypeRapport, string> = {
  ALERTE_MATIN: 'Alerte quotidienne (matin)',
  RAPPORT_SOIR: 'Rapport de messagerie (soir)',
};

// ─── Planification GitHub Actions (référence UI — vue Automatisation) ────────

export interface PlanWorker {
  /** Chemin du workflow .github/workflows/*.yml */
  workflow: string;
  /** Endpoint worker appelé (POST, Bearer CRON_SECRET). */
  endpoint: string;
  /** Fréquence (libellé UI). */
  frequence: string;
  /** Schedule cron UTC (documentation). */
  cronUtc: string;
  role: string;
}

/** Décalage horaire d'Antananarivo (UTC+3, pas d'heure d'été). */
const OFFSET_ANTANANARIVO_MS = 3 * 60 * 60 * 1000;

/**
 * Début de la journée courante (00:00 Indian/Antananarivo), en absolu —
 * pure, utilisée par les rapports quotidiens des workers (alerte du matin,
 * rapport du soir) : la journée couverte est TOUJOURS la journée locale
 * de la plateforme, jamais celle du fuseau du serveur.
 */
export function debutJourneeAntananarivo(maintenant = new Date()): Date {
  const localMs = maintenant.getTime() + OFFSET_ANTANANARIVO_MS;
  const localStartMs = Math.floor(localMs / 86_400_000) * 86_400_000;
  return new Date(localStartMs - OFFSET_ANTANANARIVO_MS);
}

export const PLANIFICATION_WORKERS: PlanWorker[] = [
  {
    workflow: 'messagerie-traitement.yml',
    endpoint: '/api/messagerie/workers/traiter',
    frequence: 'Toutes les 5 minutes',
    cronUtc: '*/5 * * * *',
    role: 'Réserve et livre les messages en attente (réservation atomique, bascule contrôlée).',
  },
  {
    workflow: 'messagerie-bloques.yml',
    endpoint: '/api/messagerie/workers/bloques',
    frequence: 'Toutes les 15 minutes',
    cronUtc: '*/15 * * * *',
    role: 'Contrôle les messages bloqués, récupère les verrous expirés, alerte l\u2019administration.',
  },
  {
    workflow: 'messagerie-surveillance.yml',
    endpoint: '/api/messagerie/workers/surveiller',
    frequence: 'Toutes les 30 minutes',
    cronUtc: '*/30 * * * *',
    role: 'Vérifie la santé des deux infrastructures SMTP et journalise les changements.',
  },
  {
    workflow: 'messagerie-relances.yml',
    endpoint: '/api/messagerie/workers/relances',
    frequence: 'Toutes les heures',
    cronUtc: '0 * * * *',
    role: 'Relance les notifications internes non lues et remonte les incertains anciens.',
  },
  {
    workflow: 'messagerie-alertes.yml',
    endpoint: '/api/messagerie/workers/alertes',
    frequence: 'Chaque matin (07:30 Antananarivo)',
    cronUtc: '30 4 * * *',
    role: 'Synthèse des problèmes (échecs, incertains, serveur indisponible) à l\u2019administration.',
  },
  {
    workflow: 'messagerie-rapport.yml',
    endpoint: '/api/messagerie/workers/rapport',
    frequence: 'Chaque soir (18:00 Antananarivo)',
    cronUtc: '0 15 * * *',
    role: 'Rapport quotidien de messagerie (volumes, statuts, serveurs) archivé.',
  },
];

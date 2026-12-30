# Spécification — Service de messagerie intégré InnovA

> **Centre de gestion des notifications : Neon PostgreSQL · Traitement automatique : GitHub Actions · Livraison : Postfix (InnovA) + SMTP entreprise**
>
> Version 1.0 — 30/12/2026 · Dépôt `RTsimbina/InnovA` · Document d'implémentation destiné à Codex et à l'équipe technique.
> Ce document ne modifie AUCUN comportement existant : il décrit précisément les fichiers, tables et services à créer ou à adapter.

---

## Sommaire

1. [Objet et décisions d'architecture](#1-objet-et-décisions-darchitecture)
2. [État actuel cartographié](#2-état-actuel-cartographié)
3. [Architecture cible](#3-architecture-cible)
4. [Modèle de données Neon (Prisma)](#4-modèle-de-données-neon-prisma)
5. [Moteur de livraison — deux serveurs SMTP, trois modes, idempotence](#5-moteur-de-livraison)
6. [Automatisation GitHub Actions — les 7 workflows](#6-automatisation-github-actions)
7. [Accès réseau au SMTP entreprise — point technique à vérifier](#7-accès-réseau-au-smtp-entreprise)
8. [Interface d'administration](#8-interface-dadministration)
9. [Migration de l'e-mail mensuel aux sociétés clientes](#9-migration-de-le-mail-mensuel)
10. [Variables d'environnement et secrets](#10-variables-denvironnement-et-secrets)
11. [Plan de réalisation phasé](#11-plan-de-réalisation-phasé)
12. [Tests et recette](#12-tests-et-recette)
13. [Risques et parades](#13-risques-et-parades)
14. [Prompt complet pour Codex](#14-prompt-complet-pour-codex)
15. [Annexe — SQL de migration complet](#15-annexe--sql-de-migration-complet)

---

## 1. Objet et décisions d'architecture

L'e-mail mensuel aux sociétés clientes est aujourd'hui un flux isolé (cron Vercel → envoi HTML direct).
Il devient le premier usager d'un **service de messagerie intégré** à l'architecture InnovA, gouverné par
trois décisions déjà validées :

| # | Décision | Conséquence technique |
|---|----------|----------------------|
| D1 | **Neon PostgreSQL est le centre de gestion des notifications** : stockage, file d'attente, suivi, historique, coordination. | Toute notification (e-mail ou interne) est une ligne en base. Aucun état de livraison ne vit ailleurs. La configuration SMTP (deux serveurs) est stockée en base, chiffrée, administrable **sans modifier le code source**. |
| D2 | **GitHub Actions assure exclusivement les traitements automatiques et périodiques** : traitement de la file, contrôle des messages bloqués, surveillance SMTP, relances, alertes, rapports. | Aucune API métier de Vercel n'envoie directement un e-mail. Les workers Actions lisent/réservent les messages dans Neon avec réservation atomique, verrouillage temporaire et protection contre les exécutions concurrentes. Les crons Vercel existants sont décommissionnés. |
| D3 | **Deux infrastructures SMTP** : le serveur Postfix autonome administré par InnovA **et** le serveur de messagerie déjà disponible dans l'entreprise. Trois modes administrables sans code : *Postfix seul*, *Entreprise seul*, *Principal + secours* avec bascule contrôlée et idempotence. | Un registre de fournisseurs en base + un mode de livraison configurable. Un message dont la livraison est **incertaine** n'est jamais retransmis automatiquement à l'autre serveur sans vérification. |

**Règle fondamentale (invariante d'architecture)** :

> Aucune route API Vercel n'effectue de livraison SMTP. Elle enregistre uniquement la notification
> dans Neon (statut `EN_ATTENTE`). GitHub Actions est le seul acteur de la livraison.

**Périmètre** : service d'**envoi** (la réception e-mail est exclue — cf. `docs/MESSAGERIE.md` §7 pour une évolution ultérieure indépendante). Tous les libellés d'interface et messages d'erreur sont en français.

---

## 2. État actuel cartographié

Le socle est déjà solide ; le projet l'**étend** sans le réécrire. Faits vérifiés sur `main` (commit `265c649`, 37 migrations, 42 modèles Prisma).

### 2.1 Ce qui existe et est réutilisable tel quel

| Élément | Emplacement | Usage dans le projet |
|---|---|---|
| Façade unique `envoyerCourriel()` | `src/lib/mail/index.ts` (300 l.) | Conservée. Point d'entrée unique : validation RFC → MX → anti-abus → rate-limit → file. |
| File d'attente persistante | `src/lib/mail/queue.ts` — table `CourrielSortant` | **Cœur du centre Neon.** Claim atomique `SELECT … FOR UPDATE SKIP LOCKED`, backoff `[60, 300, 1800, 7200, 21600]` s (max 5 tentatives), orphelins `EN_COURS` > 15 min récupérés, purge ENVOYE > 90 j / ECHEC > 180 j. |
| Journal d'événements | table `CourrielEvenement` (`MISE_EN_FILE, EN_COURS, ENVOYE, RETRY, ECHEC, RECUPERE`) | Conservé, étendu de nouveaux types (§4.4). |
| Moteur de livraison | `src/lib/mail/delivery.ts` — `livrerMessage()` + `classerErreurSMTP()` | **Adapté** : sélection du fournisseur pilotée par le registre Neon (modes D3) au lieu de `fournisseurActif()` Resend/SMTP. |
| Transport Resend (historique) | `src/lib/mail/resend.ts` — API HTTPS ou `smtp.resend.com:587` | Conservé comme fournisseur de transition `RESEND` ; sort du chemin par défaut à la bascule. |
| Config SMTP en base | `src/lib/email.ts` `getSmtpConfig()` ; table `ConfigurationEmail` (mot de passe chiffré AES-256-GCM via `src/lib/crypto.ts` + `SERVER_ENCRYPTION_KEY`) | Pattern de chiffrement **réutilisé** pour les deux nouveaux fournisseurs ; `ConfigurationEmail` reste en compatibilité puis retiré en phase 5. |
| Routes API mail | `POST /api/mail/send` (Zod, ≤50 destinataires, ≤5 pièces jointes), `GET /api/mail` (ADMIN), `POST /api/mail/process` (worker), `GET /api/mail/dns-check` | `send` conservé (mise en file seulement) ; `process` conservé en compatibilité puis décommissionné ; `dns-check` conservé. |
| Auth machine | `src/lib/mail/api-auth.ts` — `Bearer MAIL_API_KEY` ou `Bearer CRON_SECRET`, comparaison en durée constante ; accepté par `src/proxy.ts` | Conservée pour la période de transition. |
| Notifications in-app | table `Notification`, `creerNotifications(tx, …)` (12 types, appelée DANS la transaction métier), cloche `notifications-cloche.tsx` (polling 30 s) | Étendue par le « Centre de notifications » : pont vers e-mail par abonnements (§4.3, §8.2). |
| E-mail mensuel | `src/lib/email-mensuel.ts` (499 l.) `envoyerRapportMensuel()` ; cron Vercel `GET /api/cron/rapport-mensuel` (`0 4 1 * *`), déclenchement manuel `POST /api/email-mensuel` | **Migré** vers un worker Actions mensuel avec idempotence (§9). Fragilités corrigées au passage. |
| Supervision UI existante | vue `?vue=configuration` : `mail-service-card.tsx` (stats 24 h, SPF/DKIM/DMARC, e-mail test, traitement manuel), `smtp-form.tsx`, `email-actions.tsx` | Réutilisée puis absorbée par la nouvelle vue `messagerie`. |
| Workers Actions direct-DB | workflow `diag-dossier-detail.yml` + `scripts/diag-detail-prod.mjs` (checkout → Node 22 → `npm ci && npx prisma generate` → script avec `DATABASE_URL` + adapter `PrismaPg`, URL masquée) | **Motif répliqué** pour les 7 workers messagerie. |
| Worker HTTP Actions | workflow `mail-process.yml` (`0 17 * * *`, curl Bearer `CRON_SECRET`, summary Markdown) | **Remplacé** par le traitement direct-DB ; retiré en phase 3. |
| Crons Vercel | `vercel.json` : `/api/mail/process` `0 5 * * *`, `/api/cron/rapport-mensuel` `0 4 1 * *`, `/api/cron/kpi-alertes` `0 4 * * *` | Les deux premiers **décommissionnés** en phases 3/5 ; `kpi-alertes` hors périmètre (inchangé). |
| Permissions | matrice default-deny `src/lib/api-permissions.ts`, double contrôle `checkAuth()` (`src/lib/authorize.ts`), surcharges `PermissionUtilisateur` (niveaux `AUCUN|CONSULTATION|MODIFICATION|ADMINISTRATION`), plafonds par rôle `src/lib/modules-permissionnables.ts` | Respectées pour chaque nouvelle route (§8.3). |

### 2.2 Fragilités connues du flux mensuel actuel (corrigées par le projet)

1. **Aucune idempotence** : un relancement du cron ou du déclenchement manuel duplique tous les e-mails du mois.
2. **Silence** : sociétés sans dossier du mois ou sans adresse sont ignorées sans trace exploitable.
3. **HTML non échappé** : `genererHTMLRapportSociete()` injecte noms de sociétés/assurés bruts (contrairement à `templates.ts` qui échappe systématiquement).
4. **Mention mensongère « ci-joint »** : le texte annonce une pièce jointe absente.
5. **Expéditeur round-robin COMPTABILITÉ** : le `From` personnel d'un comptable doit rester aligné avec le domaine d'envoi vérifié (SPF/DKIM/DMARC) ; non garanti aujourd'hui.
6. **Livraison pilotée par Vercel** (`traiter: true` + cron) — contrevient à la règle fondamentale D2.

### 2.3 Contraintes techniques d'environnement (à respecter par tout worker)

- Prisma `engineType = "client"` : **tout accès DB passe l'adapter `@prisma/adapter-pg`** (motif de `src/lib/db.ts` : `POSTGRES_PRISMA_URL` → `DATABASE_URL` → `POSTGRES_URL`).
- Runtime Neon = URI **poolée** ; migrations/CLI = URI **directe** (sans `-pooler.`). Les workers Actions utilisent l'URI poolée (charge faible, connexions courtes).
- Vercel bloque le port 25 sortant : seule l'infrastructure Actions/Postfix parle SMTP direct.
- Les crons GitHub Actions sont approximatifs (gigue de quelques minutes) : la cadence `*/5` signifie « au plus une exécution toutes les 5 minutes », pas « exactement toutes les 5 minutes ». La réservation atomique rend cette gigue inoffensive.

---

## 3. Architecture cible

```
┌───────────────────────────────────────────────────────────────────────────────┐
│  APPLICATION INNOVA — Vercel / Next.js                                        │
│  Dossiers · DIC · Technique · Comptabilité · Reporting · Administration       │
│  ▸ crée les notifications métier : creerNotifications(tx) et envoyerCourriel()│
│  ▸ N'ENVOIE JAMAIS : écrit uniquement EN_ATTENTE dans Neon                    │
└───────────────────────────────────┬───────────────────────────────────────────┘
                                    │ INSERT (mise en file, idempotence)
                                    ▼
┌───────────────────────────────────────────────────────────────────────────────┐
│  NEON POSTGRESQL — CENTRE DE GESTION DES NOTIFICATIONS                        │
│  CourrielSortant (file + journal) · CourrielEvenement (timeline)              │
│  FournisseurSmtp (2 serveurs + santé) · ParametreMessagerie (mode, bascule)   │
│  Notification (in-app) · AbonnementNotification (pont in-app ↔ e-mail)        │
│  ▸ réservation atomique : SELECT … FOR UPDATE SKIP LOCKED                     │
│  ▸ verrouillage temporaire (EN_COURS, orphelins > 15 min)                     │
└───────────────────────────────────┬───────────────────────────────────────────┘
                                    │ lecture/réservation (worker direct-DB)
                                    ▼
┌───────────────────────────────────────────────────────────────────────────────┐
│  GITHUB ACTIONS — WORKERS PLANIFIÉS (7 workflows, concurrency non-annulable)  │
│  traitement */5 · bloqués */15 · sonde SMTP */30 · relances 1 h               │
│  alertes matin 04:00 UTC · rapport soir 17:00 UTC · rapport mensuel le 1er    │
└───────────────────────────────────┬───────────────────────────────────────────┘
                                    │ livraison SMTP selon le mode D3
              ┌─────────────────────┴─────────────────────┐
              ▼                                           ▼
┌──────────────────────────────┐            ┌──────────────────────────────┐
│ POSTFIX — SMTP autonome      │            │ SMTP ENTREPRISE — messagerie │
│ InnovA (IP dédiée, SPF/DKIM/ │            │ existante (public, ou relais │
│ DMARC innova.mg)             │            │ Postfix / runner auto-hébergé│
└──────────────────────────────┘            └──────────────────────────────┘
              │                                           │
              └───────────────────┬───────────────────────┘
                                  ▼
                        Destinataires : Collaborateurs · Direction ·
                        Prestataires · Sociétés clientes
```

### 3.1 Répartition des responsabilités

| Composant | Responsabilité | Ne fait PAS |
|---|---|---|
| InnovA / Vercel | Création des notifications métier ; interface d'administration ; lecture des états | Livrer un e-mail ; décider de la bascule SMTP |
| Neon | Stockage, file, suivi, historique, coordination, configuration chiffrée des serveurs | Exécuter du traitement |
| GitHub Actions | Livraison (traitement de file), surveillance, relances, alertes, rapports, bascule automatique | Créer des notifications métier |
| Postfix | Livraison SMTP autonome du domaine InnovA | — |
| SMTP entreprise | Livraison par la messagerie existante | — |
| Interface d'administration | Configuration des serveurs et du mode, supervision, vérification des messages incertains, relances manuelles | — |

### 3.2 Cycle de vie d'un message (états)

```
EN_ATTENTE ──claim atomique──► EN_COURS ──2xx serveur──► ENVOYE (messageId)
    ▲  ▲                        │   │
    │  │  4xx/552 après DATA    │   └── coupure après DATA accepté ──► INDETERMINE
    │  └──────retry+backoff◄────┘                                        │
    │                                                          vérification opérateur/outil
    │                                                          ┌──────────┴──────────┐
    │                                                     confirmé non livré     confirmé livré
    │                                                           │                    │
    │                                                     EN_ATTENTE +          ENVOYE +
    │                                                     fournisseur suivant   livraisonVerifiee
    └── relance (worker 1 h / admin) ── ECHEC : 5 tentatives dépassées, ou erreur permanente
ANNULE : annulation par l'administrateur (module Gestion des e-mails)
```

Deux statuts sont **ajoutés** à l'existant : `INDETERMINE` (le serveur a pu accepter le message
mais le résultat est inconnu — coupure après `DATA`) et `ANNULE` (annulation administrative).
Un message `INDETERMINE` n'est **jamais** retransmis automatiquement : il attend la vérification
(règle D3, anti-doublons).

---

## 4. Modèle de données Neon (Prisma)

Migration unique et **additive** : `prisma/migrations/20270105100000_messagerie_centre_neon/`
(2 nouvelles tables, 1 table de liaison, 8 colonnes ajoutées, 1 index unique partiel). Aucune colonne
existante n'est modifiée ou supprimée → aucun impact sur le fonctionnement actuel. Le SQL complet
est en annexe §15 ; le déploiement passe par le workflow `migrate.yml` existant (sauvegarde `pg_dump`
vérifiée puis `prisma migrate deploy`).

### 4.1 Nouvelle table `FournisseurSmtp` — registre des serveurs de livraison

```prisma
/// Serveur de livraison SMTP administré via l'interface (sans modifier le code).
/// Codes attendus : POSTFIX (serveur autonome InnovA), ENTREPRISE (messagerie
/// de l'entreprise), RESEND (fournisseur historique — transition/option).
model FournisseurSmtp {
  id        String   @id @default(cuid())
  /// Code stable : POSTFIX | ENTREPRISE | RESEND
  code      String   @unique
  libelle   String
  host      String
  port      Int      @default(587)
  /// STARTTLS | TLS | AUCUN
  securite  String   @default("STARTTLS")
  utilisateur String?
  /// AES-256-GCM (encrypt() de src/lib/crypto.ts, clé SERVER_ENCRYPTION_KEY)
  motDePasseChiffre String?
  fromEmail String
  fromNom   String?
  /// Plafond d'envois/heure propre au serveur (0 = illimité)
  limiteHoraire Int   @default(0)
  actif     Boolean  @default(true)
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  /// --- Santé (tenue à jour par le workflow sonde */30) ---
  /// UP | DOWN | INCONNU
  etatSante String   @default("INCONNU")
  echecsSondesConsecutifs Int @default(0)
  dernierSondeLe DateTime?
  dernierSondeResultat String?

  @@map("fournisseur_smtp")
}
```

Seed (migration SQL) : `POSTFIX` et `ENTREPRISE` créés **inactifs avec host vide** — la
configuration réelle (host, port, identifiants) se fait exclusivement par l'interface, et le
`RESEND` est importé depuis `ConfigurationEmail`/env pour la continuité.

### 4.2 Nouvelle table `ParametreMessagerie` — singleton du mode de livraison

```prisma
/// Paramètres globaux du service (ligne unique, id fixé à 'singleton').
/// Le mode est administrable via l'interface : aucun déploiement n'est requis
/// pour changer de serveur principal.
model ParametreMessagerie {
  id        String   @id @default("singleton")
  /// POSTFIX_SEUL | ENTREPRISE_SEUL | PRINCIPAL_SECOURS
  modeLivraison String @default("POSTFIX_SEUL")
  /// Utilisé en mode PRINCIPAL_SECOURS : code du serveur principal
  fournisseurPrincipalCode String @default("POSTFIX")
  /// Code du serveur de secours (l'autre des deux)
  fournisseurSecoursCode   String @default("ENTREPRISE")
  /// Serveur effectivement utilisé à l'instant t (le sonde le pilote en
  /// bascule automatique ; l'admin peut le forcer). POSTFIX | ENTREPRISE
  serveurActifCode String @default("POSTFIX")
  /// Bascule automatique autorisée quand le principal est DOWN (sonde */30)
  basculeAutomatique Boolean @default(false)
  /// Nombre de sondes DOWN consécutives avant bascule auto
  seuilBascule Int @default(3)
  /// Bascule engagée actuellement ? (retour au principal : automatique dès
  /// que le sonde le retrouve UP)
  basculeEngagee Boolean @default(false)
  basculeEngageeLe DateTime?
  /// Pause du traitement de file (maintenance) — les messages restent en file
  maintenance Boolean @default(false)
  /// Taille d'un lot du worker de traitement (1-50)
  tailleLotTraitement Int @default(30)
  /// Seuil d'alerte : profondeur de file déclenchant l'alerte quotidienne
  seuilAlerteFile Int @default(100)
  /// Heartbeats des workers (onglet Automatisation)
  dernierTraitementLe DateTime?
  dernierControleBloquesLe DateTime?
  dernierSondeLe DateTime?
  dernierRelanceLe DateTime?
  dernierRapportLe DateTime?
  updatedAt DateTime @updatedAt

  @@map("parametre_messagerie")
}
```

### 4.3 Nouvelle table `AbonnementNotification` — pont in-app ↔ e-mail

```prisma
/// Préférence de canal par utilisateur et par type de notification métier.
/// Créée par le « Centre de notifications » : un évènement métier notifie
/// toujours in-app ; l'e-mail part seulement si l'abonnement l'active.
model AbonnementNotification {
  id            String  @id @default(cuid())
  utilisateur   Utilisateur @relation(fields: [utilisateurId], references: [id], onDelete: Cascade)
  utilisateurId String
  /// Un des types de NOTIFICATION_TYPES (src/lib/notifications.ts)
  type          String
  canalInApp    Boolean @default(true)
  canalEmail    Boolean @default(false)
  /// E-mail de déroutement optionnel (défaut : e-mail du compte)
  emailDeroute  String?
  actif         Boolean @default(true)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@unique([utilisateurId, type])
  @@map("abonnement_notification")
}
```

Le helper de pont (nouveau `src/lib/notifications-pont.ts`) expose :

```ts
/** Crée la notification in-app DANS la transaction (comme creerNotifications)
 *  puis, si un abonnement actif canalEmail l'exige, met l'e-mail en file
 *  (envoyerCourriel, template 'notification', cleIdempotence dérivée).
 *  L'échec du pont ne bloque JAMAIS la transaction métier. */
export async function notifierAvecCanals(tx, { type, titre, message, dossierId?, lien?, destinatairesId[], cleContexte }): Promise<void>
```

### 4.4 Extension de `CourrielSortant` (8 colonnes) et de `CourrielEvenement`

```prisma
model CourrielSortant {
  // … tout l'existant inchangé …
  /// EN_ATTENTE | EN_COURS | ENVOYE | ECHEC | INDETERMINE | ANNULE
  statut String @default("EN_ATTENTE")   // commentaire étendu

  /// ─── Ajouts messagerie Neon ────────────────────────────────────────────
  /// Clé d'idempotence (SHA-256 catégorie|sourceId|destinataire|période).
  /// Index UNIQUE PARTIEL (annexe §15) : un doublon de mise en file est
  /// refusé au niveau PostgreSQL, pas seulement applicativement.
  cleIdempotence String?
  /// Dernier serveur tenté : POSTFIX | ENTREPRISE | RESEND
  fournisseurDernier String?
  /// Message-ID renvoyé avant une coupure (si capturé)
  messageIdServeur String?
  /// Vérification humaine/outillage du résultat (pour INDETERMINE)
  livraisonVerifiee Boolean @default(false)
  verifieLe DateTime?
  verifiePar String?
  /// Relance autorisée malgré maxTentatives atteintes (action admin)
  relanceAutorisee Boolean @default(false)
}

model CourrielEvenement {
  // … existant inchangé …
  // TYPES_EVENEMENT étendus (src/lib/mail/queue.ts) :
  //   SONDE_OK, SONDE_KO, BASCULE, INDETERMINE, VERIFIE, ANNULE, RELANCE
  // (événements de santé : courrielId peut rester obligatoire — les sondes
  //  utilisent une ligne CourrielSortant 'probe' dédiée par serveur,
  //  categorie='SONDE', exclue des stats métier.)
}
```

**Index unique partiel (anti-doublons, créé en SQL brut dans la migration)** :

```sql
CREATE UNIQUE INDEX IF NOT EXISTS "courriel_sortant_cle_idempotence_unique"
  ON "CourrielSortant" ("cleIdempotence")
  WHERE "cleIdempotence" IS NOT NULL AND "statut" <> 'ANNULE';
```

Comportement applicatif : `mettreEnFile()` capture `P2002` (violation d'unicité) et retourne
l'**id existant** avec `doublon: true` au lieu d'insérer — les relancements de jobs deviennent
inoffensifs par construction (§9).

### 4.5 Modèle `Notification` (in-app) — extension minimale

Une seule colonne additive pour le module « Centre de notifications » :

```prisma
model Notification {
  // … existant inchangé …
  /// Archivage (sort de la cloche, reste consultable) — module Centre de notifications
  archivee Boolean @default(false)
}
```

---

## 5. Moteur de livraison

### 5.1 Nouveau module `src/lib/mail/fournisseurs.ts` — registre et résolution du mode

Responsable unique de la décision « par quel serveur ce message part-il ? ». Il lit
`ParametreMessagerie` (cache 60 s, invalidation à l'écriture — même pattern que
`invalidateCache()` de `email.ts`), `FournisseurSmtp` et retourne une chaîne de tentatives :

```ts
export interface Fournisseur {
  code: 'POSTFIX' | 'ENTREPRISE' | 'RESEND';
  host: string; port: number; securite: 'STARTTLS' | 'TLS' | 'AUCUN';
  utilisateur?: string; motDePasse?: string; fromEmail: string; fromNom?: string;
  limiteHoraire: number; etatSante: string;
}
export interface ChaineLivraison { serveurActif: Fournisseur; secours?: Fournisseur; basculeEngagee: boolean; }

/** Chaîne de livraison selon ParametreMessagerie :
 *  - POSTFIX_SEUL / ENTREPRISE_SEUL : [actif] sans secours ;
 *  - PRINCIPAL_SECOURS : [principal] + [secours] (si basculeEngagee, ordre inversé) ;
 *  - RESEND : maintenu en compatibilité pendant les phases 1-2 (importé de
 *    ConfigurationEmail/env), retiré du mode par défaut en phase 3. */
export async function chaineLivraison(): Promise<ChaineLivraison>;
```

### 5.2 Adaptation de `delivery.ts` — verdict par classe d'échec

`livrerMessage(msg)` devient `livrerMessage(msg, fournisseur: Fournisseur)`. La classification
existante `classerErreurSMTP()` (codes `421/450/451/452/454/458/459/552` temporaires, auth/relay
permanents) est **complétée par une notion d'instant d'échec**, essentielle à l'idempotence :

| Instant d'échec | Exemple | Verdict | Effet |
|---|---|---|---|
| **Avant acceptation** (`EHLO`, `STARTTLS`, `AUTH`, `MAIL FROM`, `RCPT TO` refusés ; connexion refusée/TLS) | `ECONNREFUSED`, `relay access denied`, auth KO | Serveur indisponible **ou** message jamais accepté | Temporaire → retry même serveur ; si le sonde déclare le principal DOWN et la bascule auto est ON → le message sera livré par le secours (événement `BASCULE`) |
| **Après acceptation, verdict reçu** | 2xx après `DATA` | Livré | `ENVOYE` + `messageId` |
| **Après `DATA`, verdict inconnu** (timeout réseau pendant/après `DATA`, coupure avant la ligne 2xx, `ETIMEDOUT`) | `timeout` sans réponse serveur | **`INDETERMINE`** | Jamais retransmis automatiquement (anti-doublons) — file de vérification (worker */15 + action admin §8.2) |

Concrètement, le transporteur nodemailer expose la phase d'échec : toute `SMTPServerErrorResponse`
après acceptation de `RCPT` est non-ambiguë (message non accepté → retry normal) ; toute
`ETIMEDOUT`/`ECONNRESET` levée après émission du corps est **incertaine**. Le module
`livraison.ts` retourne `{ ok, messageId?, erreur?, temporaire?, incertain?: boolean }` —
l'ajout du booléen `incertain` est la seule extension d'interface.

### 5.3 Adaptation de `queue.ts` — réservation et verdicts dans la file

`traiterFile({ limite })` conserve son claim atomique `FOR UPDATE SKIP LOCKED` (déjà concurrent-safe
pour N workers Actions). Extensions :

1. Réservation au sein de la transaction + événement `EN_COURS` avec `fournisseurCode` tenté.
2. Succès → `ENVOYE` + `messageId` + événement `ENVOYE`.
3. Échec temporaire → backoff existant `[60, 300, 1800, 7200, 21600]` s ; si `maxTentatives` (5)
   atteinte → `ECHEC` (l'admin peut poser `relanceAutorisee` pour réautoriser un cycle, §8.2).
4. Échec **incertain** → statut `INDETERMINE` + événement `INDETERMINE` + `messageIdServeur` si capturé.
5. `maintenance=true` (ParametreMessagerie) → le worker consomme 0 message et rend compte « pause ».
6. Nouvelle signature `mettreEnFile(demande: DemandeEnFile & { cleIdempotence?: string | null })`
   : génère l'idempotence, capture `P2002` → retourne `{ id, statut, doublon: true }`.
7. Nouvelle fonction `statistiquesSante()` : profondeur de file par statut, ancienneté max
   `EN_ATTENTE`, compteurs 24 h — consommée par l'UI et les rapports.

### 5.4 Idempotence — règles de construction des clés

| Flux | Clé | Effet |
|---|---|---|
| Rapport mensuel société S, mois M | `SHA-256("RAPPORT_MENSUEL\|<societeId>\|<destinatairePrincipal>\|M-YYYY")` | Relancement du job mensuel (crash, retry manuel) → **aucun doublon** |
| Digest KPI quotidien | `SHA-256("ALERTE_KPI\|<date>")` par destinataire | Re-run → idem |
| Notification métier pontée (dossier X, type T) | `SHA-256("NOTIFICATION\|<type>\|<dossierId>\|<destinataire>")` | Retraitement → idem |
| Envois interactifs (reset MDP, tests, envois libres) | **NULL** (pas d'idempotence — plusieurs demandes = plusieurs envois, voulu) | Comportement inchangé |

### 5.5 Bascule principal + secours — décisions de sécurité

- La bascule automatique n'est **autorisée que sur indisponibilité du serveur** constatée par la
  sonde (`*/30`, N=`seuilBascule` sondes DOWN consécutives, défaut 3 ⇒ ~90 min) **et** si
  `basculeAutomatique=true`. Elle met à jour `serveurActifCode` + événement `BASCULE` (audit) et
  crée une issue d'incident (pattern anti-spam du `healthcheck.yml`, 6 h).
- Le retour au principal est **automatique** dès que la sonde retrouve UP (retour à la normale),
  avec événement `BASCULE` de retour — les messages en cours de backoff suivent naturellement le
  nouveau serveur actif à leur prochaine tentative.
- **Jamais** de bascule par message en cas d'incertitude : le message `INDETERMINE` reste gelé
  jusqu'à vérification (§3.2). C'est l'application directe de la règle utilisateur : *« un message
  dont la livraison est incertaine ne doit pas être automatiquement transmis à l'autre serveur
  sans vérification ou mécanisme d'idempotence adapté »*.
- La bascule est **sans modification de code** : trois champs de `ParametreMessagerie` changés
  depuis l'interface (§8.1) suffisent — `modeLivraison`, `basculeAutomatique`, `serveurActifCode`.

---

## 6. Automatisation GitHub Actions

### 6.1 Planification — les 7 workflows

Tous les workflows partagent le même gabarit de sûreté, calqué sur `mail-process.yml` et
`diag-dossier-detail.yml` : `concurrency` sans annulation (jamais d'interruption en cours
d'envoi), `permissions: contents: read` (+ `issues: write` uniquement pour la sonde et le
contrôle des bloqués), `timeout-minutes` courts, résumé Markdown dans `$GITHUB_STEP_SUMMARY`,
secrets absents → `::warning::` + skip (pas d'échec rouge inutile), URL `DATABASE_URL` jamais
affichée (`::add-mask`, motif `scripts/neon-diag.mjs`).

| # | Workflow (fichier) | Fréquence (UTC) | Heure Antananarivo | Job |
|---|---|---|---|---|
| 1 | `messagerie-traitement.yml` | `*/5 * * * *` | continu | Traite un lot de la file (livraison) |
| 2 | `messagerie-bloques.yml` | `*/15 * * * *` | continu | Contrôle des messages bloqués |
| 3 | `messagerie-sonde-smtp.yml` | `*/30 * * * *` | continu | Surveillance des 2 serveurs SMTP + bascule |
| 4 | `messagerie-relances.yml` | `0 * * * *` | chaque heure | Relances selon la politique |
| 5 | `messagerie-alertes-matin.yml` | `0 4 * * *` | 07:00 chaque matin | Digest quotidien aux administrateurs |
| 6 | `messagerie-rapport-soir.yml` | `0 17 * * *` | 20:00 chaque soir | Rapport de messagerie du jour |
| 7 | `messagerie-rapport-mensuel.yml` | `0 4 1 * *` | 07:00 le 1er du mois | Génération + mise en file du mail mensuel |

Chaque workflow est aussi `workflow_dispatch` (déclenchement manuel pour la recette).

### 6.2 Le gabarit worker (n°1 — traitement, détaillé ; les autres suivent le gabarit)

```yaml
# ─── Messagerie — traitement de la file (worker Neon direct) ────────────────
# Lit/réserve les messages EN_ATTENTE dans Neon (FOR UPDATE SKIP LOCKED) et
# les livre via le serveur actif (mode D3). Aucune API Vercel impliquée.
# Secrets requis : DATABASE_URL (URI poolée Neon), SERVER_ENCRYPTION_KEY
# (déchiffrement des mots de passe SMTP stockés en base).
name: Messagerie — traitement de la file

on:
  schedule:
    - cron: '*/5 * * * *'
  workflow_dispatch:

concurrency:
  group: messagerie-traitement
  cancel-in-progress: false   # jamais d'annulation en cours d'envoi

permissions:
  contents: read

jobs:
  traitement:
    name: Livrer un lot de la file
    runs-on: ubuntu-latest
    timeout-minutes: 8
    env:
      DATABASE_URL: ${{ secrets.DATABASE_URL }}
      SERVER_ENCRYPTION_KEY: ${{ secrets.SERVER_ENCRYPTION_KEY }}
      MAIL_SUBJECT_PREFIX: InnovA
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: npm }
      - name: Dépendances + client Prisma
        run: npm ci && npx prisma generate
      - name: Traitement (lot ≤ tailleLotTraitement)
        run: npx tsx scripts/messagerie/worker-traitement.ts
```

**Contrat commun des workers** (`scripts/messagerie/` — exécutés par `npx tsx`, imports des
modules `src/lib/mail/*` déjà compilables par tsx comme le font `prisma/seed-*.ts`) :

- Client Prisma singleton via `@prisma/adapter-pg` (motif `src/lib/db.ts`) ; garde-fou : refus si
  `DATABASE_URL` contient `localhost` ; URL masquée dans tous les logs.
- En fin de run : mise à jour du heartbeat `ParametreMessagerie` + résumé imprimé en Markdown
  (`### Titre — horodatage UTC` + table `| Indicateur | Valeur |`) récupéré par
  `$GITHUB_STEP_SUMMARY` via sortie `>> "$GITHUB_STEP_SUMMARY"` si préféré en YAML, sinon
  JSON machine parsable (`grep -oP` comme `mail-process.yml`).
- Code de sortie non nul uniquement sur défaillance **système** (Neon injoignable) — un lot vide
  ou des échecs métier ne sont pas des échecs de workflow.

| Script | Rôle | Événements/effets |
|---|---|---|
| `worker-traitement.ts` | `traiterFile({ limite: params.tailleLotTraitement })` — respecte `maintenance` | ENVOYE / RETRY / ECHEC / INDETERMINE ; heartbeat |
| `worker-bloques.ts` | `recupererOrphelins()` ; recense `INDETERMINE` > 1 h, `EN_ATTENTE` plus ancien que le seuil, profondeur de file > `seuilAlerteFile` | événements `RECUPERE` ; issue d'incident si seuils franchis (anti-spam 6 h) |
| `sonde-smtp.ts` | Sonde EHLO/STARTTLS (+AUTH optionnelle) des fournisseurs actifs ; met à jour `etatSante`, `echecsSondesConsecutifs`, `dernierSondeLe` ; applique la bascule auto (§5.5) | événements `SONDE_OK/SONDE_KO/BASCULE` ; issue d'incident au DOWN confirmé |
| `worker-relances.ts` | Réautorise les messages `relanceAutorisee` ; refile les `INDETERMINE` confirmés « non livré » ; remonte aux admins les `ECHEC` > 24 h non traités | événements `RELANCE/VERIFIE` ; digest des échecs en summary |
| `worker-alertes-matin.ts` | Construit le digest quotidien (file, échecs 24 h, incertains, santé serveurs) et le met en file vers les ADMINISTRATEUR + DIRECTION_GENERALE actifs | `envoyerCourriel` (template `notification`, `cleIdempotence` = date) |
| `worker-rapport-soir.ts` | Rapport du jour : envoyés/échecs/attente par catégorie et par serveur, délais moyens, incidents — e-mail + artifact CSV 5 j | e-mail `RAPPORT_MESSAGERIE` + `$GITHUB_STEP_SUMMARY` |
| `worker-rapport-mensuel.ts` | Réutilise la logique `envoyerRapportMensuel()` (§9) : calcule les stats par société, met en file **sans livraison** | `cleIdempotence` par société ; trace les sociétés ignorées |

### 6.3 Décommissionnement de l'ancien traitement (fin de phase 3)

| Élément retiré | Remplacement |
|---|---|
| Cron Vercel `vercel.json → /api/mail/process` (`0 5 * * *`) | Workflow n°1 (`*/5`) — cadence ×288 |
| Workflow `mail-process.yml` (`0 17 * * *`) | Workflow n°1 (direct Neon, sans détour HTTP) |
| Cron Vercel `vercel.json → /api/cron/rapport-mensuel` (`0 4 1 * *`) | Workflow n°7 |
| `POST /api/mail/process` | Conservé **60 jours** en retour 410 Gone documenté (compat), puis supprimé |
| `src/instrumentation.ts` node-cron dev (`CRON_ENABLED`) | Conservé en dev uniquement (hors production), puis retiré |

### 6.4 Protection contre les exécutions concurrentes (règle utilisateur §5)

Trois niveaux empilés, tous déjà en place ou spécifiés :

1. **GitHub** : `concurrency.group` par workflow + `cancel-in-progress: false` — deux runs du
   même workflow ne se chevauchent jamais (le second attend).
2. **PostgreSQL/Neon** : réservation `FOR UPDATE SKIP LOCKED` — deux workflows *différents*
   (traitement et relances par ex.) ne prennent jamais le même message ; le verrou temporaire
   `EN_COURS` + récupération des orphelins > 15 min neutralise un worker tué en plein envoi.
3. **Idempotence** : la clé unique (§5.4) rend tout re-déclenchement manuel ou crash-rerun
   inoffensif, y compris pour le flux mensuel.

---

## 7. Accès réseau au SMTP entreprise

> **Contrainte rappelée** : les runners GitHub Actions sont sur Internet. Si le serveur SMTP de
> l'entreprise n'est joignable que sur son réseau privé, Actions ne peut pas s'y connecter
> directement sans relais sécurisé, VPN ou runner auto-hébergé. **Ce point se vérifie AVANT la
> phase 2** — il conditionne le mécanisme de livraison du fournisseur `ENTREPRISE`.

### 7.1 Procédure de vérification (à exécuter avec la DSI)

| # | Vérification | Commande / moyen | Résultat attendu (cas A) |
|---|---|---|---|
| 1 | Port joignable depuis Internet | `nc -zv <host> 587` (ou 465) depuis une machine externe | connexion OK |
| 2 | Négociation TLS | `openssl s_client -starttls smtp -connect <host>:587 -brief` | TLS 1.2+, certificat valide |
| 3 | Bannière EHLO + mécanismes AUTH | `openssl s_client …` puis `EHLO test` | AUTH PLAIN/LOGIN annoncé |
| 4 | Authentification d'un compte technique | test AUTH avec identifiants dédiés | 235 Authentication successful |
| 5 | Droit de relayage du domaine From | envoi test vers destinataire externe | 250 OK après DATA |
| 6 | Politique From | test avec `fromEmail = notifications@innova.mg` | accepté (sinon : le serveur réécrit/force son domaine → adapter `fromEmail` du fournisseur ENTREPRISE) |
| 7 | Quotas/limites | interrogé à la DSI (volumes/h, taille max, liste noire) | documenté dans `limiteHoraire` |
| 8 | Certificats auto-signés internes | `openssl s_client` | si auto-signé : empreinte épinglée dans la config (champ à prévoir) ou CA interne ajoutée au runner |

**Sort possible** : `cas-a` (public + auth) ou `cas-b` (privé).

### 7.2 Cas B — le SMTP entreprise n'est pas joignable depuis Internet : trois mécanismes

| Option | Principe | Avantages | Inconvénients | Verdict |
|---|---|---|---|---|
| **B1 — Relais Postfix (recommandé)** | Postfix InnovA sert de *smart host* vers l'entreprise : `relayhost = [<smtp-entreprise>]:587` avec `smtp_sasl_auth_enable` — la livraison ENTREPRISE passe par le Postfix, joignable lui depuis Actions | Aucun changement d'architecture ; un seul point de sortie à sécuriser ; l'entreprise reste maîtresse de ses règles | Une dépendance supplémentaire au Postfix ; les deux « serveurs » partageant un chemin, la bascule doit distinguer l'état du relais de l'état du destinataire final | **Recommandé** si le Postfix est dans le réseau de l'entreprise ou peutil y joindre le SMTP interne |
| **B2 — Runner auto-hébergé** | Un runner Actions installé dans le LAN (label `smtp-interne`) exécute les étapes de livraison : `runs-on: [self-hosted, smtp-interne]` sur le job du workflow n°1 (variante) | Accès direct natif ; latence minimale | Maintenance d'une machine ; périmètre de sécurité à maîtriser (runner isolé, secrets limités à `DATABASE_URL`+`SERVER_ENCRYPTION_KEY`, jamais de code non signé) ; la gigue des crons s'applique | Recommandé si B1 impossible et si la DSI maîtrise les runners |
| **B3 — Tunnel VPN** | WireGuard/Tailscale sur un runner auto-hébergé (ou le Postfix) qui expose le SMTP interne à un sous-réseau contrôlé | Flexibilité réseau | Complexité opérationnelle la plus élevée ; à réserver aux cas particuliers | Dernier recours |

**Décision attendue en phase 0** (point de décision PD-2, §11) : le fournisseur `ENTREPRISE`
est livré *directement* (cas A), *via Postfix smart-host* (cas B1) ou *via runner auto-hébergé*
(cas B2). Le registre `FournisseurSmtp` suffit dans tous les cas : pour B1, le champ `host`
du fournisseur ENTREPRISE reste le vrai SMTP (la réécriture est faite **côté Postfix**) ; pour
B2, un champ `host` pointe vers le relais local du runner.

### 7.3 Exigences symétriques sur le Postfix (phase 0)

| Vérification | Détail |
|---|---|
| Hébergement | VPS avec **IP dédiée** (pas d'IP partagée — réputation) ; port 25 sortant non bloqué par l'hébergeur |
| DNS inversé | PTR/rDNS de l'IP → nom d'hôte du serveur ; sinon délivrabilité dégradée |
| Identité du domaine | SPF (`v=spf1 ip4:<ip-postfix> -all`), DKIM (opendkim, sélecteur `mail` — aligné avec `MAIL_DKIM_SELECTOR`), DMARC (`p=none` → `quarantine` → `reject`) sur le domaine d'expédition |
| Ports entrants pour Actions | 587 (STARTTLS) + authentification du compte technique InnovA ; jamais 465/TLS implicite côté worker |
| Quotas & journaux | journal `mail.log` consultable (vérification des messages `INDETERMINE` par Message-ID), limiter les relais ouverts (`smtpd_recipient_restrictions`) |
| Test final | envoi réel vers Gmail/Outlook → en-tête *Afficher l'original* : `SPF: PASS, DKIM: PASS, DMARC: PASS` (procédure `docs/MESSAGERIE.md` §2) |

---

## 8. Interface d'administration

### 8.1 Nouvelle vue `?vue=messagerie` (coque existante)

Conformément aux conventions : ajout de la clé `messagerie` dans `src/lib/navigation-items.ts`
(section **CONFIGURATION**, `roles: ['ADMINISTRATEUR']`, DG/RS en consultation via plafonds),
montage dans le switch de `src/app/page.tsx`, composants sous
`src/components/innova/messagerie/` (présentateur pur + hook `use-messagerie-data.ts` +
`types.ts`), gabarit `ViewHeader` + Cards + tableaux HTML maison + `ConfirmationSuppression`
+ toasts `sonner`, badges de statut `BADGES_STATUT` étendus (`INDETERMINE` ambre, `ANNULE`
gris, `DOWN` rouge, `UP` vert).

Six onglets = les six modules fonctionnels demandés :

| Onglet | Contenu | Actions (ADMIN) |
|---|---|---|
| **Centre de notifications** | Matrice abonnements utilisateur × type (canalInApp/canalEmail), liste des notifications récentes avec filtres, archivage | Éditer les abonnements (per utilisateur ou en masse par rôle), archiver |
| **Gestion des e-mails** | Table des `CourrielSortant` (filtres statut/catégorie/période/destinataire, pagination `shared-pagination`), détail + timeline `CourrielEvenement` | Relancer, annuler (`ANNULE`), marquer vérifié (`VERIFIE`), modifier la priorité |
| **File d'attente** | Vue temps réel : profondeur par statut, ancienneté max, lots du dernier traitement, `maintenance` (pause/reprise) | Pause/reprise, purger anciens, forcer un lot |
| **Configuration SMTP** | Cartes des fournisseurs (POSTFIX/ENTREPRISE/RESEND) : host/port/sécurité/identifiants (mot de passe jamais relu — champ `password` vide = inchangé), `limiteHoraire`, bouton « Tester ce serveur » (sonde à la demande) | CRUD fournisseur, test, activation |
| **Historique et journalisation** | Journal des événements filtrable, statistiques de délivrabilité (7/30 j), export CSV | Export CSV |
| **Automatisation** | État des 7 workflows : heartbeats `ParametreMessagerie` (dernier run de chaque worker), liens directs vers les runs Actions, mode de livraison courant, bascule | Changer le mode (3 modes D3), activer/désactiver la bascule auto, régler `seuilBascule` |

La carte existante `mail-service-card.tsx` de la vue Configuration reste visible en phase 1-2
(compat) puis redirige vers la nouvelle vue (phase 5).

### 8.2 Actions opérationnelles clés (sécurité anti-doublons)

- **Relancer un `ECHEC`** : pose `relanceAutorisee=true` → le worker 1 h refile le message
  (une fois). Aucune livraison ne part de l'UI.
- **Vérifier un `INDETERMINE`** : l'UI affiche `messageIdServeur` + destinataires + l'heure et
  un mode d'emploi de recherche dans le journal Postfix (`grep "<messageId>" /var/log/mail.log`).
  L'admin conclut : « livré » (`ENVOYE`+`livraisonVerifiee`) ou « non livré » (refile avec
  `fournisseurDernier` conservé et `prochaineTentative=now` → même serveur d'abord). Les deux
  conclusions sont journalisées (`VERIFIE`, `verifiePar`).
- **Annuler** : statut `ANNULE` (exclu de l'index d'idempotence → un nouvel envoi équivalent
  devient possible), jamais supprimé (traçabilité).

### 8.3 API routes (toutes `checkAuth()` + matrice default-deny + Zod + audit `HistoriqueParametre`)

| Route | Méthodes | Rôles (matrice `api-permissions.ts`) | Rôle |
|---|---|---|---|
| `/api/messagerie/tableau-bord` | GET | ADMIN, DG, RS (lecture) | Stats file, santé serveurs, heartbeats |
| `/api/messagerie/e-mails` | GET | ADMIN, DG, RS (lecture) | Liste filtrable + `?evenements=<id>` |
| `/api/messagerie/e-mails/[id]/actions` | POST | **ADMIN** | relancer / annuler / marquer-livre / marquer-non-livre / priorité |
| `/api/messagerie/fournisseurs` | GET/POST/PUT | GET : ADMIN, DG, RS · écritures : **ADMIN** | Registre des serveurs (PUT chiffre le mot de passe) |
| `/api/messagerie/fournisseurs/[code]/test` | POST | **ADMIN** | Sonde à la demande (EHLO/STARTTLS/AUTH) |
| `/api/messagerie/parametres` | GET/PUT | GET : ADMIN, DG, RS · PUT : **ADMIN** | Mode D3, bascule, seuils, maintenance |
| `/api/messagerie/abonnements` | GET/PUT | GET/PUT ses propres abonnements ; **ADMIN** : tous | Centre de notifications |

Entrées `API_PERMISSIONS` correspondantes à ajouter (default-deny, aucune route générique) +
module `'messagerie'` dans `MODULES_PERMISSIONNABLES` avec plafonds DG/RS `CONSULTATION`.
Toute écriture de configuration passe par `audit-log.ts` (niveau `SENSIBLE`, jamais la valeur
du mot de passe).

---

## 9. Migration de l'e-mail mensuel

### 9.1 Ce qui change

| Aspect | Avant (Vercel) | Après (service intégré) |
|---|---|---|
| Déclenchement | Cron Vercel `GET /api/cron/rapport-mensuel` `0 4 1 * *` | Workflow n°7 `messagerie-rapport-mensuel.yml` `0 4 1 * *` (même heure, 07:00 Antananarivo) + `workflow_dispatch` (paramètre `periode`, défaut = mois précédent) |
| Exécution | Route API Vercel (`maxDuration 300`) qui met en file **et livre** (`traiter: true`) | Worker **direct-DB** Actions : calcule les stats par société et **met en file uniquement** ; la livraison part par le workflow n°1 (*/5) via le serveur D3 actif |
| Idempotence | Aucune (re-run = doublons) | `cleIdempotence = SHA-256("RAPPORT_MENSUEL|<societeId>|<destinatairePrincipal>|M-YYYY")` + index unique partiel — un relancement est sans effet pour les sociétés déjà servies |
| Sociétés ignorées | Silencieuses (0 dossier ou 0 adresse) | Journalisées dans le summary du run + liste dans le rapport de messagerie du soir |
| Expéditeur | Round-robin COMPTABILITÉ (risque d'alignement SPF/DKIM) | `fromEmail`/`fromNom` du fournisseur actif (défaut : `notifications@innova.mg`) ; `replyTo` = boîte comptabilité configurée |
| HTML | Non échappé ; mention « ci-joint » sans pièce jointe | Échappement systématique (`echapperHTML`) ; mention supprimée ou PDF réellement joint (option §9.3) |
| Suivi | `categorie RAPPORT_MENSUEL` | Idem + statut par société visible dans l'onglet Gestion des e-mails (filtre `categorie=RAPPORT_MENSUEL`) |

### 9.2 Code

- Nouveau `scripts/messagerie/worker-rapport-mensuel.ts` : réutilise `src/lib/email-mensuel.ts`
  en le **refactorant** : extraction de `construireStatsSociete(societeId, periode)` (pure,
  testable) et `rendreRapportSociete(stats)` (échappé), orchestration déplacée vers le worker.
- `src/app/api/cron/rapport-mensuel/route.ts` : conservé 60 jours en **no-op documenté**
  (200 + `{ redirige: 'workflow messagerie-rapport-mensuel' }`) puis supprimé — évite tout
  double-envoi pendant la transition.
- `POST /api/email-mensuel` (déclenchement manuel UI) : conservé — il appelle désormais
  `mettreEnFile()` avec la clé d'idempotence (donc sans danger) ; le bouton du module
  Configuration pointe vers le résultat de mise en file (doublon refusé ⇒ message clair
  « déjà programmé ce mois »).

### 9.3 Option à confirmer — pièce jointe PDF réelle

L'infrastructure pièces jointes existe déjà (`RAPPORT_PDF` joint un PDF généré par
`src/lib/generate-report.ts`). Option : joindre au mail mensuel le PDF du rapport (une PJ
de plus par message, respecte les limites `MAIL_MAX_ATTACHMENTS_KB`). **PD-4** (§11).

---

## 10. Variables d'environnement et secrets

### 10.1 Secrets GitHub Actions (Settings → Secrets and variables → Actions)

| Secret | Statut | Usage |
|---|---|---|
| `DATABASE_URL` | **existe déjà** (workflows migrate/diag) | URI poolée Neon pour les 7 workers |
| `SERVER_ENCRYPTION_KEY` | **à ajouter** (même valeur que la variable Vercel) | Déchiffrement des mots de passe SMTP de `FournisseurSmtp` par les workers |
| `CRON_SECRET` | existe déjà | Transitions compat (appels HTTP résiduels), puis inutile |
| `MAIL_API_KEY` | existe déjà | Tests d'envoi de recette (`mail-test-send.yml` inchangé) |
| `GITHUB_TOKEN` | automatique | Issues d'incident (sonde, bloqués) — `permissions: issues: write` |

### 10.2 Variables Vercel (application)

**Aucune nouvelle variable obligatoire** : la configuration des deux serveurs vit dans Neon
(administrable via l'UI). Variables existantes conservées en compatibilité pendant les phases
1-2 : `RESEND_API_KEY`, `MAIL_TRANSPORT`, `SMTP_*`, `MAIL_FROM_EMAIL`, `MAIL_DKIM_SELECTOR`.
Retirées en phase 5 après bascule complète. `SERVER_ENCRYPTION_KEY` reste indispensable côté
Vercel (chiffrement/déchiffrement par les routes d'administration).

### 10.3 Variables applicatives nouvelles (facultatives, valeurs par défaut raisonnables)

| Variable | Défaut | Rôle |
|---|---|---|
| `MESSAGERIE_CACHE_S` | `60` | Durée du cache `ParametreMessagerie` côté application |
| `SONDE_TIMEOUT_S` | `15` | Timeout d'une sonde SMTP |
| `RAPPORT_SOIN_DESTINATAIRES` | — | Déroutement optionnel du rapport du soir (défaut : admins actifs) |

---

## 11. Plan de réalisation phasé

| Phase | Contenu | Effort | Sortie |
|---|---|---|---|
| **0 — Prérequis & vérifications** | PD-1/PD-2 : accès réseau SMTP entreprise (§7.1), Postfix opérationnel (IP, rDNS, SPF/DKIM/DMARC), compte technique entreprise, secret `SERVER_ENCRYPTION_KEY` ajouté à Actions | 0,5–1 j | Checklist signée §7 ; deux fournisseurs configurés via UI |
| **1 — Socle Neon** | Migration additive (§4, annexe §15) via `migrate.yml` ; `fournisseurs.ts` + résolution de mode ; `delivery.ts`/`queue.ts` étendus (INDETERMINE, incertain, idempotence P2002) ; tests unitaires | 2 j | CI verte ; comportement actuel inchangé (mode initial = RESEND/compat) |
| **2 — Workers & workflows** | 7 workers `scripts/messagerie/*.ts` + 7 workflows ; sonde + bascule auto ; issues d'incident ; décommissionnement `mail-process.yml` et cron `/api/mail/process` | 2 j | Runbook : file traitée toutes les 5 min en direct Neon |
| **3 — Bascule SMTP & mail mensuel** | Bascule du mode vers `POSTFIX_SEUL` (PD-3), migration du flux mensuel (§9), no-op des anciennes routes mensuelles, retrait cron Vercel mensuel | 1,5 j | Production livrée par Postfix ; mensuel idempotent sur Actions |
| **4 — Interface admin** | Vue `messagerie` (6 onglets), 7 routes API, permissions, audit-log, tests vitest co-localisés | 2,5 j | Modules opérationnels, DG/RS en consultation |
| **5 — Centre de notifications & finitions** | Pont `notifierAvecCanals()` + abonnements (branchement des 17 sites `creerNotifications` progressivement), retrait compat (`ConfigurationEmail`, routes 410, `envoyerEmail` déprécié), mise à jour `docs/MESSAGERIE.md` | 1 j | Service intégré complet |

**Effort total estimé : ≈ 9 jours** (hors phase 0 si les vérifications réseau sont déjà faites).

### Points de décision (à confirmer avant développement)

| # | Décision | Impact si non tranché |
|---|---|---|
| PD-1 | Hébergement du Postfix (VPS IP dédiée recommandée ; autorité DNS du domaine `innova.mg`) | Délivrabilité et phase 0 |
| PD-2 | Cas de livraison du SMTP entreprise : A direct / B1 relais Postfix / B2 runner auto-hébergé | Choix du mécanisme du fournisseur ENTREPRISE |
| PD-3 | Mode initial en production : `POSTFIX_SEUL` ou `PRINCIPAL_SECOURS` + `basculeAutomatique` | Comportement de bascule dès le jour 1 |
| PD-4 | Le mail mensuel joint-il le PDF du rapport (infrastructure existante) ? | Contenu du message mensuel |
| PD-5 | Latence acceptée pour `RESET_MDP` : la livraison passe à ≤ 5 min (worker n°1) au lieu d'immédiat — acceptable ? Sinon exception résiduelle à assumer | Invariant D2 vs UX reset |
| PD-6 | Retrait définitif du transport Resend après bascule, ou conservation en 3e fournisseur de secours ? | Table `FournisseurSmtp` (3e ligne ou non) |

---

## 12. Tests et recette

### 12.1 Tests automatisés (vitest, co-localisés — convention du dépôt)

| Suite | Couverture |
|---|---|
| `fournisseurs.test.ts` | Résolution des 3 modes ; serveur inactif/absent → erreur claire ; cache et invalidation |
| `delivery.test.ts` | Verdict par classe : avant acceptation → temporaire ; 2xx → livré ; coupure après DATA → `incertain` ; permanente → ECHEC |
| `queue-idempotence.test.ts` | `mettreEnFile` avec clé → 1 insertion ; même clé → doublon=true (P2002 capturé) ; `ANNULE` libère la clé |
| `sonde.test.ts` | UP/DOWN/INCONNU ; seuil bascule (3 DOWN consécutifs) ; bascule auto ON/OFF ; retour auto au principal |
| `relances.test.ts` | `relanceAutorisee` consommée une fois ; INDETERMINE confirmé non livré → refile ; ECHEC > 24 h → digest |
| `worker-rapport-mensuel.test.ts` | Stats par société ; clés idempotentes stables ; sociétés ignorées journalisées ; HTML échappé |
| Intégration `*.int.test.ts` (PostgreSQL 17, job CI existant) | Deux `traiterFile` concurrents sur le même lot → aucun double envoi ; crash simulé → orphelin récupéré au run suivant |
| UI `messagerie/*.test.tsx` | Filtres, actions (relance/annulation/vérification), badges, droits par rôle |

### 12.2 Recette manuelle (gate avant bascule en production)

1. `workflow_dispatch` des 7 workflows → summaries corrects, heartbeats à jour dans l'onglet Automatisation.
2. E-mail de test via Configuration → reçu avec `SPF/DKIM/DMARC: PASS` selon le serveur tenté.
3. Sonde : couper Postfix (test) → 3 sondes DOWN → bascule auto → événement `BASCULE` + issue d'incident ; rétablir → retour au principal.
4. Doublon : relancer le workflow mensuel → « déjà programmé » pour les sociétés servies, aucun e-mail en double.
5. Incertain : simuler une coupure après DATA (proxy qui avale la réponse) → statut `INDETERMINE`, aucune retransmission automatique ; vérification UI dans les deux sens.
6. Permissions : DG/RS en lecture seule sur `/api/messagerie/*` (403 sur écritures).

---

## 13. Risques et parades

| # | Risque | Gravité | Parade |
|---|---|---|---|
| R1 | SMTP entreprise inaccessible depuis Actions (cas B non anticipé) | Haute | §7.2 : B1 relais Postfix par défaut, B2 runner auto-hébergé ; vérification en phase 0 **avant** tout développement |
| R2 | Délivrabilité Postfix (IP neuve sans réputation, rDNS absent) | Haute | IP dédiée + PTR + SPF/DKIM/DMARC + warm-up progressif ; Resend conservé en secours transitoire (PD-6) ; mail-tester.com avant bascule |
| R3 | Doublons à la bascule ou au re-run | Moyenne | Clé d'idempotence + index unique partiel ; `INDETERMINE` jamais retransmis automatiquement |
| R4 | `DATABASE_URL` complet exposé aux workers Actions | Moyenne | Déjà le cas pour migrate/diag (secret chiffré GitHub) ; recommandation : créer un rôle Neon dédié « worker » en lecture/écriture limitée aux tables messagerie, et en rotation via `rotation-neon.yml` |
| R5 | Crons GitHub approximatifs (gigue) | Faible | Réservation atomique + backoff : la gigue n'a aucun effet fonctionnel ; cadence réelle documentée « toutes les 5 à 10 min » |
| R6 | Volume : quota du SMTP entreprise / Postfix | Moyenne | `limiteHoraire` par fournisseur respectée par le moteur ; la file étale naturellement (backoff) ; rapport du soir surveille |
| R7 | Latence RESET_MDP (≤5 min) | Faible | PD-5 : décision assumée ou exception résiduelle documentée |
| R8 | Compat pendant transition (deux canaux actifs) | Moyenne | Phasage strict : le mode initial reste RESEND/compat tant que la recette n'est pas verte ; crons Vercel retirés **après** vérification des nouveaux workflows (jamais avant) |

---

## 14. Prompt complet pour Codex

> Section 6 de la spécification consolidée. À utiliser tel quel, phase par phase (un prompt par
> phase donne les meilleurs résultats ; le prompt ci-dessous couvre l'intégralité du chantier).

```text
Tu travailles dans le dépôt RTsimbina/InnovA (Next.js 16 App Router, React 19, TypeScript
strict, Prisma 6 avec generator prisma-client-js engineType="client" — TOUT accès base passe
l'adapter @prisma/adapter-pg, motif de src/lib/db.ts —, Tailwind 4, Zod 4, vitest co-localisé,
UI 100 % française). Branche de travail : docs/messagerie-neon-actions puis feat/messagerie-neon.

CONTEXTE IMMUTABLE
1. src/lib/mail/ est le service centralisé existant : envoyerCourriel() (index.ts) est le SEUL
   point d'entrée d'envoi ; queue.ts met en file la table CourrielSortant avec réservation
   atomique SELECT … FOR UPDATE SKIP LOCKED, backoff DELAIS_RETRY_S=[60,300,1800,7200,21600] s,
   maxTentatives=5, orphelins EN_COURS>15 min récupérés par recupererOrphelins(), purge
   purgerAnciens() (ENVOYE>90 j, ECHEC>180 j), journal CourrielEvenement (TYPES_EVENEMENT).
   delivery.ts livre via Resend (resend.ts, si RESEND_API_KEY) sinon nodemailer (getSmtpConfig
   de src/lib/email.ts : table ConfigurationEmail, mot de passe chiffré AES-256-GCM par
   encrypt() de src/lib/crypto.ts avec SERVER_ENCRYPTION_KEY, cache 5 min invalidé à l'écriture).
   Ne réécris PAS ces modules : étends-les.
2. Règle fondamentale : AUCUNE route API Vercel ne livre un e-mail. Elles mettent uniquement en
   file (statut EN_ATTENTE). Toute livraison est faite par des workers GitHub Actions qui lisent
   la file dans Neon (DATABASE_URL secret) et ne passent JAMAIS par une URL Vercel.
3. Deux serveurs SMTP administrés sans modifier le code, stockés en base chiffrée :
   POSTFIX (serveur autonome InnovA) et ENTREPRISE (messagerie existante), plus RESEND en
   compatibilité transitoire. Trois modes dans ParametreMessagerie : POSTFIX_SEUL,
   ENTREPRISE_SEUL, PRINCIPAL_SECOURS (bascule contrôlée : automatique uniquement quand la
   sonde déclare le principal DOWN pendant seuilBascule sondes consécutives ET si
   basculeAutomatique=true ; retour au principal automatique dès qu'il redevient UP ; toute
   bascule est journalisée par un événement BASCULE).
4. Anti-doublons : ajout des statuts INDETERMINE (résultat inconnu après DATA accepté — coupure/
   timeout — jamais retransmis automatiquement, attend la vérification humaine/outillage) et
   ANNULE (annulation admin, libère la clé). Ajout cleIdempotence UNIQUE PARTIEL
   WHERE cleIdempotence IS NOT NULL AND statut <> 'ANNULE' : mettreEnFile capture P2002 et
   retourne { id, statut, doublon: true } sans insérer.

PHASE 0 — Prérequis (rien à coder, documenter dans docs/)
- Vérifier l'accès réseau au SMTP entreprise depuis Internet (§7.1 de
  docs/messagerie-spec.md : nc -zv host 587 ; openssl s_client -starttls smtp ; AUTH ; relay
  du From ; quotas). Si inaccessible : livrer ENTREPRISE via Postfix smart-host (B1) ou via un
  runner auto-hébergé labelisé smtp-interne (B2) — documenter le choix.
- Postfix : IP dédiée, PTR/rDNS, SPF ip4:<ip> -all, DKIM opendkim sélecteur mail, DMARC p=none
  initial, compte technique avec AUTH sur 587 STARTTLS, journal mail.log consultable.
- Ajouter le secret GitHub SERVER_ENCRYPTION_KEY (même valeur que la variable Vercel).

PHASE 1 — Socle Neon
- Migration additive prisma/migrations/20270105100000_messagerie_centre_neon : tables
  fournisseur_smtp (code POSTFIX/ENTREPRISE/RESEND, host/port/securite/utilisateur/
  motDePasseChiffre/fromEmail/fromNom/limiteHoraire/actif + santé etatSante/
  echecsSondesConsecutifs/dernierSondeLe/dernierSondeResultat), parametre_messagerie
  (singleton id='singleton' : modeLivraison, fournisseurPrincipalCode, fournisseurSecoursCode,
  serveurActifCode, basculeAutomatique, seuilBascule=3, basculeEngagee, basculeEngageeLe,
  maintenance, tailleLotTraitement=30, seuilAlerteFile=100, heartbeats
  dernierTraitementLe/dernierControleBloquesLe/dernierSondeLe/dernierRelanceLe/
  dernierRapportLe), abonnement_notification (@@unique [utilisateurId,type], canalInApp,
  canalEmail, emailDeroute, actif) ; colonnes ajoutées à CourrielSortant (cleIdempotence,
  fournisseurDernier, messageIdServeur, livraisonVerifiee, verifieLe, verifiePar,
  relanceAutorisee) et Notification (archivee) ; index unique partiel (SQL brut) + seeds
  POSTFIX/ENTREPRISE inactifs host='' et import RESEND depuis ConfigurationEmail/env.
  Déploiement par le workflow migrate.yml existant (sauvegarde pg_dump vérifiée).
- Nouveau src/lib/mail/fournisseurs.ts : chaineLivraison() lit ParametreMessagerie (cache 60 s,
  invalidation à l'écriture) + FournisseurSmtp et retourne { serveurActif, secours?,
  basculeEngagee } selon le mode ; POSTFIX_SEUL/ENTREPRISE_SEUL sans secours ;
  PRINCIPAL_SECOURS inversé si basculeEngagee.
- delivery.ts : livrerMessage(msg, fournisseur) ; ajouter incertain?: boolean au
  ResultatLivraison — incertain = ETIMEDOUT/ECONNRESET/connexion coupée APRÈS émission du
  corps (DATA) sans verdict serveur ; conserver classerErreurSMTP() pour le reste.
- queue.ts : mettreEnFile accepte cleIdempotence et capture P2002 (doublon) ; traiterFile gère
  les verdicts ENVOYE/RETRY/ECHEC/INDETERMINE + événements ; respecte maintenance=true
  (consomme 0, rend compte « pause ») ; nouvel événement types : SONDE_OK, SONDE_KO, BASCULE,
  INDETERMINE, VERIFIE, ANNULE, RELANCE ; statistiquesSante() (profondeur par statut,
  ancienneté max EN_ATTENTE, compteurs 24 h).
- Tests unitaires vitest (fournisseurs, delivery incertain, idempotence P2002).

PHASE 2 — Workers GitHub Actions (motif : diag-dossier-detail.yml + mail-process.yml)
- scripts/messagerie/*.ts exécutés par npx tsx (imports des modules src/lib/mail/* comme le
  font prisma/seed-*.ts) : client Prisma via adapter-pg, DATABASE_URL jamais affiché (::add-mask),
  refus localhost, résumé Markdown dans $GITHUB_STEP_SUMMARY, code de sortie 1 uniquement si
  Neon injoignable ; heartbeat ParametreMessagerie à chaque run.
- 7 workflows .github/workflows/ : messagerie-traitement.yml (*/5, lot
  tailleLotTraitement), messagerie-bloques.yml (*/15 : recupererOrphelins + recense
  INDETERMINE>1 h + EN_ATTENTE ancien + profondeur>seuilAlerteFile → issue d'incident,
  anti-spam 6 h comme healthcheck.yml), messagerie-sonde-smtp.yml (*/30 : EHLO/STARTTLS/AUTH
  optionnelle des fournisseurs actifs, maj santé, BASCULE auto selon règles, issue d'incident),
  messagerie-relances.yml (0 * * * * : relanceAutorisee consommée, INDETERMINE confirmés non
  livrés refiled, ECHEC>24 h remontés), messagerie-alertes-matin.yml (0 4 * * * : digest aux
  ADMINISTRATEUR/DIRECTION_GENERALE actifs via envoyerCourriel template notification,
  cleIdempotence=date), messagerie-rapport-soir.yml (0 17 * * * : rapport du jour envoyés/
  échecs/attente par catégorie et serveur + artifact CSV), messagerie-rapport-mensuel.yml
  (0 4 1 * * + workflow_dispatch input periode). Chacun : concurrency group dédié,
  cancel-in-progress: false, permissions: contents: read (+ issues: write pour sonde et
  bloqués), timeout-minutes 3-8, secrets DATABASE_URL + SERVER_ENCRYPTION_KEY, skip
  avec ::warning:: si secrets absents.
- Décommissionner : .github/workflows/mail-process.yml (supprimé) et vercel.json crons
  /api/mail/process — APRÈS que les nouveaux workflows tournent (jamais avant).
- POST /api/mail/process : réponse 410 Gone documentée (compat 60 jours).

PHASE 3 — Bascule et mail mensuel
- Bascule du mode via l'UI (pas de code) : ParametreMessagerie.modeLivraison=POSTFIX_SEUL
  (ou PRINCIPAL_SECOURS selon PD-3), fournisseur POSTFIX configuré et actif.
- Refactorer src/lib/email-mensuel.ts : extraire construireStatsSociete(societeId, periode)
  (pure, testable) et rendreRapportSociete(stats) (echapperHTML systématique) ; nouveau
  scripts/messagerie/worker-rapport-mensuel.ts qui itère les sociétés et met en file avec
  cleIdempotence=SHA-256("RAPPORT_MENSUEL|societeId|destinatairePrincipal|M-YYYY"), priorite 4,
  categorie RAPPORT_MENSUEL, fromEmail du fournisseur actif + replyTo comptabilité configurée ;
  journalise les sociétés ignorées (0 dossier/0 adresse) dans le summary ; livraison par le
  workflow */5. /api/cron/rapport-mensuel → 200 no-op { redirige: 'workflow
  messagerie-rapport-mensuel' } pendant 60 jours puis suppression ; POST /api/email-mensuel
  reste (mise en file idempotente, message clair si doublon).
- Supprimer la mention « ci-joint » mensongère ou joindre le PDF (option PD-4, infrastructure
  RAPPORT_PDF existante).

PHASE 4 — Interface d'administration
- Vue ?vue=messagerie : clé dans src/lib/navigation-items.ts (section CONFIGURATION,
  roles: ['ADMINISTRATEUR']), montage dans le switch de src/app/page.tsx, composants
  src/components/innova/messagerie/ (présentateur + use-messagerie-data.ts + types.ts,
  ViewHeader + Cards + tableaux HTML maison + ConfirmationSuppression + toast sonner,
  pagination shared-pagination, badges étendus INDETERMINE ambre/ANNULE gris/UP vert/DOWN rouge).
- 6 onglets = Centre de notifications (matrice abonnements + archivage), Gestion des e-mails
  (table filtrable + timeline CourrielEvenement + actions relancer/annuler/marquer-livre/
  marquer-non-livre/priorité), File d'attente (profondeurs, ancienneté, maintenance
  pause/reprise, purger anciens), Configuration SMTP (cartes fournisseurs CRUD, mot de passe
  jamais relu — champ vide = inchangé, test à la demande), Historique et journalisation
  (événements filtrables, stats 7/30 j, export CSV), Automatisation (heartbeats des 7 workers,
  liens runs Actions, mode courant, bascule + seuil).
- 7 routes API /api/messagerie/* (tableau-bord, e-mails, e-mails/[id]/actions, fournisseurs,
  fournisseurs/[code]/test, parametres, abonnements) : checkAuth() + entrées default-deny dans
  src/lib/api-permissions.ts (GET ADMIN/DG/RS ; écritures ADMIN uniquement), Zod via
  parseJsonBody, audit-log.ts niveau SENSIBLE pour tout changement de configuration (jamais la
  valeur du mot de passe), module 'messagerie' dans modules-permissionnables.ts avec plafonds
  DG/RS CONSULTATION. Aucune donnée sensible dans les GET.

PHASE 5 — Centre de notifications & finitions
- src/lib/notifications-pont.ts : notifierAvecCanals(tx, {...}) crée la notification in-app
  DANS la transaction (comme creerNotifications) puis met l'e-mail en file si un abonnement
  canalEmail actif l'exige (template notification, cleIdempotence
  SHA-256("NOTIFICATION|type|dossierId|destinataire")) ; échec non bloquant. Brancher
  progressivement les 17 sites creerNotifications (dossiers, dic, rapprochement).
- Retrait compat : ConfigurationEmail (routes /api/email-config → 410 documenté puis
  suppression), envoyerEmail() déprécié supprimé, variables SMTP_*/RESEND_* retirées de Vercel
  après bascule complète, node-cron dev (instrumentation.ts, CRON_ENABLED) retiré.
- Mettre à jour docs/MESSAGERIE.md (nouvelle architecture Neon+Actions, deux serveurs, modes,
  idempotence) et déposer docs/messagerie-spec.md à jour.

CONTRAINTES TRANSVERSES (vérifier avant chaque commit)
- npx tsc --noEmit : 0 erreur ; npm run lint : 0 erreur ; npx vitest run : suite existante
  verte (aucune régression) + nouvelles suites ; les tests d'intégration PostgreSQL
  (*.int.test.ts) couvrent le double-worker concurrent (aucun double envoi) et la récupération
  d'orphelins.
- Conventions du dépôt : libellés/erreurs français, réponses d'erreur { erreur: '…' }, modules
  purs pour la logique filtrable, vitest co-localisé, aucune valeur secrète ni donnée métier
  dans les logs.
- Livraison = workers Actions uniquement ; toute nouvelle route Vercel qui enverrait un e-mail
  est interdite.
```

---

## 15. Annexe — SQL de migration complet

`prisma/migrations/20270105100000_messagerie_centre_neon/migration.sql` :

```sql
-- ─── 1. Registre des serveurs SMTP ───────────────────────────────────────────
CREATE TABLE "fournisseur_smtp" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "libelle" TEXT NOT NULL,
  "host" TEXT NOT NULL,
  "port" INTEGER NOT NULL DEFAULT 587,
  "securite" TEXT NOT NULL DEFAULT 'STARTTLS',
  "utilisateur" TEXT,
  "motDePasseChiffre" TEXT,
  "fromEmail" TEXT NOT NULL,
  "fromNom" TEXT,
  "limiteHoraire" INTEGER NOT NULL DEFAULT 0,
  "actif" BOOLEAN NOT NULL DEFAULT true,
  "etatSante" TEXT NOT NULL DEFAULT 'INCONNU',
  "echecsSondesConsecutifs" INTEGER NOT NULL DEFAULT 0,
  "dernierSondeLe" TIMESTAMP(3),
  "dernierSondeResultat" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fournisseur_smtp_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fournisseur_smtp_code_key" ON "fournisseur_smtp"("code");

-- Seeds : deux serveurs à configurer via l'UI, Resend importé en compat.
INSERT INTO "fournisseur_smtp" ("id","code","libelle","host","port","fromEmail","updatedAt") VALUES
  (gen_random_uuid()::text,'POSTFIX','Serveur Postfix InnovA','',587,'notifications@innova.mg',CURRENT_TIMESTAMP),
  (gen_random_uuid()::text,'ENTREPRISE','Messagerie de l''entreprise','',587,'notifications@innova.mg',CURRENT_TIMESTAMP);

-- ─── 2. Paramètres globaux (singleton) ──────────────────────────────────────
CREATE TABLE "parametre_messagerie" (
  "id" TEXT NOT NULL,
  "modeLivraison" TEXT NOT NULL DEFAULT 'POSTFIX_SEUL',
  "fournisseurPrincipalCode" TEXT NOT NULL DEFAULT 'POSTFIX',
  "fournisseurSecoursCode" TEXT NOT NULL DEFAULT 'ENTREPRISE',
  "serveurActifCode" TEXT NOT NULL DEFAULT 'POSTFIX',
  "basculeAutomatique" BOOLEAN NOT NULL DEFAULT false,
  "seuilBascule" INTEGER NOT NULL DEFAULT 3,
  "basculeEngagee" BOOLEAN NOT NULL DEFAULT false,
  "basculeEngageeLe" TIMESTAMP(3),
  "maintenance" BOOLEAN NOT NULL DEFAULT false,
  "tailleLotTraitement" INTEGER NOT NULL DEFAULT 30,
  "seuilAlerteFile" INTEGER NOT NULL DEFAULT 100,
  "dernierTraitementLe" TIMESTAMP(3),
  "dernierControleBloquesLe" TIMESTAMP(3),
  "dernierSondeLe" TIMESTAMP(3),
  "dernierRelanceLe" TIMESTAMP(3),
  "dernierRapportLe" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "parametre_messagerie_pkey" PRIMARY KEY ("id")
);
INSERT INTO "parametre_messagerie" ("id","updatedAt")
  VALUES ('singleton', CURRENT_TIMESTAMP)
  ON CONFLICT ("id") DO NOTHING;

-- ─── 3. Abonnements de notification (pont in-app ↔ e-mail) ──────────────────
CREATE TABLE "abonnement_notification" (
  "id" TEXT NOT NULL,
  "utilisateurId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "canalInApp" BOOLEAN NOT NULL DEFAULT true,
  "canalEmail" BOOLEAN NOT NULL DEFAULT false,
  "emailDeroute" TEXT,
  "actif" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "abonnement_notification_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "abonnement_notification_utilisateurId_type_key"
  ON "abonnement_notification"("utilisateurId","type");
CREATE INDEX "abonnement_notification_utilisateurId_idx"
  ON "abonnement_notification"("utilisateurId");
ALTER TABLE "abonnement_notification"
  ADD CONSTRAINT "abonnement_notification_utilisateurId_fkey"
  FOREIGN KEY ("utilisateurId") REFERENCES "Utilisateur"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 4. Extensions de la file CourrielSortant ───────────────────────────────
ALTER TABLE "CourrielSortant" ADD COLUMN "cleIdempotence" TEXT;
ALTER TABLE "CourrielSortant" ADD COLUMN "fournisseurDernier" TEXT;
ALTER TABLE "CourrielSortant" ADD COLUMN "messageIdServeur" TEXT;
ALTER TABLE "CourrielSortant" ADD COLUMN "livraisonVerifiee" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CourrielSortant" ADD COLUMN "verifieLe" TIMESTAMP(3);
ALTER TABLE "CourrielSortant" ADD COLUMN "verifiePar" TEXT;
ALTER TABLE "CourrielSortant" ADD COLUMN "relanceAutorisee" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "courriel_sortant_cle_idempotence_unique"
  ON "CourrielSortant"("cleIdempotence")
  WHERE "cleIdempotence" IS NOT NULL AND "statut" <> 'ANNULE';
CREATE INDEX "courriel_sortant_statut_cle_idx"
  ON "CourrielSortant"("statut","cleIdempotence");
CREATE INDEX "courriel_sortant_categorie_cle_idx"
  ON "CourrielSortant"("categorie");

-- ─── 5. Archivage des notifications in-app ─────────────────────────────────
ALTER TABLE "Notification" ADD COLUMN "archivee" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "notification_destinataire_archivee_idx"
  ON "Notification"("destinataireId","archivee");
```

*(Noms de tables `CourrielSortant`, `CourrielEvenement`, `Notification`, `Utilisateur` : sans
`@@map` — conformes au schéma Prisma existant. Les événements `SONDE_OK/SONDE_KO/BASCULE/
INDETERMINE/VERIFIE/ANNULE/RELANCE` sont des valeurs du champ `type` de `CourrielEvenement` :
aucune structure à modifier, seulement `TYPES_EVENEMENT` dans `src/lib/mail/queue.ts`.)*

---

*Document généré à partir de la cartographie vérifiée du dépôt (main `265c649`). Aucun code
fonctionnel n'a été modifié : cette spécification est livrée telle quelle à Codex.*

# Service de messagerie InnovA — architecture cible (30/12/2026)

Spécification consolidée mise en œuvre : **Neon = centre de gestion des
notifications et des files d'attente**, **GitHub Actions = exécution
EXCLUSIVE des traitements automatiques**, **deux infrastructures SMTP
administrées par InnovA** (serveur Postfix autonome + serveur de messagerie
de l'entreprise), sélectionnables **sans modification du code source**.

## 1. Répartition des responsabilités

| Composant | Responsabilité |
|---|---|
| InnovA / Vercel | **Création** des notifications métier (aucune API métier n'envoie d'e-mail) |
| Neon PostgreSQL | Stockage, suivi, historique et coordination (`Notification`, `CourrielSortant`, `CourrielEvenement`, `ServeurSmtp`, `ConfigurationMessagerie`, `RapportMessagerie`) |
| GitHub Actions | Traitement des files, relances, surveillance, rapports (workers planifiés) |
| Postfix / SMTP entreprise | Livraison SMTP (mode POSTFIX, ENTREPRISE ou PRINCIPAL_SECOURS) |
| Vue Messagerie & Notifications | Configuration et supervision (6 onglets) |

Règle fondamentale respectée : les routes métier enregistrent uniquement les
notifications dans Neon. Les six workers (`/api/messagerie/workers/*`) sont
appelés EXCLUSIVEMENT par GitHub Actions avec `Authorization: Bearer
CRON_SECRET` — passe dédié du middleware Edge, fail-closed (aucune session
navigateur, aucune clé API métier).

## 2. Six modules fonctionnels (vue Messagerie, onglets)

1. **Centre de notifications** — notifications internes personnelles :
   lecture, archivage réversible, priorités (BASSE → URGENTE), catégories
   (Dossiers, DIC, Technique, Comptabilité, Reporting, Administration,
   Messagerie, Alertes). Relance unique à 24 h (worker horaire).
2. **Gestion des e-mails** — supervision de tous les envois : expéditeurs,
   destinataires, contenus, pièces jointes, serveur utilisé, clé
   d'idempotence ; détail avec journal d'événements complet.
3. **File d'attente** — messages EN_ATTENTE / EN_COURS / INCERTAIN / BLOQUÉ ;
   réservation ATOMIQUE (`FOR UPDATE SKIP LOCKED`), récupération des verrous
   expirés, actions administrateur (replanifier, bloquer, marquer livré,
   renvoyer après vérification).
4. **Configuration SMTP** — les deux infrastructures (Postfix / Entreprise),
   trois modes de livraison, bascule automatique contrôlable, test de
   connexion (handshake sans envoi), destinataires d'administration.
5. **Historique et journalisation** — `CourrielEvenement` (tentatives,
   erreurs, bascules, vérifications) + rapports quotidiens archivés
   (`RapportMessagerie`).
6. **Automatisation** — planification des six workflows GitHub Actions,
   dernière exécution connue, santé des infrastructures.

## 3. Deux serveurs SMTP — trois modes

| Mode | Fonctionnement |
|---|---|
| `POSTFIX` | Tous les e-mails passent par le serveur autonome InnovA |
| `ENTREPRISE` | Tous les e-mails passent par la messagerie existante |
| `PRINCIPAL_SECOURS` | Principal d'abord ; secours si indisponibilité CONFIRMÉE (bascule journalisée `BASCULE_SECOURS`) |

**Anti-doublon (règle §4 de la spécification)** : un message dont la livraison
est INCERTAINE (connexion perdue pendant l'échange — timeout/reset après
soumission) passe en statut `INCERTAIN` et n'est JAMAIS retransmis ni basculé
automatiquement. Une vérification humaine tranche : « Marquer livré »
(`VERIFIE_ENVOYE`) ou « Renvoyer » après confirmation du destinataire —
la clé d'idempotence (`cleIdempotence`, unique en base) est conservée pour
la traçabilité.

Le mot de passe SMTP est chiffré AES-256-GCM (`SERVER_ENCRYPTION_KEY`, même
mécanique que la configuration e-mail existante) et jamais renvoyé par l'API.
Sans infrastructure configurée, la chaîne historique (Resend / SMTP de la
Configuration / env) reste active : le service ne fige jamais la file.

## 4. Planification GitHub Actions (workers sécurisés)

| Workflow | Fréquence | Endpoint | Rôle |
|---|---|---|---|
| `messagerie-traitement.yml` | 5 min | `/api/messagerie/workers/traiter` | Réservation atomique + livraison (routage administré) |
| `messagerie-bloques.yml` | 15 min | `/api/messagerie/workers/bloques` | Verrous expirés, incertains/échecs, alerte (throttlée 6 h) |
| `messagerie-surveillance.yml` | 30 min | `/api/messagerie/workers/surveiller` | Handshake SMTP des deux serveurs, santé + alertes |
| `messagerie-relances.yml` | 1 h | `/api/messagerie/workers/relances` | Relance unique des notifications non lues, rappel incertains |
| `messagerie-alertes.yml` | matin 07:30 (Antananarivo) | `/api/messagerie/workers/alertes` | Synthèse des problèmes → `ALERTE_MATIN` |
| `messagerie-rapport.yml` | soir 18:00 (Antananarivo) | `/api/messagerie/workers/rapport` | Rapport du jour → `RAPPORT_SOIR` + e-mail |

Concurrency par workflow avec `cancel-in-progress: false` (on n'interrompt
JAMAIS un envoi en cours) ; secrets requis : `VERCEL_APP_URL`,
`CRON_SECRET`, `VERCEL_PROTECTION_BYPASS` (optionnel).

## 5. Permissions

Module « messagerie » (20ᵉ module permissionnable) :
`ADMINISTRATEUR` = administration complète ; `DIRECTION_GENERALE` =
consultation (supervision seule — toute écriture refusée au pare-feu Edge) ;
autres rôles internes = aucun. Les notifications restent strictement
personnelles (`/api/notifications` filtre `destinataireId` imposé) ;
`/api/messagerie/notifications` est la supervision ADMIN/DG/RS (lecture).

## 6. Migration

`prisma/migrations/20261230120000_service_messagerie` — **100 % additive** :
3 nouvelles tables (`ServeurSmtp`, `ConfigurationMessagerie`, `RapportMessagerie`),
extensions de `CourrielSortant` (serveur utilisé, `incertainDepuis`,
`cleIdempotence` unique) et de `Notification` (catégorie, priorité, archivage,
relance). Aucune donnée existante modifiée : toutes les notifications
existantes deviennent `DOSSIER` / `NORMALE` / non archivées par défaut.

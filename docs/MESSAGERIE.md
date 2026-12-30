# Messagerie & Notifications — service d'e-mails intégré

> Objectif : permettre à la plateforme d'envoyer des e-mails vers **n'importe quelle
> adresse** — Gmail, Yahoo, Outlook ou domaine professionnel — via des **serveurs SMTP
> administrés** (Postfix autonome InnovA + serveur de messagerie de l'entreprise),
> un service centralisé sécurisé, limité en volume et entièrement traçable.
>
> **30/12/2026 — REMPLACEMENT** : le routage administré (ServeurSmtp +
> ConfigurationMessagerie, PR #37) est l'UNIQUE voie de livraison. Les anciennes
> voies (Resend, relais SMTP `ConfigurationEmail` / variables `SMTP_*`) ont été
> retirées du moteur de livraison — le service administré les remplace, il ne les
> complète pas. Sans serveur actif, les messages restent en file d'attente (aucune
> perte) et partent dès que l'infrastructure est configurée.

---

## 1. Architecture

```
┌──────────────────────────────────┐
│           LA PLATEFORME          │
│  Utilisateurs / Applications     │
│  (routes API, cron, portail)     │
└───────────────┬──────────────────┘
                │  POST /api/mail/send
                │  (session NextAuth ou clé API Bearer)
                ▼
┌──────────────────────────────────┐
│         MAIL SERVICE             │
│  src/lib/mail/                   │
│                                  │
│  1. Authentification → api-auth.ts + authorize.ts + proxy.ts          │
│  2. Validation        → validate.ts    (syntaxe RFC, CRLF, MX)        │
│  3. Rate Limiting     → rate-limit.ts  (par destinataire + global)    │
│  4. Anti-abus         → anti-abuse.ts  (domaines jetables, tailles)   │
│  5. File d'attente    → queue.ts       (table CourrielSortant, retry) │
│  6. Génération du msg → templates.ts   (layout commun, échappement)   │
│  7. Logs et suivi     → table CourrielSortant + GET /api/mail         │
└───────────────┬──────────────────┘
                │
                ▼
┌──────────────────────────────────────────────────────┐
│      MOTEUR DE LIVRAISON — delivery.ts               │
│      Routage ADMINISTRÉ (unique chaîne) :            │
│        ConfigurationMessagerie (Neon)                │
│          POSTFIX           → [Postfix InnovA]        │
│          ENTREPRISE        → [SMTP Entreprise]       │
│          PRINCIPAL_SECOURS → [principal, …secours]   │
│      bascule contrôlée + anti-doublon (INCERTAIN)    │
└───────────────┬──────────────────────────────────────┘
                │  remise aux serveurs SMTP administrés
        ┌───────┴────────┐
        ▼                ▼
   Postfix InnovA   SMTP Entreprise  ──→  Gmail / Yahoo / Outlook
```

**Point clé** : la plateforme n'envoie jamais directement à Gmail/Yahoo. Elle
remet le message à **ses serveurs SMTP administrés** (configurés dans
« Messagerie & Notifications → Configuration SMTP »), qui identifient le
serveur du destinataire grâce au **DNS/MX** puis négocient la remise finale.

Tout le code du service vit dans `src/lib/mail/` ; le routage administré dans
`src/lib/messagerie/` :

| Module | Rôle |
|---|---|
| `index.ts` | Façade unique : `envoyerCourriel()` — TOUS les envois y passent |
| `api-auth.ts` | Clé API machine (`MAIL_API_KEY` / `CRON_SECRET`), comparaison en durée constante |
| `validate.ts` | Syntaxe RFC 5322, longueur, injection CRLF, normalisation anti-contournement, vérification DNS/MX avec cache |
| `anti-abuse.ts` | Domaines jetables, liste noire/blanche, plafonds taille & destinataires |
| `rate-limit.ts` | Fenêtre glissante 1 h : plafond par destinataire normalisé + plafond global (comptage en base) |
| `queue.ts` | File persistante, claim atomique `FOR UPDATE SKIP LOCKED`, retry avec backoff exponentiel, orphelins, purge, statistiques |
| `templates.ts` | Layout HTML commun, échappement systématique, version texte alternée |
| `delivery.ts` | Moteur de livraison : routage administré UNIQUEMENT (legacy retiré), classification temporaire/permanente/ambiguë |
| `messagerie/configuration.ts` | Singleton `ConfigurationMessagerie`, résolution du chemin (fonction pure `ordonnerChemin`) |
| `messagerie/livraison.ts` | Transport nodemailer par `ServeurSmtp` (mot de passe déchiffré AES-256-GCM), détection des remises ambiguës, vérification de santé |
| `messagerie/workers.ts` | Les six traitements automatiques (voir §6) |

---

## 2. Étape 1 — Créer les serveurs administrés (interface)

Les deux infrastructures se créent et s'administrent **depuis l'interface**,
sans redéploiement : **Messagerie & Notifications → Configuration SMTP →
Ajouter un serveur**.

| Serveur | Type | Contenu à saisir |
|---|---|---|
| « Postfix InnovA » | `POSTFIX` | hôte, port (25/465/587/2525), sécurité (`AUCUNE`/`STARTTLS`/`SSL`), identifiants réels, expéditeur par défaut (`emailExpediteur`) |
| « SMTP Entreprise » | `ENTREPRISE` | idem — serveur de messagerie déjà disponible dans l'entreprise |

Le mot de passe est chiffré **AES-256-GCM** (`SERVER_ENCRYPTION_KEY`) et
n'est JAMAIS renvoyé en clair par l'API. Chaque serveur se teste par un
handshake (« Tester la connexion » — aucun envoi) et est surveillé toutes les
30 minutes par le worker dédié (état `OK` / `INDISPONIBLE` affiché dans
l'interface).

### Étape 2 — Choisir le mode de livraison

**Messagerie & Notifications → Configuration SMTP → Mode de livraison** :

| Mode | Chemin effectif |
|---|---|
| `POSTFIX` | [Postfix InnovA] |
| `ENTREPRISE` | [SMTP Entreprise] |
| `PRINCIPAL_SECOURS` | [principal, secours] — bascule automatique désactivable (bascule manuelle) |

Effectif **immédiatement** après enregistrement (aucun redéploiement).
L'interrupteur général `actif` coupe TOUTE livraison : les messages restent
alors en file d'attente jusqu'à réactivation (aucune perte, plus aucune voie
de repli legacy).

### Identité d'expéditeur (SPF / DKIM / DMARC)

Pour que Gmail, Yahoo et Outlook acceptent les messages, le domaine
d'expédition de chaque serveur doit publier ses enregistrements
d'authentification dans la zone DNS :

| Enregistrement | Rôle |
|---|---|
| **SPF** | Liste les serveurs autorisés à envoyer pour le domaine |
| **DKIM** | Signature cryptographique du message, vérifiée par le destinataire |
| **DMARC** | Politique d'alignement + rapports d'abus (`p=none` en observation, puis `quarantine`, enfin `reject`) |

Les valeurs exactes sont celles du fournisseur du domaine concerné (Postfix
autonome : enregistrements du serveur ; entreprise : ceux de son service de
messagerie). Astuce : `mail-tester.com` note la délivrabilité et montre quel
enregistrement manque ; `dig TXT domaine` vérifie la propagation.

---

## 3. Cycle de vie d'un message (file d'attente)

```
EN_ATTENTE ──claim atomique──► EN_COURS ──2xx SMTP──► ENVOYE     (messageId + date)
    ▲                            │
    │   4xx / 552 / réseau       │
    └──── retry + backoff ◄──────┤   délais : 1 min → 5 min → 30 min → 2 h → 6 h
                                 │
                                 ├─5xx auth/destinataire──► ECHEC   (pas de retry inutile)
                                 └─connexion perdue après soumission──► INCERTAIN
```

- **Claim atomique** : `SELECT … FOR UPDATE SKIP LOCKED` — deux instances
  serverless ne peuvent jamais traiter le même message (zéro envoi en double).
- **Orphelins** : un message bloqué EN_COURS > 15 min (crash d'instance) est
  automatiquement remis EN_ATTENTE.
- **Anti-doublon** : erreur pendant l'échange après soumission (timeout, reset)
  → statut `INCERTAIN` + `incertainDepuis` : **ni retry ni bascule** —
  vérification humaine (« Marquer livré » ou « Renvoyer » après confirmation
  du destinataire). Les erreurs AVANT acceptation autorisent la bascule
  secours (événement `BASCULE_SECOURS` journalisé).
- **Purge** : ENVOYE purgés après 90 jours, ECHEC après 180 jours.
- **Suivi** : chaque ligne `CourrielSortant` est un log (tentatives, erreur,
  Message-ID, serveur utilisé, source, catégorie).

---

## 4. API du service

### `POST /api/mail/send` — demander un envoi

Authentification : **session NextAuth** (rôles ADMINISTRATEUR, ACCUEIL,
TECHNIQUE, COMPTABILITE) **ou** `Authorization: Bearer $MAIL_API_KEY` (appel
machine).

```bash
# Via clé API — avec template et livraison immédiate
curl -X POST https://votre-domaine/api/mail/send \
  -H "Authorization: Bearer $MAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "destinataires": ["admin@maplateforme.com"],
    "template": "test",
    "traiter": true
  }'
```

Corps accepté (validation Zod) :

| Champ | Type | Notes |
|---|---|---|
| `destinataires` | `string[]` (1–50) | obligatoire, validé RFC + MX |
| `cc`, `bcc` | `string[]` | max 25 chacun |
| `sujet` | `string` ≤ 255 | requis si pas de template, préfixe ajouté |
| `texte`, `html` | `string` | corps brut ; texte déduit du html si absent |
| `template` | `reinitialisation-mdp` \| `notification` \| `test` | contenu généré et échappé |
| `donnees` | `object` | données du template |
| `piecesJointes` | `[{nom, contenuBase64, contentType}]` | max 5, ~9 Mo base64 |
| `fromPersonnalise` | `"Nom <adresse>"` | adresse doit être valide |
| `replyTo` | `string` | adresse de réponse |
| `categorie` | `string` | suivi : `RAPPORT_MENSUEL`, `RAPPORT_PDF`, `RESET_MDP`… |
| `priorite` | `1`–`9` | 1 = urgente (ordre de traitement) |
| `traiter` | `boolean` | livraison immédiate (défaut : file + processeur) |

Réponses : `202` accepté (`{ok, id, statut, livraison?}`) · `400` invalide ·
`401/403` non authentifié · `422` rejeté anti-abus/MX · `429` quota atteint.

### `GET /api/mail` — logs et suivi (ADMINISTRATEUR)

```bash
curl "https://votre-domaine/api/mail?statut=ECHEC&limite=50"
# → { stats: { enAttente, enCours, envoyes24h, echecs24h, parStatut }, envois: [...] }
```

### Timeline d'un message — `GET /api/mail?evenements=<id>`

Chaque transition de statut est journalisée dans la table `CourrielEvenement` :
`MISE_EN_FILE`, `EN_COURS`, `ENVOYE`, `RETRY`, `ECHEC`, `RECUPERE`,
`BASCULE_SECOURS` — horodatés, avec le Message-ID ou l'erreur SMTP associée.
La journalisation est « best-effort » : une panne du journal n'interrompt
jamais un envoi.

```bash
curl "https://votre-domaine/api/mail?evenements=clxxx..."
# → { evenements: [ { type: "MISE_EN_FILE", createdAt, message }, { type: "ENVOYE", message: "Message-ID : <...>" } ] }
```

La purge d'un message (ENVOYE > 90 j / ECHEC > 180 j) supprime automatiquement
son historique d'événements (cascade PostgreSQL).

### `POST /api/mail/process` — traiter la file

Canaux : session ADMINISTRATEUR/TECHNIQUE, `Bearer $MAIL_API_KEY`, ou
`Bearer $CRON_SECRET` (Vercel Cron — configuré quotidiennement dans `vercel.json`).

```bash
curl -X POST https://votre-domaine/api/mail/process \
  -H "Authorization: Bearer $CRON_SECRET" \
  -H "Content-Type: application/json" -d '{"purge": true}'
```

Actions : récupération des orphelins → traitement de la file (20 messages max
par appel) → purge optionnelle du journal. Le traitement régulier est assuré
par le worker GitHub Actions `messagerie-traitement.yml` (§6).

### Administration — `/api/messagerie/*`

Routes d'administration du service (module « messagerie » — ADMINISTRATEUR en
écriture, DG/RS en consultation) : configuration (mode, destinataires
d'administration, relance, interrupteur), serveurs (CRUD + test de
connexion), supervision de la file, notifications, rapports des workers.
Accès machine fail-closed pour les workers : `/api/messagerie/workers/*`
(Bearer `CRON_SECRET` uniquement, aucune session navigateur).

---

## 5. Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `MAIL_API_KEY` | — | clé API machine (`openssl rand -hex 32`) pour `/api/mail/send` et `/api/mail/process` |
| `MAIL_SUBJECT_PREFIX` | `Suivi Santé` | préfixe `[Préfixe]` ajouté aux sujets |
| `MAIL_MX_CHECK` | `true` | vérification DNS/MX des domaines destinataires à l'admission |
| `MAIL_MAX_PER_RECIPIENT_HOUR` | `10` | plafond/heure par destinataire (normalisé) |
| `MAIL_MAX_GLOBAL_HOUR` | `300` | plafond/heure toute plateforme confondue |
| `MAIL_MAX_RECIPIENTS` | `25` | destinataires max par message |
| `MAIL_MAX_BODY_KB` | `512` | taille max du corps texte+html |
| `MAIL_MAX_ATTACHMENTS` / `MAIL_MAX_ATTACHMENTS_KB` | `5` / `8192` | pièces jointes |
| `MAIL_BLOCKED_DOMAINS` | — | liste noire additionnelle (virgules) |
| `MAIL_ALLOWED_DOMAINS` | — | si définie, seuls ces domaines sont acceptés |
| `MAIL_CONTACT` | `support@suivisante.mg` | adresse de contact dans le pied des e-mails |
| `EMAIL_RAPPORT_DESTINATAIRE` | — | repli du destinataire des rapports si aucun destinataire d'administration configuré dans Messagerie & Notifications |
| `CRON_SECRET` | — | secret des workers GitHub Actions (messagerie + mail/process) |

**Variables retirées (30/12/2026)** : `RESEND_API_KEY`, `MAIL_TRANSPORT`,
`MAIL_FROM_EMAIL`, `MAIL_DKIM_SELECTOR` et le couple `SMTP_HOST/PORT/USER/
PASS/FROM` — l'expéditeur vient désormais de `ServeurSmtp.emailExpediteur`
(administré par serveur dans l'interface). La table `ConfigurationEmail` reste
en base comme relique sans lecture ni écriture (aucune migration destructive).

---

## 6. Automatisation — GitHub Actions (traitements exclusifs)

| Workflow | Fréquence | Rôle |
|---|---|---|
| `messagerie-traitement.yml` | 5 min | traitement de la file (livraison, retries, orphelins) |
| `messagerie-bloques.yml` | 15 min | alerte des messages bloqués / INCERTAIN |
| `messagerie-surveillance.yml` | 30 min | santé SMTP des serveurs administrés (handshake, aucun envoi) |
| `messagerie-relances.yml` | 1 h | relance des notifications internes non lues (délai `relanceApresHeures`) |
| `messagerie-alertes.yml` | jours ouvrés 07:30 (Antananarivo) | alerte du matin aux destinataires d'administration |
| `messagerie-rapport.yml` | jours ouvrés 18:00 (Antananarivo) | rapport du soir (compteurs de la journée) |

Les destinataires (alertes, rapport, bloqués/surveillance) se règlent dans
**Messagerie & Notifications → Configuration SMTP → Destinataires
d'administration** ; l'exécution effective se vérifie dans l'onglet
**Automatisation** et les contenus publiés dans l'onglet **Historique**.

---

## 7. Centralisation — qui envoie quoi

| Cas d'usage | Voie |
|---|---|
| Réinitialisation de mot de passe | file `RESET_MDP`, priorité 1, livraison immédiate, retry si SMTP momentanément en panne |
| Rapport mensuel (cron + manuel) | file `RAPPORT_MENSUEL`, retry automatique, suivi par société |
| Rapport PDF (`/api/reporting/rapport`) | file `RAPPORT_PDF` avec pièce jointe base64 |
| Alertes KPI | file `KPI_ALERTE` (quota par destinataire respecté) |
| E-mail de test | file `TEST`, livraison immédiate + résultat dans la réponse |

`envoyerCourriel()` (`src/lib/mail/index.ts`) reste le **seul point de sortie
autorisé** — c'est ce qui garantit validation, quotas, retries et traçabilité
partout. La sonde `smtpEstConfigureAsync()` (`src/lib/email.ts`) répond «
configuré » dès qu'un serveur administré est actif.

---

## 8. Extension — recevoir sur son propre domaine (plus tard)

Ce document couvre l'**envoi**. Pour la **réception** (`reception@maplateforme.com`
dans la boîte « Réception courriels » de la plateforme), il faudra en plus :

1. Enregistrements **MX** pointant vers le serveur de réception (ou service comme
   Cloudflare Email Routing → webhook).
2. Un pont e-mail → API (`POST /api/reception/courriels`) authentifié.

Deux voies éprouvées pour le pont de réception, sans toucher au service d'envoi :

| Voie | Principe | Effort |
|---|---|---|
| **Cloudflare Email Routing** (Email Worker) | Cloudflare reçoit (MX gratuit) et POSTe le message brut à `POST /api/reception/courriels` | Faible |
| **Récepteur autonome sur Workers** (ex. projet open-source `cloud-mail`) | boîte de réception complète (multi-domaines, pièces jointes R2, webhooks Telegram/HTTP) qui relaie ensuite vers la plateforme | Moyen — aligner la signature du webhook du récepteur avec `src/lib/webhook-verify.ts` avant production |

C'est une évolution indépendante ; le service d'envoi présenté ici n'y touche pas.

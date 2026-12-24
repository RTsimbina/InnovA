# Architecture — Assistant conversationnel 2.0

> Proposition du 24/12/2026, branche `feat/assistant-conversationnel-2.0`.
> Principe fondamental (§8 du prompt) : **l'IA assiste, explique et propose ;
> elle ne remplace jamais les règles métier, les habilitations, les contrôles
> internes ni les décisions humaines.**

## 1. Principes d'architecture (hybride déterministe d'abord)

1. **Le moteur métier déterministe reste la seule source de vérité.** Chaque
   donnée chiffrée affichée par l'assistant provient de `engine.ts`
   (requêtes prédéfinies, isolation serveur) ou de `suggestions.ts`
   (mesures bornées). Le LLM ne calcule, ne corrige et ne décide **rien**.
2. **Le LLM est une couche de langage, optionnelle et encadrée.** Il
   reformule/ explique / résume un contenu DÉJÀ calculé et déjà affiché, ou
   propose une question complémentaire. En cas d'indisponibilité, de quota
   épuisé ou d'entrée suspecte → mode déterministe pur (jamais d'échec visible).
3. **Un seul canal fournisseur**, déjà en place : `src/lib/llm.ts`
   (z-ai SDK local → OpenAI-compatible → Eden AI) — fournisseur interchangeable
   par variables d'environnement, timeout 30 s, quota journalier et débit
   distribués, aucun contenu journalisé. L'orchestrateur consomme `callLLM`
   sans le modifier.
4. **Zéro accès du modèle à PostgreSQL.** Aucune chaîne de connexion, aucun
   résultat brut de requête ne transite vers le LLM ; seuls transitent :
   message utilisateur nettoyé, synthèse déterministe (texte déjà affiché),
   dernières répliques de la conversation courante (tronquées).

## 2. Schéma des composants

```
Utilisateur (vue 7 sections, saisie libre)
        │  POST /api/assistant/chat { message, conversationId? }
        ▼
[1] Garde d'entrée  src/lib/assistant/guard.ts
    nettoyage (contrôles, longueur ≤ 500) + détection d'injection
    (suspect → refus générique journalisé, jamais de LLM)
        ▼
[2] Orchestrateur conversationnel  src/lib/assistant/conversation.ts
    • charge l'historique de la conversation (userId, rôle figé)
    • NLU française  src/lib/assistant/nlu.ts
        – normalisation (accents, ponctuation)
        – intention → question du catalogue (score par mots-clés/synonymes)
        – extraction de paramètres (statut, n° dossier, période, année, acte)
        – ambigu → questions complémentaires (2-3 candidats formulés)
        – méta-questions → connaissances.ts (statuts, délais, blocages)
        – suivi « et pour … ? » → contexte de la question précédente
    • exécution via engine.executerQuestion (sécurité inchangée)
    • assemblage : résultat structuré + sources + explication + synthèse
    • reformulation LLM optionnelle (llm.ts) — texte décoratif uniquement
        ▼
[3] Moteur métier déterministe (EXISTANT, inchangé)
    engine.ts → questions/*.ts (200) → scope.ts → Prisma (périmètre forcé)
    suggestions.ts (mesures bornées) · connaissances.ts (référentiel)
        ▼
[4] Persistance de la conversation (NOUVEAU, migrations ADDITIVES)
    AssistantConversation (userId, rôle, titre) · AssistantMessage
    (rôle user|assistant, contenu, métadonnées JSON) — isolation userId,
    purge opportuniste > 90 jours, jamais de contenu métier chiffré hors app
        ▼
[5] Sortie structurée (aucune action automatique)
    { reponse, intention, questionId?, result?, suggestionsSuivantes?,
      reformulation?, mode: 'deterministe'|'enrichi', sources[] }
```

### Flux des sections non conversationnelles

- **Suggestions** → `GET /api/assistant/suggestions` (étendu : DIC en attente,
  écarts de performance, priorisation classée, date + traceId + priorité 3 niveaux).
- **Alertes & surveillance** → `/api/ia` (existant) + alertes du moteur de suggestions.
- **Actions assistées** → `POST /api/assistant/actions` : **brouillons
  uniquement** (rapport/commentaire/proposition d'affectation) ; la réponse
  contient le texte proposé + les étapes humaines (endpoints EXISTANTS à
  utiliser). Aucune écriture nouvelle n'est créée : la confirmation humaine
  passe par les interfaces normal (boutons existants), et toute écriture
  ultérieure re-vérifie les permissions côté serveur comme aujourd'hui.
- **Supervision IA** → `GET /api/assistant/supervision` (ADMINISTRATEUR) :
  état du canal LLM (configuré / non configuré), quota du jour (compteur
  `llm:quota:global:*`), intégrité du catalogue (200/200), volume de
  conversations, lien vers le journal d'audit. Les autres rôles voient leur
  usage personnel (nb conversations, période de conservation).

## 3. Modèle de données (additif uniquement)

```prisma
model AssistantConversation {
  id         String   @id @default(cuid())
  userId     String
  role       String   // rôle au moment de la création (figé pour l'affichage)
  titre      String   // dérivé du premier message, tronqué
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt
  messages   AssistantMessage[]
  @@index([userId, updatedAt])
}
model AssistantMessage {
  id             String   @id @default(cuid())
  conversationId String
  conversation   AssistantConversation @relation(...)
  auteur         String   // "utilisateur" | "assistant"
  contenu        String
  metadonnees    Json?    // intention, questionId, mode — JAMAIS de résultat métier
  createdAt      DateTime @default(now())
  @@index([conversationId, createdAt])
}
```

Isolation : toute lecture/écriture filtre `userId` dérivé du token signé ;
le rôle est relu du token à chaque requête (une conversation d'un ancien
rôle n'ouvre aucun droit supplémentaire — les questions restent vérifiées
par le moteur à chaque exécution).

## 4. Sécurité (§4 du prompt) — application point par point

| Exigence | Réalisation |
|---|---|
| RBAC + isolation société | inchangés : engine.ts + scope.ts + API_PERMISSIONS ; les nouvelles routes y sont déclarées |
| Permissions côté serveur à chaque requête | `verifierSessionUtilisateur` + `checkAuth` + `executerQuestion` à chaque message |
| Aucun accès direct du modèle à PostgreSQL | le LLM ne reçoit aucun identifiant de base ni ligne brute ; `llm.ts` inchangé |
| Protection des informations personnelles/médicales | seuls transitent message nettoyé + synthèse déjà affichée ; quota/débit existants ; rien n'est journalisé côté LLM |
| Isolation des historiques | filtre `userId` systématique + tests dédiés (croisement inter-utilisateurs → 404) |
| Injection de prompt / documents malveillants | `guard.ts` (motifs, troncature, refus générique) ; l'analyse documentaire (E) n'est PAS activée — roadmap seule |
| Traçabilité | chaque consultation chat trace QUI/QUOI/QUAND dans AuditLog (clés seulement, comme F4) ; chaque suggestion porte `traceId` + date |
| Confirmation humaine | les actions assistées ne produisent que des brouillons ; aucune API d'écriture nouvelle |
| Clés API / données externes | réutilise les variables `LLM_*` existantes (aucun nouveau secret) ; quota borne le volume sortant |

## 5. Nouvelle vue — 7 sections (maquette)

Reprise de la vue existante (`assistant-view.tsx`, sous-composants
conservés), réorganisée en 7 onglets, responsive (mobile 375 px : onglets
en défilement horizontal, cartes empilées) :

1. **Conversation principale** — zone de chat : saisie libre + réponses
   structurées (cartes NOMBRE/MONTANT/TABLEAU/… réutilisées) + explication
   + sources (« question catalogue exécutée : X — date ») + badge mode
   (déterministe / enrichi) + questions complémentaires cliquables.
2. **Historique des conversations** — liste des conversations de
   l'utilisateur (titre, date, nb échanges), reprise / suppression ;
   `GET/DELETE /api/assistant/conversations[/id]`.
3. **Suggestions intelligentes** — l'actuel « Accueil personnalisé » enrichi
   : priorisation classée, DIC en attente, écarts de performance ; chaque
   carte affiche raison + date + priorité + traçabilité (question source).
4. **Analyse des dossiers** — catalogue filtré sur les questions « dossiers »
   (comportement actuel « Questions fréquentes », tri par catégorie).
5. **Analyse et reporting** — l'actuelle section « Analyse et rapports ».
6. **Alertes et surveillance** — fusion « Alertes et priorités » + alertes
   `/api/ia` + suivi des seuils (déjà disponible, regroupé).
7. **Paramètres et supervision IA** — pour ADMINISTRATEUR : supervision
   complète ; pour les autres rôles : informations sur leur assistant
   (profil IA, périmètre, conservation des conversations, état du service
   de reformulation).

Aucune fonctionnalité existante n'est supprimée avant validation.

## 6. Actions assistées (§2.F) — flux sans écriture automatique

Types de brouillons : `rapport` (résumé textuel d'un résultat de question),
`commentaire` (proposition de commentaire d'étape pour un dossier, gabarit
déterministe), `affectation` (proposition d'affectation des dossiers sans
gestionnaire du périmètre RS, par charge réelle décroissante — lecture).
La réponse inclut : brouillon + « pour appliquer : utiliser … (interface
existante) ». Le serveur re-vérifie role/périmètre (routes déjà déclarées) ;
aucune API d'écriture n'est ajoutée à ce chantier.

## 7. Roadmap analyse documentaire (§2.E — prévision, non implémentée)

1. Extraction de texte côté serveur (PDF/Excel) avec limite de taille et
   détection de contenu actif (aucun exécuteur, texte brut) ;
2. Fenêtre de confidentialité : l'utilisateur doit consentir par document ;
   les documents des dossiers restent soumis au périmètre (aucune analyse
   d'un document hors périmètre) ;
3. RAG minimal : index d'extraits (pgvector ou table `chunks`) construit
   UNIQUEMENT à partir de textes extraits, requêtes par similarité, jamais
   de document entier envoyé au fournisseur ;
4. Le LLM reçoit ≤ 3 extraits pertinents + synthèse déterministe ;
   les montants/plafonds restent calculés par le moteur métier.
   Décision d'ouverture : arbitrage responsable (coût tokens, données
   médicales) — hors périmètre du présent chantier.

## 8. Plan de tests (§6 du prompt → tests réels)

| Catégorie | Test |
|---|---|
| Profils & permissions | `profiles.test.ts` : 8 profils dérivés du rôle (+ service RS) ; changer de profil n'ouvre aucun droit (exécution 403 inchangée) |
| Isolation sociétés | `chat/route.test.ts` : conversation de A invisible pour B ; résultats entreprises restent `whereSociete` |
| Isolation services | NLU : un RS ne peut déclencher aucune question hors son rôle ; suggestions RS toujours via `perimetreDuContexte` |
| Continuité conversationnelle | `conversation.test.ts` : reprise d'une conversation, suivi « et pour le mois dernier ? » reprend la dernière intention |
| Fiabilité des réponses chiffrées | le résultat structuré affiche la synthèse déterministe même quand la reformulation est absente/falsifiée ; le prompt LLM interdit de modifier les chiffres (test du prompt) |
| Pertinence des suggestions | `suggestions.test.ts` étendu : DIC en attente, priorisation ordonnée, date/trace présentes |
| Sécurité prompts/documents | `guard.test.ts` : motifs d'injection détectés, entrée suspecte jamais envoyée au LLM, longueur tronquée |
| Confirmation des actions | `actions/route.test.ts` : aucune écriture DB ; brouillon seul ; 403 hors rôle |
| Indisponibilité du fournisseur | mock `callLLM → null` : réponse déterministe complète + `mode: 'deterministe'` |
| Performance / tokens | longueur ≤ 500, historique tronqué (6 répliques × 300 car), `max_tokens` borné ; quota global réutilisé |

## 9. Fonctionnalités existantes à conserver (liste définitive)

1. Catalogue 200 questions + moteur `engine.ts` + `context.ts` (sécurité).
2. `GET/POST /api/assistant` et leurs options filtrées + trace audit F4.
3. Moteur de suggestions et `GET /api/assistant/suggestions` (contrat étendu
   par ajout de champs — rétrocompatible).
4. `/api/ia` et la section Alertes existante.
5. Socle `llm.ts` + bots multi-canaux (intouchés).
6. Sous-composants de vue existants (catalogue, conversation, résultats…).
7. Journal d'audit et son ingestion (une trace par consultation).

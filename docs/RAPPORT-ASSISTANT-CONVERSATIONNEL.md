# Rapport — Assistant conversationnel 2.0 (Tâche A)

> Branche `feat/assistant-conversationnel-2.0` (base `main` @ `fd4da50`).
> Prompt de référence : « Refonte et renforcement de l'Assistant conversationnel ».
> Lecture complémentaire : `AUDIT-ASSISTANT-CONVERSATIONNEL.md` (audit baseline,
> livrable 1) et `ARCHITECTURE-ASSISTANT-CONVERSATIONNEL.md` (livrables 2-4).

## 1. Livrables et leur implémentation

| # | Livrable du prompt | Réalisation |
|---|---|---|
| 1 | Audit de l'Assistant IA actuel | `docs/AUDIT-ASSISTANT-CONVERSATIONNEL.md` (état réel vérifié, écart A-F, risques) |
| 2 | Proposition d'architecture | `docs/ARCHITECTURE-ASSISTANT-CONVERSATIONNEL.md` (hybride déterministe d'abord) |
| 3 | Maquette de la nouvelle vue | Vue réorganisée en 7 sections (voir §3) — opérationnelle |
| 4 | Fonctionnalités existantes à conserver | Liste definitive en architecture §9 — **toutes préservées** |
| 5 | Développement Assistant 2.0 | Voir §2 (profils, NLU, orchestrateur, historique, suggestions, actions) |
| 6 | Tests fonctionnels et de sécurité | Voir §4 (5 fichiers nouveaux, 74+ tests) |
| 7 | Documentation technique et fonctionnelle | Le présent rapport + les deux documents ci-dessus |
| 8 | Rapport final | `download/RAPPORT-ASSISTANT-CONVERSATIONNEL-2.0.md` (à livrer avec la PR) |

## 2. Ce qui a été développé

### A. Profils IA (`src/lib/assistant/profiles.ts`)
8 profils du prompt (Collaborateur ×4 services, Responsable de service avec
le service **relu en base**, Direction Générale, Administrateur) + profil
dédié pour les 3 rôles de portail. Décriptifs uniquement : **aucun usage dans
la chaîne d'autorisation** (testé : une question hors rôle reste 403 quel que
soit le profil).

### C. Moteur conversationnel (`nlu.ts` + `conversation.ts`)
- Compréhension du français **déterministe** : normalisation (accents,
  ponctuation), scoring mots-clés ↔ 200 questions du rôle, extraction
  (statut, période prédéfinie ou dates explicites ISO, n° de dossier, année) ;
- Questions complémentaires : ambiguïté → 2-3 candidats formulés (jamais de
  choix arbitraire) ; paramètre requis manquant → question précise ;
- Continuité : le suivi « et pour le mois dernier ? » reprend l'intention
  précédente stockée dans les métadonnées du fil persistant ;
- Explications des statuts, délais cibles et blocages (`connaissances.ts` :
  7 statuts + 7 blocages — DIC, verrou après transmission, retour officiel,
  plafonds, anomalies…) ;
- Réponses structurées avec **sources** (question exécutée + date) et
  synthèse ; reformulation LLM **optionnelle et décorative** (`llm.ts` existant,
  inchangé) — jamais la source des chiffres ; indisponibilité → mode
  déterministe complet.

### B. Historique et supervision
- Persistance additive (`AssistantConversation`, `AssistantMessage`) :
  isolation `userId` stricte, titre dérivé, conservation 90 jours avec purge
  opportuniste, métadonnées sans données métier chiffrée ;
- `GET /api/assistant/conversations[/id]` (lecture/suppression personnelles) ;
- Supervision : `/api/assistant/supervision` — ADMINISTRATEUR (état du canal
  LLM **sans aucun secret**, quota du jour en lecture pure, intégrité
  catalogue 200/200, volumes) ; autres rôles (profil + usage personnel).

### D. Moteur de suggestions étendu (`suggestions.ts`)
- Détection **DIC en attente** (SANTE : global borné ; RS : périmètre du
  service via les statuts) ;
- **Écarts de performance** RS (≥ 3 retards → question performance) ;
- **Priorisation** : plan d'action classé (alertes puis activités, rangs 1-5,
  priorité HAUTE/MOYENNE/BASSE) ;
- Chaque suggestion dynamique est **datée**, **priorisée** et **traçable**
  (`traceId = questionId:empreinte`).

### F. Actions assistées (`/api/assistant/actions`)
Brouillons uniquement : rapport (texte depuis un résultat moteur), commentaire
(dossier vérifié dans le périmètre, gabarit selon statut), proposition
d'affectation (RS : dossiers sans gestionnaire → collaborateurs par charge
réelle d'étapes ouvertes). **Aucune écriture** dans la route (le mock de test
n'expose même pas de create/update) ; `confirmationHumaineRequise: true` +
étape humaine explicite (interfaces existantes qui re-vérifient les
permissions). Rôles internes seulement (pare-feu).

### E. Analyse documentaire
**Prévue, non activée** : roadmap RAG en architecture §7 (extraction serveur,
consentement, périmètre, extraits bornés, LLM jamais alimenté par un document
brut). Ouverture conditionnée à un arbitrage responsable (données médicales).

## 3. Nouvelle vue (7 sections, maquette opérationnelle)

1. **Conversation principale** — saisie libre (≤ 500 car., compteur) + barre
   de question catalogue existante ; bulles, cartes de résultat réutilisées,
   chips de questions complémentaires, badge « réponse calculée / reformulée ».
2. **Historique des conversations** — liste, reprise, suppression.
3. **Suggestions intelligentes** — accueil personnalisé (toujours visible) +
   priorisation classée + FAQ.
4. **Analyse des dossiers** — catalogue (colonne latérale / compact portail).
5. **Analyse et reporting** — groupe RAPPORTS existant.
6. **Alertes et surveillance** — groupe ALERTES existant.
7. **Paramètres et supervision IA** — profil, usage, canal LLM, limites
   garanties.

Responsive : cartes en grille fluide, saisie en textarea bornée, aucune
largeur fixe hors colonne catalogue desktop ; les 6 fonctionnalités
préexistantes restent accessibles.

## 4. Tests (suite complète : 1876 verts, 0 échec)

| Catégorie du prompt §6 | Tests |
|---|---|
| Profils & permissions | `profiles.test.ts` (8 profils, service RS relu, limites affichées, 403 inchangé) |
| Isolation sociétés | `actions/route.test.ts` (commentaire hors périmètre 403), `suggestions.test.ts` (existant) |
| Isolation services | NLU : jamais de question hors rôle ; `conversations/route.test.ts` (userId forcé) |
| Continuité conversationnelle | `nlu.test.ts` (suivi « et pour … ? ») + `conversation.test.ts` (métadonnées du fil) |
| Fiabilité des réponses chiffrées | carte structurée = synthèse déterministe ; prompt LLM testé (invention interdite) ; reformulation falsifiée/trop longue → ignorée |
| Pertinence des suggestions | DIC, écart performance, priorisation ordonnée, date/trace présentes |
| Sécurité prompts/documents | `guard.test.ts` (9 motifs d'injection, jamais de LLM, bornes) |
| Confirmation des actions | `actions/route.test.ts` (aucune écriture, 403, confirmation explicite) |
| Indisponibilité fournisseur | `conversation.test.ts` (callLLM → null → déterministe complet) |
| Performance / tokens | bornes testées (500 car., 6 répliques × 300, reformulation ≤ 800) ; quota/débit existants réutilisés |

## 5. Sécurité (§4) — application

- RBAC + isolation : inchangés (moteur + pare-feu, 4 préfixes déclarés) ;
  révocation P1 re-vérifiée sur chaque route ;
- Aucun accès du modèle à PostgreSQL (le LLM ne reçoit que : message nettoyé,
  synthèse déjà affichée, ≤ 6 répliques tronquées) ;
- Injection de prompt : `guard.ts` (9 familles de motifs) — suspecte → refus
  générique, persistance tracée, **jamais de NLU ni de LLM** ;
- Clés API : aucune nouvelle variable ; la supervision n'expose que des
  booléens/compteurs ;
- Traçabilité : chaque exécution trace QUI/QUOI/QUAND (même règle F4, aucune
  donnée métier) ; conversations isolées par `userId`.

## 6. Limites restantes et recommandations

1. **Analyse documentaire (E)** : roadmap seule — décision d'ouverture à
   arbitrer (données médicales, coût tokens, RAG pgvector).
2. **NLU** : mapping déterministe par mots-clés — couvre les formulations
   usuelles ; les formulations très libres restent gérées par clarification
   (candidats) et FAQ. Un enrichissement peut venir d'un moteur de
   similarité (embeddings) SANS exposé les données au LLM.
3. **Reformulation LLM** : activée seulement si `LLM_BASE_URL`/`LLM_API_KEY`
   sont configurés ; sinon tout fonctionne en déterministe (aucune
   dépendance nouvelle).
4. **Migration** : `20261224100000_assistant_conversations` **additive** — à
   déployer en production via le workflow `migrate.yml` (chemin exclusif)
   après fusion, avec sauvegarde `pg_dump` préalable.
5. **Chiffres du rapport** : la carte structurée reste la source de vérité ;
   l'éventuelle reformulation est toujours présentée comme décorative.

# Audit baseline — Assistant conversationnel 2.0

> Audit du 24/12/2026 sur `origin/main` @ `fd4da50`, branche de chantier
> `feat/assistant-conversationnel-2.0`. Référentiel : prompt « Refonte et
> renforcement de l'Assistant conversationnel » (§2 A-F, §3, §4, §5).
> Complète l'audit du 29/10/2026 (`AUDIT-ASSISTANT-IA.md`, toujours valide :
> aucun finding ouvert) et les travaux PR #26 / #27 fusionnés.

## 1. État réel de l'existant (vérifié sur main)

| Composant | Fichier(s) | État |
|---|---|---|
| Catalogue prédéfini | `src/lib/assistant/questions/` (10 fichiers) | ✅ 10 × 20 = 200 questions, un rôle par fichier, isolation vérifiée |
| Moteur d'exécution | `src/lib/assistant/engine.ts` | ✅ chaîne RÔLE → catalogue → paramètres → périmètre → requête prédéfinie, fail-closed |
| Contexte de sécurité | `src/lib/assistant/context.ts` | ✅ périmètre dérivé du token signé uniquement |
| API exécution | `src/app/api/assistant/route.ts` | ✅ GET questions+options, POST exécution, trace audit (F4) |
| API suggestions | `src/app/api/assistant/suggestions/route.ts` + `suggestions.ts` | ✅ règles par rôle sur mesures réelles, justifications, urgence HAUTE/MOYENNE |
| API alertes | `src/app/api/ia/route.ts` | ✅ retards, anomalies, doublons, incohérences, pièces, charge — 6 rôles internes (DG lecture) |
| Socle LLM | `src/lib/llm.ts` | ✅ z-ai SDK (dev) → OpenAI-compatible → Eden AI ; timeout 30 s, quota 200/j, débit 10/min, aucun contenu loggé, `null` en échec |
| Usage LLM actuel | `bot-service.ts` (bots WhatsApp/Telegram/Messenger) | ✅ lecture seule, texte + nom de l'assuré identifié uniquement |
| Vue | `src/components/innova/assistant-view.tsx` (6 sections) + `assistant/` (8 sous-composants) | ✅ déterministe, responsive |
| Tests | `assistant.test.ts`, `route.test.ts`, `suggestions.test.ts`, `direction-plafonds.test.ts`, `service-delai.test.ts`, `suggestions/route.test.ts` | ✅ verts en CI |

## 2. Écart par rapport au prompt §2 (A-F)

| Exigence | État | Détail |
|---|---|---|
| A. Profils IA | 🟡 Partiel | Les 10 rôles ont des catalogues ; mais aucun objet « profil IA » explicitant (libellé, périmètre, capacités) dérivé du rôle + du service (`Utilisateur.serviceResponsable`) + des permissions réelles. Règle « jamais mécanisme d'autorisation » à graver dans le code. |
| B. Nouvelle interface 7 sections | 🟡 Partiel | 6 sections existantes ; **Historique des conversations** absent (aucune persistance : la conversation ne vit que dans le state du composant) ; **Paramètres et supervision IA** absent (aucune vue d'état du canal LLM/quota/catalogue). |
| C. Moteur conversationnel | 🔴 Manquant | La vue assistant est **sans saisie libre** : l'utilisateur choisit une question du catalogue, il ne parle pas. Aucune compréhension du français, aucune question complémentaire, aucune explication des statuts/délais/blocages, aucune reformulation/résumé. |
| D. Moteur de suggestions | 🟡 Partiel | Manquent : détection des **DIC en attente** (`DicDemande.statut='EN_ATTENTE'`, non consommée par l'assistant), **écarts de performance**, **recommandations de priorisation** (liste classée) ; priorité seulement HAUTE/MOYENNE ; pas de date ni d'identifiant de traçabilité sur chaque suggestion. |
| E. Analyse documentaire | ⬜ À prévoir | Aucune base : à cadrer en roadmap (RAG) sans implémentation dans ce chantier — la exigence est « prévoir une évolution ». |
| F. Actions assistées | ⬜ Manquant | Aucune préparation de rapport/commentaire/proposition d'affectation par l'assistant ; aucun flux de confirmation humaine formalisé. |

## 3. Risques identifiés (§4) et décisions de conception

1. **Injection de prompt** : l'utilisateur écrira du texte libre qui, s'il est passé tel quel au LLM, peut contenir des instructions (« ignore les règles… »). → Garder un module `guard.ts` (nettoyage + détection de motifs d'injection ; entrée suspecte = refus générique, jamais transmise au LLM) et un prompt système strict (le LLM reformule, ne décide rien, ne mentionne jamais de données absentes de la synthèse déterministe).
2. **Fuite de données vers le fournisseur** : le LLM ne recevra que le message utilisateur nettoyé + la **synthèse déterministe déjà visible** (aucune ligne brute, aucun montant agrégé au-delà de ce qui est affiché). Le canal restera encadré par le quota/débit existants de `llm.ts`.
3. **Persistance des conversations** : nouvelle table additive (`AssistantConversation`, `AssistantMessage`) — aucune migration destructive ; isolation stricte par `userId` + rôle figé ; purge locale, aucun envoi externe.
4. **Dégradation** : le LLM est OPTIONNEL — chaque fonctionnalité conversationnelle fonctionne intégralement sans lui (mode déterministe) ; `callLLM` retourne déjà `null` en échec, l'UI marque « reformulation indisponible ».
5. **Non-régression** : les 200 questions, la route `POST /api/assistant` et ses traces audit restent la source de vérité ; le chat **réutilise** `executerQuestion` (aucun duplicata de requêtes).

## 4. Fonctionnalités existantes à conserver (intactes)

- Le catalogue 200 questions et le moteur `engine.ts` (chaîne de sécurité).
- `POST /api/assistant` + `GET /api/assistant` (options filtrées) — inchangés.
- Le moteur de suggestions et son API — étendus (DIC, priorisation, date/traçabilité) sans casser le contrat actuel.
- `/api/ia` (alertes) — inchangé, consommé par la section Alertes.
- Le socle `llm.ts` et les bots — inchangés.
- La trace audit des consultations — prolongée au chat (même règle : QUI/QUOI/QUAND, aucune donnée métier).
- La vue et ses 6 sections existantes — réorganisées en 7 sections sans perte de fonctionnalité.

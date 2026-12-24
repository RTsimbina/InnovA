# Rapport — Correction des écarts de permissions et d'accès (3 règles)

**Date** : 22/12/2026 · **Référentiel** : matrice métier « Matrice des accès par défaut — InnovA » du 14/12/2026
**Portée** : uniquement les trois corrections définies dans le prompt — aucune autre règle métier modifiée.

---

## 1. Diagnostic des trois écarts et leurs causes techniques

### Écart 1 — Périmètre DG = RS sur les API de gestion des utilisateurs

**Constat d'audit** : l'écart était DÉJÀ corrigé sur `main` (audit du 18/12, commits `4068598` A-08 et `c1d0577` I-5). Vérification exhaustive effectuée sur les quatre points de contrôle du prompt :

| Point de contrôle | État trouvé | Fichier(s) responsables |
| --- | --- | --- |
| 1. Droits effectifs côté API | ✅ `/api/utilisateurs` : GET/POST/PUT/PATCH/DELETE admis au pare-feu Edge pour ADMIN + DG + RS (matrice 14/12 : module « utilisateurs » = MODIFICATION pour DG **et** RS — baseline complète) | `src/lib/api-permissions.ts` (entrée `/api/utilisateurs`) |
| 2. Visibilité des menus côté frontend | ✅ Menu « Gestion Utilisateurs » : `roles: ['ADMINISTRATEUR','DIRECTION_GENERALE']` — le RS n'y figure PAS → menu masqué | `src/lib/navigation-items.ts` (ex `src/app/page.tsx`) |
| 3. Accès direct aux pages | ✅ `/?vue=utilisateurs` pour un RS : la vue n'est pas dans ses clés autorisées → retombée sur la vue par défaut + URL corrigée (interface non accessible) | `src/lib/navigation.ts` (`resoudreVue`) |
| 4. Possibilités d'exécution via les API | ✅ Matrice côté Node : `GET → CONSULTATION`, écritures → `MODIFICATION` ; niveau effectif RS = MODIFICATION (hérité) ≥ requis. L'éditeur « Accès & Permissions » reste réservé à l'ADMINISTRATEUR | `src/lib/permissions-utilisateur.ts`, `src/app/api/permissions/route.ts` |

**Cause technique du masquage à ne pas confondre avec une suppression de droits** : deux niveaux de filtrage coexiste volontairement — (a) la garde de rôle de l'interface (`roles` de `allNavItems`) borne la VISIBILITÉ ; (b) le pare-feu Edge + la matrice individuelle appliquent les AUTORISATIONS API prévues par la matrice. Le masquage du menu RS ne supprime aucune autorisation API, conformément à la matrice du 14/12.

### Écart 2 — Comptabilité : création de contrats

**Cause technique** : la route `POST /api/contrats` est mappée sur le module « societes » de la matrice individuelle. COMPTABILITE étant en MODIFICATION sur ce module, le niveau requis d'un POST (`MODIFICATION`) était satisfait par la matrice : **la seule barrière était la liste de rôles `methods.POST` du pare-feu Edge** (documentée comme nuance I-6 lors de l'audit du 18/12, sans mécanisme dédié). Une permission générale de modification sur Sociétés aurait donc pu autoriser la création de contrats dès que la liste Edge changeait — aucune permission SPÉCIFIQUE de création n'existait dans la couche serveur applicative.

**Correction appliquée** : introduction d'une **permission spécifique de création de contrats** (`src/lib/contrats-permissions.ts`) appliquée **côté serveur dans la route** (`POST /api/contrats`), indépendante du pare-feu Edge : double barrière, aucun contournement par appel direct d'API. Les autres opérations contractuelles restent EXACTEMENT dans leur état appliqué de référence (voir matrice §3).

### Écart 3 — Lecture globale des dossiers pour les utilisateurs internes

**Constat d'audit** : la lecture globale est **intacte à toutes les couches** — aucun filtre de lecture fondé sur l'utilisateur connecté ou son affectation n'a été trouvé :

- `GET /api/dossiers` : aucun filtre d'affectation forcé — les filtres (`techniqueAssigneeId`, `fileEspaceTravail`) sont **opt-in** (choisis par l'utilisateur) ; `aAssigner` est une file de dispatching explicite ;
- `GET /api/dossiers/[id]/detail` et `/commentaires` : périmètre GLOBAL pour les rôles internes (DG et RS compris — `INTERNAL_ROLES`) ; les restrictions de périmètre société ne concernent que les rôles externes (fail-closed) ;
- pare-feu Edge : GET ouvert à tous les rôles internes sur `/api/dossiers` ;
- sérialisation (`masquerDossierPourRole`) : masquage NSS/commentaires privés pour les rôles EXTERNES uniquement.

Les **restrictions d'écriture** sont en place et server-side : gardes de champs par rôle (A-03 ACCUEIL, R3 SANTE, verrou financier TECHNIQUE, preuve de paiement comptable), **verrou transmetteur** (`RESPONSABLES_ETAPE`), **périmètre nominatif** (affectataire + destinataire de retour), transitions `DOSSIER_TRANSITIONS` / `DOSSIER_ROLE_TRANSITIONS`, gardes de dispatch (ROLES_DISPATCH_TECHNIQUE, portée RS = TECHNIQUE).

**Cause de l'exigence « rétablir »** : aucune régression active ; l'écart résiduel était l'ABSENCE DE VERROU par tests — les scénarios obligatoires (lecture globale ≠ écriture, transmetteur déchu, destinataire habilité, retour qui rétablit) n'étaient pas verrouillés et les gardes applicatives étaient inlines dans la route (non testables). Correction : extraction vers les modules de référence + suite de tests dédiée (24 tests) + smoke HTTP réel (24 scénarios).

---

## 2. Liste des fichiers et API modifiés

### Code applicatif

| Fichier | Modification | Nature |
| --- | --- | --- |
| `src/lib/contrats-permissions.ts` | **NOUVEAU** — permission spécifique de création de contrats (`ROLES_CREATION_CONTRATS`, `peutCreerContrat`, message 403 explicite), module pur documenté | Correction (Règle n° 2) |
| `src/app/api/contrats/route.ts` | `POST` : garde serveur `peutCreerContrat(role JWT)` après `checkAuth` → 403 indépendant du pare-feu | Correction (Règle n° 2) |
| `src/lib/statuts.ts` | `RESPONSABLES_ETAPE` déplacé de la route vers le référentiel unique (valeurs inchangées) | Testabilité (Règle n° 3) |
| `src/app/api/dossiers/[id]/route.ts` | Consomme `RESPONSABLES_ETAPE` (statuts.ts) et `refusPerimetreNominatif` (espace-travail.ts) — comportement identique, gardes testables | Testabilité (Règle n° 3) |
| `src/lib/espace-travail.ts` | **NOUVELLE fonction pure** `refusPerimetreNominatif` (extraction à l'identique des gardes nominatives TECHNIQUE/SANTE) | Testabilité (Règle n° 3) |
| `src/lib/navigation-items.ts` | **NOUVEAU** — `allNavItems` extrait de `page.tsx` à l'identique (clés, libellés, icônes, sections, `roles`) — la visibilité des menus devient testable | Testabilité (Règle n° 1) |
| `src/app/page.tsx` | Import de `allNavItems`/`View` depuis le module extrait ; bloc local supprimé ; icônes non utilisées retirées des imports | Refactor neutre |

**Aucune autorisation Edge (`api-permissions.ts`) ni aucune cellule de la matrice individuelle (`DEFAUTS_PAR_ROLE` / `PLAFONDS_PAR_ROLE`) n'a été modifiée** : les droits appliqués de référence restent ceux de la matrice 14/12 déjà alignés par l'audit du 18/12.

### Scripts de recette (locaux, sans secret)

| Fichier | Rôle |
| --- | --- |
| `scripts/permissions-trois-regles.test.ts` → `src/lib/permissions-trois-regles.test.ts` | 24 tests unitaires des scénarios obligatoires |
| `scripts/seed-recette-3-regles.cjs` | Comptes + données de recette (PostgreSQL local, mot de passe de test `Recette@2026`) |
| `scripts/smoke-3-regles.mjs` | Smoke HTTP réel : connexions NextAuth réelles, appels API réels, remise à zéro initiale |
| `scripts/run-smoke-3-regles.sh` | Orchestration serveur `next start` + smoke |

---

## 3. Matrice des permissions corrigée (lecture / écriture / actions spécifiques)

### Module « utilisateurs » — `/api/utilisateurs` (Règle n° 1 — DG = RS)

| Opération | Méthode | ADMIN | DG | RS | ACCUEIL/TECH/COMPTA/SANTE | Menu visible |
| --- | --- | --- | --- | --- | --- | --- |
| Consultation | GET | ✅ | ✅ | ✅ *(nouveau verrou test)* | ❌ | DG ✅ · RS ❌ (masqué) |
| Création | POST | ✅ | ✅ | ✅ | ❌ | DG ✅ · RS ❌ |
| Modification | PUT | ✅ | ✅ | ✅ | ❌ | DG ✅ · RS ❌ |
| Activation/désactivation | PATCH | ✅ | ✅ | ✅ | ❌ | DG ✅ · RS ❌ |
| Suppression | DELETE | ✅ | ✅ | ✅ | ❌ | DG ✅ · RS ❌ |
| Éditeur « Accès & Permissions » | GET/PUT `/api/permissions` | ✅ | ❌ | ❌ | ❌ | ADMIN seul |

### Module « societes » × contrats — `/api/contrats` (Règle n° 2)

| Opération | Méthode | ADMIN | DG | RS | COMPTABILITE | SANTE | Contrôle appliqué |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Consulter les sociétés | GET `/api/societes` | ✅ | ✅ | ✅ | ✅ | ✅ | module `societes` ≥ CONSULTATION |
| Modifier/créer une société | POST `/api/societes` | ✅ | ✅ | ✅ | ✅ | ❌ | module `societes` = MODIFICATION |
| **Créer un contrat** | POST `/api/contrats` | ✅ | ✅ | ✅ | **❌ (permission spécifique)** | ❌ | **double barrière** : Edge `methods.POST` + garde de route `peutCreerContrat` |
| Modifier un contrat (rectification) | PUT `/api/contrats/[id]` | ✅ | ✅ | ✅ | ❌ (inchangé) | ❌ | Edge (état appliqué inchangé) |
| Supprimer un contrat | DELETE | ✅ | ❌ | ❌ | ❌ | ❌ | Edge (état appliqué inchangé) |
| Consulter les contrats | GET | ✅ | ✅ | ✅ | ✅ | ✅ (lecture) | inchangé |

Principe appliqué : « une permission générale de modification sur le module Sociétés n'autorise pas les actions métier spécifiques sur les contrats sans contrôle dédié ».

### Module « dossiers » — lecture / écriture (Règle n° 3)

| Action | ADMIN | DG | RS | ACCUEIL | TECHNIQUE | COMPTABILITE | SANTE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Lecture** (liste, détail, commentaires non privés) — GLOBAL, y compris dossiers non affectés | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Écriture — responsables de l'étape (`RESPONSABLES_ETAPE`) | supervision partout | ❌ (consultation) | étape VALIDE/RETOURNE_GESTIONNAIRE/TRANSMIS_DCI_COMPTA, portée dispatch TECHNIQUE | RECU (statut + priorité seuls) | VALIDE + RETOURNE_GESTIONNAIRE (affectataire nominatif) | VALIDE, EN_COMPTABILITE, EN_PAIEMENT, PAYE | EN_ANALYSE + RETOURNE_DIRECTEUR_MEDICAL (médecin nommé) |
| Périmètre nominatif | — | — | dispatch du service | — | uniquement SES dossiers assignés | — | uniquement SES dossiers affectés (ou retour à son nom) |

Les écritures sensibles (montants validés, exclusions, preuve de paiement, transitions) gardent leurs contrôles de rôle dédiés côté serveur (aucun changement).

---

## 4. Résultats des tests pour DG, RS, Comptabilité et les utilisateurs internes

### 4.1 Tests unitaires (scénarios obligatoires §7) — `src/lib/permissions-trois-regles.test.ts`

**24/24 passés.** Couverture : égalité DG=RS sur les 5 méthodes de `/api/utilisateurs` ; chaque opération (consultation/création/modification/désactivation) couverte par le niveau effectif ; menus Utilisateurs masqués au RS (même sans niveaux chargés) ; URL directe `/?vue=utilisateurs` non accessible au RS et non corrigée pour la DG ; `/api/permissions` refusé au RS/DG ; permission spécifique contrats (`peutCreerContrat`) ; refus Edge du POST Comptabilité ; non-régression PUT/DELETE/GET contrats ; lecture globale (7 rôles × liste/détail/commentaires) ; périmètre interne global (fail-closed externes) ; refus de modification hors affectation/hors étape ; affectataire et destinataire de retour habilités ; transmetteur déchu après transmission ; droits accordés au destinataire ; droits rétablis après retour officiel ; supervision ADMIN à chaque étape.

### 4.2 Non-régression complète

| Vérification | Résultat |
| --- | --- |
| `vitest run` complet | **138 fichiers, 1788 tests passés** (dont les 24 nouveaux) |
| Tests d'intégration PostgreSQL réels (7 suites, base de recette locale) | **36/36 passés** — dont `permissions-matrice.int.test.ts` (surcharges, plafonnement, révocation) |
| `eslint .` (projet entier) | **0 erreur, 0 avertissement** |
| `tsc --noEmit` | **0 erreur** |
| `next build` (production, sans accès base) | **succès** |

### 4.3 Smoke HTTP réel (`next start` production, base PostgreSQL de recette, connexions NextAuth réelles)

**24/24 scénarios conformes** — comptes réels : RS (`recette.rs`), COMPTABILITE (`recette.compta`), DG (`recette.dg`), TECHNIQUE ×2, ACCUEIL, ADMINISTRATEUR :

- **R1** : RS → `GET /api/utilisateurs` **200**, `POST` création **201**, `PATCH` **404 compte inconnu (pas 403)** ; `/api/permissions` **403** ✅
- **R2** : COMPTABILITE → `GET /api/societes` **200**, `GET /api/contrats` **200**, `POST /api/contrats` **403 côté serveur** (« Le rôle 'COMPTABILITE' ne peut pas effectuer l'action POST ») ; PUT contrat **403 (inchangé)** ; DG POST contrat → **non refusé** (404 société inconnue, aucun refus de permission) ✅
- **R3** : DG et TECHNIQUE consultent la liste complète **200 (3 dossiers, y compris non affectés)** ; COMPTABILITE consulte le détail d'un dossier RECU non affecté **200** ; TECHNIQUE non affectataire PATCH **403 nominatif** ; DG PATCH **403 (verrou d'étape)** ; TECHNIQUE affectataire transmet VALIDE→EN_COMPTABILITE **200** ; transmetteur re-PATCH **403** ; COMPTABILITE destinataire PATCH **200** ; retour nommé par COMPTABILITE **403 (garde dispatch — inchangé)** ; circuit ADMIN jusqu'à VALIDE puis **retour officiel RETOURNE_GESTIONNAIRE 200** ; TECHNIQUE destinataire re-PATCH **200 (droits rétablis)** ; ACCUEIL transmet RECU→EN_ANALYSE **200** puis re-PATCH **403 (verrou transmetteur)** ✅

Les parcours frontend (menus, garde d'URL) sont verrouillés par les tests unitaires sur les modules purs extraits (`navigation-items`, `navigation`) — même filtre que `page.tsx` (réplique testée ligne à ligne dans la suite).

---

## 5. Anomalies restantes (constatées, NON corrigées — hors périmètre des 3 règles)

1. **Divergence module affiché ≠ route appliquée sur l'ÉDITION de fiche société** : l'éditeur « Accès & Permissions » affiche « Sociétés Client = Consultation et modification » pour COMPTABILITE, mais la route d'édition de fiche `PUT /api/technique/societes/[id]` est évaluée sur le module **« technique »** (CONSULTATION pour Comptabilité) → la modification d'une fiche société par Comptabilité est refusée côté serveur. Cette route porte aussi le versionnement des BARÈMES (donc ne peut pas être remappée en bloc sans donner à Comptabilité les barèmes, non prévu par la matrice). Un remappage ciblé nécessite un arbitrage (voir §6).
2. **Gestion des contacts entreprise** : le menu Sociétés affiche la gestion des contacts à COMPTABILITE (`canManageContacts`) mais le pare-feu Edge refuse `PUT /api/entreprise-contacts` à ce rôle (liste `methods.PUT` sans COMPTABILITE) → boutons visibles, actions 403.
3. **Escalade de privilèges via changement de rôle** (signalée — voir §6).
4. Les scripts de démonstration historiques (`scripts/test-comptes-demo-e2e.mjs`) attendent encore l'ANCIEN périmètre (DG/RS refusés sur `/api/utilisateurs`) ; ils ne font pas partie de la CI (`vitest`) et ne sont pas exécutés — à actualiser lors d'une prochaine passe de recette.

---

## 6. Points qui nécessitent encore un arbitrage métier

1. **Escalade de privilèges (Règle n° 1 — contradiction découverte)** : `PUT /api/utilisateurs` permet à un RS (comme à la DG) de poser `role = 'ADMINISTRATEUR'` sur n'importe quel compte — y compris le sien — puis d'agir avec ce rôle (sessionVersion est incrémentée, le nouveau rôle prend effet immédiatement). La matrice 14/12 donne aux deux rôles la gestion des utilisateurs (MODIFICATION) mais ne distingue pas l'attribution du rôle ADMINISTRATEUR ; le prompt interdit de donner aux RS « des fonctionnalités d'administration supplémentaires qui ne figurent pas dans la matrice » ET de modifier un comportement sans arbitrage. **Décision demandée** : restreindre l'attribution du rôle ADMINISTRATEUR (et éventuellement des rôles de direction) à l'ADMINISTRATEUR seul — changement de comportement qui doit être confirmé avant application.
2. **Édition de fiche société par Comptabilité (Règle n° 2 — « Autorisé selon sa permission »)** : si la matrice du 14/12 entend que Comptabilité MODIFIE les fiches sociétés (module `societes` = MODIFICATION), il faut découpler la fiche des barèmes dans `PUT /api/technique/societes/[id]` (deux exigences de niveau distinctes dans la même route) — ou remapper le sous-arbre sociétés sur le module « societes » en acceptant l'effet sur les barèmes. **Décision demandée** avant toute modification (le prompt interdit de réinterpréter la matrice).
3. **Contacts entreprise pour Comptabilité** : soit retirer la gestion des contacts de l'UI Comptabilité (masquage), soit ajouter COMPTABILITE aux `methods` Edge `/api/entreprise-contacts` — selon l'intention de la matrice.

---

## 7. Confirmation explicite que les trois règles sont respectées

- ✅ **Règle n° 1** — Les autorisations API de gestion des utilisateurs prévues par la matrice 14/12 sont effectivement appliquées au RS (DG = RS, vérifié sur les 5 opérations, unitairement et en HTTP réel) ; les menus Utilisateurs restent masqués au RS ; l'accès direct à l'interface est refusé (retombée + correction d'URL) ; aucune fonctionnalité d'administration supplémentaire n'a été donnée au RS (l'éditeur de matrice reste ADMIN seul). Le masquage des menus n'a jamais été confondu avec une suppression des autorisations API.
- ✅ **Règle n° 2** — La création de contrats est désormais contrôlée par une **permission spécifique** (`contrats-permissions.ts`) appliquée **côté serveur dans la route**, en plus du pare-feu Edge : Comptabilité ne peut pas créer de contrats — ni depuis l'interface (aucune action de création n'existe dans l'UI : vérifié — aucun composant ne POSTe `/api/contrats`) ni directement via l'API (403 vérifié en HTTP réel). Les autres opérations contractuelles (modification, suppression, activation, désactivation, renouvellement) sont restées dans leur état appliqué de référence : rien n'a été interdit ni autorisé de plus sans justification dans la matrice.
- ✅ **Règle n° 3** — La lecture des dossiers reste **globale** pour tous les utilisateurs internes (liste, détail, historique, commentaires, affectation, suivi — y compris les dossiers non affectés, prouvé en HTTP réel pour DG, TECHNIQUE et COMPTABILITE) ; aucune restriction d'écriture n'a été affaiblie : modifications limitées au rôle + affectation + étape du circuit, verrou après transmission, droits accordés au destinataire, rétablissement après retour officiel — le tout vérifié côté serveur (un appel API direct ne contourne pas l'interface).

### Critères d'acceptation

- [x] Les permissions API DG = RS prévues par la matrice du 14/12 sont respectées.
- [x] Les menus Utilisateurs restent masqués pour les RS.
- [x] Comptabilité ne peut pas créer de contrats, ni depuis l'interface ni directement via l'API.
- [x] Les utilisateurs internes conservent la lecture globale des dossiers.
- [x] Les droits d'écriture restent limités par les rôles, les affectations et le workflow.
- [x] Les autres permissions métier non concernées sont préservées (0 modification Edge/matrice ; 1788 tests + 36 intégration PG passés).
- [x] Les tests de sécurité et de non-régression passent (24 unitaires dédiés + 24 scénarios HTTP réels + lint + tsc + build).

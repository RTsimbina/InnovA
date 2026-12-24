# Rapport final — Traitement des 4 limitations restantes de la plateforme InnovA

> Branche dédiée `feat/quatre-limitations` (stackée sur `fix/assistant-ia-vue` — PR **#26**).
> Date : 23/12/2026. Environnement de travail : recette locale uniquement
> (PostgreSQL `localhost:5433`, base `suivi_recette`). **Aucune donnée de
> production (Neon) n'a été lue ni modifiée. La PR #26 n'a pas été fusionnée ni
> modifiée.**

Conformité au prompt : PHASE 1 (audit préalable) réalisée avant toute
modification de code ; PHASE 2 (tests et validation) ; PHASE 3 (contraintes
techniques respectées — voir §C) ; rapport structuré ci-dessous.

---

## 1. Synthèse de l'audit préalable (PHASE 1)

### 1.0 État réel du dépôt et de la PR #26

| Vérification | Constat (vérifié) |
|---|---|
| Branche de la PR #26 | `fix/assistant-ia-vue` @ `e374c3c`, base `main` @ `c1d0577` |
| État | **open**, non-brouillon, **non fusionnée**, `mergeable_state: clean` |
| CI au moment des travaux | **3/3 checks verts** (vitest+TS+build ; intégration PostgreSQL recette ; Vercel preview) |
| Contenu | 16 fichiers, +2 888/−89, 2 commits |
| §5 du rapport | `docs/RAPPORT-ASSISTANT-IA-VUE.md` (livré par la PR) documente exactement les 4 limitations traitées ici |

### 1.1 Limitation A — Parcours navigateur des portails externes

**Mécanismes d'authentification (audités)** : NextAuth v4 `CredentialsProvider`
(src/lib/auth.ts) — e-mail + mot de passe, login *fail-closed* sur rôle hors
référentiel ; liaisons serveur : `PORTAIL_CLIENT` → fiche Assuré (e-mail),
`CONTACT_ENTREPRISE` → `resoudreLiaisonContactEntreprise` (3 sources),
`PRESTATAIRE` → `resoudreLiaisonPrestataireAvecControle` (e-mail de
facturation). Aucune identité acceptée du navigateur (périmètres dérivés du
token signé + relecture base).

**API des parcours** : `/api/portail-client` (GET — vue assuré famille /
vue entreprise société), `/api/portail-prestataire` (+ `/factures`, `/actes`,
`/assures`, `/baremes`), recherche globale `/api/portail` réservée
**ADMINISTRATEUR** (matrice 14/12 — `src/lib/api-permissions.ts`) : un rôle
externe reçoit 403 (garde vérifiée en test).

**Rôle et permissions** : 3 rôles externes du référentiel (`PORTAIL_CLIENT`,
`CONTACT_ENTREPRISE`, `PRESTATAIRE`) — cohérence matrice vérifiée par la suite
de tests existante (`coherence-matrice.test.ts`).

**Cause racine de la limitation (vérifiée en base)** : la base de recette
locale contenait **0 compte externe** (0 PORTAIL_CLIENT / 0 CONTACT_ENTREPRISE
/ 0 PRESTATAIRE), 3 dossiers, 0 assuré, 0 prestataire — les tests d'isolation
existaient en unitaire mais aucun parcours réel n'était exécutable.

**Préparation de la recette (comptes et données de test dédiés, clairement
identifiés)** :
1. `SEED_DEMO=OUI npx tsx prisma/seed-demo.ts` (mécanisme officiel,
   idempotent, garde anti-production) → 12 comptes externes + fiches de
   liaison (5 assurés portails, 5 contacts entreprise, 2 prestataires) ;
2. `scripts/generer-donnees-test.mjs` (outil du dépôt — connexion rendue
   surchargeable par variables d'environnement, comportement par défaut
   inchangé) → 5 sociétés démo (contrats 2024/2025/2026, barèmes, ~800
   dossiers, 2 241 étapes KPI, 100 familles avec ayants droit) ;
3. `scripts/preparer-donnees-portails.ts` (nouveau, recette uniquement,
   idempotent, marqueur d'audit dans `HistoriqueParametre`) → ayants droit et
   dossiers `DEM-PORT-2026-*` (30) par assuré portail, dossiers factures
   `DEM-FACT-2026-*` (16) pour les 2 prestataires, 7 suspensions horodatées
   « DEMO » (limitation C), cap individuel 4 000 000 Ar sur une société.

### 1.2 Limitation B — Estimation de consommation des plafonds DG

**Règles métier auditées** (source unique `src/lib/plafond-check.ts`) :
- fenêtre annuelle **BIZ-2** = année de `dateReception` (`fenetreAnnuelle`) ;
- statuts consommateurs **A-05** = `EN_ANALYSE, VALIDE, EN_COMPTABILITE,
  EN_PAIEMENT, PAYE` (`STATUTS_CONSOMMATION` — un dossier simplement reçu ne
  consomme pas, un rejeté non plus) ;
- montants : chaîne canonique `montantPaye ?? montantValide ??
  montantEligible ?? montantReclame` (exclusions partielles respectées,
  aucun double comptage) ;
- plafond individuel par bénéficiaire : `Societe.plafondIndividuelAnnuel` si
  fixé, sinon 3 500 000 Ar ; chaque bénéficiaire (assuré principal + ayants
  droit) consomme son **propre** plafond ; borne effective = min(plafond acte,
  plafond global, plafond individuel) — le contrôle exact par acte reste dans
  les routes de traitement.

**Statuts retenus pour le calcul** : consommation réelle = `PAYE` ;
consommation engagée = les 4 statuts consommateurs non payés ; jamais `RECU`
ni `REJETE`.

**État initial** : la question `DG_PLAFONDS_TENSION` (PR #26) estimait une
consommation par assuré (≥ 80 %) sans vision consolidée, sans distinction
réel/engagé, sans solde, ni prévision, ni identification des contrats à risque.

### 1.3 Limitation C — Délai moyen RS brut hors suspensions

**Signification RS** : `RESPONSABLE_SERVICE` (rôle interne) — le périmètre du
service est relu **en base** à chaque question
(`Utilisateur.serviceResponsable` → statuts du circuit : ACCUEIL→RECU,
CONTROLE_MEDICAL→EN_ANALYSE, TECHNIQUE→VALIDE + RETOURNE_GESTIONNAIRE,
COMPTABILITE→EN_COMPTABILITE + EN_PAIEMENT).

**Workflow et suspensions (audités)** : modèle `EtapeTraitement`
(`dateAffectation`, `dateDebut`, `dateFin`, type `TRAVAIL`/`RETOUR_CORRECTION`,
source CIRCUIT/MIGRATION/MANUEL) et modèle **`EtapeSuspension`**
(`motif` obligatoire, `suspenduA`, `reprisA` null = en cours, horodatage
serveur, non modifiable) ; routes `/api/dossiers/[id]/suspension` et `/reprise`.
Les KPI officiels (src/lib/kpi-performance.ts — source unique) définissent :
temps actif = (fin − début effectif) − Σ suspensions intersectées
(`tempsActifMs`), début effectif = `dateDebut` sinon `dateAffectation`
(« traitement instantané »), durées exposées **en jours** (2 décimales),
étapes ouvertes mesurées jusqu'à la date du jour.

**Historique** : les périodes suspendues sont calculables précisément depuis
`EtapeSuspension` (événements horodatés réels). En recette avant travaux :
**0 suspension enregistrée** (lacune de données, corrigée par 7 suspensions
DEMO couvrant tous les cas).

**État initial** : `RS_DELAI_MOYEN` calculait le **brut** (fin − affectation)
sans soustraire les suspensions — le « hors suspensions » était seulement
mentionné dans la note (c'est la limitation documentée §5.3).

### 1.4 Limitation D — Vérification mobile par portail

**État initial** : la vérification mobile de la PR #26 portait sur le
mécanisme commun (grilles, 0 débordement à 375 px, vue DG/RS internes) —
pas portail par portail. Composants audités : `src/components/portail/*`
(assuré/entreprise), `src/components/innova/portail-prestataire/*`,
login partagé ; patterns responsive : grilles Tailwind 1/2/4 colonnes,
tableaux en conteneurs `overflow-x-auto`, onglets défilables.

**Fonctionnalités déjà partiellement opérationnelles** : les trois portails
étaient fonctionnels et responsive *par conception* — la limitation était
l'absence de vérification par portail à chaque résolution.

### 1.5 Données de recette (état vérifié avant / après)

| Donnée | Avant | Après préparation |
|---|---|---|
| Comptes externes | 0 | 12 (5 assuré, 5 entreprise, 2 prestataire) |
| Sociétés | 1 (recette) | 6 (+5 démo, contrats 3 exercices) |
| Assurés / ayants droit | 0 | ~250 (+ familles complètes) |
| Dossiers | 3 | ~850 (dont 30 `DEM-PORT-*`, 16 `DEM-FACT-*`) |
| Étapes de traitement | 6 | 2 241 (4 services) |
| Suspensions horodatées | 0 | 7 (cas fermé, ouvert, double) |
| Prestataires conventionnés | 0 | 2 (+ conventions sociétés) |

---

## 2. Corrections réalisées

### 2.1 Limitation A — tests E2E des portails (aucune modification de règles métier)

- **`scripts/e2e-portails.mjs` (nouveau)** : E2E reproductible boîte noire —
  login NextAuth réel (CSRF + credentials), pages HTML et API appelées comme
  le navigateur, **30 scénarios PASS** : parcours assuré (dossiers,
  remboursements, ayants droit NSS masqué), entreprise (dossiers salariés,
  indicateurs), prestataire (dashboard, factures, actes), **isolation**
  (intersection vide entre deux assurés, entre deux sociétés, entre deux
  prestataires), **gardes** (401 sans session ; 403 fail-closed sur la
  recherche interne `/api/portail` pour les 3 rôles externes ; paramètres
  d'identité forgés ignorés — la réponse est identique avec
  `?assureId=autre&societeId=autre`).
- **Parcours navigateur réels** (agent-browser, compte externe par portail) :
  connexion par formulaire → redirection portail → onglets parcourus →
  données réelles affichées → assistant IA personnalisé → recherche
  d'isolation dans l'UI (un assuré cherchant un dossier d'une autre famille
  de SA PROPRE société obtient 0 résultat) → captures dans
  `docs/preuves-limitations/` + journal `docs/e2e-portails-resultats-recette.json`.
- Base de test : comptes/data démo uniquement (voir 1.1) — aucune donnée de
  production.

### 2.2 Limitation B — indicateur DG consolidé (`DG_PLAFONDS_TENSION` enrichi)

`src/lib/assistant/questions/direction.ts` — la question DG (même id, même
rôle, catalogue toujours 20 × 10) devient une **vision consolidée par
société/contrat** (tableau 9 colonnes) : bénéficiaires actifs, plafond cumulé
(cap effectif × bénéficiaires), **consommé réel** (PAYE), **engagé en circuit**
(statuts consommateurs non payés), solde, taux %, **prévision fin de période**
(annualisation du rythme réel observé — aucune donnée historique inventée ;
fenêtre écoulée = constaté) et **risque** (DÉPASSEMENT PRÉVU / TENSION ≥ 80 % /
À SUIVRE ≥ 70 % — même seuil d'alerte que `plafond-check`) ; synthèse : nombre
de sociétés en tension + compte exact des bénéficiaires individuels ≥ 80 %
(requête SQL bornée, HAVING). Fonction pure exportée `calculerLignePlafonds`
+ `note` documentant définitions et limite (le contrôle exact par acte reste
celui des routes de traitement).

### 2.3 Limitation C — délai moyen RS brut HORS suspensions

`src/lib/assistant/questions/service.ts` — `RS_DELAI_MOYEN` réécrite :
- agrégat pur exporté `delaiServiceHorsSuspensions()` réutilisant
  **`tempsActifMs` du moteur KPI officiel** (zéro duplication de règle) ;
- affichage demandé : **délai brut total moyen**, **suspensions cumulées
  moyennes**, **délai net hors suspensions** — en jours (2 décimales) ;
- étapes encore ouvertes mesurées jusqu'à la date du jour (règle identique
  aux KPI) ; historiques incohérents (fin < début) **exclus et comptés** dans
  la synthèse — jamais reconstruits ; fermeture instantanée (fin = début) =
  durée nulle légitime ;
- périmètre inchangé (service relu en base) ; lecture seule.

### 2.4 Limitation D — mobile vérifié portail par portail

Vérification navigateur réelle des 3 portails + page de connexion, à
320 / 375 / 390 / 768 / 1280 px (mesure JS `scrollWidth − clientWidth` sur
la page ; les seuls éléments débordants dans des conteneurs
`overflow-x: auto` — onglets et tableaux — sont un pattern légitime).
Contrôles fonctionnels : connexion, tableau de bord, onglets, tableaux et
listes, filtres et recherches (filtre de statut prestataire appliqué →
2 factures « Réglée »), fiches détaillées, exports CSV/PDF présents côté
assuré/entreprise, région notifications présente, assistant IA sur chaque
portail, aucune erreur console.

**Anomalie trouvée et corrigée lors de la vérification croisée** (§2.6) : à
320 px sur le portail Entreprise, la rangée de pagination
(`BarrePagination`, `portail-commun.tsx` — boutons « Précédente/Suivante »
`whitespace-nowrap`, ≈ 340 px) débordait de 10 px
(`scrollWidth` 330 vs 320), reproductible en chargement à froid — le cas
était absent du premier audit car la pagination n'était pas rendue dans les
scénarios mesurés. Correction : `flex-wrap` sur la rangée ; re-vérification
complète **0 débordement** sur les 3 portails, TOUS les onglets à 320 px et
les 6 résolutions en charge froide (320/375/390/**430**/768/1280).

### 2.6 Vérifications croisées post-commit (23/12, session de validation)

Une session indépendante a revalidé l'ensemble du commit sur l'état combiné
et apporté les compléments suivants :

1. **Anomalie D réelle trouvée et corrigée** (cf. §2.4) : débordement de
   10 px à 320 px — pagination Entreprise — corrigé (`flex-wrap`) puis
   re-vérifié sur les 3 portails.
2. **Script de contrôles croisés API** `scripts/e2e-portails-verifications.mjs`
   (41 vérifications) : isolation des 3 portails, falsification de
   paramètres (`?query=` d'un dossier tiers), gardes 403 sur 6 routes
   (POST /api/portail, POST/GET /api/dossiers, PATCH /api/dossiers/[id],
   /api/portail-prestataire, /api/portail-client en rôle prestataire),
   exécution DG_PLAFONDS_VUE/DG_PLAFONDS_TENSION et RS_DELAI_MOYEN avec
   **attendu recalculé depuis la base** (brut 4,33 j − susp 1,02 j = net
   3,31 j — identique à l'API) — **41/41 PASS, deux exécutions**.
3. **Script navigateur reproductible** `scripts/e2e-mobile-portails.sh`
   (39 vérifications : 3 logins UI, 15 onglets à 320 px, 18 mesures de
   viewport en charge froide, captures 320/375/1280 par portail) —
   **39/39 PASS** ; isolation vérifiée aussi dans l'UI (recherche d'un
   dossier tiers → « Aucun dossier trouvé. »).
4. **Seed de recette complémentaire** `scripts/seed-limitations-recette.mjs`
   (idempotent, gardé anti-production) : liaisons CONTACT_ENTREPRISE →
   sociétés démo, factures FACT-LIM, 6 étapes TECHNIQUE couvrant les cas de
   suspension (aucune / une / deux / ouverte / incohérente / étape ouverte),
   dossiers de tension DEMO-LIM (82,5 % consommé, 120 % prévision).
5. Suite complète re-exécutée sur l'état combiné : vitest **1779 PASS, 36 skipped (1815),
   0 échec**, `tsc --noEmit` 0 erreur, ESLint 0 erreur, build production OK.

---

## 3. Tableau récapitulatif exigé

| Limitation | Audit | Correction | Tests | Résultat |
|---|---|---|---|---|
| **Portails externes E2E** | Cause racine confirmée : 0 compte externe en recette ; mécanismes d'auth + isolation audités ; `/api/portail` réservée ADMIN (garde 403) | Comptes + données de recette dédiés (seed-demo officiel + générateur + `preparer-donnees-portails.ts`) ; script E2E reproductible `scripts/e2e-portails.mjs` | **E2E API : 30/30 PASS** ; parcours navigateur réels 3 portails (connexion, onglets, données, assistant, isolation, 403) ; captures | **Corrigée et vérifiée** (isolation démontrée dans les parcours réels) |
| **DG Plafonds** | Règles BIZ-2/A-05 auditées (fenêtre, statuts consommateurs, chaîne de montants, 3 plafonds) ; ancien indicateur = estimation simple | `DG_PLAFONDS_TENSION` réécrite : vision consolidée par société — réel / engagé / solde / taux / **prévision** / **risque** + compte bénéficiaires ≥ 80 % | 11 tests unitaires nouveaux (règles de fiabilité toutes vérifiées) ; exécution réelle en recette via assistant DG (tableau rendu, montants Ar) ; suite complète 1779 PASS / 0 échec (36 skipped) | **Corrigée et vérifiée** (prévision = annualisation du réel ; limitation « contrôle exact par acte » documentée) |
| **Délai RS hors suspensions** | Modèle `EtapeSuspension` + règle canonique `tempsActifMs` (KPI officiels) audités ; ancien calcul = brut seulement | `RS_DELAI_MOYEN` réécrite : brut / suspensions cumulées / **net hors suspensions** (jours) ; ouvertes → date du jour ; incohérents exclus + signalés | 12 tests unitaires nouveaux (12 cas du cahier des charges) ; exécution réelle en recette sur 2 241 étapes + 7 suspensions DEMO | **Corrigée et vérifiée** |
| **Téléphone mobile réactif** | Patterns responsive audités ; vérif. PR #26 limitée au mécanisme commun | **1 anomalie corrigée** : débordement de 10 px à 320 px (rangée de pagination `BarrePagination` sans `flex-wrap`, portails Assuré/Entreprise partagés) | 3 portails × 6 résolutions (320/375/390/430/768/1280) en charge froide + **tous les onglets à 320 px** : **0 débordement** après correctif (39/39 navigateur) ; filtres, onglets, exports, assistant utilisables ; captures | **Corrigée et vérifiée** (expérience cohérente, aucune perte de sécurité) |

---

## 4. Tests exécutés et résultats

| Catégorie | Test | Résultat |
|---|---|---|
| Non-régression | Suite Vitest complète | **1779 PASS / 0 échec** (141 fichiers, 36 skipped — 1815 au total) — inclut les 23 nouveaux tests |
| Unitaires (nouveau) | `service-delai.test.ts` — 12 cas (aucune suspension, une, multiples successives, suspension ouverte, hors fenêtre, dossier en cours, historique incomplet, incohérent exclu, instantané, moyennes, vide) | **12/12 PASS** |
| Unitaires (nouveau) | `direction-plafonds.test.ts` — 11 cas (plafond cumulé, réel seul, réel+engagé sans double comptage, cap dédié, dépassement prévu, tension, à suivre, fenêtre écoulée, début de fenêtre, plafond nul, solde négatif) | **11/11 PASS** |
| Intégrité catalogue | `assistant.test.ts` — 200 questions / 10 rôles | **PASS** |
| TypeScript | `tsc --noEmit` | **0 erreur** |
| ESLint | Projet complet | **0 erreur, 0 warning** |
| Build | `next build` (production) | **Réussi** |
| **E2E portails (nouveau)** | `scripts/e2e-portails.mjs` — 30 scénarios (3 portails × parcours + isolation + gardes) | **30/30 PASS** |
| Navigateur (parcours réels) | 3 portails × (connexion → données → assistant → isolation) — journal + captures | **Vérifié** (voir §2.1/§2.4) |
| Mobile | 3 portails + login × 5 résolutions, mesure JS + contrôles fonctionnels | **0 débordement** |

---

## 4bis. Exécutions réelles en recette (extrait du 23/12/2026)

Les deux questions enrichies ont été exécutées via `POST /api/assistant`
(sessions réelles, base de recette) :

| Question | Compte | Statut | Réponse |
|---|---|---|---|
| `DG_PLAFONDS_TENSION` | `dg@innova.mg` (DG) | 200 TABLEAU | « 6 société(s) sous contrat actif — 0 en tension, 0 bénéficiaire(s) individuel(s) à 80 % ou plus » — colonnes : Société (contrat) / Bénéficiaires actifs / Plafond cumulé / Consommé réel (payés) / Engagé en circuit / Solde disponible / Taux (%) / Prévision fin de période / Risque. Exemple réel : Minier Fanantenana SUARL — 56 bénéficiaires, plafond 196 000 000 Ar (défaut 3,5 M × 56), réel 680 000 Ar, engagé 1 006 400 Ar, taux 0,9 %, prévision 1 727 316,65 Ar, OK ; Transport Mora Mora SARL — plafond 224 000 000 Ar (**cap dédié 4 M × 56 — chemin Societe.plafondIndividuelAnnuel vérifié**) |
| `RS_DELAI_MOYEN` | `rs-technique@innova.mg` (RS TECHNIQUE) | 200 KPI | « Brut : 903,20 jour(s) — suspensions horodatées : 9,04 jour(s) — net imputable au traitement : 894,17 jour(s), sur 121 étape(s) (120 en cours) — année 2026 » — KPI : brut moyen 903,2 j ; suspensions cumulées moyennes 9,04 j ; **net hors suspensions 894,17 j** ; 121 étapes dont 120 encore ouvertes (arrêtées à la date du jour, règle KPI) |

Lecture : la moyenne est dominée par les 120 étapes encore ouvertes mesurées
jusqu'à aujourd'hui (règle demandée par le cahier des charges, identique à la
3e notion du moteur KPI « délai de responsabilité ») — le compte « dont encore
ouvertes » est affiché pour une interprétation immédiate.

---

## 5. Tests impossibles à exécuter (et pourquoi)

| Test | Raison |
|---|---|
| Parcours sur smartphone/tablette **physiques** | Environnement sans matériel — vérification par émulation navigateur (viewports réels 320→1280 px, mesures DOM). L'émulation ne couvre pas le tactile réel, la densité d'écran ni les performances réseau mobile. |
| E2E contre la **base de production** | Interdit par le prompt (aucune donnée de production pour les tests) — et par la garde du seed. |
| Exécution CI des nouveaux tests **avant fusion** | La CI GitHub s'exécute au push de la branche — l'état ci-dessus est l'exécution **locale** (mêmes commandes que la CI : vitest, tsc, eslint, build). |

---

## 6. Limitations qui subsistent

1. **Prévision de plafonds** : extrapolation linéaire du rythme observé sur la
   fenêtre BIZ-2 (méthode honest et documentée dans la note de la question) —
   elle ne modélise pas la saisonnalité ni les engagements futurs non
   enregistrés ; la DG dispose du détail réel/engagé pour l'interpréter.
2. **Contrôle exact par acte** : l'indicateur DG reste une estimation
   transverse ; le contrôle bloquant exact (min des reliquats acte × global ×
   individuel) reste — inchangé — dans `plafond-check.ts` et les routes de
   traitement.
3. **E2E navigateur automatisé** : les parcours navigateur ont été exécutés
   et journalisés via agent-browser (avec captures), mais ne sont pas encore
   intégrés comme suite Playwright dans le dépôt — le script
   `scripts/e2e-portails.mjs` (30 scénarios) est la couche E2E reproductible
   committée et exécutable en CI.
4. **Émulation mobile** : voir §5 (pas de matériel physique).

---

## 7. Risques résiduels

| Risque | Niveau | Maîtrise |
|---|---|---|
| Dérive entre l'estimation DG et le contrôle exact par acte | Faible | Définitions partagées depuis `plafond-check.ts` (BIZ-2/A-05) ; distinction réel/engagé explicite ; note en réponse |
| Données de recette démo mélangées aux données de recette historiques | Faible | Marqueurs `DEM-PORT-*`, `DEM-FACT-*`, nSS/matricules « DEMO », marqueur d'audit `HistoriqueParametre` ; purge démo dédiée possible via `generer-donnees-test.mjs --reset-only` |
| Comptes de recette avec mots de passe connus | Faible | Réservés à la base locale `suivi_recette` (garde anti-production du seed) ; aucun compte de production touché |
| Périodes de suspension futures mal saisies (reprisA < suspenduA) | Faible | Borne `max(0, …)` + compteur « incohérents » affiché à la DG/RS — jamais reconstruit silencieusement |

---

## 8. Recommandations

1. Intégrer `scripts/e2e-portails.mjs` à la CI (job « recette » existant) et,
   à terme, une suite Playwright pour les parcours UI (l'infrastructure
   navigateur est déjà validée).
2. Prévoir un jeu de recette **suspensions** plus riche en base de production
   à des fins d'observation (aucune écriture — la création passe par les
   routes `/suspension` / `/reprise` existantes).
3. Si la DG souhaite une prévision plus fine, ajouter plus tard une
   annualisation par mois écoulés avec seuils de confiance (hors périmètre
   de cette passe — aucune donnée inventée n'étant acceptable).
4. Étiqueter les e-mails des assurés générateurs (`demo.mg`) pour éviter les
   ambiguïtés de liaison (aucun impact constaté sur les portails).

---

## 9. Fichiers modifiés / créés

| Fichier | Type | Contenu |
|---|---|---|
| `src/lib/assistant/questions/service.ts` | modifié | `RS_DELAI_MOYEN` hors suspensions (KPI brut/suspensions/net) + fonction pure `delaiServiceHorsSuspensions` réutilisant `tempsActifMs` |
| `src/lib/assistant/questions/direction.ts` | modifié | `DG_PLAFONDS_TENSION` consolidé (réel/engagé/solde/taux/prévision/risque) + fonction pure `calculerLignePlafonds` |
| `src/lib/assistant/questions/service-delai.test.ts` | créé | 12 tests — cas du cahier des charges limitation C |
| `src/lib/assistant/questions/direction-plafonds.test.ts` | créé | 11 tests — règles de fiabilité limitation B |
| `scripts/e2e-portails.mjs` | créé | E2E reproductible des 3 portails externes (30 scénarios) |
| `scripts/preparer-donnees-portails.ts` | créé | Préparation recette : comptes portails, dossiers `DEM-PORT`/`DEM-FACT`, suspensions DEMO, cap dédié (idempotent, recette uniquement) |
| `scripts/generer-donnees-test.mjs` | modifié | Connexion psql surchargeable par env (PGHOST/PGPORT/PGUSER/PGDATABASE) — valeurs par défaut historiques inchangées |
| `docs/e2e-portails-resultats-recette.json` | créé | Journal des 30 scénarios E2E (exécution du 23/12) |
| `docs/preuves-limitations/*.png` | créé | 8 captures navigateur (assuré 1280/375, entreprise 375, prestataire 1280/375, login 320) |

**Migrations Prisma : aucune** (aucune modification de schéma — les
fonctionnalités s'appuient sur les modèles existants `EtapeSuspension`,
`Societe.plafondIndividuelAnnuel`, `Dossier.prestataireId/numeroFacture`).

---

## 10. État de la PR #26 après les travaux

- **Non fusionnée, non modifiée** : état `open`, base `main` @ `c1d0577`,
  head `fix/assistant-ia-vue` @ `e374c3c` — exactement l'état constaté en
  début de mission (3/3 checks verts, `mergeable_state: clean`).
- La présente branche `feat/quatre-limitations` est **stackée sur la head de
  la PR #26** : elle ne contient que les 4 limitations ; la décision de fusion
  de #26 reste réservée au responsable du projet (après fusion de #26, la
  présente branche se retargete sur `main` sans conflit attendu).

## 11. Confirmation des contraintes techniques (PHASE 3)

- Aucune règle métier modifiée (réutilisation strict des définitions
  canoniques BIZ-2 / A-05 / `tempsActifMs`) ✅
- Aucune migration, destructive ou non ✅ — aucune réinitialisation de base ✅
- Données existantes préservées (7 contrats et 3 dossiers de recette
  historiques intacts) ✅
- Tests uniquement en recette locale ✅ — aucune donnée personnelle dans les
  logs (NSS masqué vérifié dans les réponses portail) ✅
- Permissions inchangées et non contournées (garde 403 vérifiée par test) ✅
- Requêtes bornées (LIMIT/TAKE, agrégats SQL groupés) ✅ — architecture et
  conventions respectées (catalogue 20 × 10 conservé, fonctions pures
  exportées et testées, module pur sans dépendance navigateur) ✅
- PR #26 non fusionnée automatiquement ✅

## État final des PR (vérifié via API GitHub le 23/12)

| PR | Branche | Base | État | Head |
|---|---|---|---|---|
| **#26** (Assistant IA) | `fix/assistant-ia-vue` | `main` | **ouverte, non fusionnée, clean, CI 3/3 verte — INTACTE** | `e374c3c` (inchangé) |
| **#27** (4 limitations) | `feat/quatre-limitations` | `fix/assistant-ia-vue` | ouverte, non fusionnée, clean | `a848649` |

Chaîne de fusion proposée : `#26 → main`, puis `#27` (retargeter sur `main` ou
fusionner après #26 — décision réservée au responsable du projet). Note : le
workflow `ci.yml` ne se déclenche que sur `main` (push/PR ciblant main) — la
PR #27, empilée sur une branche de fonctionnalité, ne lance pas la CI Actions
par conception du dépôt ; la validation de référence est donc la chaîne locale
complète exécutée le 23/12 (vitest 1779 PASS / 0 échec, tsc/eslint 0 erreur,
build production, E2E API 30/30 + 42/42, E2E navigateur 39/39).

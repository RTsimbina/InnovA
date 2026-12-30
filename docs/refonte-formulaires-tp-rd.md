# Rapport de refonte — Formulaires de réception TP et RD

**Projet** : InnovA — Plateforme de suivi des dossiers santé
**Branche** : `refonte/formulaires-tp-rd` (base : `main` @ `1323a65`)
**Date** : 30/12/2026
**Périmètre** : « REFONTE UX/UI ET FONCTIONNELLE DES FORMULAIRES TP ET RD — Réception et création des dossiers santé »

---

## 1. Synthèse exécutée

La refonte remplace l'unique formulaire monolithique de création de dossier par **deux formulaires distincts construits sur un socle commun** :

| Flux | Sections | Points structurants |
|---|---|---|
| **RD — Remboursement Assuré** | 5 | Bénéficiaire + contrat (auto-remplissage), soins, détails (type RD figé), pièces, récapitulatif |
| **TP — Tiers Payant / Règlement Prestataire** | 6 | Société D'ABORD puis bénéficiaires filtrés, prestataire, facturation unique/multiple, réception + priorité, pièces, récapitulatif |

**Vérifications exécutées (toutes vertes)** : TypeScript `tsc --noEmit` 0 erreur · ESLint dépôt complet 0 problème · **1 996 tests unitaires vitest passent** (2 échecs = tests d'intégration PostgreSQL `.int.test.ts` identiques à la baseline, exécutés par le job CI dédié) · `next build` production OK.

**Diff global vs `main`** : 34 fichiers, ≈ +2 000 / −1 420 lignes (11 fichiers créés côté UI, 4 modules serveur créés/étendus, 6 présentateurs obsolètes supprimés, 1 migration **additive non destructive**).

---

## 2. Audit préalable obligatoire — conclusions (§2)

Avant tout développement, l'implémentation existante a été vérifiée. Constats structurants :

### 2.1 Modèle Prisma (déjà conforme aux besoins, sans migration structurelle)
- `Dossier` : `numeroDossier` (unique), `dateReception`, `societeId`, `beneficiaire`, `assureId`/`nSS`, `prestataireId`, `dateSoins`, `montantReclame` (Decimal 18,2), `numeroTP`/`numeroFacture`/`nombreFactures` (flux TP), `nombrePiecesDeclare`/`numeroDemande` (flux RD), `priorite` (`NORMALE|URGENTE`), `categorieDossier` (`REGLEMENT_PRESTATAIRE|REMBOURSEMENT_ASSURE`).
- `FactureDossier` : 1..N factures individuelles par dossier TP, `@@unique([dossierId, numeroFacture])` — la structure de gestion « plusieurs factures sous un numéro TP » **existe déjà**.
- `Assure` : `typeBeneficiaire` (`ASSURE|CONJOINT|ENFANT`) + `assurePrincipalId`/`codeFamille` — assurés principaux **et** ayants droit déjà gérés par l'API `/api/assures`.
- `Prestataire` × `PrestataireSociete` : liaison N-N avec `actif` par société ; statut conventionnel (`CONVENTIONNE/SUSPENDU`).
- `Contrat` : porté par la société (`Contrat.societeId`) ; **`Dossier` ne porte PAS de `contratId`** → le contrat est affiché en lecture seule, jamais stocké (aucun champ inventé).
- Les quatre montants du circuit (`demandé` = `montantReclame` saisi à la réception ; `retenu`/`validé`/`payé` = étapes ultérieures du workflow) restent strictement séparés — le formulaire ne touche qu'au montant réclamé.

### 2.2 API et contrôles serveur déjà présents (conservés sans régression)
- `POST /api/dossiers` : validation Zod centralisée (`dossierCreateSchema`), plafonds annuels transactionnels (verrou `FOR UPDATE` sur le barème, re-vérification dans la transaction, plafond individuel 3 500 000 Ar), affiliation patient (`verifierAffiliationPatient`), unicité numéro de demande, unicité facture/prestataire, montant global = somme des factures, société active exigée, barème versionné figé sur le dossier, historique append-only, notifications SANTE, audit `operationId`, génération du numéro de dossier côté serveur avec retry P2002.
- `GET /api/assures` : accepte déjà `search`, `societeId`, `typeBeneficiaire` ; `GET /api/prestataires` : accepte `search`, `actif` — **les recherches dynamiques exigées par la spec ne nécessitent aucun changement d'API**.
- `GET /api/contrats` : isolation périmètre déjà appliquée.
- `POST /api/upload` : whitelist serveur PDF/JPEG/PNG/WebP, 10 Mo, magic bytes — le **formulaire historique acceptait `.gif` que le serveur refusait** (incohérence corrigée par la refonte).
- Permission de création : matrice ≥ MODIFICATION sur « Table des Dossiers » pour ADMIN/ACCUEIL/TECHNIQUE/COMPTABILITE ; `ROLES_CHANGEMENT_PRIORITE = ADMINISTRATEUR, ACCUEIL, SANTE, TECHNIQUE` (COMPTABILITE ne peut pas poser URGENT).

### 2.3 Lacunes constatées sur l'ancien formulaire (ce que la refonte corrige)
1. Un seul formulaire pour deux flux, avec un `select` « Flux TP ou RD » **à l'intérieur** du formulaire.
2. Ordre de saisie identique pour TP et RD (TP devait commencer par la société).
3. Bénéficiaire TP = prestataire en champ dérivé, mais l'affiliation assuré/société n'était pas vérifiée à la saisie ; aucune récupération automatique NSS/souscripteur/contrat.
4. `select` natifs sans recherche (limités à 200 entrées préchargées).
5. Numéro TP et numéro de demande **saisis à la main** (risque de doublons/erreurs de saisie) — la spec TP §4 / RD §3 demande une génération automatique.
6. Grille à 3 colonnes sur grand écran (spec : max 2), champs de hauteurs variables, textes d'aide permanents envahissants, aucune erreur inline sous les champs, aucun récapitulatif, aucune confirmation avant création.
7. `moyenPaiement` demandé à la réception sans règle métier existante le justifiant (spec §8 : ne pas l'imposer).
8. Ancien flux de soumission = POST minimal puis `PATCH` « champs additionnels » (2 allers-retours, états partiels possibles).
9. Zone de dépôt acceptant `.gif` refusé par le serveur ; aucune validation de taille/extension côté client.
10. Aucune détection de doublons potentiels (spec §7).

---

## 3. Architecture de la refonte

```
dossier-form.tsx                  → ROUTEUR de flux (choix TP/RD en 2 cartes)
└── dossier-form/
    ├── formulaire-rd.tsx         → RD — 5 sections
    ├── formulaire-tp.tsx         → TP — 6 sections
    ├── validation-rd.ts          → validation PURE RD (unit-testable)
    ├── validation-tp.ts          → validation PURE TP (unit-testable)
    ├── use-referentiels.ts       → hook référentiels (recherches serveur débouncées)
    ├── use-soumission-dossier.ts → hook soumission (1 POST atomique, anti-double)
    ├── form-calcul.tsx           → carte calcul TM (conservée, réutilisée)
    ├── form-calcul-types.ts      → types du calcul (extraits)
    ├── types.ts                  → source unique des types du socle
    └── socle/
        ├── champ-formulaire.tsx  → label (*obligatoire / facultatif) + erreur inline
        ├── section-formulaire.tsx→ section numérotée, grille 2 col max (1 mobile)
        ├── recherche-entite.tsx  → combobox ARIA recherche + autocomplétion
        ├── pieces-jointes.tsx    → pièces (contrôles alignés serveur, compteur)
        ├── recapitulatif.tsx     → récapitulatif avant enregistrement
        ├── montant-ar.tsx        → champ montant Ariary formaté
        └── use-calcul-bareme.ts  → calcul debouncé du TM (extrait, partagé)
```

Aucune nouvelle dépendance npm : le combobox est implémenté en React pur (pattern ARIA), le design system existant (tokens `brand-*`, `ui/*` shadcn) est strictement conservé — **aucune couleur, composant global ni navigation modifiés**.

---

## 4. Réalisation exigence par exigence

### §4 — Formulaire RD (5 sections)
1. **Bénéficiaire et contrat** : recherche dynamique (assurés principaux + ayants droit, sous-titres type/matricule/NSS) ; à la sélection, `nSS`, bénéficiaire et souscripteur dérivés **en lecture seule** (relations existantes) ; contrat actif affiché (référence + période) sans être stocké ; saisie libre conservée si le bénéficiaire est hors référentiel (contrôle serveur d'affiliation en doublon).
2. **Informations sur les soins** : date bornée à aujourd'hui, prestataire du référentiel avec autocomplétion (facultatif en RD, conforme à l'audit), type de soins (arborescence prestations existante).
3. **Détails de la demande** : type de dossier **prérempli et non modifiable** (badge « Remboursement Assuré (RD) ») — le sélecteur de flux a disparu du corps du formulaire ; montant réclamé Ariary formaté avec aperçu en direct ; **numéro de demande généré côté serveur** (plus saisie) ; date de demande préremplie à aujourd'hui, bornée.
4. **Pièces justificatives** : multi-fichiers en une action, aperçu nom/type/taille, contrôles extension+taille identiques au serveur, compteur automatique du nombre de pièces (surchargeable — l'assuré peut déclarer plus de pièces que scannées, écart contrôlé dans le détail, comportement historique conservé), suppression/remplacement avant sauvegarde.
5. **Observations et récapitulatif** : note libre ; récapitulatif par blocs ; champs manquants cliquables ; **confirmation avant création** (boîte de dialogue) ; anti-double soumission.

### §5 — Formulaire TP (6 sections)
1. **Société et bénéficiaire** : société sélectionnée **d'abord** ; la recherche bénéficiaire est filtrée `societeId` côté serveur ; identification + NSS en lecture seule dès la sélection ; champ « Bénéficiaire(s) des soins » textuel (prérempli) — un dossier TP peut regrouper plusieurs bénéficiaires (le modèle ne portant qu'un `assureId` facultatif, aucune association structurée inventée — voir décisions).
2. **Prestataire médical** : recherche du référentiel avec vérification d'existence ; références dérivées (type, statut conventionnel) en lecture seule ; **le bénéficiaire du paiement EST le prestataire** — une seule notion, aucun champ redondant.
3. **Soins et facturation** : date des soins + type de soins ; **mode facture unique / factures multiples** (bascule) ; tableau 1..N factures (numéro, date propre — colonne additive `dateFacture`, montant) ; **montant global = somme automatique** (lecture seule, formaté) ; doublons de numéros dans la saisie signalés inline.
4. **Réception et priorité** : type TP **prérempli non modifiable** ; **numéro TP généré côté serveur** (plus saisi) ; **date ET heure de réception** (`datetime-local`, préremplies) ; priorité `NORMALE|URGENTE` avec **motif obligatoire si URGENTE** (garde de rôle serveur identique au PATCH, historisation tracée).
5. **Pièces justificatives** : mêmes contrôles ; types recommandés « factures détaillées, feuilles de soins, justificatifs complémentaires » (catégorie `FEUILLE_SOINS` ajoutée au référentiel — additive).
6. **Observations et récapitulatif** : synthèse facture par facture + totaux ; confirmation ; anti-double soumission.

### §6 — Comportements automatiques communs
- Remplissage automatique dérivé des relations existantes (NSS, souscripteur, contrat, bénéficiaire du paiement) — en lecture seule quand dérivé.
- Génération automatique des références de flux **côté serveur** : `TP-<année>-NNNNNN` / `RD-<année>-NNNNNN`, **miroir de la séquence DOS-<année>-NNNNNN** existante (même arbitrage par contrainte UNIQUE, même retry — « règles actuelles de génération préservées », aucune nouvelle contrainte ni migration). Les références fournies par les imports restent acceptées et contrôlées en unicité.
- Montant global TP = somme automatique des factures (le champ n'est jamais recopié à la main).
- Compteur automatique de pièces (RD).
- Conservation des données saisies en cas d'erreur de validation (aucun reset en échec).
- Message de confirmation avec le numéro généré (`DOS-...`).

### §7 — Contrôles métier et intégrité des données (serveur)
**Conservés sans régression** : plafonds transactionnels (acte/global/individuel), affiliation patient, société active, unicité facture/prestataire, unicité numéro de demande, unicité numéro TP, montant = somme, barème figé, audit, notifications.
**Ajoutés** :
- Cohérence des dates : date de soins jamais future, jamais postérieure à la réception/demande (422 motivé ; en doublon client/serveur).
- Priorité à la réception : garde de rôle `ROLES_CHANGEMENT_PRIORITE` (403 sinon) + historisation « Priorité URGENTE posée — motif ».
- **Détection NON bloquante de doublons potentiels** (spec §7 « sans bloquer les cas légitimes ») : TP — montants identiques entre factures de la saisie, référence existant chez un autre prestataire (le blocage existant au même prestataire est préservé) ; RD — même bénéficiaire + même date de soins + même montant (resoumission possible). Alertes renvoyées dans la réponse 201 et affichées à l'agent (toasts warning/info).

### §10 — Tests
- **Nouveaux** : `format-montant.test.ts` (10 cas), `numero-references.test.ts` (7), `validation-rd.test.ts` (9), `validation-tp.test.ts` (11), `dossier-form.test.tsx` réécrit (12 cas fonctionnels : sections, auto-remplissage lecture seule, bascule unique/multiple + somme, POST complet sans numéro TP saisi, priorité URGENTE avec motif, erreurs inline sans POST, garde de flux), `creation-factures.test.ts` étendus (6 cas doublons), `schemas.test.ts` étendus (priorite + dateFacture). **Total ≈ 48 tests nouveaux/adaptés** — 1 996 verts.
- **Adaptés sans perte** : l'ancien `dossier-form.test.tsx` (cartographie TP/RD) a été réécrit pour la nouvelle structure en conservant chaque scénario métier (dérivation bénéficiaire, somme factures, gardes bloquantes sans appel API, dates).
- **Niveau 3 (CI)** : les tests d'intégration PostgreSQL existants (39) couvrent plafonds concurrents, workflow, audit — non modifiés par la refonte.

### §11 — Contraintes de sécurité et de livraison respectées
- Branche dédiée (`refonte/formulaires-tp-rd`) — `main` et production intacts.
- Migration **additive** uniquement (`ADD COLUMN IF NOT EXISTS`, NULLable, aucun backfill, idempotente).
- Aucune modification des couleurs, composants globaux ou navigation ; aucune nouvelle dépendance.
- Tout contrôle sensible reste serveur (les gardes client sont de simples doublons UX) ; isolation périmètre inchangée ; NSS jamais transmis aux rôles externes (masquage conservé).

---

## 5. Fichiers

### Créés (11)
| Fichier | Rôle |
|---|---|
| `src/components/innova/dossier-form/formulaire-rd.tsx` | Formulaire RD — 5 sections |
| `src/components/innova/dossier-form/formulaire-tp.tsx` | Formulaire TP — 6 sections |
| `src/components/innova/dossier-form/validation-rd.ts` | Validation pure RD |
| `src/components/innova/dossier-form/validation-tp.ts` | Validation pure TP |
| `src/components/innova/dossier-form/use-referentiels.ts` | Hook référentiels + recherches débouncées |
| `src/components/innova/dossier-form/use-soumission-dossier.ts` | Hook soumission atomique |
| `src/components/innova/dossier-form/form-calcul-types.ts` | Types du calcul TM |
| `src/components/innova/dossier-form/socle/champ-formulaire.tsx` | Champ unifié |
| `src/components/innova/dossier-form/socle/section-formulaire.tsx` | Section numérotée |
| `src/components/innova/dossier-form/socle/recherche-entite.tsx` | Combobox ARIA |
| `src/components/innova/dossier-form/socle/pieces-jointes.tsx` / `recapitulatif.tsx` / `montant-ar.tsx` / `use-calcul-bareme.ts` | Socle pièces / récap / montant / calcul |
| `src/lib/format-montant.ts` + test | Format monétaire Ariary (pur, testé) |
| `src/lib/numero-references.ts` + test | Génération serveur TP-/RD- (miroir DOS-) |
| `prisma/migrations/20261229120000_facture_date_facture/migration.sql` | Migration additive `dateFacture` |

### Modifiés (12)
`dossier-form.tsx` (routeur) · `dossier-form/types.ts` (réécrit) · `form-calcul.tsx` (imports) · `dossier-form.test.tsx` (réécrit) · `src/app/page.tsx` + `import-view.tsx` (dialogues élargis `max-w-5xl`) · `src/lib/numero-dossier.ts` (+`genererNumeroDossierEtSequence`, historique préservé) · `src/lib/services/creation-factures.ts` (+`dateFacture`, +détections doublons) + son test · `src/lib/validation/dossiers.ts` (+`dateFacture`, +`priorite`/`motifPriorite` à la création) + `schemas.test.ts` · `src/lib/referentiels.ts` (+`FEUILLE_SOINS`) · `src/app/api/upload/route.ts` (whitelist alignée référentiel) · `src/app/api/dossiers/route.ts` (génération références, cohérence dates, garde priorité, alertes doublons, persistance `dateFacture`) · `prisma/schema.prisma` (+`FactureDossier.dateFacture`).

### Supprimés (6 — remplacés par le socle)
`dossier-form/form-beneficiaire.tsx`, `form-details.tsx`, `form-facture.tsx`, `form-justificatifs.tsx`, `controle.tsx`, `use-dossier-form.ts` (398 lignes de hook monolithique).

---

## 6. Décisions métier à confirmer

1. **Format des références générées** — `TP-<année>-NNNNNN` / `RD-<année>-NNNNNN` en miroir de la séquence `DOS-` : conforme à « préserver les règles actuelles » (même mécanique transactionnelle, unicité arbitrée par la contrainte `numeroDossier`). Si la direction préfère un compteur dédié par flux, une colonne séquence distincte serait nécessaire (migration additive).
2. **Références externes** — le numéro TP / numéro de demande n'étant plus saisis à la réception, la référence propre du prestataire reste portée **par facture** (`FactureDossier.numeroFacture`) ; toute référence de dépôt assuré complémentaire se note en observations. À confirmer que cela couvre les besoins de traçabilité.
3. **Priorité à la réception** — la spec TP §4 demande le choix `NORMALE|URGENT` à la création : implémenté avec la même garde de rôle que le changement ultérieur (COMPTABILITE ne peut pas poser URGENT — 403 motivé). À confirmer que ce périmètre de rôles convient à la saisie initiale.
4. **Suppression du moyen de paiement à la réception** — appliquée (spec §8 « ne pas l'imposer si aucune règle existante ») : le champ reste alimentable par les étapes habilitées via le PATCH existant.
5. **Compteur de pièces RD** — prérempli depuis les pièces jointes et surchargeable (l'assuré peut déclarer plus de pièces que scannées) : préserve le contrôle de concordance existant du détail.
6. **Motif URGENT obligatoire côté client** — la garde serveur ne l'exige pas (parité avec le PATCH) ; l'exigence client est un garde-fou UX tracé. À confirmer.

## 7. Limitations connues

- **Multi-bénéficiaires structuré (TP)** : le modèle ne porte qu'un `assureId` par dossier ; la liste des bénéficiaires regroupés reste textuelle (bénéficiaire + observations). Une association structurée exigerait une table de liaison (migration — hors périmètre « sans imposer un changement de modèle »).
- **Association documents ↔ factures** : `Justificatif` n'est pas lié à une `FactureDossier` ; l'association demandée « lorsque le modèle le permet » n'est donc pas possible sans migration — les pièces restent rattachées au dossier.
- **Date de facture** : colonne ajoutée NULLable ; les factures historiques restent sans date (aucun backfill — données inchangées).
- Les 2 échecs de tests locaux (`anomalies-detect.int`, `historique-protection.int`) exigent une base PostgreSQL réelle : identiques à la baseline, exécutés par le job CI « intégration recette ».

## 8. Intégration

- **Branche** : `refonte/formulaires-tp-rd` — 10 commits incrémentaux (socle serveur → schéma → socle UI → formulaires → tests), chacun documenté.
- **Patch complet** : `refonte-formulaires-tp-rd.patch` (diff complet depuis `main` @ `1323a65`) — application : `git apply refonte-formulaires-tp-rd.patch` puis `npx prisma migrate deploy`.
- **PR suggérée** : titre « Refonte TP/RD — réception des dossiers santé », base `main`, re-validation CI (vitest + TypeScript + build, intégration PostgreSQL recette, Vercel preview) avant fusion.

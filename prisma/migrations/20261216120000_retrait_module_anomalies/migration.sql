-- ─── Nettoyage 16/12/2026 — retrait du module « Suivi des anomalies » ────────
-- La vue (onglet de la Table des Dossiers), les composants et les API dédiées
-- sont supprimés du code. Les TABLES Anomalie / AnomalieEvenement (journal de
-- régularisation append-only) et tous les contrôles de cohérence métier sont
-- CONSERVÉS — aucune donnée métier, aucun historique n'est supprimé.
--
-- Cette migration retire uniquement les surcharges individuelles portées par
-- la matrice des permissions sur la clé de module 'anomalies' (clé disparue du
-- registre MODULES_PERMISSIONNABLES) : elles n'ont plus aucun effet et seraient
-- sinon invisibles à l'éditeur. Chaque ligne supprimée est d'abord JOURNALISÉE
-- dans HistoriqueParametre (journal d'audit immuable) avec le niveau d'origine :
-- la traçabilité « qui avait quoi » est conservée avant le retrait.

-- 1. Traçabilité : une ligne de journal par surcharge existante (va à la où le
--    module Accès & Permissions écrit déjà ses changements).
INSERT INTO "HistoriqueParametre"
  ("id", "entite", "entiteId", "champ", "ancienneValeur", "nouvelleValeur",
   "modifiePar", "action", "niveau", "module", "objet", "motif",
   "operationId", "dateModification")
SELECT
  'migration-' || gen_random_uuid()::text,
  'Utilisateur',
  p."utilisateurId",
  'vue=anomalies',
  p."niveau",
  NULL,
  'Migration — retrait du module « Suivi des anomalies »',
  'SUPPRESSION',
  'STANDARD',
  'Accès & Permissions',
  'Matrice des accès',
  'Retrait du module « Suivi des anomalies » de l''application : la surcharge individuelle sur ce module ne s''applique plus et est supprimée de la matrice (niveau d''origine conservé dans la ligne ancienneValeur).',
  'migration-retrait-anomalies-20261216',
  CURRENT_TIMESTAMP
FROM "PermissionUtilisateur" p
WHERE p."vue" = 'anomalies';

-- 2. Retrait des surcharges sur la clé de module disparue (rien d'autre).
DELETE FROM "PermissionUtilisateur" WHERE "vue" = 'anomalies';

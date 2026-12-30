-- Refonte TP/RD (2026-12) — date propre de chaque facture individuelle
-- (spécification TP §3 « Date de facture »).
--
-- Migration ADDITIVE et NON DESTRUCTIVE : ajout d'une colonne NULLable, sans
-- valeur par défaut, sans toucher aux données existantes. Les réceptions
-- antérieures restent sans date de facture (NULL) — aucun backfill.
--
-- Idempotence défensive (ADD COLUMN IF NOT EXISTS) si rejouée.

ALTER TABLE "FactureDossier" ADD COLUMN IF NOT EXISTS "dateFacture" TIMESTAMP(3);

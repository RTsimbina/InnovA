-- ─── Recommandations restantes (audit 2026-12, section 13) ───────────────────
-- Migrations ADDITIVES : compatibles avec le code avant ET après leur
-- application (le code lit plafondIndividuelAnnuel ?? 3 500 000 et écrit
-- l'historique en append-only depuis le correctif du circuit).

-- 1. Cap individuel paramétrable par société (null = valeur générale 3 500 000 Ar)
ALTER TABLE "Societe" ADD COLUMN "plafondIndividuelAnnuel" INTEGER;

-- 2. Protection en base de l'historique des dossiers (audit §11/§13) :
--    Dossier.historique devient APPEND-ONLY au niveau PostgreSQL — la
--    suppression ou la modification d'un événement existant est rejetée,
--    l'ajout d'entrées reste libre (tous les writers du code : PATCH,
--    imports comptables, rapprochement, fusionnent l'existant + l'ajout).
--    Périmètre assumé :
--      • UPDATE OF "historique" uniquement (les autres colonnes restent
--        modifiables) ; la suppression de la LIGNE (DELETE) n'est pas bloquée
--        — aucune route applicative ne supprime de dossier, les scripts de
--        recette et de maintenance en ont besoin ;
--      • échappatoire d'EXPLOITATION transactionnelle (scripts de maintenance
--        comme repartir-2026 : décalage de dates de démonstration) :
--          SELECT set_config('app.historique_bypass', 'on', true);
--        valable uniquement pour la transaction qui la pose ; l'application
--        n'y recourt jamais ; chaque usage est journalisé par RAISE NOTICE ;
--      • historique non-JSON ou non-tableau : mise à jour rejetée (fail-closed,
--        une telle ligne est déjà anormale et doit être réparée par
--        l'exploitation : SELECT id FROM "Dossier"
--        WHERE "historique" IS NOT NULL AND ("historique" = ''
--           OR jsonb_typeof("historique"::jsonb) <> 'array');).
CREATE OR REPLACE FUNCTION protection_historique_dossier() RETURNS trigger AS $$
DECLARE
  ancien jsonb;
  nouveau jsonb;
BEGIN
  IF COALESCE(current_setting('app.historique_bypass', true), 'off') = 'on' THEN
    RAISE NOTICE 'DOSSIER_HISTORIQUE_BYPASS : réécriture autorisée par le contexte d''exploitation (dossier %)', OLD."id";
    RETURN NEW;
  END IF;
  ancien  := COALESCE(NULLIF(OLD."historique", ''), '[]')::jsonb;
  nouveau := COALESCE(NULLIF(NEW."historique", ''), '[]')::jsonb;
  IF jsonb_typeof(ancien) <> 'array' OR jsonb_typeof(nouveau) <> 'array' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = format('DOSSIER_HISTORIQUE_IMMUTABLE : historique non-tableau — réécriture refusée (dossier %s)', OLD."id");
  END IF;
  -- Append-only : toute entrée ancienne doit subsister dans la nouvelle liste
  -- (au sens de l'inclusion jsonb, ordre indépendant) et le nombre d'entrées
  -- ne peut pas diminuer.
  IF NOT (nouveau @> ancien)
     OR jsonb_array_length(nouveau) < jsonb_array_length(ancien) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = format('DOSSIER_HISTORIQUE_IMMUTABLE : la suppression ou la modification d''un événement existant est interdite (dossier %s) — l''historique est append-only, ajoutez une nouvelle entrée au lieu de réécrire', OLD."id");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_historique_dossier_append_only ON "Dossier";
CREATE TRIGGER trg_historique_dossier_append_only
  BEFORE UPDATE OF "historique" ON "Dossier"
  FOR EACH ROW
  EXECUTE FUNCTION protection_historique_dossier();

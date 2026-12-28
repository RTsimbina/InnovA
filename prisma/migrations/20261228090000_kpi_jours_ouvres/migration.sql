-- Module KPI — bascule des délais cibles en JOURS OUVRES (28/12/2026).
-- MIGRATION STRICTEMENT ADDITIVE : aucune donnée existante n'est modifiée,
-- convertie ou supprimée ; les anciennes versions d'objectifs conservent leur
-- valeur et leur unité (ère « minutes calendaires »), l'historique reste
-- intact et les performances passées restent évaluées selon l'objectif
-- applicable à leur période respective.
--
-- 1) ObjectifDelai : les deux ères de mesure coexistent en base.
--    - delaiMinutes devient optionnel (era historique, inchangée pour les
--      lignes existantes) ;
--    - delaiJoursOuvres (ère actuelle) est ajouté ;
--    - CHECK : exactement une des deux colonnes est renseignée.
-- 2) CalendrierKpi : calendrier de travail configurable (singleton) — jours
--    de la semaine travaillés + minutes ouvrées d'une journée complète.
-- 3) JourFerie : jours fériés exclus du temps ouvré (désactivables, pas de
--    suppression — l'historique est conservé).

ALTER TABLE "ObjectifDelai" ALTER COLUMN "delaiMinutes" DROP NOT NULL;
ALTER TABLE "ObjectifDelai" ADD COLUMN "delaiJoursOuvres" DOUBLE PRECISION;
ALTER TABLE "ObjectifDelai" ADD CONSTRAINT "objectifdelai_unite_objectif_check"
  CHECK (
    (("delaiMinutes" IS NOT NULL)::int + ("delaiJoursOuvres" IS NOT NULL)::int) = 1
  );

CREATE TABLE "CalendrierKpi" (
    "id" TEXT NOT NULL DEFAULT 'calendrier-kpi',
    "joursTravailles" TEXT NOT NULL DEFAULT '1,2,3,4,5',
    "minutesParJourOuvre" INTEGER NOT NULL DEFAULT 480,
    "modifieParId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendrierKpi_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "JourFerie" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "libelle" TEXT NOT NULL,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "creeParId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JourFerie_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "JourFerie_date_key" ON "JourFerie"("date");
CREATE INDEX "JourFerie_actif_date_idx" ON "JourFerie"("actif", "date");

ALTER TABLE "CalendrierKpi" ADD CONSTRAINT "CalendrierKpi_modifieParId_fkey" FOREIGN KEY ("modifieParId") REFERENCES "Utilisateur"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "JourFerie" ADD CONSTRAINT "JourFerie_creeParId_fkey" FOREIGN KEY ("creeParId") REFERENCES "Utilisateur"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Ligne singleton du calendrier : créé si absent (idempotent).
INSERT INTO "CalendrierKpi" ("id", "updatedAt")
VALUES ('calendrier-kpi', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

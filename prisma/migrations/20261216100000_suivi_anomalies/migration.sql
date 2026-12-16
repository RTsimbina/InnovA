-- ─── Audit 16/12/2026 — Suivi des anomalies à régulariser ────────────────────
-- Une ligne Anomalie par contrôle détecté sur un dossier (unicité dossier+type :
-- la détection idempotente ne crée jamais de doublon). Le journal de
-- régularisation AnomalieEvenement est APPEND-ONLY (trigger ci-dessous) :
-- toute correction, décision ou validation est tracée et ne peut plus être
-- réécrite — même règle de conservation que l'historique des dossiers.

-- CreateTable
CREATE TABLE "Anomalie" (
    "id" TEXT NOT NULL,
    "dossierId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "serviceResponsable" TEXT NOT NULL,
    "priorite" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "etat" TEXT NOT NULL DEFAULT 'A_TRAITER',
    "detecteLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "prisEnChargeLe" TIMESTAMP(3),
    "prisEnChargeParId" TEXT,
    "prisEnChargeParNom" TEXT,
    "correction" TEXT,
    "justificatif" TEXT,
    "commentaire" TEXT,
    "decisionDirection" TEXT,
    "derogationParId" TEXT,
    "derogationParNom" TEXT,
    "derogationLe" TIMESTAMP(3),
    "derogationJustification" TEXT,
    "clotureLe" TIMESTAMP(3),
    "clotureParId" TEXT,
    "clotureParNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Anomalie_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnomalieEvenement" (
    "id" TEXT NOT NULL,
    "anomalieId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "ancienEtat" TEXT,
    "nouvelEtat" TEXT,
    "detail" TEXT,
    "utilisateurId" TEXT,
    "utilisateurNom" TEXT,
    "roleUtilisateur" TEXT,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnomalieEvenement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Anomalie_dossierId_type_key" ON "Anomalie"("dossierId", "type");
CREATE INDEX "Anomalie_serviceResponsable_etat_idx" ON "Anomalie"("serviceResponsable", "etat");
CREATE INDEX "Anomalie_etat_idx" ON "Anomalie"("etat");
CREATE INDEX "Anomalie_dossierId_idx" ON "Anomalie"("dossierId");
CREATE INDEX "AnomalieEvenement_anomalieId_date_idx" ON "AnomalieEvenement"("anomalieId", "date");

-- AddForeignKey
ALTER TABLE "Anomalie" ADD CONSTRAINT "Anomalie_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "Dossier"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AnomalieEvenement" ADD CONSTRAINT "AnomalieEvenement_anomalieId_fkey" FOREIGN KEY ("anomalieId") REFERENCES "Anomalie"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Journal append-only : même discipline que l'historique des dossiers ────
-- (cf. protection_historique_dossier, migration 20261215150000) : la
-- modification ou la suppression d'un événement de régularisation est
-- interdite ; un bypass par contexte d'exploitation (app.historique_bypass)
-- reste disponible pour les procédures d'exploitation légitimes.
CREATE OR REPLACE FUNCTION protection_anomalie_evenement() RETURNS trigger AS $$
BEGIN
  IF COALESCE(current_setting('app.historique_bypass', true), 'off') = 'on' THEN
    RAISE NOTICE 'ANOMALIE_JOURNAL_BYPASS : réécriture autorisée par le contexte d''exploitation';
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = 'P0001',
    MESSAGE = 'ANOMALIE_JOURNAL_IMMUTABLE : le journal de régularisation est append-only — ajoutez un nouvel événement au lieu de modifier ou supprimer un événement existant';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_anomalie_evenement_append_only ON "AnomalieEvenement";
CREATE TRIGGER trg_anomalie_evenement_append_only
  BEFORE UPDATE OR DELETE ON "AnomalieEvenement"
  FOR EACH ROW
  EXECUTE FUNCTION protection_anomalie_evenement();

-- TRUNCATE ne passe pas par les triggers row-level : barrière statement-level
-- (même couverture que le journal d'audit, migration 20261117090000).
CREATE OR REPLACE FUNCTION refuser_truncate_anomalie_evenement() RETURNS trigger AS $$
BEGIN
  IF COALESCE(current_setting('app.historique_bypass', true), 'off') = 'on' THEN
    RAISE NOTICE 'ANOMALIE_JOURNAL_BYPASS : TRUNCATE autorisé par le contexte d''exploitation';
    RETURN NULL;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = 'P0001',
    MESSAGE = 'ANOMALIE_JOURNAL_IMMUTABLE : TRUNCATE interdit sur le journal de régularisation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_anomalie_evenement_no_truncate ON "AnomalieEvenement";
CREATE TRIGGER trg_anomalie_evenement_no_truncate
  BEFORE TRUNCATE ON "AnomalieEvenement"
  FOR STATEMENT
  EXECUTE FUNCTION refuser_truncate_anomalie_evenement();

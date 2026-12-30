-- ─── Service de messagerie (30/12/2026) — migration 100 % additive ──────────
-- Neon = centre de gestion des notifications et des files d'attente ;
-- GitHub Actions = exécution des traitements automatiques ; deux
-- infrastructures SMTP (Postfix InnovA + serveur de messagerie de
-- l'entreprise) administrables sans modification du code source.
-- Aucune donnée existante n'est modifiée ni supprimée.

-- ── 1. Infrastructures de livraison (2 serveurs administrés) ─────────────────
CREATE TABLE "ServeurSmtp" (
    "id" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "hote" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "securite" TEXT NOT NULL DEFAULT 'STARTTLS',
    "utilisateur" TEXT,
    "motDePasse" TEXT,
    "emailExpediteur" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "statutSante" TEXT NOT NULL DEFAULT 'INCONNU',
    "derniereVerification" TIMESTAMP(3),
    "latenceMs" INTEGER,
    "verificationsEchouees" INTEGER NOT NULL DEFAULT 0,
    "derniereErreurVerif" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServeurSmtp_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ServeurSmtp_nom_key" ON "ServeurSmtp"("nom");

-- ── 2. Configuration centrale (singleton) ────────────────────────────────────
CREATE TABLE "ConfigurationMessagerie" (
    "id" TEXT NOT NULL DEFAULT 'messagerie',
    "modeLivraison" TEXT NOT NULL DEFAULT 'PRINCIPAL_SECOURS',
    "serveurPrincipalId" TEXT,
    "serveurSecoursId" TEXT,
    "basculeAutoSecours" BOOLEAN NOT NULL DEFAULT true,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "relanceApresHeures" INTEGER NOT NULL DEFAULT 24,
    "destinatairesAdministration" TEXT NOT NULL DEFAULT '[]',
    "majParId" TEXT,
    "majParNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConfigurationMessagerie_pkey" PRIMARY KEY ("id")
);

-- ── 3. Rapports et alertes des workers GitHub Actions ────────────────────────
CREATE TABLE "RapportMessagerie" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "dateRapport" TIMESTAMP(3) NOT NULL,
    "contenu" TEXT NOT NULL DEFAULT '{}',
    "totalEnvoyes" INTEGER NOT NULL DEFAULT 0,
    "totalEchecs" INTEGER NOT NULL DEFAULT 0,
    "totalEnAttente" INTEGER NOT NULL DEFAULT 0,
    "totalIncertain" INTEGER NOT NULL DEFAULT 0,
    "emailEnfile" BOOLEAN NOT NULL DEFAULT false,
    "destinataires" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RapportMessagerie_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RapportMessagerie_type_dateRapport_idx" ON "RapportMessagerie"("type", "dateRapport");
CREATE INDEX "RapportMessagerie_dateRapport_idx" ON "RapportMessagerie"("dateRapport");

-- ── 4. Extensions additives de CourrielSortant (file d'attente existante) ────
-- Serveur utilisé à la dernière tentative + état INCERTAIN (anti-doublon)
-- + clé d'idempotence métier.
ALTER TABLE "CourrielSortant" ADD COLUMN "serveurSmtpId" TEXT;
ALTER TABLE "CourrielSortant" ADD COLUMN "incertainDepuis" TIMESTAMP(3);
ALTER TABLE "CourrielSortant" ADD COLUMN "cleIdempotence" TEXT;

CREATE INDEX "CourrielSortant_serveurSmtpId_idx" ON "CourrielSortant"("serveurSmtpId");
CREATE UNIQUE INDEX "CourrielSortant_cleIdempotence_key" ON "CourrielSortant"("cleIdempotence");

DO $$ BEGIN
    ALTER TABLE "CourrielSortant" ADD CONSTRAINT "CourrielSortant_serveurSmtpId_fkey"
        FOREIGN KEY ("serveurSmtpId") REFERENCES "ServeurSmtp"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- ── 5. Extensions additives de Notification (centre de notifications) ────────
-- Catégorie, priorité et archivage : les valeurs par défaut classent toutes
-- les notifications existantes comme DOSSIER / NORMALE / non archivées.
ALTER TABLE "Notification" ADD COLUMN "categorie" TEXT NOT NULL DEFAULT 'DOSSIER';
ALTER TABLE "Notification" ADD COLUMN "priorite" TEXT NOT NULL DEFAULT 'NORMALE';
ALTER TABLE "Notification" ADD COLUMN "archivee" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Notification" ADD COLUMN "archiveeLe" TIMESTAMP(3);
ALTER TABLE "Notification" ADD COLUMN "relanceeLe" TIMESTAMP(3);

CREATE INDEX "Notification_destinataireId_archivee_idx" ON "Notification"("destinataireId", "archivee");

// ─── Audit 16/12/2026 — Détection SQL des anomalies à régulariser ────────────
// Source unique de la détection : utilisée par les contrôles de cohérence
// (ADMINISTRATEUR) pour alimenter la table Anomalie, et réexécutable en
// exploitation. La requête est IDEMPOTENTE côté appelant : l'INSERT utilise
// ON CONFLICT ("dossierId","type") DO NOTHING — aucune ligne déjà travaillée
// n'est réinitialisée, aucun doublon n'est créé (contrainte unique).
// Invariant du mandat : une anomalie détectée sur les données réelles est
// créée TELLE QUELLE ; rien n'est « réparé » ici — la correction est un acte
// humain tracé dans le journal de régularisation.

export const SQL_DETECTION_ANOMALIES = `
WITH ref(type, service, priorite, detail) AS (
  VALUES
    ('BENEF_ABSENT_REFERENTIEL', 'ACCUEIL', 'MOYENNE',
     'Le bénéficiaire saisi ne figure pas dans le référentiel assurés alors que le dossier pointe vers une fiche liée — vérifier l''identité réelle et confirmer, rattacher ou corriger la saisie.'),
    ('PIECES_DECLAREES_ABSENTES', 'ACCUEIL', 'MOYENNE',
     'Des pièces sont déclarées à la réception mais aucun justificatif n''est enregistré — déposer les pièces réelles via l''upload du dossier, ou noter la vérification / non-applicabilité / impossibilité.'),
    ('DEMANDE_RD_MANQUANTE', 'ACCUEIL', 'MOYENNE',
     'Dossier de remboursement assuré sans référence de demande — saisir la référence réelle depuis les documents sources (doublons refusés), ou signaler l''impossibilité.'),
    ('EN_PAIEMENT_SANS_RAPPROCHEMENT', 'COMPTABILITE', 'HAUTE',
     'Dossier engagé EN_PAIEMENT sans rapprochement confirmé — Comptabilité saisit les montants, la Direction arbitre (confirmation, écart constaté ou dérogation justifiée). Statut du dossier inchangé tant que l''arbitrage n''est pas posé.'),
    ('SOURCE_ISA_SANS_MONTANT', 'COMPTABILITE', 'MOYENNE',
     'Dossier marqué source ISA mais montantISA non renseigné — retrouver le montant dans les documents sources et le saisir tel quel (jamais 0 ni estimé), ou signaler l''impossibilité.'),
    ('SOURCE_SAGE_SANS_MONTANT', 'COMPTABILITE', 'MOYENNE',
     'Dossier marqué source SAGE/import-suivi mais montantCompta non renseigné — retrouver le montant dans les documents sources et le saisir tel quel (jamais 0 ni estimé), ou signaler l''impossibilité.'),
    ('PAYE_VALIDE_DIVERGENTS', 'COMPTABILITE', 'BASSE',
     'Écart constaté entre montantPaye et montantValide — Comptabilité confirme le montant réellement réglé en commentaire. AUCUNE modification de montant sans justification et autorisation (dossier PAYÉ vérifié).'),
    ('STATUT_DIVERGENT_HISTORIQUE', 'AUDIT', 'HAUTE',
     'Dossier REJETE dont l''historique s''arrête à REÇU — la date, l''auteur et le motif du rejet sont inconnus. Ne rien inventer : reconstituer uniquement sur preuve externe (identifiée comme reconstitution), sinon constater l''irrécupérabilité.'),
    ('HISTO_NON_CHRONO', 'AUDIT', 'MOYENNE',
     'Événements non chronologiques dans l''historique d''origine — l''historique étant append-only, aucune réécriture n''est possible : constater après vérification.'),
    ('GEST_TECHNIQUE_NON_IDENTIFIE', 'TECHNIQUE', 'HAUTE',
     'L''historique mentionne une intervention technique mais le gestionnaire n''est pas identifiable dans les données — attribution manuelle par le Responsable du service Technique UNIQUEMENT si l''identité est confirmée ; sinon conserver « GESTIONNAIRE HISTORIQUE NON IDENTIFIÉ ».')
),
detect(dossierId, type) AS (
  -- Bénéficiaire saisi (normalisé) sans correspondance dans TOUT le référentiel
  SELECT d."id", 'BENEF_ABSENT_REFERENTIEL'
  FROM "Dossier" d
  WHERE NOT EXISTS (
    SELECT 1 FROM "Assure" a
    WHERE lower(translate(regexp_replace(trim(a."nom" || ' ' || coalesce(a."prenom", '')), '\\s+', ' ', 'g'),
                          'àâäãéèêëîïíôöõùûüçñ', 'aaaeeeeiiiioooouuucn'))
          = lower(translate(regexp_replace(trim(d."beneficiaire"), '\\s+', ' ', 'g'),
                            'àâäãéèêëîïíôöõùûüçñ', 'aaaeeeeiiiioooouuucn'))
  )
  UNION ALL
  -- Pièces déclarées sans aucun justificatif réel enregistré
  SELECT d."id", 'PIECES_DECLAREES_ABSENTES'
  FROM "Dossier" d
  WHERE d."nombrePiecesDeclare" > 0
    AND NOT EXISTS (SELECT 1 FROM "Justificatif" j WHERE j."dossierId" = d."id")
  UNION ALL
  -- Flux RD sans référence de demande
  SELECT d."id", 'DEMANDE_RD_MANQUANTE'
  FROM "Dossier" d
  WHERE d."categorieDossier" = 'REMBOURSEMENT_ASSURE' AND d."numeroDemande" IS NULL
  UNION ALL
  -- EN_PAIEMENT sans rapprochement ISA × Comptabilité confirmé
  SELECT d."id", 'EN_PAIEMENT_SANS_RAPPROCHEMENT'
  FROM "Dossier" d
  WHERE d."statut" = 'EN_PAIEMENT'
    AND (d."montantISA" IS NULL OR d."montantCompta" IS NULL OR d."dateRapprochement" IS NULL)
  UNION ALL
  -- Source ISA sans montant d'import
  SELECT d."id", 'SOURCE_ISA_SANS_MONTANT'
  FROM "Dossier" d
  WHERE d."source" = 'ISA' AND d."montantISA" IS NULL
  UNION ALL
  -- Source SAGE/import-suivi sans montant comptable
  SELECT d."id", 'SOURCE_SAGE_SANS_MONTANT'
  FROM "Dossier" d
  WHERE d."source" = 'SAGE' AND d."montantCompta" IS NULL
  UNION ALL
  -- PAYÉ : montant réglé ≠ montant validé (confirmation comptable, sans modification)
  SELECT d."id", 'PAYE_VALIDE_DIVERGENTS'
  FROM "Dossier" d
  WHERE d."statut" = 'PAYE' AND d."montantPaye" IS NOT NULL AND d."montantValide" IS NOT NULL
    AND d."montantPaye" <> d."montantValide"
  UNION ALL
  -- REJETÉ dont le dernier événement historique est REÇU (rejet jamais journalisé)
  SELECT d."id", 'STATUT_DIVERGENT_HISTORIQUE'
  FROM "Dossier" d
  CROSS JOIN LATERAL (
    SELECT je->>'statut' AS st
    FROM jsonb_array_elements(d."historique"::jsonb) WITH ORDINALITY AS t(je, ord)
    ORDER BY t.ord DESC LIMIT 1
  ) dernier
  WHERE dernier.st IS NOT NULL AND dernier.st <> d."statut"
    AND NOT (d."statut" = 'EN_PAIEMENT' AND dernier.st = 'EN_COMPTABILITE')
  UNION ALL
  -- Historique d'origine non chronologique (append-only : non réécritable)
  SELECT d."id", 'HISTO_NON_CHRONO'
  FROM "Dossier" d
  WHERE EXISTS (
    SELECT 1 FROM (
      SELECT (je->>'date')::timestamptz AS dt,
             lag((je->>'date')::timestamptz) OVER (ORDER BY t.ord) AS prev
      FROM jsonb_array_elements(d."historique"::jsonb) WITH ORDINALITY AS t(je, ord)
      WHERE (je->>'date') IS NOT NULL
    ) h
    WHERE h.prev IS NOT NULL AND h.dt IS NOT NULL AND h.dt < h.prev
  )
  UNION ALL
  -- Intervention technique dans l'historique sans gestionnaire identifiable
  -- (aucun dossier aujourd'hui — catégorie réservée aux cas futurs ; aucune
  -- attribution automatique n'est faite : 0 ligne = 0 attribution)
  SELECT d."id", 'GEST_TECHNIQUE_NON_IDENTIFIE'
  FROM "Dossier" d
  WHERE d."historique"::jsonb @> '[{"statut":"VALIDE"}]' AND d."gestionnaireTechniqueId" IS NULL
)
SELECT c.dossierid AS "dossierId", c.type AS "type",
       r.service AS "serviceResponsable", r.priorite AS "priorite", r.detail AS "detail"
FROM detect c
JOIN ref r ON r.type = c.type
ORDER BY c.type, c.dossierid
`;

// Verrouillage local : données de recette pour le smoke test HTTP des 3 règles.
// Exécution : node scripts/seed-recette-3-regles.mjs
const { Client } = require('pg');
const bcrypt = require('bcryptjs');

const URL = process.env.DATABASE_URL_RECETTE_LOCAL ?? 'postgresql://postgres:local-dev-only@127.0.0.1:5433/suivi_recette';
const PWD = 'Recette@2026';

(async () => {
  const hash = bcrypt.hashSync(PWD, 10);
  const c = new Client({ connectionString: URL });
  await c.connect();

  const comptes = [
    ['recette.rs@innova.mg', 'Responsable Recette', 'RESPONSABLE_SERVICE', 'TECHNIQUE'],
    ['recette.compta@innova.mg', 'Compta Recette', 'COMPTABILITE', null],
    ['recette.dg@innova.mg', 'DG Recette', 'DIRECTION_GENERALE', null],
    ['recette.tech@innova.mg', 'Tech Recette', 'TECHNIQUE', null],
    ['recette.tech2@innova.mg', 'Tech2 Recette', 'TECHNIQUE', null],
    ['recette.admin@innova.mg', 'Admin Recette', 'ADMINISTRATEUR', null],
    ['recette.accueil@innova.mg', 'Accueil Recette', 'ACCUEIL', null],
  ];
  for (const [email, nom, role, service] of comptes) {
    await c.query(
      `INSERT INTO "Utilisateur" (id, email, nom, password, role, "serviceResponsable", actif, "sessionVersion", "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, true, 1, now(), now())
       ON CONFLICT (email) DO UPDATE SET password = EXCLUDED.password, role = EXCLUDED.role,
         "serviceResponsable" = EXCLUDED."serviceResponsable", actif = true`,
      [email, nom, hash, role, service]
    );
  }

  // Société + contrat (pour l'API contrats) + dossier VALIDE assigné à tech1.
  const soc = await c.query(
    `INSERT INTO "Societe" (id, nom, "nomNormalise", adresse, telephone, email, actif)
     VALUES (gen_random_uuid(), 'Société Recette 3R', 'SOCIÉTÉ RECETTE 3R', 'Antananarivo', '0340000000', 'recette3r@example.mg', true)
     ON CONFLICT DO NOTHING
     RETURNING id`
  ).catch(async () => {
    // colonnes différentes : insertion minimale
    return c.query(
      `INSERT INTO "Societe" (id, nom, actif) VALUES (gen_random_uuid(), 'Société Recette 3R', true) RETURNING id`);
  });
  let societeId;
  if (soc.rows.length > 0) {
    societeId = soc.rows[0].id;
  } else {
    const existante = await c.query(`SELECT id FROM "Societe" WHERE nom = 'Société Recette 3R' LIMIT 1`);
    societeId = existante.rows[0].id;
  }
  console.log('societeId =', societeId);

  await c.query(
    `INSERT INTO "Contrat" (id, "societeId", reference, "budgetAnnuel", "dateDebut", "dateFin", statut, "createdAt", "updatedAt")
     VALUES (gen_random_uuid(), $1, 'RECETTE-3R-001', 10000000, '2026-01-01', '2026-12-31', 'ACTIF', now(), now())
     ON CONFLICT DO NOTHING`, [societeId]);

  const tech = await c.query(`SELECT id FROM "Utilisateur" WHERE email = 'recette.tech@innova.mg'`);
  const tech2 = await c.query(`SELECT id FROM "Utilisateur" WHERE email = 'recette.tech2@innova.mg'`);
  const compta = await c.query(`SELECT id FROM "Utilisateur" WHERE email = 'recette.compta@innova.mg'`);
  const admin = await c.query(`SELECT id FROM "Utilisateur" WHERE email = 'recette.admin@innova.mg'`);

  // Dossier VALIDE assigné au TECHNIQUE n°1 (verrou nominatif) ; le dossier
  // appartient à la société et porte un historique JSON minimal.
  await c.query(
    `INSERT INTO "Dossier" (id, "societeId", "numeroDossier", beneficiaire, "typeDossier", statut, "dateReception",
        "montantReclame", "montantEligible", historique, "techniqueAssigneeId", "gestnaireAccueilId", "createdAt", "updatedAt")
     VALUES (gen_random_uuid(), $1, 'REC-2026-3R-001', 'Bénéficiaire Recette', 'TP', 'VALIDE', now(),
        100000, 90000, $2, $3, $4, now(), now())
     ON CONFLICT DO NOTHING`,
    [societeId, JSON.stringify([{ date: new Date().toISOString(), statut: 'RECU', commentaire: 'Seed recette' }]), tech.rows[0].id, admin.rows[0].id]
  ).catch(async (e) => {
    console.log('insert dossier simple:', e.message.split('\n')[0]);
    await c.query(
      `INSERT INTO "Dossier" (id, "societeId", "numeroDossier", beneficiaire, "typeDossier", statut, "dateReception",
          "montantReclame", historique, "techniqueAssigneeId", "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), $1, 'REC-2026-3R-001', 'Bénéficiaire Recette', 'TP', 'VALIDE', now(),
          100000, $2, $3, now(), now())
       ON CONFLICT DO NOTHING`,
      [societeId, JSON.stringify([{ date: new Date().toISOString(), statut: 'RECU', commentaire: 'Seed recette' }]), tech.rows[0].id]
    );
  });

  // Dossier RECU (pour la transmission ACCUEIL) — sans assignation.
  await c.query(
    `INSERT INTO "Dossier" (id, "societeId", "numeroDossier", beneficiaire, "typeDossier", statut, "dateReception",
        "montantReclame", historique, "createdAt", "updatedAt")
     VALUES (gen_random_uuid(), $1, 'REC-2026-3R-002', 'Bénéficiaire Recette 2', 'RD', 'RECU', now(),
        50000, $2, now(), now())
     ON CONFLICT DO NOTHING`,
    [societeId, JSON.stringify([{ date: new Date().toISOString(), statut: 'RECU', commentaire: 'Seed recette 2' }])]
  ).catch(async () => {
    await c.query(
      `INSERT INTO "Dossier" (id, "societeId", "numeroDossier", beneficiaire, "typeDossier", statut, "dateReception", "montantReclame", historique, "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), $1, 'REC-2026-3R-002B', 'Bénéficiaire Recette 2B', 'RD', 'RECU', now(), 50000, $2, now(), now())`,
      [societeId, JSON.stringify([{ date: new Date().toISOString(), statut: 'RECU', commentaire: 'Seed' }])]
    );
  });

  const dossiers = await c.query(`SELECT "numeroDossier", statut, "techniqueAssigneeId" FROM "Dossier" ORDER BY "numeroDossier"`);
  console.log('dossiers:', dossiers.rows);
  const users = await c.query(`SELECT email, role, "serviceResponsable" FROM "Utilisateur" WHERE email LIKE 'recette.%' ORDER BY email`);
  console.log('comptes:', users.rows);
  await c.end();
  console.log('MOT DE PASSE TEST:', PWD);
})();

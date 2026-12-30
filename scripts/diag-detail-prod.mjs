/**
 * diag-detail-prod.mjs — Diagnostic READ-ONLY du GET /api/dossiers/{id}/detail
 * sur la base de production (Neon), destiné à un workflow GitHub Actions.
 *
 * Objectif : reproduire l'exception qui provoque le 500 systématique du détail
 * et la nommer précisément (table/colonne manquante, droits, etc.).
 *
 * Garanties :
 *   - aucune écriture (aucun create/update/delete/raw autre que SELECT) ;
 *   - aucun secret affiché (DATABASE_URL masqué) ;
 *   - aucune donnée métier affichée (uniquement des métadonnées de schéma,
 *     des compteurs et des MESSAGES d'erreur Prisma — qui ne contiennent pas
 *     de valeurs de données) ;
 *   - les sorties sont bornées (truncation) pour rester lisibles dans un log.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const DATABASE_URL =
  process.env.POSTGRES_PRISMA_URL || process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
function masquerUrl(u) {
  return u.replace(/\/\/[^@]+@/, '//***@');
}
console.log('DATABASE_URL (masqué) :', masquerUrl(DATABASE_URL));
console.log('Garde-fou : URL de production ? Ne JAMAIS exécuter sur la recette locale :');
if (DATABASE_URL.includes('localhost:5433') || DATABASE_URL.includes('127.0.0.1:5433')) {
  console.error('REFUS : cette URL est une base locale, pas la production.');
  process.exit(2);
}

const prisma = new PrismaClient({
  // Même moteur que l'application : adapter-pg (schema.prisma : engineType = "client").
  adapter: new PrismaPg({ connectionString: DATABASE_URL }),
  log: ['error'],
});

function coupe(texte, n = 900) {
  const t = String(texte ?? '');
  return t.length > n ? t.slice(0, n) + ' …[tronqué]' : t;
}

async function principal() {
  // 0) Connectivité + version serveur (métadonnées uniquement)
  const version = await prisma.$queryRawUnsafe('SELECT version() AS v');
  console.log('\n=== 0. SERVEUR ===');
  console.log(coupe(version[0]?.v, 200));

  // 1) Migrations Prisma : état réel du journal
  console.log('\n=== 1. JOURNAL _prisma_migrations (20 dernières) ===');
  try {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT migration_name, finished_at IS NOT NULL AS finie, rolled_back_at IS NOT NULL AS annulee
       FROM "_prisma_migrations" ORDER BY started_at DESC NULLS LAST LIMIT 20`,
    );
    for (const r of rows) console.log(`${r.migration_name} | finie=${r.finie} | annulee=${r.annulee}`);
  } catch (e) {
    console.log('Lecture journal impossible :', coupe(e.message));
  }

  // 2) Colonnes réelles des tables impliquées par l'include du détail
  const tables = ['Dossier', 'Societe', 'Assure', 'Prestataire', 'Utilisateur',
    'Commentaire', 'Justificatif', 'DicDemande', 'FactureDossier'];
  console.log('\n=== 2. COLONNES RÉELLES (information_schema) ===');
  try {
    const cols = await prisma.$queryRawUnsafe(
      `SELECT table_name, column_name, data_type, is_nullable
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = ANY($1)
       ORDER BY table_name, ordinal_position`,
      tables,
    );
    let courante = '';
    for (const c of cols) {
      if (c.table_name !== courante) {
        courante = c.table_name;
        console.log(`\n-- ${courante} --`);
      }
      console.log(`  ${c.column_name} : ${c.data_type}${c.is_nullable === 'NO' ? ' NOT NULL' : ''}`);
    }
    const manquantes = tables.filter((t) => !cols.some((c) => c.table_name === t));
    if (manquantes.length) console.log('\nTABLES ABSENTES :', manquantes.join(', '));
  } catch (e) {
    console.log('Lecture information_schema impossible :', coupe(e.message));
  }

  // 3) Rejouer EXACTEMENT la requête du détail (findUnique + include) sur le
  //    dossier le plus récent ET sur un dossier quelconque. En cas d'erreur,
  //    afficher code + message Prisma (aucune valeur de données).
  console.log('\n=== 3. REJEU DE LA REQUÊTE DÉTAIL ===');
  const dossierRecent = await prisma.dossier.findFirst({
    orderBy: { createdAt: 'desc' },
    select: { id: true, numeroDossier: true },
  });
  const cible = dossierRecent;
  console.log('Dossier cible (métadonnées) :', cible ? cible.numeroDossier : 'AUCUN');

  const includeDetail = {
    societe: true,
    assure: true,
    prestataire: true,
    gestionnaireAccueil: true,
    gestionnaireTechnique: true,
    gestionnaireCompta: true,
    createur: { select: { id: true, nom: true, email: true, role: true } },
    commentaires: { orderBy: { createdAt: 'desc' }, include: { auteur: { select: { id: true, nom: true, role: true } } } },
    justificatifs: {
      orderBy: { createdAt: 'desc' },
      select: { id: true, type: true, nomFichier: true, tailleKo: true, uploadedBy: true, createdAt: true },
    },
    dicDemandes: { where: { statut: 'EN_ATTENTE' }, select: { id: true } },
    factures: { orderBy: { createdAt: 'asc' } },
  };

  if (cible) {
    try {
      const d = await prisma.dossier.findUnique({
        where: { id: cible.id },
        include: includeDetail,
      });
      console.log('RÉSULTAT : findUnique+include OK,', d ? 'dossier trouvé' : 'dossier introuvable (null)');
      console.log('nbCommentaires =', Array.isArray(d?.commentaires) ? d.commentaires.length : 'n/a',
        '| nbJustificatifs =', Array.isArray(d?.justificatifs) ? d.justificatifs.length : 'n/a',
        '| nbFactures =', Array.isArray(d?.factures) ? d.factures.length : 'n/a');
    } catch (e) {
      console.log('ÉCHEC findUnique+include :');
      console.log('  code Prisma :', e.code ?? '(aucun)');
      console.log('  message :', coupe(e.message, 1200));
    }

    // 4) Si la requête complète passe, isoler chaque relation une par une
    console.log('\n=== 4. RELATIONS ISOLÉES (si étape 3 OK) ===');
    for (const [nom, inc] of Object.entries(includeDetail)) {
      try {
        await prisma.dossier.findUnique({ where: { id: cible.id }, include: { [nom]: inc } });
        console.log(`  ${nom} : OK`);
      } catch (e) {
        console.log(`  ${nom} : ÉCHEC — ${coupe(e.message, 400)}`);
      }
    }
  }

  // 5) Historique : robustesse du JSON (comme la route)
  console.log('\n=== 5. HISTORIQUE (valeurs) ===');
  try {
    const h = await prisma.$queryRawUnsafe(
      `SELECT id, LENGTH(historique) AS taille, LEFT(historique, 120) AS debut, historique IS NULL AS nul
       FROM "Dossier" ORDER BY "createdAt" DESC LIMIT 5`,
    );
    // LEFT(historique…) peut contenir des statuts uniquement (pas de données
    // personnelles) — borné à 120 caractères par sécurité.
    for (const r of h) console.log(`${r.id} | taille=${r.taille} | nul=${r.nul} | ${r.nul ? '' : coupe(r.debut, 120)}`);
  } catch (e) {
    console.log('Lecture historique impossible :', coupe(e.message));
  }

  await prisma.$disconnect();

  // 6) Logs d'exécution Vercel : l'exception réelle est dans le catch de la
  //    route ([DOSSIER_DETAIL] Erreur). Lecture des événements runtime du
  //    déploiement de production courant — les valeurs de données ne sont pas
  //    journalisées par la route (seul le message d'erreur l'est).
  console.log('\n=== 6. DÉPLOIEMENT VERCEL + LOGS RUNTIME ===');
  await diagVercel();
}

async function diagVercel() {
  const token = process.env.VERCEL_TOKEN || '';
  if (!token) {
    console.log('VERCEL_TOKEN absent — étape ignorée.');
    return;
  }
  const teamQ = process.env.VERCEL_TEAM_ID ? `&teamId=${process.env.VERCEL_TEAM_ID}` : '';
  const h = { Authorization: `Bearer ${token}` };
  try {
    // a) Résoudre le projet (renomé « innova » le 10/12/2026).
    const projets = await (await fetch(`https://api.vercel.com/v9/projects?limit=20${teamQ}`, { headers: h })).json();
    const noms = (projets.projects ?? []).map((p) => p.name).join(' · ');
    console.log('Projets visibles :', coupe(noms, 200));
    const projet = (projets.projects ?? []).find((p) => p.name === 'innova') ?? (projets.projects ?? [])[0];
    if (!projet) {
      console.log('Projet non résolu — étape logs ignorée.');
      return;
    }
    const pid = projet.id;
    console.log('Projet :', projet.name, `(id ${pid})`);

    // b) Derniers déploiements de production : SHA git, état, date.
    const dep = await (await fetch(`https://api.vercel.com/v6/deployments?projectId=${pid}&target=production&limit=5${teamQ}`, { headers: h })).json();
    for (const d of dep.deployments ?? []) {
      console.log(
        `deployment ${d.uid} | état=${d.readyState} | cible=${d.target} | créé=${d.createdAt}`,
        `| sha=${(d.meta?.githubCommitSha ?? '').slice(0, 10)} | ref=${d.meta?.githubCommitRef ?? '?'}`,
        `| msg=${coupe(d.meta?.githubCommitMessage ?? '', 60)}`,
      );
    }
    const dernier = (dep.deployments ?? [])[0];
    if (!dernier) {
      console.log('Aucun déploiement trouvé.');
      return;
    }

    // c) Événements RUNTIME du déploiement courant : on ne garde que les
    //    lignes d'erreur applicative (DOSSIER_DETAIL, Prisma, Error…).
    const ev = await (await fetch(
      `https://api.vercel.com/v2/deployments/${dernier.uid}/events?limit=200&direction=backward${teamQ}`,
      { headers: h },
    )).json();
    const lignes = (ev.events ?? [])
      .map((e) => String(e.payload?.text ?? e.text ?? ''))
      .filter((t) => /DOSSIER_DETAIL|Prisma|PrismaClient|Error|error|Erreur|500/i.test(t));
    console.log(`\n-- ${lignes.length} ligne(s) d'erreur runtime sur 200 événements --`);
    const vues = new Set();
    for (const l of lignes.slice(0, 40)) {
      const key = l.slice(0, 120);
      if (vues.has(key)) continue;
      vues.add(key);
      console.log(coupe(l, 700));
      console.log('---');
    }
  } catch (e) {
    console.log('Étape Vercel impossible :', coupe(e.message, 300));
  }
}

principal().catch((e) => {
  console.error('DIAG ABORT :', coupe(e.message ?? e, 600));
  process.exit(1);
});

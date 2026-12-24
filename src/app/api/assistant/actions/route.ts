import { NextRequest, NextResponse } from 'next/server';
import { lireTokenSession } from '@/lib/jwt-session';
import { db } from '@/lib/db';
import { buildContext, isRoleExterne } from '@/lib/assistant/context';
import { executerQuestion } from '@/lib/assistant/engine';
import { perimetreDuContexte } from '@/lib/assistant/questions/service';
import { scopeAssure, scopeSociete, scopePrestataire } from '@/lib/assistant/questions/scope';
import { connaissanceStatut } from '@/lib/assistant/connaissances';
import { AssistantError } from '@/lib/assistant/types';
import { verifierSessionUtilisateur } from '@/lib/session-revocation';

// ─── POST /api/assistant/actions — actions ASSISTÉES (brouillons) ────────────
//
// §2.F du prompt : l'IA PRÉPARE des rapports, commentaires et propositions
// d'affectation. Elle n'écrit JAMAIS : cette route ne contient aucun create/
// update/delete métier — les brouillons sont repris par l'humain via les
// interfaces existantes (qui re-vérifient les permissions côté serveur, comme
// toujours). Réservée aux rôles internes (pare-feu : POST → 7 rôles internes).

type TypeAction = 'rapport' | 'commentaire' | 'affectation';

export async function POST(request: NextRequest) {
  try {
    const token = await lireTokenSession(request);
    if (!token) {
      return NextResponse.json({ erreur: 'Non authentifié. Veuillez vous reconnecter.' }, { status: 401 });
    }
    const session = await verifierSessionUtilisateur(db, token);
    if (!session.ok) {
      return NextResponse.json({ erreur: session.erreur }, { status: session.statut });
    }
    const ctx = buildContext(token);

    let body: { type?: unknown; questionId?: unknown; params?: unknown; dossierId?: unknown };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ erreur: 'Requête invalide.' }, { status: 400 });
    }
    const type = typeof body.type === 'string' ? body.type : '';
    if (!['rapport', 'commentaire', 'affectation'].includes(type)) {
      throw new AssistantError('Type d\u2019action assistée inconnu.');
    }

    if (type === 'rapport') {
      return NextResponse.json(await brouillonRapport(ctx, body));
    }
    if (type === 'commentaire') {
      return NextResponse.json(await brouillonCommentaire(ctx, body));
    }
    return NextResponse.json(await brouillonAffectation(ctx));
  } catch (error) {
    if (error instanceof AssistantError) {
      return NextResponse.json({ erreur: error.message }, { status: error.status });
    }
    console.error('[ACTIONS] Erreur POST :', error);
    return NextResponse.json({ erreur: 'Erreur serveur lors de la préparation du brouillon.' }, { status: 500 });
  }
}

// ─── Brouillon de rapport — à partir d'une question du catalogue ─────────────

async function brouillonRapport(ctx: ReturnType<typeof buildContext>, body: { questionId?: unknown; params?: unknown }) {
  const questionId = typeof body.questionId === 'string' ? body.questionId : '';
  if (!questionId) throw new AssistantError('Question requise pour préparer un rapport.');

  const bruts = (typeof body.params === 'object' && body.params !== null ? body.params : {}) as Record<string, unknown>;
  const parametres: Record<string, string> = {};
  for (const [k, v] of Object.entries(bruts)) {
    if (typeof v === 'string' && v.length <= 200) parametres[k] = v;
  }

  // Même chaîne de sécurité que POST /api/assistant (rôle, périmètre, params)
  const result = await executerQuestion(ctx, questionId, parametres);

  const parties: string[] = [`RAPPORT — ${result.question}`];
  if (result.periode) parties.push(`Période : ${result.periode.label} (${result.periode.du} → ${result.periode.au})`);
  parties.push('');
  parties.push(result.synthese);
  if (result.kpis?.length) {
    parties.push('');
    for (const k of result.kpis) parties.push(`- ${k.label} : ${k.valeur}`);
  }
  if (result.colonnes?.length && result.lignes?.length) {
    parties.push('');
    const enTete = result.colonnes.map((c) => c.label).join(' | ');
    parties.push(enTete);
    for (const ligne of result.lignes.slice(0, 10)) {
      parties.push(result.colonnes.map((c) => String(ligne[c.key] ?? '—')).join(' | '));
    }
    if ((result.totalLignes ?? result.lignes.length) > 10) {
      parties.push(`… (${result.totalLignes ?? result.lignes.length} lignes au total — les 10 premières seulement)`);
    }
  }
  parties.push('');
  parties.push(
    `Brouillon préparé par l'Assistant IA le ${new Date().toISOString()} (source : question ${result.questionId}). ` +
      'À relire et valider par un humain avant tout usage officiel — l\u2019assistant ne publie rien lui-même.'
  );

  return {
    type: 'rapport' as const,
    brouillon: parties.join('\n'),
    source: { questionId: result.questionId, question: result.question },
    date: new Date().toISOString(),
    confirmationHumaineRequise: true,
  };
}

// ─── Brouillon de commentaire — dossier du périmètre uniquement ──────────────

async function brouillonCommentaire(ctx: ReturnType<typeof buildContext>, body: { dossierId?: unknown }) {
  const dossierId = typeof body.dossierId === 'string' ? body.dossierId : '';
  if (!dossierId || dossierId.length > 64) throw new AssistantError('Identifiant de dossier requis.');

  // Scope identique aux questions du catalogue (isolation par rôle externe)
  let whereDossier: Record<string, unknown>;
  if (!isRoleExterne(ctx.role)) {
    whereDossier = {};
  } else if (ctx.role === 'PORTAIL_CLIENT') {
    const { ids } = await scopeAssure(ctx);
    whereDossier = { assureId: { in: ids } };
  } else if (ctx.role === 'CONTACT_ENTREPRISE') {
    whereDossier = { societeId: scopeSociete(ctx) };
  } else if (ctx.role === 'PRESTATAIRE') {
    whereDossier = { prestataireId: scopePrestataire(ctx) };
  } else {
    whereDossier = {};
  }

  const dossier = await db.dossier.findFirst({
    where: { id: dossierId, ...whereDossier },
    select: { id: true, numeroDossier: true, statut: true, dateReception: true },
  });
  if (!dossier) {
    throw new AssistantError('Dossier inconnu ou hors de votre périmètre de données.', 403);
  }

  const statut = connaissanceStatut(dossier.statut);
  const dateRec = dossier.dateReception.toISOString().slice(0, 10);
  const corps =
    `Dossier ${dossier.numeroDossier} — statut « ${statut?.label ?? dossier.statut} » (reçu le ${dateRec}). ` +
    (statut ? `${statut.description} Étape suivante : ${statut.etapeSuivante}` : '');

  return {
    type: 'commentaire' as const,
    brouillon: `Commentaire proposé pour ${dossier.numeroDossier} : « ${corps} »`,
    source: { dossierId: dossier.id, statut: dossier.statut },
    date: new Date().toISOString(),
    confirmationHumaineRequise: true,
    // L'humain confirme via l'interface du dossier (POST /api/dossiers/[id]
    // commentaires existant) — aucune écriture depuis cette route.
    etapeHumaine: 'Ouvrir le dossier, onglet commentaires, coller puis ajuster le texte et confirmer.',
  };
}

// ─── Proposition d'affectation — Responsable de service uniquement ───────────

async function brouillonAffectation(ctx: ReturnType<typeof buildContext>) {
  if (ctx.role !== 'RESPONSABLE_SERVICE') {
    throw new AssistantError('La proposition d\u2019affectation est réservée au Responsable de service.', 403);
  }
  const p = await perimetreDuContexte(ctx);
  if (!p) {
    throw new AssistantError('Aucun service associé à votre compte (périmètre non résoluble).', 403);
  }

  // Dossiers du service sans collaborateur, les plus anciens d'abord (borné)
  const dossiers = await db.dossier.findMany({
    where: { statut: { in: p.statuts }, [p.champGestionnaire]: null },
    select: { id: true, numeroDossier: true, statut: true, dateReception: true },
    orderBy: { dateReception: 'asc' },
    take: 20,
  });
  if (!dossiers.length) {
    return {
      type: 'affectation' as const,
      brouillon: 'Aucun dossier de votre service n\u2019attend d\u2019affectation.',
      propositions: [] as { dossier: string; collaborateur: string; charge: number }[],
      date: new Date().toISOString(),
      confirmationHumaineRequise: true,
    };
  }

  // Charge réelle : étapes ouvertes par collaborateur du référentiel du service
  const gestionnaires = await db.gestionnaire.findMany({
    where: { service: p.service },
    select: { id: true, nom: true },
  });
  const idsGest = gestionnaires.map((g) => g.id);
  const charges = idsGest.length
    ? await db.etapeTraitement.groupBy({
        by: ['gestionnaireId'],
        where: { gestionnaireId: { in: idsGest }, dateFin: null },
        _count: { gestionnaireId: true },
      })
    : [];
  const chargeParId = new Map(charges.map((c) => [c.gestionnaireId, c._count.gestionnaireId]));
  const queue = gestionnaires
    .map((g) => ({ ...g, charge: chargeParId.get(g.id) ?? 0 }))
    .sort((a, b) => a.charge - b.charge || a.nom.localeCompare(b.nom));

  // Répartition déterministe : plus ancien → collaborateur le moins chargé
  const propositions = dossiers.map((d, i) => {
    const cible = queue[i % Math.max(1, queue.length)];
    return {
      dossier: `${d.numeroDossier} (${d.statut}, reçu le ${d.dateReception.toISOString().slice(0, 10)})`,
      dossierId: d.id,
      collaborateur: cible?.nom ?? 'AUCUN COLLABORATEUR RÉFÉRENCÉ',
      chargeActuelle: cible?.charge ?? 0,
    };
  });

  const lignes = propositions
    .map((p2, i) => `${i + 1}. ${p2.dossier} → ${p2.collaborateur} (charge ouverte : ${p2.chargeActuelle} étape(s))`)
    .join('\n');
  return {
    type: 'affectation' as const,
    brouillon:
      `Proposition d'affectation — ${propositions.length} dossier(s) sans collaborateur, service ${p.service}. ` +
      `Répartition par charge réelle décroissante :\n${lignes}\n\n` +
      'Pour appliquer : utiliser l\u2019interface de dispatch du service (aucune écriture automatique).',
    propositions,
    date: new Date().toISOString(),
    confirmationHumaineRequise: true,
  };
}

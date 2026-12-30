/**
 * GET/PUT /api/messagerie/configuration — Configuration centrale du service.
 * ────────────────────────────────────────────────────────────────────────────
 * Lecture (GET) : mode de livraison, couple principal/secours, santé des
 * serveurs, seuils, destinataires d'administration.
 * Écriture (PUT) : choix du mode (POSTFIX / ENTREPRISE / PRINCIPAL_SECOURS),
 * changement du serveur principal et du secours, bascule automatique,
 * interrupteur général, délai de relance, destinataires — administrable
 * SANS modification du code source (spécification consolidée §4).
 *
 * Auth : checkAuth (ADMINISTRATEUR seul en écriture — filtré par le pare-feu
 * Edge ; la matrice « messagerie » borne DG à la consultation).
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';
import { parseJsonBody } from '@/lib/validation/parse';
import { configurationMessagerieSchema } from '@/lib/validation';
import { obtenirConfiguration, lireDestinatairesAdministration } from '@/lib/messagerie/configuration';
import { getUserInfoFromRequest, logParametreChange } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;

  const config = await obtenirConfiguration();
  const serveurs = await db.serveurSmtp.findMany({
    orderBy: { createdAt: 'asc' },
    select: {
      id: true, nom: true, type: true, hote: true, port: true, securite: true,
      actif: true, statutSante: true, derniereVerification: true, latenceMs: true,
      verificationsEchouees: true, derniereErreurVerif: true,
    },
  });

  return NextResponse.json({
    configuration: {
      ...config,
      destinatairesAdministration: lireDestinatairesAdministration(config.destinatairesAdministration),
    },
    serveurs,
  });
}

export async function PUT(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;

  const parsed = await parseJsonBody(request, configurationMessagerieSchema);
  if (!parsed.success) return parsed.response;
  const data = parsed.data;

  // Cohérence du couple principal/secours : le serveur référencé doit exister.
  if (data.serveurPrincipalId) {
    const principal = await db.serveurSmtp.findUnique({ where: { id: data.serveurPrincipalId } });
    if (!principal) {
      return NextResponse.json({ erreur: 'Serveur principal introuvable.' }, { status: 400 });
    }
  }
  if (data.serveurSecoursId) {
    const secours = await db.serveurSmtp.findUnique({ where: { id: data.serveurSecoursId } });
    if (!secours) {
      return NextResponse.json({ erreur: 'Serveur de secours introuvable.' }, { status: 400 });
    }
    if (data.serveurSecoursId === data.serveurPrincipalId) {
      return NextResponse.json(
        { erreur: 'Le serveur de secours doit être différent du serveur principal.' },
        { status: 400 },
      );
    }
  }
  if (data.modeLivraison === 'POSTFIX' || data.modeLivraison === 'ENTREPRISE') {
    // Les modes mono-serveur exigent un principal du type correspondant.
    if (data.serveurPrincipalId) {
      const principal = await db.serveurSmtp.findUnique({ where: { id: data.serveurPrincipalId } });
      const typeAttendu = data.modeLivraison === 'POSTFIX' ? 'POSTFIX' : 'ENTREPRISE';
      if (principal && principal.type !== typeAttendu) {
        return NextResponse.json(
          { erreur: `Le mode ${data.modeLivraison} exige un serveur principal de type ${typeAttendu}.` },
          { status: 400 },
        );
      }
    }
  }

  const info = await getUserInfoFromRequest(request);
  const avant = await obtenirConfiguration();

  const maj = await db.configurationMessagerie.update({
    where: { id: 'messagerie' },
    data: {
      modeLivraison: data.modeLivraison,
      serveurPrincipalId: data.serveurPrincipalId ?? null,
      serveurSecoursId: data.serveurSecoursId ?? null,
      basculeAutoSecours: data.basculeAutoSecours,
      actif: data.actif,
      relanceApresHeures: data.relanceApresHeures,
      destinatairesAdministration: JSON.stringify(data.destinatairesAdministration),
      majParId: info.id,
      majParNom: info.nom,
    },
  });

  // Journal de bord (audit) : changement de mode = décision d'administration.
  await logParametreChange({
    entite: 'ConfigurationMessagerie',
    entiteId: 'messagerie',
    champ: 'modeLivraison',
    ancienneValeur: `${avant.modeLivraison} (actif: ${avant.actif})`,
    nouvelleValeur: `${maj.modeLivraison} (actif: ${maj.actif})`,
    modifiePar: info.nom,
    modifieParId: info.id,
    roleUtilisateur: info.role,
    objet: 'Messagerie — mode de livraison',
    module: 'Messagerie',
    motif: 'Configuration du service de messagerie (mode, principal/secours, bascule)',
  });

  return NextResponse.json({ configuration: maj });
}

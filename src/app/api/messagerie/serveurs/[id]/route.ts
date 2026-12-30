/**
 * PUT/DELETE /api/messagerie/serveurs/[id] — Administration d'un serveur SMTP.
 * ────────────────────────────────────────────────────────────────────────────
 * PUT : modification (hôte, port, sécurité, identifiants, activation). Le
 * mot de passe absent/vide = inchangé (jamais renvoyé ni ré-encrypté à vide).
 * DELETE : suppression — refusée si le serveur est référencé comme principal
 * ou secours dans la configuration centrale (cohérence du routage).
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';
import { parseJsonBody } from '@/lib/validation/parse';
import { serveurSmtpUpdateSchema } from '@/lib/validation';
import { encrypt } from '@/lib/crypto';
import { obtenirConfiguration } from '@/lib/messagerie/configuration';
import { getUserInfoFromRequest, logParametreChange } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const { id } = await params;

  const existant = await db.serveurSmtp.findUnique({ where: { id } });
  if (!existant) {
    return NextResponse.json({ erreur: 'Serveur introuvable.' }, { status: 404 });
  }

  const parsed = await parseJsonBody(request, serveurSmtpUpdateSchema);
  if (!parsed.success) return parsed.response;
  const data = parsed.data;

  // Unicité du nom si modifié.
  if (data.nom && data.nom !== existant.nom) {
    const doublon = await db.serveurSmtp.findUnique({ where: { nom: data.nom } });
    if (doublon) {
      return NextResponse.json({ erreur: `Un serveur nommé « ${data.nom} » existe déjà.` }, { status: 400 });
    }
  }

  if (!process.env.SERVER_ENCRYPTION_KEY && data.motDePasse) {
    return NextResponse.json(
      { erreur: "SERVER_ENCRYPTION_KEY manquante : impossible de chiffrer le nouveau mot de passe." },
      { status: 503 },
    );
  }

  const info = await getUserInfoFromRequest(request);
  const maj = await db.serveurSmtp.update({
    where: { id },
    data: {
      nom: data.nom ?? existant.nom,
      type: data.type ?? existant.type,
      hote: data.hote ?? existant.hote,
      port: data.port ?? existant.port,
      securite: data.securite ?? existant.securite,
      utilisateur: data.utilisateur !== undefined ? (data.utilisateur || null) : existant.utilisateur,
      // Mot de passe : absent ou vide → inchangé ; fourni → re-chiffré.
      motDePasse: data.motDePasse
        ? encrypt(data.motDePasse, process.env.SERVER_ENCRYPTION_KEY || '')
        : existant.motDePasse,
      emailExpediteur: data.emailExpediteur !== undefined ? (data.emailExpediteur || null) : existant.emailExpediteur,
      actif: data.actif ?? existant.actif,
    },
    select: { id: true, nom: true },
  });

  await logParametreChange({
    entite: 'ServeurSmtp',
    entiteId: id,
    champ: 'MODIFICATION',
    ancienneValeur: `${existant.type} ${existant.hote}:${existant.port} (${existant.securite}) actif:${existant.actif}`,
    nouvelleValeur: `${maj.nom} — mise à jour`,
    modifiePar: info.nom,
    modifieParId: info.id,
    roleUtilisateur: info.role,
    objet: `Messagerie — serveur « ${maj.nom} »`,
    module: 'Messagerie',
    motif: 'Modification d\u2019une infrastructure SMTP administrée',
  });

  return NextResponse.json({ serveur: maj });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const { id } = await params;

  const existant = await db.serveurSmtp.findUnique({ where: { id } });
  if (!existant) {
    return NextResponse.json({ erreur: 'Serveur introuvable.' }, { status: 404 });
  }

  // Cohérence du routage : refuser la suppression d'un serveur référencé.
  const config = await obtenirConfiguration();
  if (config.serveurPrincipalId === id || config.serveurSecoursId === id) {
    return NextResponse.json(
      {
        erreur:
          'Ce serveur est référencé comme principal ou secours dans la configuration de livraison. Choisissez d\u2019abord un autre serveur (ou videz la référence), puis supprimez.',
      },
      { status: 400 },
    );
  }

  const info = await getUserInfoFromRequest(request);
  await db.serveurSmtp.delete({ where: { id } });

  await logParametreChange({
    entite: 'ServeurSmtp',
    entiteId: id,
    champ: 'SUPPRESSION',
    ancienneValeur: `${existant.type} ${existant.hote}:${existant.port}`,
    nouvelleValeur: null,
    modifiePar: info.nom,
    modifieParId: info.id,
    roleUtilisateur: info.role,
    objet: `Messagerie — serveur « ${existant.nom} »`,
    module: 'Messagerie',
    motif: 'Suppression d\u2019une infrastructure SMTP administrée',
  });

  return NextResponse.json({ ok: true });
}

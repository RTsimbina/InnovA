/**
 * GET/POST /api/messagerie/serveurs — Infrastructures SMTP administrées.
 * ────────────────────────────────────────────────────────────────────────────
 * GET : liste des serveurs (jamais de mot de passe — masqué).
 * POST : création d'une infrastructure (Postfix InnovA / messagerie
 * entreprise). Le mot de passe est chiffré AES-256-GCM (SERVER_ENCRYPTION_KEY)
 * avant stockage — fail-closed si la clé manque.
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';
import { parseJsonBody } from '@/lib/validation/parse';
import { serveurSmtpCreateSchema } from '@/lib/validation';
import { encrypt } from '@/lib/crypto';
import { getUserInfoFromRequest, logParametreChange } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;

  const serveurs = await db.serveurSmtp.findMany({
    orderBy: { createdAt: 'asc' },
  });
  // Jamais de mot de passe dans la réponse — uniquement un booléen.
  return NextResponse.json({
    serveurs: serveurs.map(({ motDePasse, ...s }) => ({ ...s, motDePasseDefini: !!motDePasse })),
  });
}

export async function POST(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;

  const parsed = await parseJsonBody(request, serveurSmtpCreateSchema);
  if (!parsed.success) return parsed.response;
  const data = parsed.data;

  if (!process.env.SERVER_ENCRYPTION_KEY) {
    return NextResponse.json(
      { erreur: "SERVER_ENCRYPTION_KEY manquante : définissez cette variable d'environnement avant de stocker un mot de passe SMTP." },
      { status: 503 },
    );
  }

  // Unicité du nom (contrainte unique en base — message lisible).
  const doublon = await db.serveurSmtp.findUnique({ where: { nom: data.nom } });
  if (doublon) {
    return NextResponse.json({ erreur: `Un serveur nommé « ${data.nom} » existe déjà.` }, { status: 400 });
  }

  const info = await getUserInfoFromRequest(request);
  const serveur = await db.serveurSmtp.create({
    data: {
      nom: data.nom,
      type: data.type,
      hote: data.hote,
      port: data.port,
      securite: data.securite,
      utilisateur: data.utilisateur || null,
      motDePasse: data.motDePasse ? encrypt(data.motDePasse, process.env.SERVER_ENCRYPTION_KEY) : null,
      emailExpediteur: data.emailExpediteur || null,
      actif: data.actif,
    },
    select: { id: true, nom: true },
  });

  await logParametreChange({
    entite: 'ServeurSmtp',
    entiteId: serveur.id,
    champ: 'CREATION',
    ancienneValeur: null,
    nouvelleValeur: `${data.type} ${data.hote}:${data.port} (${data.securite})`,
    modifiePar: info.nom,
    modifieParId: info.id,
    roleUtilisateur: info.role,
    objet: `Messagerie — serveur « ${serveur.nom} »`,
    module: 'Messagerie',
    motif: 'Création d\u2019une infrastructure SMTP administrée',
  });

  return NextResponse.json({ serveur }, { status: 201 });
}

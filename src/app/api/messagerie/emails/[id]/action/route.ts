/**
 * POST /api/messagerie/emails/[id]/action — Actions administrateur sur un e-mail.
 * ────────────────────────────────────────────────────────────────────────────
 * Actions (spécification consolidée §4 — anti-doublon) :
 *   - REPLANIFIER   : EN_ATTENTE immédiat (retry manuel d'un échec/attente) ;
 *   - BLOQUER       : figer le message (plus jamais traité automatiquement) ;
 *   - ANNULER       : abandon définitif (statut BLOQUE + motif) ;
 *   - MARQUER_ENVOYE: vérification humaine d'un INCERTAIN — le message est
 *                     réputé livré (VERIFIE_ENVOYE) : JAMAIS renvoyé ;
 *   - RENVOYER      : après confirmation humaine que le destinataire n'a RIEN
 *                     reçu, remise en file d'un INCERTAIN (la clé
 *                     d'idempotence est conservée pour la traçabilité).
 * Toute action est journalisée (CourrielEvenement + Journal de Bord).
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';
import { parseJsonBody } from '@/lib/validation/parse';
import { actionEmailSchema } from '@/lib/validation';
import { STATUTS, TYPES_EVENEMENT, journaliserEvenement } from '@/lib/mail/queue';
import { getUserInfoFromRequest, logParametreChange } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const { id } = await params;

  const courriel = await db.courrielSortant.findUnique({ where: { id } });
  if (!courriel) {
    return NextResponse.json({ erreur: 'E-mail introuvable.' }, { status: 404 });
  }

  const parsed = await parseJsonBody(request, actionEmailSchema);
  if (!parsed.success) return parsed.response;
  const { action, motif } = parsed.data;

  const info = await getUserInfoFromRequest(request);
  const statutAvant = courriel.statut;
  const maintenant = new Date();

  switch (action) {
    case 'REPLANIFIER': {
      if (courriel.statut === STATUTS.ENVOYE) {
        return NextResponse.json(
          { erreur: 'Ce message est déjà envoyé — il ne peut pas être replanifié.' },
          { status: 400 },
        );
      }
      await db.courrielSortant.update({
        where: { id },
        data: {
          statut: STATUTS.EN_ATTENTE,
          prochaineTentative: null,
          incertainDepuis: null,
          updatedAt: maintenant,
        },
      });
      await journaliserEvenement(id, TYPES_EVENEMENT.DEBLOQUE, {
        message: `Replanifié manuellement par ${info.nom ?? info.id ?? 'administrateur'}${motif ? ` — motif : ${motif}` : ''}`,
      });
      break;
    }
    case 'BLOQUER': {
      await db.courrielSortant.update({
        where: { id },
        data: {
          statut: STATUTS.BLOQUE,
          prochaineTentative: null,
          incertainDepuis: null,
          derniereErreur: motif ? `Bloqué : ${motif}` : 'Bloqué par un administrateur',
          updatedAt: maintenant,
        },
      });
      await journaliserEvenement(id, TYPES_EVENEMENT.BLOQUE, {
        message: `Bloqué par ${info.nom ?? info.id ?? 'administrateur'}${motif ? ` — motif : ${motif}` : ''}`,
      });
      break;
    }
    case 'ANNULER': {
      if (courriel.statut === STATUTS.ENVOYE) {
        return NextResponse.json(
          { erreur: 'Ce message est déjà envoyé — il ne peut pas être annulé.' },
          { status: 400 },
        );
      }
      await db.courrielSortant.update({
        where: { id },
        data: {
          statut: STATUTS.BLOQUE,
          prochaineTentative: null,
          incertainDepuis: null,
          derniereErreur: motif ? `Annulé : ${motif}` : 'Annulé par un administrateur',
          updatedAt: maintenant,
        },
      });
      await journaliserEvenement(id, TYPES_EVENEMENT.BLOQUE, {
        message: `Annulé définitivement par ${info.nom ?? info.id ?? 'administrateur'}${motif ? ` — motif : ${motif}` : ''}`,
      });
      break;
    }
    case 'MARQUER_ENVOYE': {
      if (courriel.statut !== STATUTS.INCERTAIN) {
        return NextResponse.json(
          { erreur: 'Seul un message en livraison incertaine peut être marqué livré (vérification humaine).' },
          { status: 400 },
        );
      }
      await db.courrielSortant.update({
        where: { id },
        data: {
          statut: STATUTS.ENVOYE,
          envoyeLe: courriel.envoyeLe ?? maintenant,
          incertainDepuis: null,
          derniereErreur: null,
          updatedAt: maintenant,
        },
      });
      await journaliserEvenement(id, TYPES_EVENEMENT.VERIFIE_ENVOYE, {
        message: `Vérification humaine : message réputé livré (vérifié par ${info.nom ?? info.id ?? 'administrateur'}${motif ? ` — ${motif}` : ''})`,
      });
      break;
    }
    case 'RENVOYER': {
      if (courriel.statut !== STATUTS.INCERTAIN) {
        return NextResponse.json(
          { erreur: 'Seul un message en livraison incertaine peut être renvoyé après vérification humaine.' },
          { status: 400 },
        );
      }
      await db.courrielSortant.update({
        where: { id },
        data: {
          statut: STATUTS.EN_ATTENTE,
          prochaineTentative: null,
          incertainDepuis: null,
          updatedAt: maintenant,
        },
      });
      await journaliserEvenement(id, TYPES_EVENEMENT.DEBLOQUE, {
        message: `Renvoyé après vérification humaine (destinataire confirmé non reçu) par ${info.nom ?? info.id ?? 'administrateur'}${motif ? ` — motif : ${motif}` : ''} — clé d'idempotence conservée`,
      });
      break;
    }
  }

  await logParametreChange({
    entite: 'CourrielSortant',
    entiteId: id,
    champ: 'statut',
    ancienneValeur: statutAvant,
    nouvelleValeur: action,
    modifiePar: info.nom,
    modifieParId: info.id,
    roleUtilisateur: info.role,
    objet: `Messagerie — e-mail « ${courriel.sujet} »`,
    module: 'Messagerie',
    motif: motif ?? `Action ${action} sur un e-mail de la file`,
  });

  const maj = await db.courrielSortant.findUnique({
    where: { id },
    select: { id: true, statut: true, updatedAt: true },
  });
  return NextResponse.json({ ok: true, courriel: maj });
}

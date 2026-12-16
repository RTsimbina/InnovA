// ─── Suivi des anomalies — actions de régularisation (§10-§12 du mandat) ─────
// Chaque action :
//   • est gardée par service (ACCUEIL / TECHNIQUE / COMPTABILITE / DIRECTION /
//     AUDIT — l'ADMINISTRATEUR est toujours habilité) ;
//   • passe par la matrice de transitions d'état (une anomalie ne devient
//     REGULARISE qu'après l'étape A_VALIDER — vérification) ;
//   • corrige uniquement les champs de la liste blanche du type d'anomalie ;
//   • trace TOUT dans le journal append-only AnomalieEvenement + le journal
//     d'audit de la plateforme + l'historique du dossier (append-only) ;
//   • NE modifie JAMAIS le statut du dossier, jamais les montants vérifiés,
//     jamais les décisions — et refuse toute correction de champ sur un
//     dossier PAYÉ ou REJETÉ (dossiers clôturés).
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { checkAuth } from "@/lib/authorize";
import { getUserInfoFromRequest, logAuditOperation } from "@/lib/audit-log";
import { parserHistorique, serialiserHistorique, validerEntreeHistorique } from "@/lib/historique-dossier";
import {
  ETAT_PAR_ACTION, rolePeutExecuterAction, rolePeutTraiterService, rolePeutValider, transitionValide,
  TYPE_PAR_CODE, type ActionAnomalie, type EtatAnomalie, type ServiceAnomalie,
} from "@/lib/anomalies-referentiels";

// Actions implicites disponibles sur tout type (selon l'état courant)
const ACTIONS_IMPLICITES: ActionAnomalie[] = ['PRISE_EN_CHARGE', 'COMMENTAIRE', 'VALIDER', 'RETOUR_VERIFICATION'];

const ETATS_CLOTURES: EtatAnomalie[] = ['REGULARISE', 'NON_REGULARISABLE'];
const DOSSIERS_VERROUILLES = new Set(['PAYE', 'REJETE']);

function erreur(status: number, message: string) {
  return NextResponse.json({ erreur: message }, { status });
}

const operationSchema = z.object({
  action: z.string().min(1),
  commentaire: z.string().max(2000).optional(),
  // RETABLIR_LIEN
  assureId: z.string().min(1).optional(),
  // CORRIGER_NOM_SAI
  beneficiaire: z.string().trim().min(2).max(120).optional(),
  // SAISIR_REFERENCE_RD
  numeroDemande: z.string().trim().min(1).max(60).optional(),
  // SAISIR_RAPPROCHEMENT
  montantISA: z.coerce.number().optional(),
  montantCompta: z.coerce.number().optional(),
  referenceISA: z.string().trim().max(60).optional(),
  referenceCompta: z.string().trim().max(60).optional(),
  // SAISIR_MONTANT_IMPORT
  montant: z.coerce.number().optional(),
  reference: z.string().trim().max(60).optional(),
  // DECISION_DIRECTION
  decision: z.string().min(1).optional(),
  justification: z.string().trim().max(2000).optional(),
  // RECONSTITUER_REJET
  dateRejet: z.string().min(1).optional(),
  source: z.string().trim().min(10).max(200).optional(),
  // ATTRIBUER_TECHNIQUE
  gestionnaireTechniqueId: z.string().min(1).optional(),
});

/** GET — détail d'une anomalie + journal de régularisation (pour le dialog). */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authError = await checkAuth(request);
    if (authError) return authError;
    const userInfo = await getUserInfoFromRequest(request);
    const role = userInfo.role ?? '';
    const { id } = await params;
    const anomalie = await db.anomalie.findUnique({
      where: { id },
      include: {
        evenements: { orderBy: { date: 'desc' }, take: 50 },
        dossier: {
          select: {
            id: true, numeroDossier: true, statut: true, beneficiaire: true, nSS: true,
            categorieDossier: true, source: true, nombrePiecesDeclare: true, numeroDemande: true,
            montantReclame: true, montantISA: true, montantCompta: true, dateRapprochement: true,
            createdAt: true,
            societe: { select: { id: true, nom: true } },
            assure: { select: { nom: true, prenom: true, nSS: true } },
            createur: { select: { nom: true, role: true } },
            gestionnaireTechnique: { select: { nom: true } },
            gestionnaireCompta: { select: { nom: true } },
            _count: { select: { justificatifs: true } },
          },
        },
      },
    });
    if (!anomalie) return erreur(404, 'Anomalie introuvable.');
    // Même périmètre que la liste : service responsable uniquement (tout pour
    // l'Administration et la Direction)
    const toutVoir = role === 'ADMINISTRATEUR' || role === 'DIRECTION_GENERALE';
    const serviceOk = rolePeutTraiterService(role, anomalie.serviceResponsable as ServiceAnomalie);
    if (!toutVoir && !serviceOk) return erreur(403, 'Anomalie hors de votre périmètre.');
    return NextResponse.json(anomalie);
  } catch (error) {
    console.error('[ANOMALIES_GET] Erreur:', error);
    return erreur(500, 'Erreur lors de l\u2019opération.');
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authError = await checkAuth(request);
    if (authError) return authError;
    const { id } = await params;
    const userInfo = await getUserInfoFromRequest(request);
    const role = userInfo.role ?? '';

    const parsed = operationSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return erreur(400, 'Paramètres invalides : ' + parsed.error.issues.map((i) => i.message).join(' ; '));
    const body = parsed.data;
    const action = body.action as ActionAnomalie;

    const anomalie = await db.anomalie.findUnique({
      where: { id },
      include: {
        dossier: { include: { assure: { select: { nom: true, prenom: true } } } },
      },
    });
    if (!anomalie) return erreur(404, 'Anomalie introuvable.');
    const dossier = anomalie.dossier;
    const def = TYPE_PAR_CODE[anomalie.type];
    if (!def) return erreur(500, 'Type d\u2019anomalie inconnu du référentiel.');

    // ─── Habilitation : service responsable ou décision de direction ────────
    if (!rolePeutExecuterAction(role, action, anomalie.serviceResponsable as ServiceAnomalie)) {
      return erreur(403, `L'action « ${action} » n'est pas dans le périmètre de votre rôle pour ce service (${anomalie.serviceResponsable}).`);
    }
    if (!def.actions.includes(action) && !ACTIONS_IMPLICITES.includes(action)) {
      return erreur(400, `L'action « ${action} » n'est pas disponible pour ce type d'anomalie.`);
    }

    // ─── Machine d'états ────────────────────────────────────────────────────
    const etatCourant = anomalie.etat as EtatAnomalie;
    const nouvelEtat = ETAT_PAR_ACTION[action];
    if (action === 'VALIDER') {
      if (etatCourant !== 'A_VALIDER') return erreur(409, 'Seule une anomalie « À valider » peut être régularisée (vérification de la correction obligatoire).');
      if (!rolePeutValider(role, anomalie.serviceResponsable as ServiceAnomalie)) return erreur(403, 'Votre rôle ne permet pas de valider cette régularisation.');
      if (!body.commentaire || body.commentaire.trim().length < 5) return erreur(400, 'La validation exige un commentaire de vérification (≥ 5 caractères).');
    } else if (action === 'RETOUR_VERIFICATION') {
      if (etatCourant !== 'A_VALIDER') return erreur(409, 'Seule une anomalie « À valider » peut être retournée en vérification.');
      if (!rolePeutValider(role, anomalie.serviceResponsable as ServiceAnomalie)) return erreur(403, 'Votre rôle ne permet pas de retourner cette régularisation.');
      if (!body.commentaire || body.commentaire.trim().length < 5) return erreur(400, 'Le retour en vérification exige un motif (≥ 5 caractères).');
    } else if (action !== 'COMMENTAIRE') {
      if (ETATS_CLOTURES.includes(etatCourant)) return erreur(409, 'Anomalie clôturée : plus aucune action de régularisation n\u2019est possible (le constat reste visible).');
      if (nouvelEtat && !transitionValide(etatCourant, nouvelEtat)) {
        return erreur(409, `Transition d'état interdite : ${etatCourant} → ${nouvelEtat}.`);
      }
    }

    // ─── Garde transverse : dossiers clôturés — aucune correction de champ ──
    const modifieLeDossier = ['RETABLIR_LIEN', 'CORRIGER_NOM_SAI', 'SAISIR_REFERENCE_RD', 'SAISIR_RAPPROCHEMENT', 'SAISIR_MONTANT_IMPORT', 'ATTRIBUER_TECHNIQUE'].includes(action);
    if (modifieLeDossier && DOSSIERS_VERROUILLES.has(dossier.statut)) {
      return erreur(403, `Dossier ${dossier.statut} (clôturé) : les champs du dossier ne peuvent pas être modifiés sans justification et autorisation.`);
    }

    const traceNom = userInfo.nom;
    const traceId = userInfo.id;
    const now = new Date();
    const evenement = {
      action: action,
      ancienEtat: action === 'COMMENTAIRE' ? null : etatCourant,
      nouvelEtat: action === 'COMMENTAIRE' ? null : nouvelEtat ?? etatCourant,
      detail: null as string | null,
      utilisateurId: traceId,
      utilisateurNom: traceNom,
      roleUtilisateur: role,
    };

    if (action === 'VALIDER' || action === 'RETOUR_VERIFICATION') {
      evenement.detail = body.commentaire?.trim() ?? null;
    }

    const corrections: string[] = [];

    // ─── Exécution par action (transaction : dossier + anomalie + journal) ──
    const resultat = await db.$transaction(async (tx) => {
      // ─── Corrections portées sur le DOSSIER (liste blanche, tracées) ─────
      if (action === 'RETABLIR_LIEN') {
        if (!body.assureId) return erreur(400, 'Fiche assuré cible manquante (assureId).');
        const cible = await tx.assure.findUnique({ where: { id: body.assureId } });
        if (!cible) return erreur(404, 'Fiche assuré introuvable.');
        if (cible.id === dossier.assureId) return erreur(409, 'Le dossier pointe déjà vers cette fiche assuré.');
        if (cible.societeId !== dossier.societeId) return erreur(409, 'La fiche assuré cible appartient à une autre société cliente.');
        const ancienAssure = await tx.assure.findUnique({ where: { id: dossier.assureId ?? '' } });
        await tx.dossier.update({
          where: { id: dossier.id },
          data: {
            assureId: cible.id,
            // Le nSS du dossier suit la fiche rétablie s'il existe (recopié
            // depuis la nouvelle fiche — jamais inventé si elle n'en a pas)
            ...(cible.nSS ? { nSS: cible.nSS } : {}),
          },
        });
        const detailLien = `Lien bénéficiaire rétabli lors de la régularisation : « ${dossier.beneficiaire} » rattaché à la fiche ${cible.nom} ${cible.prenom ?? ''} (ancienne fiche : ${ancienAssure?.nom ?? '—'} ${ancienAssure?.prenom ?? ''})`;
        const hist = parserHistorique(dossier.historique);
        hist.push(validerEntreeHistorique({
          date: now.toISOString(),
          statut: dossier.statut,
          commentaire: detailLien,
          userId: traceId,
          auteur: traceNom,
          auteurRole: role,
        }));
        await tx.dossier.update({ where: { id: dossier.id }, data: { historique: serialiserHistorique(hist) } });
        corrections.push(detailLien);
        evenement.detail = detailLien;
      }

      if (action === 'CORRIGER_NOM_SAI') {
        if (!body.beneficiaire) return erreur(400, 'Nouveau nom du bénéficiaire manquant.');
        await tx.dossier.update({ where: { id: dossier.id }, data: { beneficiaire: body.beneficiaire } });
        const detailNom = `Nom du bénéficiaire corrigé lors de la régularisation : « ${dossier.beneficiaire} » → « ${body.beneficiaire} »`;
        const hist = parserHistorique(dossier.historique);
        hist.push(validerEntreeHistorique({ date: now.toISOString(), statut: dossier.statut, commentaire: detailNom, userId: traceId, auteur: traceNom, auteurRole: role }));
        await tx.dossier.update({ where: { id: dossier.id }, data: { historique: serialiserHistorique(hist) } });
        corrections.push(detailNom);
        evenement.detail = detailNom;
      }

      if (action === 'SAISIR_REFERENCE_RD') {
        if (!body.numeroDemande) return erreur(400, 'Référence de demande manquante.');
        // Contrôle des doublons : une référence RD ne peut pas être partagée
        const doublon = await tx.dossier.findFirst({ where: { numeroDemande: body.numeroDemande, id: { not: dossier.id } }, select: { numeroDossier: true } });
        if (doublon) return erreur(409, `Doublon refusé : la référence « ${body.numeroDemande} » est déjà portée par le dossier ${doublon.numeroDossier}.`);
        await tx.dossier.update({ where: { id: dossier.id }, data: { numeroDemande: body.numeroDemande } });
        const detailRd = `Référence de demande RD saisie lors de la régularisation : « ${body.numeroDemande} » (ancienne valeur : ${dossier.numeroDemande ?? 'absente'})`;
        const hist = parserHistorique(dossier.historique);
        hist.push(validerEntreeHistorique({ date: now.toISOString(), statut: dossier.statut, commentaire: detailRd, userId: traceId, auteur: traceNom, auteurRole: role }));
        await tx.dossier.update({ where: { id: dossier.id }, data: { historique: serialiserHistorique(hist) } });
        corrections.push(detailRd);
        evenement.detail = detailRd;
      }

      if (action === 'SAISIR_RAPPROCHEMENT') {
        const isa = body.montantISA, compta = body.montantCompta;
        if (isa == null || compta == null || !Number.isFinite(isa) || !Number.isFinite(compta)) return erreur(400, 'Les montants ISA et Comptabilité sont obligatoires.');
        if (isa <= 0 || compta <= 0) return erreur(400, 'Interdit : un montant manquant n\u2019est jamais remplacé par 0 — saisir les montants réels confirmés par les documents.');
        if (dossier.montantISA != null || dossier.montantCompta != null || dossier.dateRapprochement != null) {
          return erreur(409, 'Un rapprochement est déjà enregistré pour ce dossier.');
        }
        const detailRap = `Rapprochement ISA × Comptabilité saisi lors de la régularisation : ISA=${isa.toFixed(2)} Ar, Comptabilité=${compta.toFixed(2)} Ar, écart=${(isa - compta).toFixed(2)} Ar`;
        await tx.dossier.update({
          where: { id: dossier.id },
          data: {
            montantISA: isa.toFixed(2),
            montantCompta: compta.toFixed(2),
            dateRapprochement: now,
            ...(body.referenceISA ? { referenceISA: body.referenceISA } : {}),
            ...(body.referenceCompta ? { referenceCompta: body.referenceCompta } : {}),
          },
        });
        const hist = parserHistorique(dossier.historique);
        hist.push(validerEntreeHistorique({ date: now.toISOString(), statut: dossier.statut, commentaire: detailRap, userId: traceId, auteur: traceNom, auteurRole: role }));
        await tx.dossier.update({ where: { id: dossier.id }, data: { historique: serialiserHistorique(hist) } });
        corrections.push(detailRap);
        evenement.detail = detailRap;
      }

      if (action === 'DECISION_DIRECTION') {
        const decision = body.decision ?? '';
        if (!['CONFIRMATION_RAPPROCHEMENT', 'ECART_CONSTATE', 'DEROGATION_AUTORISEE'].includes(decision)) {
          return erreur(400, 'Décision invalide (CONFIRMATION_RAPPROCHEMENT | ECART_CONSTATE | DEROGATION_AUTORISEE).');
        }
        if (anomalie.decisionDirection) return erreur(409, 'Une décision de direction est déjà enregistrée pour cette anomalie.');
        const justification = body.justification?.trim() ?? '';
        if (decision !== 'CONFIRMATION_RAPPROCHEMENT' && justification.length < 20) {
          return erreur(400, 'La justification de la direction est obligatoire (≥ 20 caractères) pour un écart constaté ou une dérogation.');
        }
        if (decision === 'CONFIRMATION_RAPPROCHEMENT' && (dossier.montantISA == null || dossier.montantCompta == null || dossier.dateRapprochement == null)) {
          return erreur(409, 'Le rapprochement doit d\u2019abord être saisi par la Comptabilité avant confirmation par la Direction.');
        }
        // Arbitrage du 16/12/2026 : la décision EST la trace (auteur + date +
        // justification) — le statut du dossier n'est jamais modifié ici et le
        // rapprochement reste un contrôle à maintenir.
        corrections.push(`Décision de la direction : ${decision}${justification ? ` — ${justification}` : ''}`);
        evenement.detail = corrections[corrections.length - 1];
        await tx.anomalie.update({
          where: { id },
          data: {
            decisionDirection: decision,
            ...(justification ? { derogationJustification: justification } : {}),
            derogationParId: traceId,
            derogationParNom: traceNom,
            derogationLe: now,
          },
        });
      }

      if (action === 'SAISIR_MONTANT_IMPORT') {
        const m = body.montant;
        if (m == null || !Number.isFinite(m) || m <= 0) return erreur(400, 'Interdit : un montant manquant n\u2019est jamais remplacé par 0 ni estimé — saisir le montant réel retrouvé dans les documents sources.');
        const source = body.commentaire?.trim();
        if (!source || source.length < 10) return erreur(400, 'La source du montant est obligatoire (≥ 10 caractères) : document, extrait ou fichier d\u2019origine.');
        if (anomalie.type === 'SOURCE_ISA_SANS_MONTANT') {
          if (dossier.montantISA != null) return erreur(409, 'Le montant ISA est déjà renseigné.');
          await tx.dossier.update({ where: { id: dossier.id }, data: { montantISA: m.toFixed(2), ...(body.reference ? { referenceISA: body.reference } : {}) } });
        } else if (anomalie.type === 'SOURCE_SAGE_SANS_MONTANT') {
          if (dossier.montantCompta != null) return erreur(409, 'Le montant Comptabilité est déjà renseigné.');
          await tx.dossier.update({ where: { id: dossier.id }, data: { montantCompta: m.toFixed(2), ...(body.reference ? { referenceCompta: body.reference } : {}) } });
        } else return erreur(400, 'Action réservée aux montants d\u2019import ISA/SAGE.');
        const detailMontant = `Montant d'import saisi lors de la régularisation (${anomalie.type}) : ${m.toFixed(2)} Ar — source : ${source}`;
        const hist = parserHistorique(dossier.historique);
        hist.push(validerEntreeHistorique({ date: now.toISOString(), statut: dossier.statut, commentaire: detailMontant, userId: traceId, auteur: traceNom, auteurRole: role }));
        await tx.dossier.update({ where: { id: dossier.id }, data: { historique: serialiserHistorique(hist) } });
        corrections.push(detailMontant);
        evenement.detail = detailMontant;
      }

      if (action === 'RECONSTITUER_REJET') {
        if (!body.dateRejet || !body.source) return erreur(400, 'La reconstitution exige la date réelle du rejet et la source de la preuve externe.');
        const dt = new Date(body.dateRejet);
        if (isNaN(dt.getTime())) return erreur(400, 'Date de rejet invalide.');
        if (dt > now) return erreur(400, 'Interdit : la date de rejet ne peut pas être dans le futur.');
        const detailRejet = `Rejet du dossier (reconstitué lors de la régularisation du ${now.toISOString().slice(0, 10)} — source : ${body.source} ; date réelle déclarée par la source : ${dt.toISOString().slice(0, 10)}${body.commentaire ? ' ; ' + body.commentaire : ''})`;
        const hist = parserHistorique(dossier.historique);
        hist.push(validerEntreeHistorique({ date: dt.toISOString(), statut: 'REJETE', commentaire: detailRejet, userId: traceId, auteur: traceNom, auteurRole: role }));
        await tx.dossier.update({ where: { id: dossier.id }, data: { historique: serialiserHistorique(hist) } });
        corrections.push(`Événement de rejet reconstitué en append-only, identifié comme reconstitution (source : ${body.source})`);
        evenement.detail = corrections[corrections.length - 1];
      }

      if (action === 'ATTRIBUER_TECHNIQUE') {
        if (!body.gestionnaireTechniqueId) return erreur(400, 'Gestionnaire technique manquant.');
        const gest = await tx.gestionnaire.findUnique({ where: { id: body.gestionnaireTechniqueId } });
        if (!gest) return erreur(404, 'Gestionnaire introuvable.');
        if (gest.service !== 'TECHNIQUE') return erreur(409, 'Le gestionnaire doit appartenir au service Technique.');
        await tx.dossier.update({ where: { id: dossier.id }, data: { gestionnaireTechniqueId: gest.id } });
        const detailAtt = `Gestionnaire technique attribué manuellement lors de la régularisation : ${gest.nom} — l'identité de l'ancien gestionnaire reste « GESTIONNAIRE HISTORIQUE NON IDENTIFIÉ » (l'attribution actuelle ne vaut pas preuve de l'attribution historique)`;
        const hist = parserHistorique(dossier.historique);
        hist.push(validerEntreeHistorique({ date: now.toISOString(), statut: dossier.statut, commentaire: detailAtt, userId: traceId, auteur: traceNom, auteurRole: role }));
        await tx.dossier.update({ where: { id: dossier.id }, data: { historique: serialiserHistorique(hist) } });
        corrections.push(detailAtt);
        evenement.detail = detailAtt;
      }

      if (action === 'EVALUER_PIECES') {
        const nbReels = await tx.justificatif.count({ where: { dossierId: dossier.id } });
        const declarees = dossier.nombrePiecesDeclare ?? 0;
        if (declarees > 0 && nbReels >= declarees) {
          corrections.push(`Vérification des pièces : ${nbReels} justificatif(s) réel(s) enregistré(s) pour ${declarees} pièce(s) déclarée(s)`);
        } else {
          corrections.push(`Vérification des pièces : ${nbReels} justificatif(s) réel(s) pour ${declarees} pièce(s) déclarée(s) — les pièces restent à déposer via l'upload du dossier (aucune pièce n'est créée par la régularisation)`);
        }
        evenement.detail = corrections[corrections.length - 1];
      }

      if (action === 'PRISE_EN_CHARGE') {
        if (anomalie.prisEnChargeLe) return erreur(409, 'Anomalie déjà prise en charge.');
      }

      if (action === 'CONFIRMER_LIEN' || action === 'PIECE_NON_APPLICABLE' || action === 'CONFIRMER_PAIEMENT' || action === 'CONSTAT_CHRONOLOGIE' || action === 'CONSTAT_IRRECUPERABLE' || action === 'TECHNIQUE_NON_IDENTIFIE') {
        const exigee = ['PIECE_NON_APPLICABLE', 'CONFIRMER_PAIEMENT', 'CONSTAT_CHRONOLOGIE', 'CONSTAT_IRRECUPERABLE', 'TECHNIQUE_NON_IDENTIFIE'].includes(action);
        if (exigee && (!body.commentaire || body.commentaire.trim().length < 10)) {
          return erreur(400, 'Un commentaire explicatif est obligatoire pour cette action (≥ 10 caractères).');
        }
        const libelles: Record<string, string> = {
          CONFIRMER_LIEN: `Bénéficiaire confirmé par l'Accueil : la fiche liée (${dossier.assure?.nom ?? '—'}) est la référence du dossier — le nom saisi « ${dossier.beneficiaire} » est conservé tel qu'il est, aucune donnée inventée`,
          PIECE_NON_APPLICABLE: `Pièce déclarée confirmée NON APPLICABLE selon les règles métier (aucun document fabriqué)`,
          CONFIRMER_PAIEMENT: `Montant réellement réglé confirmé par la Comptabilité — le dossier PAYÉ n'est pas modifié (montants vérifiés conservés)`,
          CONSTAT_CHRONOLOGIE: `Constat : chronologie de l'historique d'origine non réécritable (historique append-only) — anomalie conservée visible`,
          CONSTAT_IRRECUPERABLE: `Constat : informations historiques du rejet irrécupérables avec les données disponibles — aucune date, aucun auteur ni commentaire inventé`,
          TECHNIQUE_NON_IDENTIFIE: `Constat : GESTIONNAIRE HISTORIQUE NON IDENTIFIÉ — aucune attribution automatique faite`,
        };
        corrections.push(libelles[action] + (body.commentaire ? ` — ${body.commentaire.trim()}` : ''));
        evenement.detail = corrections[corrections.length - 1];
      }

      // ─── Mise à jour de l'anomalie ────────────────────────────────────────
      const dataAnomalie: Record<string, unknown> = {};
      if (nouvelEtat && action !== 'COMMENTAIRE') {
        dataAnomalie.etat = nouvelEtat;
        if (nouvelEtat === 'REGULARISE' || nouvelEtat === 'NON_REGULARISABLE') {
          dataAnomalie.clotureLe = now;
          dataAnomalie.clotureParId = traceId;
          dataAnomalie.clotureParNom = traceNom;
        }
      }
      if (action === 'PRISE_EN_CHARGE') {
        dataAnomalie.prisEnChargeLe = now;
        dataAnomalie.prisEnChargeParId = traceId;
        dataAnomalie.prisEnChargeParNom = traceNom;
      }
      if (action === 'COMMENTAIRE') {
        if (!body.commentaire || body.commentaire.trim().length < 2) return erreur(400, 'Commentaire vide.');
        dataAnomalie.commentaire = body.commentaire.trim();
        evenement.detail = body.commentaire.trim();
      } else if (body.commentaire && action !== 'VALIDER' && action !== 'RETOUR_VERIFICATION' && !['DECISION_DIRECTION'].includes(action)) {
        dataAnomalie.commentaire = body.commentaire.trim();
      }
      if (corrections.length > 0) dataAnomalie.correction = corrections.join(' | ');
      if (action === 'VALIDER') {
        dataAnomalie.correction = (anomalie.correction ? anomalie.correction + ' | ' : '') + `Régularisation vérifiée et validée`;
      }

      await tx.anomalie.update({
        where: { id },
        data: dataAnomalie,
      });
      await tx.anomalieEvenement.create({ data: { anomalieId: id, ...evenement } });

      return { ok: true as const };
    });

    // Les gardes précoces renvoient directement une réponse d'erreur depuis la
    // transaction (aucune écriture n'a eu lieu avant chaque garde).
    if (!(resultat as { ok: boolean }).ok) return resultat as unknown as NextResponse;

    // Journal d'audit plateforme (hors transaction — best effort)
    await logAuditOperation({
      entite: 'Anomalie',
      entiteId: id,
      action: 'MODIFICATION',
      ancien: { etat: anomalie.etat },
      nouveau: { etat: nouvelEtat ?? anomalie.etat },
      modifiePar: traceNom,
      modifieParId: traceId,
      roleUtilisateur: role,
      module: 'Suivi des anomalies',
      objet: `${anomalie.type} — ${dossier.numeroDossier}`,
      motif: evenement.detail ?? undefined,
      request,
    }).catch(() => undefined);

    const maj = await db.anomalie.findUnique({
      where: { id },
      include: { evenements: { orderBy: { date: 'desc' }, take: 10 } },
    });
    return NextResponse.json(maj);
  } catch (error) {
    console.error('[ANOMALIES_PATCH] Erreur:', error);
    return erreur(500, 'Erreur lors de l\u2019opération de régularisation.');
  }
}

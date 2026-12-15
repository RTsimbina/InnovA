import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { checkAuth } from '@/lib/authorize';
import { verifierPlafondAnnuel, type PlafondCheckResult } from '@/lib/plafond-check';
import { trouverBaremeValide } from '@/lib/baremes-validite';
import { calculerRemboursement } from '@/lib/services/calcul-remboursement';
import { parseJsonBody } from '@/lib/validation/parse';
import { techniqueBaremeSchema } from '@/lib/validation';
import { Decimal, enNombre, superieurA, minDecimal, formaterNombre } from '@/lib/money';

// ─── POST : Calculer le ticket modérateur + vérification plafond annuel ──────

export async function POST(request: NextRequest) {
  try {
    const authError = await checkAuth(request);
    if (authError) return authError;

    // ─── Validation Zod centralisée (identifiants, montant > 0) ─────────────
    const parsed = await parseJsonBody(request, techniqueBaremeSchema);
    if (!parsed.success) return parsed.response;
    const {
      societeId,
      prestation,
      montantReclame,
      assureId,
      prestataireId,
    } = parsed.data;

    // Récupérer la société avec ses barèmes
    const societe = await db.societe.findUnique({
      where: { id: societeId },
      select: { id: true, nom: true },
    });

    if (!societe) {
      return NextResponse.json(
        { erreur: 'Société introuvable.' },
        { status: 404 }
      );
    }

    // Rechercher le barème VALIDE À LA DATE DE PRESTATION (P1) : version
    // couvrant la période, vivante et administrativement active. La date
    // optionnelle du corps est utilisée (simulation d'une prestation passée
    // ou future) ; défaut : maintenant.
    const datePrestation = parsed.data.datePrestation
      ? new Date(parsed.data.datePrestation)
      : new Date();
    if (Number.isNaN(datePrestation.getTime())) {
      return NextResponse.json(
        { erreur: 'datePrestation invalide (format ISO attendu).' },
        { status: 400 }
      );
    }
    const bareme = await trouverBaremeValide(db, {
      societeId,
      prestation: prestation.toUpperCase(),
      date: datePrestation,
    });

    if (!bareme) {
      return NextResponse.json(
        {
          erreur: `Aucun barème trouvé pour la prestation "${prestation}" dans la société "${societe.nom}" à la date de la prestation.`,
          societe: { id: societe.id, nom: societe.nom },
        },
        { status: 404 }
      );
    }

    if (!bareme.active) {
      return NextResponse.json(
        {
          erreur: `Le barème pour la prestation "${prestation}" est désactivé dans la société "${societe.nom}".`,
          bareme: {
            prestation: bareme.prestation,
            active: false,
          },
        },
        { status: 400 }
      );
    }

    // ─── Vérification du plafond annuel (si assureId fourni) ────────────────
    let plafondCheck: PlafondCheckResult | null = null;
    if (assureId) {
      try {
        plafondCheck = await verifierPlafondAnnuel({
          assureId,
          societeId,
          typeActe: prestation.toUpperCase(),
          montantDemande: montantReclame,
          prestataireId: prestataireId || undefined,
          datePrestation,
        });
      } catch (err) {
        console.error('[BAREMES] Erreur vérification plafond annuel :', err);
        // En cas d'erreur de vérification, on poursuit avec le calcul de base
      }
    }

    // ─── Calcul via le SERVICE MÉTIER CENTRALISÉ (audit 2026-12 §13) ────────
    // La carte de calcul du formulaire doit afficher le MÊME résultat que
    // celui qui sera ENREGISTRÉ à la création du dossier (POST /api/dossiers
    // passe par calculerRemboursement) : prise en charge théorique = frais ×
    // taux, puis le plafond borne la prise en charge APRÈS le taux (la prise
    // en charge autorisée) et le ticket modérateur = dépense − autorisée.
    // Ancien moteur local (le plafond bornait la base AVANT le taux) :
    // 100 000 Ar à 80 % plafonnés à 50 000 affichaient 40 000 remboursés /
    // TM 60 000, alors que le dossier enregistré porte 50 000 / 50 000.
    const consommeActe = plafondCheck?.details.consommeActe ?? 0;
    const calcul = calculerRemboursement({
      montantFrais: montantReclame,
      tauxCouverture: bareme.tauxCouverture,
      plafondAnnuel: enNombre(bareme.plafond) ?? 0,
      consommationAnterieure: consommeActe,
    });
    const montantRembourse = calcul.priseEnChargeAutorisee ?? 0;
    const ticketModerateur = calcul.ticketModerateur ?? Math.max(0, montantReclame - montantRembourse);

    // montantCouvert (sémantique historique) = base soumise au plafond :
    // min(montant réclamé, reliquat acte réel quand l'assuré est connu).
    let montantCouvertFinal: Decimal | number = minDecimal(montantReclame, bareme.plafond) ?? montantReclame;
    if (plafondCheck?.details.montantCouvert != null) {
      montantCouvertFinal = plafondCheck.details.montantCouvert;
    }

    // Construction de l'explication en français (monnaie : Ariary)
    const plafondAtteint = superieurA(montantReclame, bareme.plafond) || (calcul.depassementPlafond ?? 0) > 0;
    const plafondAnnuelAtteint = plafondCheck ? !plafondCheck.autorise : false;
    let explication: string;

    if (plafondAnnuelAtteint) {
      // Plafond annuel épuisé — message prioritaire (moteur central)
      explication = plafondCheck!.message;
    } else if (plafondAtteint) {
      explication = [
        `Pour la prestation "${prestation}" de la société "${societe.nom}" :`,
        `Le montant réclamé (${formaterNombre(montantReclame)} Ar) dépasse le plafond disponible de ${formaterNombre(enNombre(montantCouvertFinal) ?? 0)} Ar.`,
        `Avec un taux de couverture de ${bareme.tauxCouverture} %, la prise en charge autorisée est de ${formaterNombre(montantRembourse)} Ar.`,
        `Le ticket modérateur à la charge du bénéficiaire est de ${formaterNombre(ticketModerateur)} Ar.`,
      ].join(' ');
    } else {
      explication = [
        `Pour la prestation "${prestation}" de la société "${societe.nom}" :`,
        `Le montant réclamé (${formaterNombre(montantReclame)} Ar) est couvert.`,
        `Avec un taux de couverture de ${bareme.tauxCouverture} %, la prise en charge est de ${formaterNombre(montantRembourse)} Ar et le ticket modérateur de ${formaterNombre(ticketModerateur)} Ar.`,
      ].join(' ');
    }

    // Ajouter les infos de consommation annuelle à l'explication (garde
    // contre la division par 0 / plafond absent — audit §13 formatAr).
    if (plafondCheck && plafondCheck.autorise && plafondCheck.details.reliquatActe !== undefined && (plafondCheck.details.plafondActe ?? 0) > 0) {
      const pctActe = ((plafondCheck.details.consommeActe! / plafondCheck.details.plafondActe!) * 100).toFixed(1);
      explication += ` Consommation annuelle ${prestation} : ${pctActe} % (${(plafondCheck.details.consommeActe ?? 0).toLocaleString('fr-FR')} / ${(plafondCheck.details.plafondActe ?? 0).toLocaleString('fr-FR')} Ar), reliquat : ${(plafondCheck.details.reliquatActe ?? 0).toLocaleString('fr-FR')} Ar.`;
    }

    const response: Record<string, unknown> = {
      societe: { id: societe.id, nom: societe.nom },
      bareme: {
        prestation: bareme.prestation,
        tauxCouverture: bareme.tauxCouverture,
        plafond: bareme.plafond,
        description: bareme.description ?? null,
        // ─── P1 : traçabilité de la version utilisée pour ce calcul ────────
        id: bareme.id,
        version: bareme.version,
        valideDu: bareme.valideDu,
        valideAu: bareme.valideAu,
        datePrestation,
      },
      calcul: {
        montantReclame,
        plafondAtteint: plafondAtteint || plafondAnnuelAtteint,
        montantCouvert: enNombre(montantCouvertFinal),
        tauxCouverture: bareme.tauxCouverture,
        // Audit 2026-12 §13 : décomposition métier du moteur centralisé
        // (identique à l'enregistrement du dossier — partAssureur = prise en
        // charge autorisée après plafond).
        priseEnChargeTheorique: calcul.priseEnChargeTheorique,
        partContractuelleAssure: calcul.partContractuelleAssure,
        partAssureur: montantRembourse,
        depassementPlafond: calcul.depassementPlafond,
        montantRembourse: Math.round(montantRembourse),
        ticketModerateur: Math.round(ticketModerateur),
      },
      explication,
    };

    // Ajouter les détails du plafond annuel si vérifié
    if (plafondCheck) {
      response.plafondAnnuel = {
        autorise: plafondCheck.autorise,
        raison: plafondCheck.raison,
        message: plafondCheck.message,
        details: plafondCheck.details,
        alertes: plafondCheck.alertes,
      };
    }

    return NextResponse.json(response);
  } catch (error) {
    console.error('Erreur lors du calcul du ticket modérateur :', error);
    return NextResponse.json(
      { erreur: 'Erreur serveur lors du calcul du ticket modérateur.' },
      { status: 500 }
    );
  }
}

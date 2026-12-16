'use client';

/**
 * Présentateur de l'onglet Informations (refactoring P2 — extrait du
 * monolithe dossier-detail.tsx) : sections bénéficiaire, détails du dossier,
 * soins & paiement, gestionnaires et observations.
 * Audit 16/12/2026 §7 : bannière de complétude + badge d'état par champ
 * (Renseigné / À renseigner / À vérifier / Non applicable) — les états sont
 * calculés côté serveur (src/lib/completude-dossier.ts) et simplement affichés.
 */
import {
  User, Building2, Calendar, CreditCard, AlertCircle,
} from 'lucide-react';
import { formatDate, formatMontant, typeDossierLabel } from '../format';
import { cn } from '@/lib/utils';
import type { DossierDetail } from './types';
import type { EtatChamp } from '@/lib/completude-dossier';
import FacturesDossier from './factures-dossier';

export default function InfoTab({ dossier }: { dossier: DossierDetail }) {
  const completude = dossier.completude;
  const etat = (cle: string): EtatChamp | undefined => completude?.champs?.[cle]?.etat;
  return (
    <div className="space-y-6">
      {/* Indicateur de complétude (audit 16/12/2026 §7) — uniquement si le
          serveur l'a fourni (robuste face à une réponse legacy sans le champ). */}
      {completude && (
        <div className="rounded-lg border bg-muted/30 p-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Complétude du dossier</p>
            <p className="text-sm font-semibold">{completude.tauxCompletude}%</p>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-brand-600 dark:bg-brand-400" style={{ width: `${completude.tauxCompletude}%` }} />
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{completude.compteurs.renseigne} renseigné(s)</span>
            <span className="text-amber-600 dark:text-amber-400">{completude.compteurs.aRenseigner} à renseigner</span>
            <span className="text-red-600 dark:text-red-400">{completude.compteurs.aVerifier} à vérifier</span>
            <span>{completude.compteurs.nonApplicable} non applicable(s)</span>
          </div>
          {/* Incohérences structurelles détectées — signalées, jamais corrigées automatiquement */}
          {completude.anomalies.length > 0 && (
            <ul className="mt-3 space-y-1.5 border-t pt-2">
              {completude.anomalies.map((a, i) => (
                <li key={`${a.code}-${i}`} className="flex items-start gap-2 text-xs">
                  <AlertCircle className={cn('h-3.5 w-3.5 mt-0.5 shrink-0', a.priorite === 'HAUTE' ? 'text-red-500' : 'text-amber-500')} />
                  <span className="text-muted-foreground">{a.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Bénéficiaire */}
      <InfoSection title="Bénéficiaire & Assuré">
        <InfoRow label="Bénéficiaire" value={dossier.beneficiaire} icon={User} etat={etat('beneficiaire')} />
        {/* FIX React #31 : la relation `assure` est un OBJET (include Prisma de
            la route de détail) — n'afficher que le nom composé. */}
        <InfoRow label="Assuré" value={nomAssure(dossier.assure)} etat={etat('assure')} />
        <InfoRow label="N° SS" value={dossier.nSS} etat={etat('nSS')} />
        <InfoRow label="Société" value={dossier.societe?.nom} icon={Building2} etat={etat('societe')} />
      </InfoSection>

      {/* Dossier */}
      <InfoSection title="Détails du dossier">
        <InfoRow label="Type" value={typeDossierLabel(dossier.typeDossier)} />
        <InfoRow label="Source" value={dossier.source} />
        {(dossier.numeroTP || dossier.numeroFacture || dossier.nombreFactures != null) && (
          <>
            <InfoRow label="Numéro TP" value={dossier.numeroTP} etat={etat('numeroTP')} />
            <InfoRow label="Numéro de facture" value={dossier.numeroFacture} etat={etat('numeroFacture')} />
            <InfoRow label="Nombre de factures" value={dossier.nombreFactures != null ? String(dossier.nombreFactures) : null} etat={etat('nombreFactures')} />
          </>
        )}
        {/* Cartographie RD : référence principale de la demande + concordance
            des pièces déclarées par l'assuré (miroir du bloc TP ci-dessus). */}
        {(dossier.numeroDemande || dossier.nombrePiecesDeclare != null) && (
          <>
            <InfoRow label="Numéro de demande" value={dossier.numeroDemande} etat={etat('numeroDemande')} />
            <InfoRow label="Nombre de pièces déclarées" value={dossier.nombrePiecesDeclare != null ? String(dossier.nombrePiecesDeclare) : null} />
          </>
        )}
        <InfoRow label="Montant réclamé" value={formatMontant(dossier.montantReclame)} icon={CreditCard} highlight />
        {dossier.montantValide !== null && (
          <InfoRow label="Montant validé" value={formatMontant(dossier.montantValide)} />
        )}
        {dossier.montantPaye !== null && (
          <InfoRow label="Montant payé" value={formatMontant(dossier.montantPaye)} etat={etat('montantPaye')} />
        )}
        {dossier.motifRejet && (
          <div className="flex items-start gap-2 py-1.5">
            <AlertCircle className="h-4 w-4 text-red-500 mt-0.5 shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground">Motif de rejet</p>
              <p className="text-sm font-medium text-red-600">{dossier.motifRejet}</p>
            </div>
          </div>
        )}
      </InfoSection>

      {/* Cartographie réception TP : factures individuelles regroupées sous
          le numéro TP — total = somme, statuts suivi facture par facture. */}
      {dossier.factures && dossier.factures.length > 0 && (
        <FacturesDossier factures={dossier.factures} />
      )}

      {/* Soins */}
      <InfoSection title="Soins & Paiement">
        <InfoRow label="Date des soins" value={dossier.dateSoins ? formatDate(dossier.dateSoins) : null} icon={Calendar} etat={etat('dateSoins')} />
        {/* FIX React #31 : idem pour la relation `prestataire` (objet) —
            afficher son nom avec repli sur la valeur legacy du dossier. */}
        <InfoRow label="Prestataire" value={dossier.prestataire?.nom ?? dossier.prestataireLegacy ?? null} etat={etat('prestataire')} />
        <InfoRow label="Moyen de paiement" value={dossier.moyenPaiement} etat={etat('moyenPaiement')} />
        {dossier.referencePaiement && (
          <InfoRow label="Réf. paiement" value={dossier.referencePaiement} etat={etat('referencePaiement')} />
        )}
      </InfoSection>

      {/* Gestionnaires */}
      <InfoSection title="Gestionnaires">
        <InfoRow label="Accueil" value={dossier.gestionnaireAccueil?.nom} etat={etat('gestAccueil')} />
        <InfoRow label="Technique" value={dossier.gestionnaireTechnique?.nom} etat={etat('gestTechnique')} />
        <InfoRow label="Comptabilité" value={dossier.gestionnaireCompta?.nom} etat={etat('gestCompta')} />
        <InfoRow label="Créé par" value={dossier.createur?.nom} etat={etat('createur')} />
      </InfoSection>

      {/* Observations */}
      {dossier.observations && (
        <InfoSection title="Observations">
          <p className="text-sm text-muted-foreground whitespace-pre-wrap">{dossier.observations}</p>
        </InfoSection>
      )}
    </div>
  );
}

/**
 * Nom composé de l'assuré rattaché (« prénom nom ») — null si aucun assuré.
 * Ne JAMAIS rendre l'objet assure lui-même comme enfant React (erreur #31).
 */
function nomAssure(assure: DossierDetail['assure']): string | null {
  if (!assure) return null;
  const nom = [assure.prenom, assure.nom].filter(Boolean).join(' ').trim();
  return nom || null;
}

function InfoSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">{title}</h4>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1">{children}</div>
    </div>
  );
}

/** Badge d'état de complétude (audit 16/12/2026 §7) — rien pour « Renseigné » :
 * un champ rempli ne porte pas de bruit visuel ; seuls les états demandant une
 * action (ou explicitement non applicables) sont signalés. */
function BadgeEtat({ etat }: { etat: EtatChamp }) {
  if (etat === 'RENSEIGNE') return null;
  if (etat === 'A_RENSEIGNER')
    return <span className="inline-flex shrink-0 items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-400">À renseigner</span>;
  if (etat === 'A_VERIFIER')
    return <span className="inline-flex shrink-0 items-center rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-400">À vérifier</span>;
  return <span className="inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Non applicable</span>;
}

function InfoRow({
  label,
  value,
  icon: Icon,
  highlight,
  etat,
}: {
  label: string;
  value: string | null | undefined;
  icon?: React.ComponentType<{ className?: string }>;
  highlight?: boolean;
  /** État de complétude calculé côté serveur (optionnel — réponse legacy). */
  etat?: EtatChamp;
}) {
  const vide = !(typeof value === 'string' && value);
  return (
    <div className="flex items-start gap-2 py-1.5">
      {Icon && <Icon className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />}
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={cn('text-sm', highlight ? 'font-semibold text-brand-700 dark:text-brand-300' : 'font-medium')}>
          {/* Garde-fou runtime : seule une chaîne non vide est rendue —
              protège d'une nouvelle dérive de type de l'API (cf. React #31). */}
          {typeof value === 'string' && value
            ? value
            : <span className="text-muted-foreground font-normal">—</span>}
        </p>
      </div>
      {/* Le badge « À renseigner » remplace le tiret nu pour l'action attendue ;
          « À vérifier » s'affiche même sur une valeur présente (incohérence). */}
      {etat && (etat === 'A_VERIFIER' || etat === 'NON_APPLICABLE' || vide) && (
        <BadgeEtat etat={etat} />
      )}
    </div>
  );
}

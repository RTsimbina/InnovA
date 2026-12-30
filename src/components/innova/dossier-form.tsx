'use client';

/**
 * Point d'entrée des formulaires de réception — ROUTEUR DE FLUX (refonte
 * TP/RD 2026-12).
 *
 * Exigences de la spécification couvertes :
 *  - « Deux formulaires distincts avec un socle commun » : FormulaireRd
 *    (5 sections) et FormulaireTp (6 sections) partagent champ, sections,
 *    recherches, pièces jointes, récapitulatif, hooks et validations pures ;
 *  - « Suppression du choix TP/RD dans le formulaire RD » : le choix du flux
 *    ne vit PLUS dans le corps du formulaire — il est le point d'entrée
 *    (deux cartes explicites) ou provient du contexte (dialogues de l'espace
 *    Import avec defaultCategorie) ;
 *  - « Conserver des schémas et règles de validation spécifiques à TP et RD »
 *    : validation-rd.ts / validation-tp.ts + contrôles serveur dédiés.
 */
import { useState } from 'react';
import { ReceiptText, FileSignature, ChevronRight } from 'lucide-react';
import type { FluxDossier, DossierCree } from './dossier-form/types';
import FormulaireRd from './dossier-form/formulaire-rd';
import FormulaireTp from './dossier-form/formulaire-tp';

interface DossierFormProps {
  onSuccess?: (dossier: DossierCree) => void;
  defaultCategorie?: FluxDossier;
}

const CARTES_FLUX: { flux: FluxDossier; titre: string; description: string; icone: typeof ReceiptText }[] = [
  {
    flux: 'REGLEMENT_PRESTATAIRE',
    titre: 'TP — Tiers payant / Règlement prestataire',
    description: 'Enregistrer les factures transmises par un prestataire pour leur contrôle, leur validation et leur règlement direct.',
    icone: ReceiptText,
  },
  {
    flux: 'REMBOURSEMENT_ASSURE',
    titre: 'RD — Remboursement direct / Remboursement assuré',
    description: 'Enregistrer la demande de remboursement présentée par l\'assuré après avoir avancé les frais médicaux.',
    icone: FileSignature,
  },
];

export default function DossierForm({ onSuccess, defaultCategorie }: DossierFormProps) {
  const [flux, setFlux] = useState<FluxDossier | ''>(defaultCategorie ?? '');

  if (!flux) {
    return (
      <div className="space-y-4" aria-label="Choix du flux de réception">
        <div>
          <h3 className="text-base font-semibold text-foreground">Nouveau dossier — choisir le flux de réception</h3>
          <p className="text-sm text-muted-foreground mt-1">
            Les deux flux partagent le même socle (référentiels, contrôles, pièces justificatives) ; chaque formulaire adapte ensuite ses sections.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {CARTES_FLUX.map(({ flux: valeur, titre, description, icone: Icone }) => (
            <button
              key={valeur}
              type="button"
              onClick={() => setFlux(valeur)}
              className="group rounded-xl border p-4 text-left transition-colors hover:border-brand-400 hover:bg-brand-50/50 dark:hover:bg-brand-950/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`choix-flux-${valeur}`}
            >
              <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Icone className="size-4 text-brand-600" aria-hidden="true" />
                {titre}
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">{description}</span>
              <span className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-brand-600">
                Ouvrir le formulaire
                <ChevronRight className="size-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return flux === 'REMBOURSEMENT_ASSURE' ? (
    <FormulaireRd onSuccess={onSuccess} retour={() => setFlux('')} />
  ) : (
    <FormulaireTp onSuccess={onSuccess} retour={() => setFlux('')} />
  );
}

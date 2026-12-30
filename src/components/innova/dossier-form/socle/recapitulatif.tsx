'use client';

/**
 * Socle commun TP/RD (refonte 2026-12) — récapitulatif avant enregistrement.
 *
 * Exigences de la spécification couvertes :
 *  - « Ajouter un récapitulatif clair des informations saisies avant
 *    l'enregistrement » (sections finales RD §5 / TP §6) ;
 *  - « Vérification des champs obligatoires » : `erreurs` liste ce qui manque,
 *    cliquable vers le premier champ en erreur via `surAllerErreur`.
 */
import type { ReactNode } from 'react';
import { ClipboardList } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface LigneRecap {
  label: string;
  valeur: ReactNode;
  /** Met en évidence une ligne clé (montant global, référence…). */
  accent?: boolean;
}

export interface BlocRecap {
  titre: string;
  lignes: LigneRecap[];
}

export interface RecapitulatifProps {
  blocs: BlocRecap[];
  /** Champs obligatoires manquants (messages de la validation). */
  erreurs?: string[];
  surAllerErreur?: (message: string) => void;
}

export default function Recapitulatif({ blocs, erreurs, surAllerErreur }: RecapitulatifProps) {
  return (
    <div className="rounded-xl border border-brand-200 dark:border-brand-800 bg-brand-50/50 dark:bg-brand-950/20 overflow-hidden">
      <header className="flex items-center gap-2 px-4 py-2.5 border-b border-brand-200 dark:border-brand-800">
        <ClipboardList className="size-4 text-brand-600" aria-hidden="true" />
        <h4 className="text-sm font-semibold text-foreground">Récapitulatif avant enregistrement</h4>
      </header>
      <div className="p-4 space-y-4">
        {blocs.map(bloc => (
          <div key={bloc.titre} className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{bloc.titre}</p>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
              {bloc.lignes.map(ligne => (
                <div key={ligne.label} className="flex items-baseline justify-between gap-3 min-w-0 border-b border-dashed border-muted/60 pb-1">
                  <dt className="text-xs text-muted-foreground shrink-0">{ligne.label}</dt>
                  <dd className={cn(
                    'text-xs text-right min-w-0 truncate',
                    ligne.accent ? 'font-bold text-foreground' : 'text-foreground/90'
                  )}>
                    {ligne.valeur}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}

        {erreurs && erreurs.length > 0 && (
          <div className="rounded-md border border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950/40 p-3">
            <p className="text-xs font-semibold text-red-700 dark:text-red-300 mb-1">
              Champs obligatoires à compléter :
            </p>
            <ul className="space-y-1">
              {erreurs.map((message, index) => (
                <li key={`${message}-${index}`}>
                  <button
                    type="button"
                    className="text-xs text-red-700 dark:text-red-300 underline underline-offset-2 hover:no-underline text-left"
                    onClick={() => surAllerErreur?.(message)}
                  >
                    {message}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

'use client';

/**
 * Socle commun TP/RD (refonte 2026-12) — champ montant en Ariary.
 *
 * Exigences de la spécification couvertes :
 *  - « montant en Ariary avec format de séparateur de milliers » : la saisie
 *    accepte les espaces et la virgule FR, la valeur formatée est affichée en
 *    direct sous le champ ;
 *  - « vérifier que le montant est positif » et « vérifier la cohérence du
 *    montant et son format » : parsing pur partagé (src/lib/format-montant.ts)
 *    — une saisie invalide produit l'erreur passée par la validation du flux.
 *
 * L'arithmétique reste côté serveur/service central — ce champ n'effectue
 * AUCUN calcul métier : il ne fait que saisir/afficher proprement.
 */
import { parseMontantSaisie, formatMontantAr } from '@/lib/format-montant';

export interface MontantArProps {
  value: string;
  onChange: (valeur: string) => void;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  /** Lecture seule : montant dérivé (somme des factures TP) — jamais recopié. */
  lectureSeule?: boolean;
  /** Message d'erreur porté par la validation du flux (rendu sous le champ). */
  ariaInvalid?: boolean;
  required?: boolean;
}

/** Extrait la valeur numérique validée d'une saisie montant (null si invalide/vide). */
export function montantSaisi(valeur: string): number | null {
  return parseMontantSaisie(valeur);
}

export default function MontantAr({
  value,
  onChange,
  id,
  placeholder = 'ex. 150 000',
  disabled,
  lectureSeule,
  ariaInvalid,
  required,
}: MontantArProps) {
  const montant = parseMontantSaisie(value);
  return (
    <div className="space-y-1">
      <div className="relative">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          className="flex h-9 w-full rounded-xl border border-input bg-transparent px-3 py-1 pr-9 text-sm shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:border-red-500 disabled:cursor-not-allowed disabled:opacity-50"
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          readOnly={lectureSeule}
          aria-invalid={ariaInvalid || undefined}
          aria-required={required || undefined}
          data-testid={id ? `${id}-input` : undefined}
        />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-muted-foreground" aria-hidden="true">
          Ar
        </span>
      </div>
      {/* Aperçu formaté en direct — l'agent voit la valeur canonique enregistrée. */}
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {montant !== null && montant > 0
          ? <>Valeur saisie : <span className="font-medium text-foreground">{formatMontantAr(montant)}</span></>
          : '\u00a0'}
      </p>
    </div>
  );
}

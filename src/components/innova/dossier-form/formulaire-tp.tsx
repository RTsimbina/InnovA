'use client';

/**
 * FORMULAIRE TP — Tiers Payant / Règlement Prestataire (refonte UX/UI et
 * fonctionnelle 2026-12, spécification « Réception et création des dossiers
 * santé »).
 *
 * Six sections conformes à la spécification §5 :
 *   1. Société et bénéficiaire — société sélectionnée D'ABORD, recherche des
 *      bénéficiaires FILTRÉE par société (assurés + ayants droit), identification
 *      et NSS en lecture seule dès la sélection ;
 *   2. Prestataire médical — recherche du référentiel avec vérification
 *      d'existence, références dérivées en lecture seule ; le bénéficiaire du
 *      paiement EST le prestataire (aucun champ redondant : une seule notion) ;
 *   3. Soins et facturation — mode facture UNIQUE ou MULTIPLE, 1..N factures
 *      sous le numéro TP (règle métier conservée), montant global = SOMME
 *      automatique, date propre par facture (colonne additive dateFacture) ;
 *   4. Réception et priorité — type TP prérempli NON MODIFIABLE, numéro TP
 *      GÉNÉRÉ CÔTÉ SERVEUR, date et heure de réception, priorité NORMALE/URGENTE
 *      (garde de rôle serveur identique au PATCH) ;
 *   5. Pièces justificatives — multi-fichiers, contrôles alignés serveur,
 *      compteur automatique ;
 *   6. Observations et récapitulatif — synthèse factures par facture,
 *      confirmation avant création, anti-double soumission.
 *
 * Le moyen de paiement N'EST PLUS DEMANDÉ à la réception (spécification §8).
 */
import { useRef, useState } from 'react';
import { Loader2, Building2, Stethoscope, ReceiptText, Clock4, Paperclip, ClipboardCheck, BadgeCheck, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { getPrestationSelectOptions } from '@/lib/prestations';
import { formatMontantAr } from '@/lib/format-montant';
import ChampFormulaire from './socle/champ-formulaire';
import SectionFormulaire from './socle/section-formulaire';
import RechercheEntite, { type OptionRecherche } from './socle/recherche-entite';
import PiecesJointes, { validerFichier } from './socle/pieces-jointes';
import Recapitulatif from './socle/recapitulatif';
import MontantAr, { montantSaisi } from './socle/montant-ar';
import FormCalcul from './form-calcul';
import { useReferentiels } from './use-referentiels';
import { useSoumissionDossier } from './use-soumission-dossier';
import { useCalculBareme } from './socle/use-calcul-bareme';
import { validerFormulaireTp, sommeFacturesTp, type ModeFacturesTp, type FactureTpSaisie } from './validation-tp';
import {
  aujourdhuiIso,
  maintenantDatetimeLocal,
  type AssureOption,
  type ChargeUtileDossier,
  type DossierCree,
} from './types';

const LABEL_TYPE_BENEFICIAIRE: Record<string, string> = {
  ASSURE: 'Assuré principal',
  CONJOINT: 'Conjoint',
  ENFANT: 'Enfant',
};

const FACTURE_VIDE: FactureTpSaisie = { numeroFacture: '', montant: '', dateFacture: '' };

interface FormulaireTpProps {
  onSuccess?: (dossier: DossierCree) => void;
  /** Retour au choix de flux (sans réinitialiser l'application). */
  retour?: () => void;
}

export default function FormulaireTp({ onSuccess, retour }: FormulaireTpProps) {
  const refs = useReferentiels();
  const { soumettre, enCours, piecesEnUpload } = useSoumissionDossier({ onSuccess });

  // ─── Section 1 — société et bénéficiaire ──────────────────────────────────
  const [societeId, setSocieteId] = useState('');
  const [assureId, setAssureId] = useState('');
  const [assureSelectionne, setAssureSelectionne] = useState<AssureOption | null>(null);
  const [beneficiaire, setBeneficiaire] = useState('');
  const [nSS, setNss] = useState('');

  // ─── Section 2 — prestataire médical ──────────────────────────────────────
  const [prestataireId, setPrestataireId] = useState('');

  // ─── Section 3 — soins et facturation ─────────────────────────────────────
  const [dateSoins, setDateSoins] = useState('');
  const [typeDossier, setTypeDossier] = useState('');
  const [modeFactures, setModeFactures] = useState<ModeFacturesTp>('UNIQUE');
  const [factures, setFactures] = useState<FactureTpSaisie[]>([{ ...FACTURE_VIDE }]);

  // ─── Section 4 — réception et priorité ────────────────────────────────────
  const [dateReceptionHeure, setDateReceptionHeure] = useState(maintenantDatetimeLocal());
  const [priorite, setPriorite] = useState<'NORMALE' | 'URGENTE'>('NORMALE');
  const [motifPriorite, setMotifPriorite] = useState('');

  // ─── Section 5 — pièces justificatives ────────────────────────────────────
  const [pieces, setPieces] = useState<{ file: File; type: string; id: string }[]>([]);
  const [erreursFichiers, setErreursFichiers] = useState<string[]>([]);
  const refFichier = useRef<HTMLInputElement>(null);

  // ─── Section 6 — observations / confirmation ──────────────────────────────
  const [observations, setObservations] = useState('');
  const [erreurs, setErreurs] = useState<Record<string, string>>({});
  const [confirmationOuverte, setConfirmationOuverte] = useState(false);

  const aujourdhui = aujourdhuiIso();
  const maintenantIso = maintenantDatetimeLocal();
  const contratActif = refs.contrats.find(c => c.societeId === societeId && c.statut.toUpperCase() === 'ACTIF');
  const societeSelectionnee = refs.societes.find(s => s.id === societeId);
  const prestataireSelectionne = refs.prestataires.find(p => p.id === prestataireId);

  // Montant global du dossier = SOMME des factures (jamais recopié à la main).
  const totalFactures = sommeFacturesTp(factures);
  const nbFactures = factures.length;

  const { calculResult, calculLoading } = useCalculBareme({
    societeId,
    typeDossier,
    montantReclame: totalFactures > 0 ? totalFactures : null,
    assureId: assureId || undefined,
    prestataireId: prestataireId || undefined,
  });

  // ─── Société D'ABORD — le filtre bénéficiaires suit la société ────────────
  function choisirSociete(valeur: string) {
    setSocieteId(valeur);
    refs.definirSocieteFiltreAssures(valeur);
    // Cohérence : un bénéficiaire hors du périmètre société est désélectionné.
    if (assureId && assureSelectionne && assureSelectionne.societeId !== valeur) {
      setAssureId('');
      setAssureSelectionne(null);
      setNss('');
    }
  }

  function choisirAssure(option: OptionRecherche | null) {
    if (!option) {
      setAssureId('');
      setAssureSelectionne(null);
      setNss('');
      return;
    }
    const assure = assureSelectionne && option.id === assureSelectionne.id
      ? assureSelectionne
      : refs.assures.find(a => a.id === option.id);
    if (!assure) return;
    setAssureId(assure.id);
    setAssureSelectionne(assure);
    setNss(assure.nSS ?? '');
    // Bénéficiaire(s) des soins — prérempli avec le bénéficiaire sélectionné ;
    // le champ reste TEXTUEL : un dossier TP peut regrouper plusieurs
    // bénéficiaires (l'association multi-assuré structurée n'existe pas dans
    // le modèle actuel — constat d'audit, aucune fonctionnalité inventée).
    setBeneficiaire(assure.prenom ? `${assure.prenom} ${assure.nom}` : assure.nom);
  }

  function choisirPrestataire(option: OptionRecherche | null) {
    setPrestataireId(option?.id ?? '');
  }

  // ─── Factures (mode unique / multiple) ────────────────────────────────────
  function changerMode(mode: ModeFacturesTp) {
    setModeFactures(mode);
    if (mode === 'UNIQUE') {
      setFactures(prev => (prev.length > 0 ? [prev[0]] : [{ ...FACTURE_VIDE }]));
    }
  }

  function majFacture(index: number, champ: keyof FactureTpSaisie, valeur: string) {
    setFactures(prev => prev.map((f, i) => (i === index ? { ...f, [champ]: valeur } : f)));
    if (erreurs[`facture-${index}-${champ === 'dateFacture' ? 'date' : champ}`]) {
      setErreurs(prev => ({ ...prev, [`facture-${index}-${champ === 'dateFacture' ? 'date' : champ}`]: '' }));
    }
  }

  function ajouterFacture() {
    setFactures(prev => [...prev, { ...FACTURE_VIDE }]);
  }

  function supprimerFacture(index: number) {
    setFactures(prev => (prev.length > 1 ? prev.filter((_, i) => i !== index) : [{ ...FACTURE_VIDE }]));
  }

  // ─── Pièces jointes ───────────────────────────────────────────────────────
  function ajouterPieces(e: React.ChangeEvent<HTMLInputElement>) {
    const nouveaux = Array.from(e.target.files || []);
    const rejets: string[] = [];
    const acceptes = nouveaux.map(f => {
      const erreur = validerFichier(f);
      if (erreur) {
        rejets.push(erreur);
        return null;
      }
      // Cartographie TP : le justificatif attendu est LA facture du prestataire.
      return { file: f, type: 'FACTURE', id: Math.random().toString(36).slice(2) };
    }).filter(Boolean) as { file: File; type: string; id: string }[];
    setErreursFichiers(rejets);
    setPieces(prev => [...prev, ...acceptes]);
    if (refFichier.current) refFichier.current.value = '';
  }

  // ─── Validation et soumission ─────────────────────────────────────────────
  function etatCourant() {
    return {
      societeId,
      beneficiaire,
      assureId,
      prestataireId,
      typeDossier,
      dateReceptionHeure,
      dateSoins,
      modeFactures,
      factures,
    };
  }

  function valider() {
    const resultat = validerFormulaireTp(etatCourant(), { aujourdhui, maintenantIso });
    if (priorite === 'URGENTE' && !motifPriorite.trim()) {
      resultat.erreurs.motifPriorite = 'Un motif est requis pour une priorité URGENTE (tracé dans l\u2019historique du dossier).';
      resultat.messages.push(resultat.erreurs.motifPriorite);
      resultat.valide = false;
    }
    setErreurs(resultat.erreurs);
    return resultat;
  }

  function demanderConfirmation() {
    const resultat = valider();
    if (!resultat.valide) {
      toast.error('Champs obligatoires à compléter — les erreurs sont signalées sous chaque champ.');
      return;
    }
    setConfirmationOuverte(true);
  }

  function soumettreConfirmation() {
    setConfirmationOuverte(false);
    const charge: ChargeUtileDossier = {
      dateReception: dateReceptionHeure,
      societeId,
      beneficiaire: beneficiaire.trim(),
      typeDossier,
      categorieDossier: 'REGLEMENT_PRESTATAIRE',
      montantReclame: totalFactures,
      gestionnaireAccueilId: refs.gestionnaires[0]?.id || null,
      assureId: assureId || undefined,
      nSS: nSS.trim() || undefined,
      prestataireId: prestataireId || undefined,
      dateSoins: dateSoins || undefined,
      observations: observations.trim() || undefined,
      factures: factures.map(f => ({
        numeroFacture: f.numeroFacture.trim(),
        montant: montantSaisi(f.montant) as number,
        dateFacture: f.dateFacture || undefined,
      })),
      priorite,
      motifPriorite: priorite === 'URGENTE' ? motifPriorite.trim() : undefined,
    };
    soumettre(charge, pieces);
  }

  const optionsAssures: OptionRecherche[] = refs.assures.map(a => ({
    id: a.id,
    label: a.prenom ? `${a.prenom} ${a.nom}` : a.nom,
    sousTitre: [
      LABEL_TYPE_BENEFICIAIRE[a.typeBeneficiaire ?? 'ASSURE'] ?? 'Bénéficiaire',
      a.matricule ? `mat. ${a.matricule}` : null,
      a.nSS ? `NSS ${a.nSS}` : null,
    ].filter(Boolean).join(' — '),
    inactif: a.actif === false,
  }));

  const optionsPrestataires: OptionRecherche[] = refs.prestataires.map(p => ({
    id: p.id,
    label: p.nom,
    sousTitre: p.type,
    inactif: p.actif === false,
  }));

  return (
    <form
      onSubmit={e => { e.preventDefault(); demanderConfirmation(); }}
      className="space-y-4"
      aria-label="Formulaire de réception TP — règlement prestataire"
    >
      {/* Légende commune + contexte du flux */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <ReceiptText className="size-5 text-brand-600" aria-hidden="true" />
            Formulaire de réception – TP (Tiers payant / Règlement prestataire)
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            Objectif : enregistrer les factures transmises par un prestataire pour permettre leur contrôle, leur validation et leur règlement direct.
            Les champs marqués <span className="text-red-600 dark:text-red-400 font-semibold">*</span> sont obligatoires.
          </p>
        </div>
        {retour && (
          <Button type="button" variant="ghost" size="sm" onClick={retour} className="shrink-0">
            Changer de flux
          </Button>
        )}
      </div>

      {/* ─── Section 1 — Société et bénéficiaire ──────────────────────────── */}
      <SectionFormulaire
        numero={1}
        titre="Société et bénéficiaire"
        description="Sélectionnez d'abord la société souscriptrice : la recherche des bénéficiaires (assurés et ayants droit) est filtrée par cette société."
        icone={<Building2 className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChampFormulaire label="Nom société (souscripteur)" requis erreur={erreurs.societeId} id="tp-societe">
            <select
              id="tp-societe"
              value={societeId}
              onChange={e => choisirSociete(e.target.value)}
              className="flex h-9 w-full rounded-xl border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              data-testid="tp-societe"
            >
              <option value="">Sélectionner la société…</option>
              {refs.societes.map(s => <option key={s.id} value={s.id}>{s.nom}{s.actif === false ? ' (inactive)' : ''}</option>)}
            </select>
          </ChampFormulaire>

          <ChampFormulaire label="Contrat du souscripteur" id="tp-contrat" aide={societeId && !contratActif ? 'Aucun contrat actif trouvé pour ce souscripteur.' : undefined}>
            {societeId && contratActif ? (
              <div className="flex h-9 items-center gap-2 rounded-xl border bg-muted/50 px-3 text-sm" data-testid="tp-contrat-lecture">
                <span className="truncate">{contratActif.reference}</span>
                <span className="ml-auto text-[10px] uppercase tracking-wide text-muted-foreground shrink-0">
                  du {contratActif.dateDebut?.slice(0, 10)} au {contratActif.dateFin?.slice(0, 10)}
                </span>
              </div>
            ) : (
              <div className="flex h-9 items-center rounded-xl border border-dashed px-3 text-xs text-muted-foreground">
                {societeId ? 'Vérifier la cohérence du rattachement.' : 'Affiché après sélection de la société.'}
              </div>
            )}
          </ChampFormulaire>
        </div>

        <ChampFormulaire
          label="Recherche du bénéficiaire"
          facultatif
          erreur={erreurs.assureId}
          id="tp-assure"
          aide="Assurés et ayants droit de la société sélectionnée — l'association alimente les contrôles de plafond. Un dossier TP peut regrouper plusieurs bénéficiaires (texte libre ci-dessous)."
        >
          <RechercheEntite
            id="tp-assure"
            placeholder="Nom, prénom, matricule ou NSS…"
            valeur={assureId}
            onSelect={choisirAssure}
            options={optionsAssures}
            onRecherche={refs.chercherAssuresDebounce}
            chargement={refs.chargementAssures}
            aucunResultat="Aucun bénéficiaire trouvé pour cette société — saisir les bénéficiaires en texte libre."
            testid="tp-recherche-assure"
          />
        </ChampFormulaire>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChampFormulaire
            label="Bénéficiaire(s) des soins"
            requis
            erreur={erreurs.beneficiaire}
            id="tp-beneficiaire"
            aide="Prérempli avec le bénéficiaire sélectionné — complété librement si le dossier TP regroupe plusieurs bénéficiaires."
          >
            <Textarea
              id="tp-beneficiaire"
              value={beneficiaire}
              onChange={e => setBeneficiaire(e.target.value)}
              placeholder="Nom(s) du/des patient(s) concerné(s)"
              rows={2}
            />
          </ChampFormulaire>

          <ChampFormulaire label="Numéro de sécurité sociale" id="tp-nss" aide={assureId ? 'Récupéré automatiquement — non modifiable.' : 'Renseigné uniquement si le bénéficiaire est dans le référentiel.'}>
            <Input
              id="tp-nss"
              value={nSS}
              onChange={e => setNss(e.target.value)}
              placeholder="SS-XXXXXX"
              readOnly={Boolean(assureId)}
              aria-readonly={assureId ? true : undefined}
            />
          </ChampFormulaire>
        </div>

        {assureSelectionne && (
          <p className="text-xs text-muted-foreground" data-testid="tp-identification-assure">
            Identification : {assureSelectionne.prenom ? `${assureSelectionne.prenom} ${assureSelectionne.nom}` : assureSelectionne.nom}
            {assureSelectionne.matricule ? ` — matricule ${assureSelectionne.matricule}` : ''}
            {assureSelectionne.typeBeneficiaire && assureSelectionne.typeBeneficiaire !== 'ASSURE'
              ? ` — ${LABEL_TYPE_BENEFICIAIRE[assureSelectionne.typeBeneficiaire] ?? 'ayant droit'}`
              : ''}
            {' — affiliation vérifiée à l\u2019enregistrement (bénéficiaire de la société sélectionnée).'}
          </p>
        )}
      </SectionFormulaire>

      {/* ─── Section 2 — Prestataire médical ──────────────────────────────── */}
      <SectionFormulaire
        numero={2}
        titre="Prestataire médical"
        description="Prestataire du référentiel (existence vérifiée) — c'est lui le bénéficiaire du règlement : aucune double saisie."
        icone={<Stethoscope className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <ChampFormulaire label="Nom prestataire" requis erreur={erreurs.prestataireId} id="tp-prestataire">
          <RechercheEntite
            id="tp-prestataire"
            placeholder="Nom du prestataire (clinique, pharmacie, laboratoire…)"
            valeur={prestataireId}
            onSelect={choisirPrestataire}
            options={optionsPrestataires}
            onRecherche={refs.chercherPrestatairesDebounce}
            chargement={refs.chargementPrestataires}
            aucunResultat="Prestataire introuvable dans le référentiel — le compléter avant la réception."
            testid="tp-recherche-prestataire"
          />
        </ChampFormulaire>

        {prestataireSelectionne && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2" data-testid="tp-prestataire-infos">
            <BadgeCheck className="size-4 text-brand-600 shrink-0" aria-hidden="true" />
            <span className="text-xs font-medium text-foreground">{prestataireSelectionne.nom}</span>
            <span className="text-xs text-muted-foreground">{prestataireSelectionne.type}</span>
            {prestataireSelectionne.statut && (
              <span className="rounded-full border border-info-200 bg-info-50 px-2 py-px text-[10px] font-semibold text-info-700 dark:border-info-800 dark:bg-info-950/40 dark:text-info-300">
                {prestataireSelectionne.statut}
              </span>
            )}
            <span className="ml-auto text-[10px] uppercase tracking-wide text-muted-foreground">
              Bénéficiaire du paiement : {prestataireSelectionne.nom}
            </span>
          </div>
        )}
      </SectionFormulaire>

      {/* ─── Section 3 — Soins et facturation ─────────────────────────────── */}
      <SectionFormulaire
        numero={3}
        titre="Soins et facturation"
        description="Facture unique ou factures multiples regroupées sous le numéro TP — le montant global du dossier est la somme automatique de ses factures."
        icone={<ReceiptText className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChampFormulaire label="Date des soins" erreur={erreurs.dateSoins} id="tp-date-soins" facultatif>
            <Input
              id="tp-date-soins"
              type="date"
              value={dateSoins}
              max={aujourdhui}
              onChange={e => setDateSoins(e.target.value)}
            />
          </ChampFormulaire>

          <ChampFormulaire label="Type de soins" requis erreur={erreurs.typeDossier} id="tp-type">
            <select
              id="tp-type"
              value={typeDossier}
              onChange={e => setTypeDossier(e.target.value)}
              className="flex h-9 w-full rounded-xl border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
            >
              <option value="">Sélectionner le type de soins…</option>
              {getPrestationSelectOptions().map(group => (
                <optgroup key={group.group} label={group.group}>
                  {group.options.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </ChampFormulaire>
        </div>

        {/* Mode de saisie — facture unique / factures multiples */}
        <div className="flex items-center gap-2" role="group" aria-label="Mode de saisie des factures">
          {(['UNIQUE', 'MULTIPLE'] as ModeFacturesTp[]).map(mode => (
            <button
              key={mode}
              type="button"
              onClick={() => changerMode(mode)}
              aria-pressed={modeFactures === mode}
              className={`rounded-full px-4 py-1.5 text-xs font-medium transition-colors ${
                modeFactures === mode
                  ? 'bg-brand-600 text-white shadow-sm'
                  : 'border border-input text-muted-foreground hover:bg-accent'
              }`}
              data-testid={`tp-mode-${mode.toLowerCase()}`}
            >
              {mode === 'UNIQUE' ? 'Facture unique' : 'Factures multiples'}
            </button>
          ))}
        </div>

        {/* Factures individuelles — tableau compact (1..N sous le numéro TP) */}
        <div className="rounded-lg border overflow-x-auto" data-testid="tp-factures">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr className="text-left text-muted-foreground">
                <th className="px-3 py-2 font-medium text-xs min-w-[180px]">N° facture individuel</th>
                <th className="px-3 py-2 font-medium text-xs min-w-[140px]">Date facture</th>
                <th className="px-3 py-2 font-medium text-xs text-right min-w-[150px]">Montant facture (Ar)</th>
                <th className="px-3 py-2 w-10"><span className="sr-only">Supprimer</span></th>
              </tr>
            </thead>
            <tbody>
              {factures.map((facture, i) => (
                <tr key={i} className="border-t">
                  <td className="px-3 py-1.5">
                    <Input
                      value={facture.numeroFacture}
                      onChange={e => majFacture(i, 'numeroFacture', e.target.value)}
                      placeholder={`FAC-00${i + 1}`}
                      aria-label={`Numéro de la facture ${i + 1}`}
                      className="h-8"
                      aria-invalid={Boolean(erreurs[`facture-${i}-numero`]) || undefined}
                    />
                    {erreurs[`facture-${i}-numero`] && (
                      <p role="alert" className="text-[11px] font-medium text-red-600 dark:text-red-400 mt-1">
                        {erreurs[`facture-${i}-numero`]}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    <Input
                      type="date"
                      value={facture.dateFacture}
                      max={aujourdhui}
                      onChange={e => majFacture(i, 'dateFacture', e.target.value)}
                      aria-label={`Date de la facture ${i + 1}`}
                      className="h-8"
                      aria-invalid={Boolean(erreurs[`facture-${i}-date`]) || undefined}
                    />
                    {erreurs[`facture-${i}-date`] && (
                      <p role="alert" className="text-[11px] font-medium text-red-600 dark:text-red-400 mt-1">
                        {erreurs[`facture-${i}-date`]}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    <Input
                      type="text"
                      inputMode="decimal"
                      value={facture.montant}
                      onChange={e => majFacture(i, 'montant', e.target.value)}
                      placeholder="0.00"
                      aria-label={`Montant de la facture ${i + 1}`}
                      className="h-8 text-right"
                      aria-invalid={Boolean(erreurs[`facture-${i}-montant`]) || undefined}
                    />
                    {erreurs[`facture-${i}-montant`] && (
                      <p role="alert" className="text-[11px] font-medium text-red-600 dark:text-red-400 mt-1">
                        {erreurs[`facture-${i}-montant`]}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Supprimer la facture ${i + 1}`}
                      onClick={() => supprimerFacture(i)}
                      title="Retirer cette facture du numéro TP"
                    >
                      <Trash2 className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t bg-muted/50">
                <td className="px-3 py-2 text-xs font-medium" colSpan={2}>
                  Montant global du numéro TP (somme des {nbFactures} facture{nbFactures > 1 ? 's' : ''}) :{' '}
                  <span className="font-semibold text-foreground" data-testid="total-factures">
                    {formatMontantAr(totalFactures)}
                  </span>
                </td>
                <td className="px-3 py-2 text-right" colSpan={2}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={ajouterFacture}
                    title="Ajouter une facture individuelle sous ce numéro TP"
                    data-testid="tp-ajouter-facture"
                  >
                    <Plus className="h-3 w-3 mr-1" aria-hidden="true" />Ajouter une facture
                  </Button>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        {erreurs.factures && (
          <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">{erreurs.factures}</p>
        )}

        <FormCalcul calculResult={calculResult} calculLoading={calculLoading} />
      </SectionFormulaire>

      {/* ─── Section 4 — Réception et priorité ────────────────────────────── */}
      <SectionFormulaire
        numero={4}
        titre="Réception et priorité"
        description="Le numéro TP est généré automatiquement à l'enregistrement (TP-ANNÉE-NNNNNN) — il n'est plus saisi. La priorité URGENTE exige un motif et est tracée."
        icone={<Clock4 className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChampFormulaire label="Type de dossier" id="tp-flux-lecture">
            <div className="flex h-9 items-center gap-2 rounded-xl border bg-muted/50 px-3 text-sm" data-testid="tp-flux-lecture">
              <BadgeCheck className="size-4 text-brand-600 shrink-0" aria-hidden="true" />
              <span className="truncate">Règlement Prestataire (TP)</span>
            </div>
          </ChampFormulaire>

          <ChampFormulaire label="Numéro TP" id="tp-numero-tp" aide={`Généré automatiquement à l'enregistrement (TP-${new Date().getFullYear()}-NNNNNN) — référence regroupant les factures individuelles.`}>
            <div className="flex h-9 items-center rounded-xl border border-dashed px-3 text-xs text-muted-foreground" data-testid="tp-numero-tp-auto">
              Généré automatiquement à l&apos;enregistrement
            </div>
          </ChampFormulaire>

          <ChampFormulaire label="Date et heure de réception" requis erreur={erreurs.dateReceptionHeure} id="tp-date-reception">
            <Input
              id="tp-date-reception"
              type="datetime-local"
              value={dateReceptionHeure}
              onChange={e => setDateReceptionHeure(e.target.value)}
              max={maintenantIso}
            />
          </ChampFormulaire>

          <ChampFormulaire label="Priorité" id="tp-priorite" aide="URGENT ne modifie jamais les barèmes ni les plafonds (règle du circuit cible).">
            <select
              id="tp-priorite"
              value={priorite}
              onChange={e => setPriorite(e.target.value as 'NORMALE' | 'URGENTE')}
              className="flex h-9 w-full rounded-xl border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              data-testid="tp-priorite"
            >
              <option value="NORMALE">Normale</option>
              <option value="URGENTE">Urgente</option>
            </select>
          </ChampFormulaire>
        </div>

        {priorite === 'URGENTE' && (
          <ChampFormulaire label="Motif de la priorité URGENTE" requis erreur={erreurs.motifPriorite} id="tp-motif-priorite">
            <Input
              id="tp-motif-priorite"
              value={motifPriorite}
              onChange={e => setMotifPriorite(e.target.value)}
              placeholder="ex. Intervention chirurgicale programmée dans 48 h"
              data-testid="tp-motif-priorite"
            />
          </ChampFormulaire>
        )}
      </SectionFormulaire>

      {/* ─── Section 5 — Pièces justificatives ────────────────────────────── */}
      <SectionFormulaire
        numero={5}
        titre="Pièces justificatives"
        description="Justificatifs transmis par le prestataire — contrôles d'extension et de taille identiques au serveur."
        icone={<Paperclip className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <PiecesJointes
          pieces={pieces}
          enUpload={piecesEnUpload}
          refFichier={refFichier}
          onAjouter={ajouterPieces}
          onSupprimer={id => setPieces(prev => prev.filter(p => p.id !== id))}
          onChangerType={(id, type) => setPieces(prev => prev.map(p => (p.id === id ? { ...p, type } : p)))}
          erreursFichiers={erreursFichiers}
          titreAide="Types recommandés : factures détaillées, feuilles de soins, justificatifs complémentaires."
        />
      </SectionFormulaire>

      {/* ─── Section 6 — Observations et récapitulatif ────────────────────── */}
      <SectionFormulaire
        numero={6}
        titre="Observations et récapitulatif"
        description="Note libre pour l'agent, puis vérification facture par facture avant enregistrement."
        icone={<ClipboardCheck className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <ChampFormulaire label="Commentaire" facultatif id="tp-observations">
          <Textarea
            id="tp-observations"
            value={observations}
            onChange={e => setObservations(e.target.value)}
            placeholder="Observation ou information complémentaire…"
            rows={3}
          />
        </ChampFormulaire>

        <Recapitulatif
          erreurs={(() => {
            const r = validerFormulaireTp(etatCourant(), { aujourdhui, maintenantIso });
            if (priorite === 'URGENTE' && !motifPriorite.trim()) {
              r.messages.push('Un motif est requis pour une priorité URGENTE (tracé dans l\u2019historique du dossier).');
            }
            return r.messages;
          })()}
          blocs={[
            {
              titre: 'Souscription et bénéficiaires',
              lignes: [
                { label: 'Société', valeur: societeSelectionnee?.nom ?? '—' },
                { label: 'Contrat', valeur: contratActif ? contratActif.reference : '—' },
                { label: 'Bénéficiaire(s)', valeur: beneficiaire || '—' },
                { label: 'NSS', valeur: nSS || '—' },
              ],
            },
            {
              titre: 'Prestataire du règlement',
              lignes: [
                { label: 'Prestataire (bénéficiaire du paiement)', valeur: prestataireSelectionne?.nom ?? '—' },
                { label: 'Date des soins', valeur: dateSoins || '—' },
                { label: 'Type de soins', valeur: typeDossier || '—' },
              ],
            },
            {
              titre: 'Factures du numéro TP',
              lignes: [
                ...factures.map((f, i) => ({
                  label: `Facture ${i + 1}`,
                  valeur: `${f.numeroFacture.trim() || '—'}${f.dateFacture ? ` (${f.dateFacture})` : ''} — ${formatMontantAr(montantSaisi(f.montant) ?? 0)}`,
                })),
                { label: 'Montant global', valeur: formatMontantAr(totalFactures), accent: true },
                { label: 'Nombre de factures', valeur: `${nbFactures}` },
              ],
            },
            {
              titre: 'Réception',
              lignes: [
                { label: 'Type de dossier', valeur: 'Règlement Prestataire (TP)' },
                { label: 'Numéro TP', valeur: 'généré à l\u2019enregistrement' },
                { label: 'Date et heure de réception', valeur: dateReceptionHeure.replace('T', ' à ') || '—' },
                { label: 'Priorité', valeur: priorite === 'URGENTE' ? `Urgente — ${motifPriorite || 'motif à compléter'}` : 'Normale', accent: priorite === 'URGENTE' },
                { label: 'Pièces jointes', valeur: `${pieces.length}` },
              ],
            },
          ]}
        />

        <div className="sticky bottom-0 -mx-4 -mb-4 border-t bg-card/95 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-card/80 flex items-center justify-between gap-3 rounded-b-xl">
          <p className="text-xs text-muted-foreground hidden sm:block">
            Les champs marqués <span className="text-red-600 dark:text-red-400 font-semibold">*</span> sont obligatoires — confirmation avant création.
          </p>
          <Button
            type="submit"
            disabled={enCours}
            className="bg-brand-600 hover:bg-brand-700"
            data-testid="tp-enregistrer"
          >
            {enCours
              ? <><Loader2 className="size-4 animate-spin mr-2" aria-hidden="true" /> Enregistrement…</>
              : <><ClipboardCheck className="size-4 mr-2" aria-hidden="true" /> Vérifier et enregistrer</>}
          </Button>
        </div>
      </SectionFormulaire>

      {/* Confirmation avant création (spec §5 — « Confirmation de création »). */}
      <AlertDialog open={confirmationOuverte} onOpenChange={setConfirmationOuverte}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmer la création du dossier TP ?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <span className="block">
                  Prestataire : <strong>{prestataireSelectionne?.nom ?? '—'}</strong> — société : <strong>{societeSelectionnee?.nom ?? '—'}</strong>
                </span>
                <span className="block">
                  {nbFactures} facture{nbFactures > 1 ? 's' : ''} — montant global :{' '}
                  <strong>{formatMontantAr(totalFactures)}</strong>
                </span>
                <span className="block text-muted-foreground">
                  Le numéro TP et le numéro de dossier seront générés automatiquement. Les données ne peuvent plus être modifiées avant la validation métier.
                </span>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={enCours}>Revenir à la saisie</AlertDialogCancel>
            <AlertDialogAction
              disabled={enCours}
              className="bg-brand-600 hover:bg-brand-700"
              data-testid="tp-confirmer"
              onClick={e => { e.preventDefault(); soumettreConfirmation(); }}
            >
              {enCours && <Loader2 className="size-4 animate-spin mr-2" aria-hidden="true" />}
              Confirmer la création
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

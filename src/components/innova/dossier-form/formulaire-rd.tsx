'use client';

/**
 * FORMULAIRE RD — Remboursement Assuré (refonte UX/UI et fonctionnelle
 * 2026-12, spécification « Réception et création des dossiers santé »).
 *
 * Cinq sections conformes à la spécification §4 :
 *   1. Bénéficiaire et contrat — recherche dynamique (assurés principaux +
 *      ayants droit), récupération automatique NSS/souscripteur/contrat,
 *      informations récupérées en LECTURE SEULE ;
 *   2. Informations sur les soins — date bornée, prestataire du référentiel
 *      (recherche + autocomplétion), type de soins ;
 *   3. Détails de la demande — type RD prérempli NON MODIFIABLE (le choix
 *      TP/RD a disparu du formulaire), montant Ariary formaté, numéro de
 *      demande GÉNÉRÉ CÔTÉ SERVEUR, date de demande préremplie ;
 *   4. Pièces justificatives — multi-fichiers, contrôles extension/taille
 *      alignés serveur, compteur automatique, suppression avant sauvegarde ;
 *   5. Observations et récapitulatif — synthèse, champs manquants cliquables,
 *      confirmation avant création, anti-double soumission.
 *
 * Le moyen de paiement N'EST PLUS DEMANDÉ à la réception (spécification §8 :
 * ne pas l'imposer si aucune règle existante ne le justifie — il reste
 * modifiable par les étapes habilitées via le PATCH existant).
 */
import { useRef, useState } from 'react';
import { Loader2, Users, Stethoscope, FileText, Paperclip, ClipboardCheck, BadgeCheck, FileSignature } from 'lucide-react';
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
import { validerFormulaireRd } from './validation-rd';
import {
  aujourdhuiIso,
  type AssureOption,
  type ChargeUtileDossier,
  type DossierCree,
} from './types';

const LABEL_TYPE_BENEFICIAIRE: Record<string, string> = {
  ASSURE: 'Assuré principal',
  CONJOINT: 'Conjoint',
  ENFANT: 'Enfant',
};

interface FormulaireRdProps {
  onSuccess?: (dossier: DossierCree) => void;
  /** Retour au choix de flux (sans réinitialiser l'application). */
  retour?: () => void;
}

export default function FormulaireRd({ onSuccess, retour }: FormulaireRdProps) {
  const refs = useReferentiels();
  const { soumettre, enCours, piecesEnUpload } = useSoumissionDossier({ onSuccess });

  // ─── Section 1 — bénéficiaire et contrat ──────────────────────────────────
  const [assureId, setAssureId] = useState('');
  const [assureSelectionne, setAssureSelectionne] = useState<AssureOption | null>(null);
  const [beneficiaire, setBeneficiaire] = useState('');
  const [societeId, setSocieteId] = useState('');
  const [nSS, setNss] = useState('');

  // ─── Section 2 — informations sur les soins ───────────────────────────────
  const [dateSoins, setDateSoins] = useState('');
  const [prestataireId, setPrestataireId] = useState('');
  const [typeDossier, setTypeDossier] = useState('');

  // ─── Section 3 — détails de la demande ────────────────────────────────────
  const [montant, setMontant] = useState('');
  const [dateDemande, setDateDemande] = useState(aujourdhuiIso());

  // ─── Section 4 — pièces justificatives ────────────────────────────────────
  const [pieces, setPieces] = useState<{ file: File; type: string; id: string }[]>([]);
  const [erreursFichiers, setErreursFichiers] = useState<string[]>([]);
  const [nombrePiecesDeclare, setNombrePiecesDeclare] = useState('');
  const [nombrePiecesManuel, setNombrePiecesManuel] = useState(false);
  const refFichier = useRef<HTMLInputElement>(null);

  // ─── Section 5 — observations / confirmation ──────────────────────────────
  const [observations, setObservations] = useState('');
  const [erreurs, setErreurs] = useState<Record<string, string>>({});
  const [confirmationOuverte, setConfirmationOuverte] = useState(false);

  const aujourdhui = aujourdhuiIso();
  const contratActif = refs.contrats.find(c => c.societeId === societeId && c.statut.toUpperCase() === 'ACTIF');
  const societeSelectionnee = refs.societes.find(s => s.id === societeId);

  // Calcul du ticket modérateur (estimation — conservée des deux flux).
  const { calculResult, calculLoading } = useCalculBareme({
    societeId,
    typeDossier,
    montantReclame: montantSaisi(montant),
    assureId: assureId || undefined,
    prestataireId: prestataireId || undefined,
  });

  // ─── Sélection d'un bénéficiaire — remplissage automatique LECTURE SEULE ──
  function choisirAssure(option: OptionRecherche | null) {
    if (!option) {
      // Désélection → retour à la saisie libre (l'agent choisit explicitement).
      setAssureId('');
      setAssureSelectionne(null);
      setBeneficiaire('');
      setNss('');
      return;
    }
    const assure = assureSelectionne && option.id === assureSelectionne.id
      ? assureSelectionne
      : refs.assures.find(a => a.id === option.id);
    if (!assure) return;
    setAssureId(assure.id);
    setAssureSelectionne(assure);
    setBeneficiaire(assure.prenom ? `${assure.prenom} ${assure.nom}` : assure.nom);
    setNss(assure.nSS ?? '');
    // Souscripteur dérivé de la relation Assure.societeId (relation existante).
    if (assure.societeId && assure.societeId !== societeId) {
      if (societeId) toast.info('Souscripteur ajusté : celui du bénéficiaire sélectionné.');
      setSocieteId(assure.societeId);
    }
  }

  function choisirSociete(valeur: string) {
    setSocieteId(valeur);
    // Le filtre serveur borne la recherche aux bénéficiaires de la société.
    refs.definirSocieteFiltreAssures(valeur);
    // Un bénéficiaire sélectionné qui ne serait plus dans le périmètre est désélectionné.
    if (assureId && assureSelectionne && assureSelectionne.societeId !== valeur) {
      setAssureId('');
      setAssureSelectionne(null);
      setBeneficiaire('');
      setNss('');
    }
  }

  function ajouterPieces(e: React.ChangeEvent<HTMLInputElement>) {
    const nouveaux = Array.from(e.target.files || []);
    const rejets: string[] = [];
    const acceptes = nouveaux.map(f => {
      const erreur = validerFichier(f);
      if (erreur) {
        rejets.push(erreur);
        return null;
      }
      // Cartographie RD : pièces hétérogènes (ordonnance, facture, décompte…).
      return { file: f, type: 'AUTRE', id: Math.random().toString(36).slice(2) };
    }).filter(Boolean) as { file: File; type: string; id: string }[];
    setErreursFichiers(rejets);
    setPieces(prev => [...prev, ...acceptes]);
    if (refFichier.current) refFichier.current.value = '';
  }

  // Compteur automatique du nombre de pièces (surchargable — l'assuré peut
  // déclarer plus de pièces que celles scannées à la réception ; l'écart reste
  // contrôlé dans le détail du dossier, comportement conservé).
  const nombrePiecesAuto = String(pieces.length);

  // ─── Validation et soumission ─────────────────────────────────────────────
  function etatCourant() {
    return { beneficiaire, assureId, societeId, typeDossier, montant, dateDemande, dateSoins };
  }

  function valider() {
    const resultat = validerFormulaireRd(etatCourant(), { aujourdhui });
    setErreurs(resultat.erreurs);
    return resultat;
  }

  function soumettreConfirmation() {
    setConfirmationOuverte(false);
    const charge: ChargeUtileDossier = {
      dateReception: dateDemande,
      societeId,
      beneficiaire: beneficiaire.trim(),
      typeDossier,
      categorieDossier: 'REMBOURSEMENT_ASSURE',
      montantReclame: montantSaisi(montant) as number,
      gestionnaireAccueilId: refs.gestionnaires[0]?.id || null,
      assureId: assureId || undefined,
      nSS: nSS.trim() || undefined,
      prestataireId: prestataireId || undefined,
      dateSoins: dateSoins || undefined,
      observations: observations.trim() || undefined,
      nombrePiecesDeclare: nombrePiecesDeclare === '' ? undefined : Math.max(0, parseInt(nombrePiecesDeclare, 10) || 0),
    };
    soumettre(charge, pieces);
  }

  function demanderConfirmation() {
    const resultat = valider();
    if (!resultat.valide) {
      toast.error('Champs obligatoires à compléter — les erreurs sont signalées sous chaque champ.');
      return;
    }
    setConfirmationOuverte(true);
  }

  // Options de recherche bénéficiaire — assurés principaux ET ayants droit.
  const optionsAssures: OptionRecherche[] = refs.assures.map(a => ({
    id: a.id,
    label: a.prenom ? `${a.prenom} ${a.nom}` : a.nom,
    sousTitre: [
      LABEL_TYPE_BENEFICIAIRE[a.typeBeneficiaire ?? 'ASSURE'] ?? 'Bénéficiaire',
      a.matricule ? `mat. ${a.matricule}` : null,
      a.nSS ? `NSS ${a.nSS}` : null,
      a.nomSociete ?? null,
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
      aria-label="Formulaire de réception RD — remboursement assuré"
    >
      {/* Légende commune + contexte du flux */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <FileSignature className="size-5 text-brand-600" aria-hidden="true" />
            Formulaire de réception – RD (Remboursement direct / Remboursement assuré)
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            Objectif : enregistrer la demande de remboursement présentée par l&apos;assuré après avoir avancé les frais médicaux.
            Les champs marqués <span className="text-red-600 dark:text-red-400 font-semibold">*</span> sont obligatoires.
          </p>
        </div>
        {retour && (
          <Button type="button" variant="ghost" size="sm" onClick={retour} className="shrink-0">
            Changer de flux
          </Button>
        )}
      </div>

      {/* ─── Section 1 — Bénéficiaire et contrat ──────────────────────────── */}
      <SectionFormulaire
        numero={1}
        titre="Bénéficiaire et contrat"
        description="Recherchez le bénéficiaire (assuré principal ou ayant droit) : le souscripteur, le numéro de sécurité sociale et le contrat sont récupérés automatiquement."
        icone={<Users className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <ChampFormulaire label="Recherche du bénéficiaire" requis erreur={erreurs.assureId} id="rd-assure" aide="Assurés principaux et ayants droit du référentiel.">
          <RechercheEntite
            id="rd-assure"
            placeholder="Nom, prénom, matricule ou NSS…"
            valeur={assureId}
            onSelect={choisirAssure}
            options={optionsAssures}
            onRecherche={refs.chercherAssuresDebounce}
            chargement={refs.chargementAssures}
            aucunResultat="Aucun bénéficiaire trouvé — saisir le nom ci-dessous et vérifier l'affiliation."
            testid="rd-recherche-assure"
          />
        </ChampFormulaire>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChampFormulaire label="Bénéficiaire des soins" requis erreur={erreurs.beneficiaire} id="rd-beneficiaire">
            <Input
              id="rd-beneficiaire"
              value={beneficiaire}
              onChange={e => { setBeneficiaire(e.target.value); setAssureSelectionne(null); setAssureId(''); }}
              placeholder="Nom complet du patient"
              readOnly={Boolean(assureId)}
              aria-readonly={assureId ? true : undefined}
              title={assureId ? "Dérivé du bénéficiaire sélectionné — changer la sélection pour modifier" : undefined}
            />
          </ChampFormulaire>

          <ChampFormulaire label="Numéro de sécurité sociale" id="rd-nss" aide={assureId ? 'Récupéré automatiquement — non modifiable.' : 'Renseigné uniquement si le bénéficiaire n\u2019est pas dans le référentiel.'}>
            <Input
              id="rd-nss"
              value={nSS}
              onChange={e => setNss(e.target.value)}
              placeholder="SS-XXXXXX"
              readOnly={Boolean(assureId)}
              aria-readonly={assureId ? true : undefined}
            />
          </ChampFormulaire>

          <ChampFormulaire label="Souscripteur (société)" requis erreur={erreurs.societeId} id="rd-societe">
            {assureId ? (
              // Récupération automatique — lecture seule (relation existante).
              <div className="flex h-9 items-center gap-2 rounded-xl border bg-muted/50 px-3 text-sm" data-testid="rd-societe-lecture">
                <BadgeCheck className="size-4 text-brand-600 shrink-0" aria-hidden="true" />
                <span className="truncate">{societeSelectionnee?.nom ?? 'Société du bénéficiaire'}</span>
                <span className="ml-auto text-[10px] uppercase tracking-wide text-muted-foreground shrink-0">auto</span>
              </div>
            ) : (
              <select
                id="rd-societe"
                value={societeId}
                onChange={e => choisirSociete(e.target.value)}
                className="flex h-9 w-full rounded-xl border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              >
                <option value="">Sélectionner la société souscriptrice…</option>
                {refs.societes.map(s => <option key={s.id} value={s.id}>{s.nom}{s.actif === false ? ' (inactive)' : ''}</option>)}
              </select>
            )}
          </ChampFormulaire>

          <ChampFormulaire label="Contrat du souscripteur" id="rd-contrat" aide={societeId && !contratActif ? 'Aucun contrat actif trouvé pour ce souscripteur.' : undefined}>
            {societeId && contratActif ? (
              <div className="flex h-9 items-center gap-2 rounded-xl border bg-muted/50 px-3 text-sm" data-testid="rd-contrat-lecture">
                <span className="truncate">{contratActif.reference}</span>
                <span className="ml-auto text-[10px] uppercase tracking-wide text-muted-foreground shrink-0">
                  du {contratActif.dateDebut?.slice(0, 10)} au {contratActif.dateFin?.slice(0, 10)}
                </span>
              </div>
            ) : (
              <div className="flex h-9 items-center rounded-xl border border-dashed px-3 text-xs text-muted-foreground">
                {societeId ? 'Vérifier le rattachement au contrat concerné.' : 'Affiché après sélection du souscripteur.'}
              </div>
            )}
          </ChampFormulaire>
        </div>

        {assureSelectionne && (
          <p className="text-xs text-muted-foreground" data-testid="rd-identification-assure">
            Identification : {assureSelectionne.prenom ? `${assureSelectionne.prenom} ${assureSelectionne.nom}` : assureSelectionne.nom}
            {assureSelectionne.matricule ? ` — matricule ${assureSelectionne.matricule}` : ''}
            {assureSelectionne.typeBeneficiaire && assureSelectionne.typeBeneficiaire !== 'ASSURE'
              ? ` — ${LABEL_TYPE_BENEFICIAIRE[assureSelectionne.typeBeneficiaire] ?? 'ayant droit'}`
              : ''}
            {' — affiliation et droits vérifiées à l\u2019enregistrement (assuré actif, rattaché au souscripteur).'}
          </p>
        )}
      </SectionFormulaire>

      {/* ─── Section 2 — Informations sur les soins ───────────────────────── */}
      <SectionFormulaire
        numero={2}
        titre="Informations sur les soins"
        description="Prestataire du référentiel (recherche avec autocomplétion), date des soins et type de soins."
        icone={<Stethoscope className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChampFormulaire label="Date des soins" erreur={erreurs.dateSoins} id="rd-date-soins" facultatif>
            <Input
              id="rd-date-soins"
              type="date"
              value={dateSoins}
              max={aujourdhui}
              onChange={e => setDateSoins(e.target.value)}
            />
          </ChampFormulaire>

          <ChampFormulaire label="Type de soins" requis erreur={erreurs.typeDossier} id="rd-type">
            <select
              id="rd-type"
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

        <ChampFormulaire label="Prestataire médical" erreur={erreurs.prestataireId} id="rd-prestataire" facultatif aide="Clinique, pharmacie, laboratoire… — vérifié dans le référentiel.">
          <RechercheEntite
            id="rd-prestataire"
            placeholder="Nom du prestataire…"
            valeur={prestataireId}
            onSelect={o => setPrestataireId(o?.id ?? '')}
            options={optionsPrestataires}
            onRecherche={refs.chercherPrestatairesDebounce}
            chargement={refs.chargementPrestataires}
            testid="rd-recherche-prestataire"
          />
        </ChampFormulaire>
      </SectionFormulaire>

      {/* ─── Section 3 — Détails de la demande ────────────────────────────── */}
      <SectionFormulaire
        numero={3}
        titre="Détails de la demande"
        description="Le type de dossier est prérempli (RD). Le numéro de demande est généré automatiquement à l'enregistrement — il n'est plus saisi."
        icone={<FileText className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChampFormulaire label="Type de dossier" id="rd-flux-lecture">
            <div className="flex h-9 items-center gap-2 rounded-xl border bg-muted/50 px-3 text-sm" data-testid="rd-flux-lecture">
              <BadgeCheck className="size-4 text-brand-600 shrink-0" aria-hidden="true" />
              <span className="truncate">Remboursement Assuré (RD)</span>
            </div>
          </ChampFormulaire>

          <ChampFormulaire label="Numéro de demande" id="rd-numero-demande" aide={`Généré automatiquement à l'enregistrement (RD-${new Date().getFullYear()}-NNNNNN) — référence regroupant les pièces de la demande.`}>
            <div className="flex h-9 items-center rounded-xl border border-dashed px-3 text-xs text-muted-foreground" data-testid="rd-numero-demande-auto">
              Généré automatiquement à l&apos;enregistrement
            </div>
          </ChampFormulaire>

          <ChampFormulaire label="Date de demande" requis erreur={erreurs.dateDemande} id="rd-date-demande" aide="Préremplie à aujourd'hui — ajuster si le dépôt date d'un autre jour.">
            <Input
              id="rd-date-demande"
              type="date"
              value={dateDemande}
              max={aujourdhui}
              onChange={e => setDateDemande(e.target.value)}
            />
          </ChampFormulaire>

          <div>
            <ChampFormulaire label="Montant réclamé" requis erreur={erreurs.montant} id="rd-montant">
              <MontantAr
                id="rd-montant"
                value={montant}
                onChange={v => { setMontant(v); if (erreurs.montant) setErreurs(prev => ({ ...prev, montant: '' })); }}
                ariaInvalid={Boolean(erreurs.montant)}
                required
              />
            </ChampFormulaire>
          </div>
        </div>

        <FormCalcul calculResult={calculResult} calculLoading={calculLoading} />
      </SectionFormulaire>

      {/* ─── Section 4 — Pièces justificatives ────────────────────────────── */}
      <SectionFormulaire
        numero={4}
        titre="Pièces justificatives"
        description="Une demande RD peut comporter plusieurs pièces — la demande principale est distinguée de ses pièces individuelles. Contrôle : présence, lisibilité et conformité."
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
          titreAide="Types recommandés : ordonnance, facture, décompte, carnet de soins."
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChampFormulaire
            label="Nombre de pièces déclarées"
            facultatif
            id="rd-nb-pieces"
            aide="Prérempli automatiquement depuis les pièces jointes — ajuster si l'assuré déclare davantage de pièces (l'écart reste contrôlé dans le détail du dossier)."
          >
            <Input
              id="rd-nb-pieces"
              type="number"
              min="0"
              step="1"
              value={nombrePiecesManuel ? nombrePiecesDeclare : nombrePiecesAuto}
              onChange={e => {
                setNombrePiecesDeclare(e.target.value);
                setNombrePiecesManuel(true);
              }}
              data-testid="rd-nb-pieces"
            />
          </ChampFormulaire>
        </div>
      </SectionFormulaire>

      {/* ─── Section 5 — Observations et récapitulatif ────────────────────── */}
      <SectionFormulaire
        numero={5}
        titre="Observations et récapitulatif"
        description="Note libre pour l'agent, puis vérification avant enregistrement."
        icone={<ClipboardCheck className="size-4 text-brand-600" aria-hidden="true" />}
      >
        <ChampFormulaire label="Observations" facultatif id="rd-observations">
          <Textarea
            id="rd-observations"
            value={observations}
            onChange={e => setObservations(e.target.value)}
            placeholder="Observations éventuelles (référence du dépôt, précisions sur les pièces…)"
            rows={3}
          />
        </ChampFormulaire>

        <Recapitulatif
          erreurs={validerFormulaireRd(etatCourant(), { aujourdhui }).messages}
          blocs={[
            {
              titre: 'Bénéficiaire',
              lignes: [
                { label: 'Bénéficiaire', valeur: beneficiaire || '—' },
                { label: 'Souscripteur', valeur: societeSelectionnee?.nom ?? '—' },
                { label: 'NSS', valeur: nSS || '—' },
                { label: 'Contrat', valeur: contratActif ? contratActif.reference : '—' },
              ],
            },
            {
              titre: 'Soins',
              lignes: [
                { label: 'Date des soins', valeur: dateSoins || '—' },
                { label: 'Type de soins', valeur: typeDossier || '—' },
                { label: 'Prestataire', valeur: refs.prestataires.find(p => p.id === prestataireId)?.nom ?? '—' },
              ],
            },
            {
              titre: 'Demande et pièces',
              lignes: [
                { label: 'Type de dossier', valeur: 'Remboursement Assuré (RD)' },
                { label: 'Montant réclamé', valeur: montantSaisi(montant) !== null ? formatMontantAr(montantSaisi(montant)!) : '—', accent: true },
                { label: 'Date de demande', valeur: dateDemande || '—' },
                { label: 'Numéro de demande', valeur: 'généré à l\u2019enregistrement' },
                { label: 'Pièces jointes', valeur: `${pieces.length}` },
                { label: 'Pièces déclarées', valeur: nombrePiecesDeclare === '' ? `${pieces.length}` : nombrePiecesDeclare },
              ],
            },
          ]}
        />

        {/* Action principale — accessible sans défilement excessif (barre collante). */}
        <div className="sticky bottom-0 -mx-4 -mb-4 border-t bg-card/95 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-card/80 flex items-center justify-between gap-3 rounded-b-xl">
          <p className="text-xs text-muted-foreground hidden sm:block">
            Les champs marqués <span className="text-red-600 dark:text-red-400 font-semibold">*</span> sont obligatoires — confirmation avant création.
          </p>
          <Button
            type="submit"
            disabled={enCours}
            className="bg-brand-600 hover:bg-brand-700"
            data-testid="rd-enregistrer"
          >
            {enCours
              ? <><Loader2 className="size-4 animate-spin mr-2" aria-hidden="true" /> Enregistrement…</>
              : <><ClipboardCheck className="size-4 mr-2" aria-hidden="true" /> Vérifier et enregistrer</>}
          </Button>
        </div>
      </SectionFormulaire>

      {/* Confirmation avant création — « Confirmation de création » (spec §4). */}
      <AlertDialog open={confirmationOuverte} onOpenChange={setConfirmationOuverte}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmer la création du dossier RD ?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <span className="block">
                  Bénéficiaire : <strong>{beneficiaire || '—'}</strong> — souscripteur : <strong>{societeSelectionnee?.nom ?? '—'}</strong>
                </span>
                <span className="block">
                  Montant réclamé : <strong>{montantSaisi(montant) !== null ? formatMontantAr(montantSaisi(montant)!) : '—'}</strong> —
                  {' '}{pieces.length} pièce{pieces.length > 1 ? 's' : ''} jointe{pieces.length > 1 ? 's' : ''}
                </span>
                <span className="block text-muted-foreground">
                  Le numéro de demande et le numéro de dossier seront générés automatiquement. Les données ne peuvent plus être modifiées avant la validation métier.
                </span>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={enCours}>Revenir à la saisie</AlertDialogCancel>
            <AlertDialogAction
              disabled={enCours}
              className="bg-brand-600 hover:bg-brand-700"
              data-testid="rd-confirmer"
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

'use client';

/**
 * Onglet « Suivi des anomalies » de la Table des Dossiers — audit 16/12/2026
 * §10-§11 (conteneur : dossiers-view.tsx ; visibilité par niveau du module).
 * Espace de régularisation : chaque service ne voit que les anomalies de son
 * périmètre (filtrage serveur par rôle) ; le tableau de bord compte les
 * lignes réellement en base (sans doublon). Aucune correction automatique :
 * chaque action est portée par un utilisateur habilité, tracée dans le
 * journal de régularisation, et la régularisation exige une étape de
 * vérification (À valider → Régularisé).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BadgeCheck, Ban, CheckCircle2, ClipboardList, Hourglass, Info, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/lib/auth-context';
import {
  ETAT_LABELS, ETATS_ANOMALIE, TYPE_PAR_CODE, TYPES_ANOMALIE,
  rolePeutTraiterService, rolePeutValider,
  type EtatAnomalie, type PrioriteAnomalie,
} from '@/lib/anomalies-referentiels';

interface Compteurs {
  total: number;
  parEtat: Record<string, number>;
  parService: Record<string, number>;
  parType: Record<string, number>;
}

interface AnomalieLigne {
  id: string;
  type: string;
  serviceResponsable: string;
  priorite: string;
  detail: string;
  etat: string;
  detecteLe: string;
  correction: string | null;
  commentaire: string | null;
  decisionDirection: string | null;
  derogationParNom: string | null;
  derogationLe: string | null;
  prisEnChargeParNom: string | null;
  prisEnChargeLe: string | null;
  clotureParNom: string | null;
  clotureLe: string | null;
  dossier: {
    id: string;
    numeroDossier: string;
    statut: string;
    beneficiaire: string;
    nSS: string | null;
    categorieDossier: string | null;
    source: string;
    nombrePiecesDeclare: number | null;
    numeroDemande: string | null;
    montantReclame: string | number;
    montantISA: string | number | null;
    montantCompta: string | number | null;
    dateRapprochement: string | null;
    createdAt: string;
    societe: { id?: string; nom: string } | null;
    assure: { nom: string; prenom: string | null; nSS: string | null } | null;
    createur: { nom: string; role: string } | null;
    gestionnaireTechnique: { nom: string } | null;
    gestionnaireCompta: { nom: string } | null;
    _count: { justificatifs: number };
  };
  evenements?: { id: string; action: string; detail: string | null; utilisateurNom: string | null; roleUtilisateur: string | null; date: string; ancienEtat: string | null; nouvelEtat: string | null }[];
}

const COULEUR_ETAT: Record<string, string> = {
  A_TRAITER: 'border-amber-300 bg-amber-50 text-amber-700',
  EN_COURS_VERIFICATION: 'border-blue-300 bg-blue-50 text-blue-700',
  INFORMATION_A_COMPLETER: 'border-purple-300 bg-purple-50 text-purple-700',
  EN_ATTENTE_DECISION: 'border-orange-300 bg-orange-50 text-orange-700',
  A_VALIDER: 'border-cyan-300 bg-cyan-50 text-cyan-700',
  REGULARISE: 'border-emerald-300 bg-emerald-50 text-emerald-700',
  NON_REGULARISABLE: 'border-stone-300 bg-stone-100 text-stone-600',
};

const COULEUR_PRIORITE: Record<string, string> = {
  HAUTE: 'border-red-300 bg-red-50 text-red-700',
  MOYENNE: 'border-amber-300 bg-amber-50 text-amber-700',
  BASSE: 'border-stone-300 bg-stone-100 text-stone-600',
};

const ICONE_ETAT: Record<string, typeof Info> = {
  A_TRAITER: Hourglass,
  EN_COURS_VERIFICATION: ClipboardList,
  INFORMATION_A_COMPLETER: Info,
  EN_ATTENTE_DECISION: ShieldAlert,
  A_VALIDER: AlertTriangle,
  REGULARISE: CheckCircle2,
  NON_REGULARISABLE: Ban,
};

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');
const fmtMontant = (v: string | number | null | undefined) =>
  v == null ? '—' : `${Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} Ar`;

export default function AnomaliesView() {
  const { role } = useAuth();
  const [data, setData] = useState<{ anomalies: AnomalieLigne[]; compteurs: Compteurs } | null>(null);
  const [loading, setLoading] = useState(true);
  const [erreur, setErreur] = useState<string | null>(null);
  const [filtreEtat, setFiltreEtat] = useState<string>('TOUS');
  const [filtreType, setFiltreType] = useState<string>('TOUS');
  const [rescanEnCours, setRescanEnCours] = useState(false);
  const [messageRescan, setMessageRescan] = useState<string | null>(null);
  const [selection, setSelection] = useState<AnomalieLigne | null>(null);

  const estAdmin = role === 'ADMINISTRATEUR';
  const estDirection = role === 'DIRECTION_GENERALE' || estAdmin;

  const charger = useCallback(async (etat?: string, type?: string) => {
    setLoading(true);
    setErreur(null);
    try {
      const params = new URLSearchParams();
      if (etat && etat !== 'TOUS') params.set('etat', etat);
      if (type && type !== 'TOUS') params.set('type', type);
      const res = await fetch(`/api/anomalies?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.erreur || 'Erreur de chargement');
      setData(json);
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Erreur de chargement');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { charger(filtreEtat, filtreType); }, [charger, filtreEtat, filtreType]);

  const rescan = async () => {
    setRescanEnCours(true);
    setMessageRescan(null);
    try {
      const res = await fetch('/api/anomalies/rescan', { method: 'POST' });
      const json = await res.json();
      setMessageRescan(res.ok
        ? `Détection terminée : ${json.detectees} anomalie(s) détectée(s), ${json.creees} créée(s), ${json.dejaPresentes} déjà en base (aucun doublon), total ${json.totalEnBase}.`
        : json.erreur);
      if (res.ok) charger(filtreEtat, filtreType);
    } finally {
      setRescanEnCours(false);
    }
  };

  const compteurs = data?.compteurs;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Suivi des anomalies à régulariser</h2>
        <p className="text-sm text-muted-foreground">
          Chaque anomalie est traitée par le service responsable, avec traçabilité complète
          (journal append-only). Aucune information n&apos;est inventée : une donnée inconnue reste
          inconnue jusqu&apos;à sa confirmation, et une anomalie ne devient « Régularisée » qu&apos;après
          vérification de la correction.
        </p>
      </div>

      {/* Tableau de bord — compteurs réels (§11) */}
      {compteurs && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          {ETATS_ANOMALIE.map((etat) => {
            const Icone = ICONE_ETAT[etat] ?? Info;
            const n = compteurs.parEtat[etat] ?? 0;
            return (
              <Card key={etat} className="py-3">
                <CardContent className="flex items-center gap-2 px-3">
                  <Icone className={`h-4 w-4 shrink-0 ${etat === 'REGULARISE' ? 'text-emerald-600' : etat === 'NON_REGULARISABLE' ? 'text-stone-500' : 'text-amber-600'}`} />
                  <div className="min-w-0">
                    <p className="text-lg font-semibold leading-tight">{n}</p>
                    <p className="truncate text-[11px] text-muted-foreground">{ETAT_LABELS[etat]}</p>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Répartition par service (§10) */}
      {compteurs && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Répartition par service responsable — total : {compteurs.total} anomalie(s) suivie(s)</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {Object.entries(compteurs.parService).map(([service, n]) => (
              <Badge key={service} variant="outline" className="text-xs">{service} : {n}</Badge>
            ))}
            {estAdmin && (
              <Button variant="outline" size="sm" className="ml-auto" onClick={rescan} disabled={rescanEnCours}>
                <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${rescanEnCours ? 'animate-spin' : ''}`} />
                Relancer la détection
              </Button>
            )}
          </CardContent>
          {messageRescan && <CardContent className="pt-0 text-xs text-muted-foreground">{messageRescan}</CardContent>}
        </Card>
      )}

      {/* Filtres */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-56">
          <Select value={filtreEtat} onValueChange={setFiltreEtat}>
            <SelectTrigger size="sm"><SelectValue placeholder="État" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="TOUS">Tous les états</SelectItem>
              {ETATS_ANOMALIE.map((e) => <SelectItem key={e} value={e}>{ETAT_LABELS[e]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="w-72">
          <Select value={filtreType} onValueChange={setFiltreType}>
            <SelectTrigger size="sm"><SelectValue placeholder="Type d'anomalie" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="TOUS">Tous les types</SelectItem>
              {TYPES_ANOMALIE.map((t) => <SelectItem key={t.code} value={t.code}>{t.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {loading && <Skeleton className="h-8 w-8 rounded-full" />}
      </div>

      {erreur && <p className="text-sm text-red-600">{erreur}</p>}

      {/* Liste des anomalies */}
      <Card>
        <CardContent className="overflow-x-auto pt-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Dossier</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Priorité</TableHead>
                <TableHead>État</TableHead>
                <TableHead>Société</TableHead>
                <TableHead>Bénéficiaire saisi</TableHead>
                <TableHead>Fiche liée</TableHead>
                <TableHead>N° SS</TableHead>
                <TableHead>Créateur</TableHead>
                <TableHead>Détectée le</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.anomalies.map((a) => {
                const def = TYPE_PAR_CODE[a.type];
                return (
                  <TableRow key={a.id} className="cursor-pointer" onClick={() => setSelection(a)}>
                    <TableCell className="font-medium whitespace-nowrap">{a.dossier.numeroDossier}</TableCell>
                    <TableCell className="max-w-52">
                      <p className="truncate">{def?.label ?? a.type}</p>
                    </TableCell>
                    <TableCell><Badge variant="outline" className={COULEUR_PRIORITE[a.priorite]}>{a.priorite}</Badge></TableCell>
                    <TableCell><Badge variant="outline" className={COULEUR_ETAT[a.etat]}>{ETAT_LABELS[a.etat as EtatAnomalie] ?? a.etat}</Badge></TableCell>
                    <TableCell className="max-w-40"><p className="truncate">{a.dossier.societe?.nom ?? '—'}</p></TableCell>
                    <TableCell className="max-w-40"><p className="truncate">{a.dossier.beneficiaire}</p></TableCell>
                    <TableCell className="max-w-40"><p className="truncate">{a.dossier.assure ? `${a.dossier.assure.prenom ?? ''} ${a.dossier.assure.nom}` : '—'}</p></TableCell>
                    <TableCell className="whitespace-nowrap">{a.dossier.nSS ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="max-w-36"><p className="truncate">{a.dossier.createur?.nom ?? '—'}</p></TableCell>
                    <TableCell className="whitespace-nowrap">{fmtDate(a.detecteLe)}</TableCell>
                  </TableRow>
                );
              })}
              {!loading && data?.anomalies.length === 0 && (
                <TableRow>
                  <TableCell colSpan={10} className="text-center text-sm text-muted-foreground py-8">
                    Aucune anomalie dans ce périmètre / filtre.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {selection && (
        <DialogAnomalie
          anomalie={selection}
          role={role ?? ''}
          estDirection={estDirection}
          onClose={() => setSelection(null)}
          onTraite={() => { setSelection(null); charger(filtreEtat, filtreType); }}
        />
      )}
    </div>
  );
}

// ─── Dialog de détail + action de régularisation ────────────────────────────

function DialogAnomalie({ anomalie, role, estDirection, onClose, onTraite }: {
  anomalie: AnomalieLigne;
  role: string;
  estDirection: boolean;
  onClose: () => void;
  onTraite: () => void;
}) {
  const def = TYPE_PAR_CODE[anomalie.type];
  const d = anomalie.dossier;
  const [action, setAction] = useState<string>('');
  const [commentaire, setCommentaire] = useState('');
  const [champs, setChamps] = useState<Record<string, string>>({});
  const [cible, setCible] = useState<{ id: string; nom: string; prenom: string | null; societe: { nom: string } | null } | null>(null);
  const [rechercheAssure, setRechercheAssure] = useState('');
  const [resultatsAssure, setResultatsAssure] = useState<{ id: string; nom: string; prenom: string | null; societe: { nom: string } | null }[]>([]);
  const [enCours, setEnCours] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [journal, setJournal] = useState<AnomalieLigne['evenements']>(anomalie.evenements);

  const actionsDisponibles = useMemo(() => {
    if (!def) return [];
    const list: { code: string; label: string }[] = [];
    const serviceOk = rolePeutTraiterService(role, def.service);
    const cloture = ['REGULARISE', 'NON_REGULARISABLE'].includes(anomalie.etat);
    if (anomalie.etat === 'A_TRAITER' && serviceOk) list.push({ code: 'PRISE_EN_CHARGE', label: 'Prendre en charge (→ En cours de vérification)' });
    for (const a of def.actions) {
      if (serviceOk || (a === 'DECISION_DIRECTION' && estDirection)) list.push({ code: a, label: LABELS_ACTIONS[a] ?? a });
    }
    if (anomalie.etat === 'A_VALIDER' && rolePeutValider(role, def.service)) {
      list.push({ code: 'VALIDER', label: 'Vérifier et régulariser (→ Régularisé)' });
      list.push({ code: 'RETOUR_VERIFICATION', label: 'Retourner en vérification' });
    }
    if (!cloture) list.push({ code: 'COMMENTAIRE', label: 'Ajouter un commentaire (sans changement d\u2019état)' });
    return list;
  }, [def, role, estDirection, anomalie.etat]);

  useEffect(() => {
    if (actionsDisponibles.length > 0 && !actionsDisponibles.some((a) => a.code === action)) setAction(actionsDisponibles[0].code);
  }, [actionsDisponibles, action]);

  // Recherche d'assuré pour le rétablissement du lien (RÉTABLIR_LIEN)
  useEffect(() => {
    if (action !== 'RETABLIR_LIEN') return;
    const t = setTimeout(async () => {
      if (rechercheAssure.trim().length < 2) { setResultatsAssure([]); return; }
      const res = await fetch(`/api/assures?search=${encodeURIComponent(rechercheAssure.trim())}&societeId=${d.societe?.id ?? ''}&limit=20`);
      if (!res.ok) return;
      const json = await res.json();
      setResultatsAssure(Array.isArray(json.assures) ? json.assures : Array.isArray(json) ? json : []);
    }, 350);
    return () => clearTimeout(t);
  }, [rechercheAssure, action, d.societe?.id]);

  // Journal de régularisation récent
  useEffect(() => {
    let actif = true;
    fetch(`/api/anomalies/${anomalie.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (actif && j) setJournal(j.evenements ?? []); })
      .catch(() => undefined);
    return () => { actif = false; };
  }, [anomalie.id]);

  const soumettre = async () => {
    setErreur(null);
    setEnCours(true);
    try {
      const payload: Record<string, unknown> = { action, commentaire: commentaire || undefined };
      if (action === 'RETABLIR_LIEN' && cible) payload.assureId = cible.id;
      if (action === 'CORRIGER_NOM_SAI') payload.beneficiaire = champs.beneficiaire;
      if (action === 'SAISIR_REFERENCE_RD') payload.numeroDemande = champs.numeroDemande;
      if (action === 'SAISIR_RAPPROCHEMENT') { payload.montantISA = champs.montantISA; payload.montantCompta = champs.montantCompta; payload.referenceISA = champs.referenceISA; payload.referenceCompta = champs.referenceCompta; }
      if (action === 'SAISIR_MONTANT_IMPORT') { payload.montant = champs.montant; payload.reference = champs.reference; }
      if (action === 'DECISION_DIRECTION') { payload.decision = champs.decision; payload.justification = champs.justification; }
      if (action === 'RECONSTITUER_REJET') { payload.dateRejet = champs.dateRejet; payload.source = champs.source; }
      if (action === 'ATTRIBUER_TECHNIQUE') payload.gestionnaireTechniqueId = champs.gestionnaireTechniqueId;
      const res = await fetch(`/api/anomalies/${anomalie.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.erreur || 'Action refusée');
      onTraite();
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Action refusée');
    } finally {
      setEnCours(false);
    }
  };

  const champRequis = (): string | null => {
    if (action === 'CORRIGER_NOM_SAI' && (!champs.beneficiaire || champs.beneficiaire.trim().length < 2)) return 'Nouveau nom du bénéficiaire';
    if (action === 'SAISIR_REFERENCE_RD' && (!champs.numeroDemande || champs.numeroDemande.trim().length < 1)) return 'Référence de demande RD';
    if (action === 'SAISIR_RAPPROCHEMENT' && (!champs.montantISA || !champs.montantCompta)) return 'Montants ISA et Comptabilité';
    if (action === 'SAISIR_MONTANT_IMPORT' && !champs.montant) return 'Montant retrouvé';
    if (action === 'SAISIR_MONTANT_IMPORT' && (!commentaire || commentaire.trim().length < 10)) return 'Source du montant (≥ 10 caractères)';
    if (action === 'DECISION_DIRECTION' && !champs.decision) return 'Décision';
    if (action === 'DECISION_DIRECTION' && ['ECART_CONSTATE', 'DEROGATION_AUTORISEE'].includes(champs.decision ?? '') && (!champs.justification || champs.justification.trim().length < 20)) return 'Justification de la direction (≥ 20 caractères)';
    if (action === 'RECONSTITUER_REJET' && (!champs.dateRejet || !champs.source)) return 'Date réelle du rejet et source de la preuve';
    if (action === 'ATTRIBUER_TECHNIQUE' && !champs.gestionnaireTechniqueId) return 'Gestionnaire technique';
    return null;
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{def?.label ?? anomalie.type} — {d.numeroDossier}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Constat */}
          <div className="rounded-lg border bg-muted/30 p-3 text-sm">
            <p className="text-muted-foreground">{anomalie.detail}</p>
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
              <span>Société : <b>{d.societe?.nom ?? '—'}</b></span>
              <span>Statut du dossier : <b>{d.statut}</b> (jamais modifié par la régularisation)</span>
              <span>Bénéficiaire saisi : <b>{d.beneficiaire}</b></span>
              <span>Fiche liée : <b>{d.assure ? `${d.assure.prenom ?? ''} ${d.assure.nom}` : '—'}</b></span>
              <span>N° SS dossier : <b>{d.nSS ?? '—'}</b></span>
              <span>N° SS fiche : <b>{d.assure?.nSS ?? '—'}</b></span>
              <span>Créé par : <b>{d.createur?.nom ?? '—'} ({fmtDate(d.createdAt)})</b></span>
              <span>Source : <b>{d.source}</b></span>
              {d.categorieDossier === 'REGLEMENT_PRESTATAIRE' && <span>Montant ISA / Compta : <b>{fmtMontant(d.montantISA)} / {fmtMontant(d.montantCompta)}</b></span>}
              {d.categorieDossier !== 'REGLEMENT_PRESTATAIRE' && <span>Montant réclamé : <b>{fmtMontant(d.montantReclame)}</b></span>}
              <span>Pièces déclarées / réelles : <b>{d.nombrePiecesDeclare ?? 0} / {d._count?.justificatifs ?? 0}</b></span>
              <span>Référence RD : <b>{d.numeroDemande ?? '—'}</b></span>
              <span>Gest. technique : <b>{d.gestionnaireTechnique?.nom ?? '—'}</b></span>
              <span>Gest. comptabilité : <b>{d.gestionnaireCompta?.nom ?? '—'}</b></span>
            </div>
            {anomalie.correction && (
              <p className="mt-2 border-t pt-2 text-xs"><BadgeCheck className="inline h-3.5 w-3.5 text-emerald-600" /> Correction enregistrée : {anomalie.correction}</p>
            )}
            {anomalie.decisionDirection && (
              <p className="mt-1 text-xs"><ShieldAlert className="inline h-3.5 w-3.5 text-orange-600" /> Décision de la direction : <b>{anomalie.decisionDirection}</b>
                {anomalie.derogationParNom ? ` — par ${anomalie.derogationParNom} le ${fmtDate(anomalie.derogationLe)}` : ''}</p>
            )}
          </div>

          {/* Prise en charge / clôture */}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>Prise en charge : {anomalie.prisEnChargeParNom ? `${anomalie.prisEnChargeParNom} (${fmtDate(anomalie.prisEnChargeLe)})` : 'non prise en charge'}</span>
            <span>Clôture : {anomalie.clotureParNom ? `${anomalie.clotureParNom} (${fmtDate(anomalie.clotureLe)})` : 'non clôturée'}</span>
          </div>

          {/* Action */}
          {actionsDisponibles.length > 0 ? (
            <div className="space-y-3 border-t pt-3">
              <div>
                <Label className="text-xs">Action de régularisation</Label>
                <Select value={action} onValueChange={setAction}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {actionsDisponibles.map((a) => <SelectItem key={a.code} value={a.code}>{a.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>

              {/* Champs spécifiques à l'action */}
              {action === 'RETABLIR_LIEN' && (
                <div className="space-y-2">
                  <Label className="text-xs">Rechercher la fiche assuré cible (même société)</Label>
                  <Input placeholder="Nom / prénom / n° SS…" value={rechercheAssure} onChange={(e) => setRechercheAssure(e.target.value)} />
                  {resultatsAssure.length > 0 && (
                    <div className="max-h-40 overflow-y-auto rounded-md border divide-y">
                      {resultatsAssure.map((a) => (
                        <button key={a.id} type="button" className="block w-full text-left px-3 py-1.5 text-xs hover:bg-muted"
                          onClick={() => { setCible(a); setChamps((c) => ({ ...c, assureCible: a.id })); }}>
                          {a.prenom ?? ''} {a.nom} {a.societe ? `— ${a.societe.nom}` : ''}
                        </button>
                      ))}
                    </div>
                  )}
                  <p className="text-[11px] text-muted-foreground">Fiche sélectionnée : {cible ? `${cible.prenom ?? ''} ${cible.nom}` : 'aucune — sélectionnez un résultat de recherche'}</p>
                </div>
              )}
              {action === 'CORRIGER_NOM_SAI' && (
                <div><Label className="text-xs">Nouveau nom du bénéficiaire (correction de la saisie)</Label>
                  <Input value={champs.beneficiaire ?? ''} onChange={(e) => setChamps((c) => ({ ...c, beneficiaire: e.target.value }))} /></div>
              )}
              {action === 'SAISIR_REFERENCE_RD' && (
                <div><Label className="text-xs">Référence de demande RD réelle (doublons refusés)</Label>
                  <Input value={champs.numeroDemande ?? ''} onChange={(e) => setChamps((c) => ({ ...c, numeroDemande: e.target.value }))} /></div>
              )}
              {action === 'SAISIR_RAPPROCHEMENT' && (
                <div className="grid grid-cols-2 gap-3">
                  <div><Label className="text-xs">Montant ISA (Ar)</Label>
                    <Input type="number" min="1" value={champs.montantISA ?? ''} onChange={(e) => setChamps((c) => ({ ...c, montantISA: e.target.value }))} /></div>
                  <div><Label className="text-xs">Montant Comptabilité (Ar)</Label>
                    <Input type="number" min="1" value={champs.montantCompta ?? ''} onChange={(e) => setChamps((c) => ({ ...c, montantCompta: e.target.value }))} /></div>
                  <div><Label className="text-xs">Référence ISA (option)</Label>
                    <Input value={champs.referenceISA ?? ''} onChange={(e) => setChamps((c) => ({ ...c, referenceISA: e.target.value }))} /></div>
                  <div><Label className="text-xs">Référence Comptabilité (option)</Label>
                    <Input value={champs.referenceCompta ?? ''} onChange={(e) => setChamps((c) => ({ ...c, referenceCompta: e.target.value }))} /></div>
                </div>
              )}
              {action === 'SAISIR_MONTANT_IMPORT' && (
                <div className="space-y-2">
                  <div><Label className="text-xs">Montant retrouvé (Ar — jamais 0 ni estimé)</Label>
                    <Input type="number" min="1" value={champs.montant ?? ''} onChange={(e) => setChamps((c) => ({ ...c, montant: e.target.value }))} /></div>
                  <div><Label className="text-xs">Référence du document (option)</Label>
                    <Input value={champs.reference ?? ''} onChange={(e) => setChamps((c) => ({ ...c, reference: e.target.value }))} /></div>
                </div>
              )}
              {action === 'DECISION_DIRECTION' && (
                <div className="space-y-2">
                  <div>
                    <Label className="text-xs">Décision (arbitrage du 16/12/2026)</Label>
                    <Select value={champs.decision ?? ''} onValueChange={(v) => setChamps((c) => ({ ...c, decision: v }))}>
                      <SelectTrigger className="w-full"><SelectValue placeholder="Choisir…" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="CONFIRMATION_RAPPROCHEMENT">A — Rapprochement confirmé (circuit normal)</SelectItem>
                        <SelectItem value="ECART_CONSTATE">B — Écart constaté (à régulariser)</SelectItem>
                        <SelectItem value="DEROGATION_AUTORISEE">C — Dérogation autorisée (justification obligatoire)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div><Label className="text-xs">Justification de la direction (≥ 20 caractères pour un écart ou une dérogation)</Label>
                    <Textarea rows={2} value={champs.justification ?? ''} onChange={(e) => setChamps((c) => ({ ...c, justification: e.target.value }))} /></div>
                  <p className="text-[11px] text-muted-foreground">Le statut du dossier reste inchangé ; l&apos;autorisateur et l&apos;horodatage sont conservés dans la trace de la dérogation.</p>
                </div>
              )}
              {action === 'RECONSTITUER_REJET' && (
                <div className="space-y-2">
                  <div><Label className="text-xs">Date réelle du rejet (preuve externe — jamais inventée)</Label>
                    <Input type="date" value={champs.dateRejet ?? ''} onChange={(e) => setChamps((c) => ({ ...c, dateRejet: e.target.value }))} /></div>
                  <div><Label className="text-xs">Source de la preuve (≥ 10 caractères)</Label>
                    <Input value={champs.source ?? ''} onChange={(e) => setChamps((c) => ({ ...c, source: e.target.value }))} /></div>
                  <p className="text-[11px] text-muted-foreground">L&apos;événement sera ajouté à l&apos;historique du dossier, marqué « reconstitué » avec sa source — jamais présenté comme une donnée d&apos;origine.</p>
                </div>
              )}
              {action === 'ATTRIBUER_TECHNIQUE' && <RechercheTechnique value={champs.gestionnaireTechniqueId ?? ''} onSelect={(id, nom) => setChamps((c) => ({ ...c, gestionnaireTechniqueId: id, gestionnaireNom: nom }))} nomChoisi={champs.gestionnaireNom} />}

              {(action !== 'PRISE_EN_CHARGE') && (
                <div>
                  <Label className="text-xs">Commentaire {['COMMENTAIRE', 'PIECE_NON_APPLICABLE', 'CONFIRMER_PAIEMENT', 'CONSTAT_CHRONOLOGIE', 'CONSTAT_IRRECUPERABLE', 'TECHNIQUE_NON_IDENTIFIE', 'VALIDER', 'RETOUR_VERIFICATION'].includes(action) ? '(obligatoire)' : '(optionnel)'}</Label>
                  <Textarea rows={2} value={commentaire} onChange={(e) => setCommentaire(e.target.value)} />
                </div>
              )}

              {erreur && <p className="text-xs text-red-600">{erreur}</p>}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={onClose}>Fermer</Button>
                <Button size="sm" onClick={soumettre} disabled={enCours || !action || champRequis() !== null || (action === 'RETABLIR_LIEN' && !cible)}>
                  {enCours ? 'Traitement…' : 'Exécuter l\u2019action'}
                </Button>
              </div>
              {champRequis() && action !== 'PRISE_EN_CHARGE' && <p className="text-[11px] text-muted-foreground">Champ requis : {champRequis()}</p>}
            </div>
          ) : (
            <p className="border-t pt-3 text-xs text-muted-foreground">
              <Lock className="inline h-3.5 w-3.5 mr-1" /> Aucune action disponible pour votre rôle sur cette anomalie (consultation).
            </p>
          )}

          {/* Journal de régularisation */}
          {journal && journal.length > 0 && (
            <div className="border-t pt-3">
              <p className="mb-2 text-xs font-semibold text-muted-foreground uppercase tracking-wider">Journal de régularisation (append-only)</p>
              <ul className="space-y-1.5">
                {journal.map((e) => (
                  <li key={e.id} className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{e.action}</span>
                    {e.nouvelEtat && e.nouvelEtat !== e.ancienEtat ? ` (${e.ancienEtat ?? '—'} → ${e.nouvelEtat})` : ''}
                    {e.detail ? ` — ${e.detail}` : ''}
                    <span className="block text-[11px]">{e.utilisateurNom ?? '—'} ({e.roleUtilisateur ?? '—'}) le {new Date(e.date).toLocaleString('fr-FR')}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

const LABELS_ACTIONS: Record<string, string> = {
  CONFIRMER_LIEN: 'Confirmer le bénéficiaire de la fiche liée',
  RETABLIR_LIEN: 'Corriger le lien avec le bon bénéficiaire',
  CORRIGER_NOM_SAI: 'Corriger le nom saisi (bénéficiaire)',
  EVALUER_PIECES: 'Vérifier les pièces réellement disponibles',
  PIECE_NON_APPLICABLE: 'Confirmer la pièce déclarée non applicable',
  SAISIR_REFERENCE_RD: 'Saisir la référence RD réelle',
  SAISIR_RAPPROCHEMENT: 'Saisir le rapprochement ISA × Comptabilité',
  DECISION_DIRECTION: 'Décision de la direction (arbitrage A / B / C)',
  SAISIR_MONTANT_IMPORT: 'Saisir le montant d\u2019import retrouvé',
  RECONSTITUER_REJET: 'Reconstituer le rejet (preuve externe, identifiée comme reconstitution)',
  CONSTAT_IRRECUPERABLE: 'Constat : informations historiques irrécupérables',
  CONSTAT_CHRONOLOGIE: 'Constat : chronologie d\u2019origine non réécritable',
  CONFIRMER_PAIEMENT: 'Confirmer le montant réellement réglé (sans modifier le dossier)',
  ATTRIBUER_TECHNIQUE: 'Attribuer le gestionnaire technique (identité confirmée)',
  TECHNIQUE_NON_IDENTIFIE: 'Conserver « GESTIONNAIRE HISTORIQUE NON IDENTIFIÉ »',
};

/** Sélecteur du gestionnaire technique (service TECHNIQUE uniquement). */
function RechercheTechnique({ value, onSelect, nomChoisi }: { value: string; onSelect: (id: string, nom: string) => void; nomChoisi?: string }) {
  const [gestionnaires, setGestionnaires] = useState<{ id: string; nom: string }[]>([]);
  useEffect(() => {
    fetch('/api/dossiers/gestionnaires?service=TECHNIQUE')
      .then((r) => (r.ok ? r.json() : []))
      .then(setGestionnaires)
      .catch(() => undefined);
  }, []);
  return (
    <div>
      <Label className="text-xs">Gestionnaire technique (identité confirmée — jamais attribuée par supposition)</Label>
      <Select value={value} onValueChange={(v) => {
        const g = gestionnaires.find((x) => x.id === v);
        onSelect(v, g?.nom ?? '');
      }}>
        <SelectTrigger className="w-full"><SelectValue placeholder={nomChoisi ?? 'Choisir…'} /></SelectTrigger>
        <SelectContent>
          {gestionnaires.map((g) => <SelectItem key={g.id} value={g.id}>{g.nom}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

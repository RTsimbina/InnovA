'use client';

/**
 * kpi-collaborateurs-view.tsx — Rubrique « KPI – Performance des collaborateurs ».
 * Rôles (matrice + garde serveur) : ADMINISTRATEUR (global + paramétrage),
 * DIRECTION_GENERALE (consultation globale, R1), RESPONSABLE_SERVICE (portée
 * forcée côté serveur à son service, R2 — le filtre service est masqué et tout
 * paramètre contradictoire est écrasé par l'API).
 * Onglets locaux (navigation-locale) : Tableau de bord, Par service, Individuel,
 * Historique, Objectifs, Alertes. Exports Excel/PDF — même moteur que les
 * écrans (cohérence). Aucune couleur codée en dur hors conventions statuts.
 */

import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import {
  FileText, CheckCircle2, Clock, TrendingUp, Percent, AlertTriangle,
  Users, Target, History, LayoutDashboard, Building2, Download, Timer,
} from 'lucide-react';
import {
  BarChart, Bar, LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer,
  CartesianGrid, Legend,
} from 'recharts';
import { useAuth } from '@/lib/auth-context';
import { useOngletUrl } from '@/lib/use-url-state';
import { serviceGestionnaireLabel } from '@/lib/referentiels';
import {
  useKpiCollaborateursData, telechargerExportKpi, SERVICES_KPI_UI,
  type KpiCollaborateurUI, type CalendrierKpiUI, type ObjectifsBundle,
} from './use-kpi-collaborateurs-data';
import { FicheCollaborateurDialog } from './fiche-collaborateur-dialog';

const ONGLETS = ['tableau-bord', 'services', 'individuel', 'historique', 'objectifs', 'alertes'] as const;

const serviceColors: Record<string, string> = {
  ACCUEIL: 'bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300',
  TECHNIQUE: 'bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300',
  CONTROLE_MEDICAL: 'bg-teal-100 text-teal-700 dark:bg-teal-900/50 dark:text-teal-300',
  COMPTABILITE: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300',
};
const monthLabels: Record<string, string> = {
  '01': 'Jan', '02': 'Fév', '03': 'Mar', '04': 'Avr', '05': 'Mai', '06': 'Juin',
  '07': 'Juil', '08': 'Août', '09': 'Sep', '10': 'Oct', '11': 'Nov', '12': 'Déc',
};
const labelMois = (v: string) => monthLabels[v.split('-')[1]] ?? v;

/**
 * Durées du module : JOURS OUVRES fractionnaires, unité homogène pour tous les
 * collaborateurs et tous les services (0,5 jour ouvré = 4 h ouvrées ; 1 jour
 * ouvré = une journée travaillée du calendrier de l'entreprise). Les valeurs
 * proviennent du moteur serveur (temps ouvré converti en jours ouvrés) —
 * aucun autre usage des heures/minutes à l'affichage (sauf cibles ère
 * historique affichées telles quelles).
 */
const fmtJours = (v: number | null) =>
  v === null ? '—' : `${v.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} ${v > 1 ? 'jours ouvrés' : 'jour ouvré'}`;
/** Cible d'un objectif : jours ouvrés (ère actuelle) ou minutes historiques affichées telles quelles. */
const fmtCible = (o: { delaiJoursOuvres: number | null; delaiMinutes: number | null }) => {
  if (o.delaiJoursOuvres !== null && o.delaiJoursOuvres !== undefined) {
    return `${o.delaiJoursOuvres.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} j ouvré${o.delaiJoursOuvres > 1 ? 's' : ''}`;
  }
  if (o.delaiMinutes !== null && o.delaiMinutes !== undefined) {
    return `${o.delaiMinutes} min (historique)`;
  }
  return '—';
};
const fmtPct = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)} %`);
/** Dates du module au FUSEAU PLATEFORME (+03 fixe) — une date d'entrée en
 * vigueur posée à minuit local s'affiche au même jour partout (jamais J-1
 * sur une machine en UTC). */
const fmtDateKpi = (d: string | Date) =>
  new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Indian/Antananarivo', day: '2-digit', month: '2-digit', year: 'numeric',
  }).format(new Date(d));

export default function KpiCollaborateursView() {
  // Onglet actif dans l'URL (/?vue=kpi-collaborateurs&onglet=<clé>) :
  // restauré par F5/Ctrl+R et partage de lien — même convention que les
  // autres vues (avant : useOngletLocal, l'onglet consulté était perdu à
  // l'actualisation).
  const [onglet, setOngletUrl] = useOngletUrl(ONGLETS as readonly string[], 'tableau-bord');
  const setOnglet = (v: string) => setOngletUrl(v);
  const [service, setService] = useState('');
  const { role } = useAuth();
  // R1/R2 : le paramétrage (objectifs) reste réservé à l'ADMINISTRATEUR —
  // l'API refuse de toute façon le POST pour les autres rôles (matrice).
  const estAdmin = role === 'ADMINISTRATEUR';
  // R2 : le service du RESPONSABLE_SERVICE est imposé côté serveur — masquer
  // le filtre (les choix contradictoires sont écrasés par l'API).
  const estResponsableService = role === 'RESPONSABLE_SERVICE';
  const { bundle, objectifs, loading, erreur, recharger, rechargerObjectifs } = useKpiCollaborateursData(service);
  const [dialogOuvert, setDialogOuvert] = useState(false);
  const [collabSelectionne, setCollabSelectionne] = useState<KpiCollaborateurUI | null>(null);
  const [exportEnCours, setExportEnCours] = useState(false);

  const faireExport = async (format: 'xlsx' | 'pdf') => {
    setExportEnCours(true);
    try { await telechargerExportKpi(format, service); } finally { setExportEnCours(false); }
  };

  if (loading || (!bundle && !erreur)) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-10 gap-4">
          {Array.from({ length: 10 }).map((_, i) => (
            <Card key={i}><CardContent className="p-4"><Skeleton className="h-20 w-full" /></CardContent></Card>
          ))}
        </div>
        <Card><CardContent className="p-4"><Skeleton className="h-64 w-full" /></CardContent></Card>
      </div>
    );
  }

  if (erreur || !bundle) {
    return (
      <Card><CardContent className="p-6 text-center text-muted-foreground">
        {erreur ?? 'Données indisponibles'}
        <div className="mt-3"><Button variant="outline" onClick={recharger}>Réessayer</Button></div>
      </CardContent></Card>
    );
  }

  const p = bundle.performance;
  const cards = [
    { key: 'traites', label: 'Dossiers traités', val: p.totalTraites, icon: CheckCircle2, color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-50 dark:bg-emerald-950/40' },
    { key: 'affectes', label: 'Dossiers affectés', val: p.totalAffectes, icon: FileText, color: 'text-sky-600 dark:text-sky-400', bg: 'bg-sky-50 dark:bg-sky-950/40' },
    { key: 'dansDelais', label: 'Dans les délais', val: p.traitesDansLesDelais ?? null, icon: CheckCircle2, color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-50 dark:bg-emerald-950/40' },
    { key: 'horsDelais', label: 'Hors délais', val: p.traitesHorsDelais ?? null, icon: AlertTriangle, color: 'text-red-600 dark:text-red-400', bg: 'bg-red-50 dark:bg-red-950/40' },
    { key: 'enCours', label: 'En cours', val: p.enCours, icon: Timer, color: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-50 dark:bg-amber-950/40' },
    { key: 'enRetard', label: 'En retard', val: p.enRetard, icon: AlertTriangle, color: 'text-red-600 dark:text-red-400', bg: 'bg-red-50 dark:bg-red-950/40' },
    { key: 'delaiMoyen', label: 'Délai moyen (jours ouvrés)', val: p.delaiMoyenTraitementJoursOuvres, icon: Clock, color: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-50 dark:bg-amber-950/40', decimal: true, decimals: 2 },
    { key: 'delaiMedian', label: 'Délai médian (jours ouvrés)', val: p.delaiMedianTraitementJoursOuvres, icon: Clock, color: 'text-sky-600 dark:text-sky-400', bg: 'bg-sky-50 dark:bg-sky-950/40', decimal: true, decimals: 2 },
    { key: 'respect', label: 'Respect des délais', val: p.tauxRespectDelais, icon: Percent, color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-50 dark:bg-emerald-950/40', decimal: true, suffix: ' %' },
    { key: 'retours', label: 'Retours pour correction', val: p.tauxRetourCorrection, icon: TrendingUp, color: 'text-red-600 dark:text-red-400', bg: 'bg-red-50 dark:bg-red-950/40', decimal: true, suffix: ' %' },
  ];

  return (
    <div className="space-y-6">
      {/* Barre d'actions */}
      <div className="flex flex-wrap items-center gap-2">
        {ONGLETS.map((o) => (
          <Button key={o} variant={onglet === o ? 'default' : 'outline'} size="sm" onClick={() => setOnglet(o)}>
            {o === 'tableau-bord' && <LayoutDashboard className="h-4 w-4 mr-1" />}
            {o === 'services' && <Building2 className="h-4 w-4 mr-1" />}
            {o === 'individuel' && <Users className="h-4 w-4 mr-1" />}
            {o === 'historique' && <History className="h-4 w-4 mr-1" />}
            {o === 'objectifs' && <Target className="h-4 w-4 mr-1" />}
            {o === 'alertes' && <AlertTriangle className="h-4 w-4 mr-1" />}
            {{ 'tableau-bord': 'Tableau de bord', services: 'Par service', individuel: 'Individuel', historique: 'Historique', objectifs: 'Objectifs', alertes: 'Alertes' }[o]}
          </Button>
        ))}
        <div className="grow" />
        {!estResponsableService && (
          <select
            className="border rounded-md bg-background px-2 py-1.5 text-sm"
            value={service}
            onChange={(e) => { setService(e.target.value); setCollabSelectionne(null); }}
          >
            <option value="">Tous les services</option>
            {SERVICES_KPI_UI.map((s) => <option key={s} value={s}>{serviceGestionnaireLabel(s === 'CONTROLE_MEDICAL' ? 'SANTE' : s) || s}</option>)}
          </select>
        )}
        {estResponsableService && (
          <Badge variant="outline" className="text-[11px]">Périmètre : votre service uniquement</Badge>
        )}
        <Button variant="outline" size="sm" disabled={exportEnCours} onClick={() => faireExport('xlsx')}>
          <Download className="h-4 w-4 mr-1" />Excel
        </Button>
        <Button variant="outline" size="sm" disabled={exportEnCours} onClick={() => faireExport('pdf')}>
          <Download className="h-4 w-4 mr-1" />PDF
        </Button>
      </div>

      {onglet === 'tableau-bord' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-10 gap-4">
            {cards.map((c) => {
              const Icon = c.icon;
              return (
                <Card key={c.key}>
                  <CardContent className="p-4 flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <div className={`p-2 rounded-lg ${c.bg}`}><Icon className={`h-4 w-4 ${c.color}`} /></div>
                      <span className="text-xs text-muted-foreground font-medium">{c.label}</span>
                    </div>
                    <p className="text-2xl font-bold tracking-tight">
                      {c.decimal && typeof c.val === 'number' ? c.val.toLocaleString('fr-FR', { maximumFractionDigits: c.decimals ?? 1 }) : typeof c.val === 'number' ? c.val.toLocaleString('fr-FR') : '—'}
                      {c.suffix ?? ''}
                    </p>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="grid md:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Évolution mensuelle des dossiers traités</CardTitle></CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={p.evolutionMensuelle}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border, #e5e7eb)" />
                    <XAxis dataKey="mois" tickFormatter={labelMois} fontSize={11} />
                    <YAxis fontSize={11} />
                    <Tooltip labelFormatter={labelMois} />
                    <Bar dataKey="traites" fill="#10b981" radius={[4, 4, 0, 0]} name="Traités" />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Taux de respect des délais (%)</CardTitle></CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={260}>
                  <LineChart data={p.evolutionMensuelle}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border, #e5e7eb)" />
                    <XAxis dataKey="mois" tickFormatter={labelMois} fontSize={11} />
                    <YAxis fontSize={11} domain={[0, 100]} />
                    <Tooltip labelFormatter={labelMois} />
                    <Legend />
                    <Line type="monotone" dataKey="tauxRespect" stroke="#10b981" name="Respect" dot={false} strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {onglet === 'services' && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Performance par service</CardTitle></CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] text-sm">
                <thead className="bg-background">
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="pb-2 font-medium">Service</th>
                    <th className="pb-2 font-medium text-right">Affectés</th>
                    <th className="pb-2 font-medium text-right">Traités</th>
                    <th className="pb-2 font-medium text-right">En cours</th>
                    <th className="pb-2 font-medium text-right">En retard</th>
                    <th className="pb-2 font-medium text-right">Moyen (j ouvrés)</th>
                    <th className="pb-2 font-medium text-right">Médian (j ouvrés)</th>
                    <th className="pb-2 font-medium text-right">Respect</th>
                    <th className="pb-2 font-medium text-right">Retours</th>
                  </tr>
                </thead>
                <tbody>
                  {p.parService.map((s) => (
                    <tr key={s.service} className="border-b last:border-0">
                      <td className="py-2"><Badge variant="outline" className={serviceColors[s.service] ?? ''}>{s.service}</Badge></td>
                      <td className="py-2 text-right">{s.attribues}</td>
                      <td className="py-2 text-right">{s.traites}</td>
                      <td className="py-2 text-right">{s.enCours}</td>
                      <td className="py-2 text-right text-red-600 dark:text-red-400">{s.enRetard}</td>
                      <td className="py-2 text-right">{fmtJours(s.tempsMoyenTraitementJoursOuvres)}</td>
                      <td className="py-2 text-right">{fmtJours(s.delaiMedianTraitementJoursOuvres)}</td>
                      <td className="py-2 text-right">{fmtPct(s.tauxRespectDelais)}</td>
                      <td className="py-2 text-right">{fmtPct(s.tauxRetourCorrection)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {onglet === 'individuel' && (
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Performance individuelle</CardTitle></CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-sm">
                  <thead className="bg-background">
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="pb-2 font-medium">Collaborateur</th>
                      <th className="pb-2 font-medium">Service(s)</th>
                      <th className="pb-2 font-medium text-right">Affectés</th>
                      <th className="pb-2 font-medium text-right">Traités</th>
                      <th className="pb-2 font-medium text-right">En cours</th>
                      <th className="pb-2 font-medium text-right">En retard</th>
                      <th className="pb-2 font-medium text-right">Respect</th>
                      <th className="pb-2 font-medium text-right">Retours</th>
                      <th className="pb-2 font-medium text-right">Détail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.parCollaborateur.length === 0 && (
                      <tr><td colSpan={9} className="py-4 text-center text-muted-foreground">Aucune activité sur la période.</td></tr>
                    )}
                    {p.parCollaborateur.map((c) => (
                      <tr key={c.userId} className="border-b last:border-0">
                        <td className="py-2 font-medium">{c.nom ?? c.userId}</td>
                        <td className="py-2">{c.service ?? '—'}</td>
                        <td className="py-2 text-right">{c.attribues}</td>
                        <td className="py-2 text-right">{c.traites}</td>
                        <td className="py-2 text-right">{c.enCours}</td>
                        <td className="py-2 text-right text-red-600 dark:text-red-400">{c.enRetard}</td>
                        <td className="py-2 text-right">{fmtPct(c.tauxRespectDelais)}</td>
                        <td className="py-2 text-right">{fmtPct(c.tauxRetourCorrection)}</td>
                        <td className="py-2 text-right">
                          <Button variant="ghost" size="sm" onClick={() => setCollabSelectionne(c)}>Voir</Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Fiche individuelle complète (fenêtre de détail) : informations
              générales, indicateurs en jours, dossiers traités / en cours,
              historique des interventions, filtres et pagination. */}
          {collabSelectionne && (
            <FicheCollaborateurDialog
              cible={collabSelectionne}
              serviceFiltre={service}
              onClose={() => setCollabSelectionne(null)}
            />
          )}
        </div>
      )}

      {onglet === 'historique' && (
        <div className="grid md:grid-cols-2 gap-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Historique mensuel (global)</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground">
                  <th className="pb-2 font-medium">Mois</th><th className="pb-2 text-right font-medium">Traités</th><th className="pb-2 text-right font-medium">Respect</th>
                </tr></thead>
                <tbody>
                  {p.evolutionMensuelle.map((m) => (
                    <tr key={m.mois} className="border-b last:border-0">
                      <td className="py-2">{m.mois}</td>
                      <td className="py-2 text-right">{m.traites}</td>
                      <td className="py-2 text-right">{fmtPct(m.tauxRespect)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Évolution annuelle</CardTitle></CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={p.evolutionAnnuelle}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border, #e5e7eb)" />
                  <XAxis dataKey="annee" fontSize={11} />
                  <YAxis fontSize={11} />
                  <Tooltip />
                  <Bar dataKey="traites" fill="#529286" radius={[4, 4, 0, 0]} name="Traités" />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        </div>
      )}

      {onglet === 'objectifs' && objectifs && (
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-sm font-medium">Objectifs de délais de traitement (jours ouvrés)</CardTitle>
              {estAdmin && (
                <Button size="sm" onClick={() => setDialogOuvert(true)}><Target className="h-4 w-4 mr-1" />Configurer les objectifs</Button>
              )}
            </CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground">
                  <th className="pb-2 font-medium">Service</th>
                  <th className="pb-2 font-medium">Type de dossier</th>
                  <th className="pb-2 text-right font-medium">Délai cible (jours ouvrés)</th>
                  <th className="pb-2 font-medium">En vigueur depuis</th>
                </tr></thead>
                <tbody>
                  {objectifs.enVigueur.map((o) => (
                    <tr key={o.id} className="border-b last:border-0">
                      <td className="py-2"><Badge variant="outline" className={serviceColors[o.service] ?? ''}>{o.service}</Badge></td>
                      <td className="py-2">{o.typeDossier ?? 'Tous'}</td>
                      <td className="py-2 text-right font-medium">{fmtCible(o)}</td>
                      <td className="py-2">{fmtDateKpi(o.valideDu)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-xs text-muted-foreground">
                Jour ouvré = jour travaillé du calendrier de l'entreprise (samedis, dimanches et jours fériés non travaillés exclus ; suspensions déduites). Les cibles marquées « historique » sont en minutes calendaires (versions antérieures à la bascule jours ouvrés) et restent évaluées dans leur unité d'origine pour les périodes concernées.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Historique des modifications (valeurs conservées)</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground">
                  <th className="pb-2 font-medium">Service</th><th className="pb-2 font-medium">Valeur</th>
                  <th className="pb-2 font-medium">Du</th><th className="pb-2 font-medium">Au</th>
                  <th className="pb-2 font-medium">Modifié par</th><th className="pb-2 font-medium">Motif</th>
                </tr></thead>
                <tbody>
                  {objectifs.historique.length === 0 && (
                    <tr><td colSpan={6} className="py-3 text-center text-muted-foreground">Aucune modification enregistrée.</td></tr>
                  )}
                  {objectifs.historique.map((o) => (
                    <tr key={o.id} className="border-b last:border-0">
                      <td className="py-2">{o.service}{o.typeDossier ? ` / ${o.typeDossier}` : ''}</td>
                      <td className="py-2">{fmtCible(o)}</td>
                      <td className="py-2">{fmtDateKpi(o.valideDu)}</td>
                      <td className="py-2">{o.valideAu ? fmtDateKpi(o.valideAu) : '—'}</td>
                      <td className="py-2">{o.creePar?.nom ?? '—'}</td>
                      <td className="py-2 text-muted-foreground">{o.motif ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {estAdmin && <CalendrierOuvreCard />}

          <DialogObjectifs
            ouvert={estAdmin && dialogOuvert}
            objectifs={objectifs}
            onFerme={() => setDialogOuvert(false)}
            onSucces={() => { setDialogOuvert(false); rechargerObjectifs(); recharger(); }}
          />
        </div>
      )}

      {onglet === 'alertes' && (
        <div className="grid md:grid-cols-2 gap-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-red-600 dark:text-red-400">Dossiers ayant dépassé le délai cible ({bundle.alertes.dossiersDepasses.length})</CardTitle></CardHeader>
            <CardContent className="space-y-2 max-h-60 overflow-y-auto">
              {bundle.alertes.dossiersDepasses.length === 0 && <p className="text-sm text-muted-foreground">Aucun dossier dépassé.</p>}
              {bundle.alertes.dossiersDepasses.map((a) => (
                <div key={a.dossierId} className="flex items-center justify-between text-sm border-b pb-1">
                  <span className="font-medium">{a.numeroDossier}</span>
                  <span className="flex items-center gap-2">
                    {/* Dossier en cours : jours OUVRES écoulés depuis la prise en charge (unité homogène). */}
                    <span className="text-xs text-muted-foreground">prise en charge il y a {fmtJours(a.joursOuvresEcoules)}</span>
                    <Badge variant="outline" className="bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800">{a.service} — {a.pourcentageObjectif} %</Badge>
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-amber-600 dark:text-amber-400">Dossiers proches du délai cible ({bundle.alertes.dossiersProches.length})</CardTitle></CardHeader>
            <CardContent className="space-y-2 max-h-60 overflow-y-auto">
              {bundle.alertes.dossiersProches.length === 0 && <p className="text-sm text-muted-foreground">Aucun dossier proche.</p>}
              {bundle.alertes.dossiersProches.map((a) => (
                <div key={a.dossierId} className="flex items-center justify-between text-sm border-b pb-1">
                  <span className="font-medium">{a.numeroDossier}</span>
                  <span className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">prise en charge il y a {fmtJours(a.joursOuvresEcoules)}</span>
                    <Badge variant="outline" className="bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800">{a.service} — {a.pourcentageObjectif} %</Badge>
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Accumulations / dégradations</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              {bundle.alertes.accumulations.length === 0 && bundle.alertes.degradations.length === 0 && (
                <p className="text-muted-foreground">Aucune alerte structurelle.</p>
              )}
              {bundle.alertes.accumulations.map((a) => (
                <div key={`acc-${a.service}`} className="flex justify-between"><span>Accumulation — {a.service}</span><Badge variant="outline" className="bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800">{a.nbOuverts} ouverts (seuil {a.seuil})</Badge></div>
              ))}
              {bundle.alertes.degradations.map((d) => (
                <div key={`deg-${d.service}`} className="flex justify-between"><span>Dégradation — {d.service}</span><Badge variant="outline" className="bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800">{d.tauxPrecedent} % → {d.tauxActuel} %</Badge></div>
              ))}
              {bundle.alertes.hausseRetours.map((h) => (
                <div key={`ret-${h.service}`} className="flex justify-between"><span>Hausse des retours — {h.service}</span><Badge variant="outline" className="bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800">{h.taux} % (seuil {h.seuil} %)</Badge></div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

// ─── Boîte de dialogue « Configurer les objectifs » (versionnée) ─────────────

function DialogObjectifs({
  ouvert, objectifs, onFerme, onSucces,
}: {
  ouvert: boolean;
  objectifs: ObjectifsBundle | null;
  onFerme: () => void;
  onSucces: () => void;
}) {
  const [service, setService] = useState<string>('ACCUEIL');
  const [typeDossier, setTypeDossier] = useState('');
  const [delai, setDelai] = useState('');
  const [valideDu, setValideDu] = useState('');
  const [motif, setMotif] = useState('');
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  // §6 — consulter l'ancien objectif : la version en vigueur du couple
  // (service, type de dossier) sélectionné, dans son unité d'origine.
  const ancien = objectifs?.enVigueur.find(
    (o) => o.service === service && (o.typeDossier ?? null) === (typeDossier.trim() || null),
  ) ?? objectifs?.enVigueur.find((o) => o.service === service && o.typeDossier === null);

  const soumettre = async () => {
    setEnvoi(true);
    setErreur(null);
    try {
      const res = await fetch('/api/kpi/objectifs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service,
          typeDossier: typeDossier.trim() || null,
          delaiJoursOuvres: Number(delai),
          ...(valideDu ? { valideDu } : {}),
          motif: motif.trim(),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.erreur ?? `Erreur ${res.status}`);
      }
      onSucces();
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Erreur inconnue');
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <Dialog open={ouvert} onOpenChange={(o) => (o ? null : onFerme())}>
      <DialogContent>
        <DialogHeader><DialogTitle>Configurer les objectifs (versionné)</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="kpi-obj-service">Service</Label>
              <select id="kpi-obj-service" className="border rounded-md bg-background px-2 py-1.5 text-sm w-full"
                value={service} onChange={(e) => setService(e.target.value)}>
                {SERVICES_KPI_UI.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="kpi-obj-delai">Délai cible (jours ouvrés)</Label>
              <Input id="kpi-obj-delai" type="number" min={0.5} step={0.5} value={delai} onChange={(e) => setDelai(e.target.value)} placeholder="2" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="kpi-obj-type">Type de dossier (optionnel — vide = tous)</Label>
              <Input id="kpi-obj-type" value={typeDossier} onChange={(e) => setTypeDossier(e.target.value)} placeholder="CONSULTATION" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kpi-obj-valide-du">Date d&apos;entrée en vigueur</Label>
              <Input id="kpi-obj-valide-du" type="date" min={new Date().toLocaleDateString('fr-CA')}
                value={valideDu} onChange={(e) => setValideDu(e.target.value)} />
              <p className="text-xs text-muted-foreground">Vide = immédiat. Une date future laisse l&apos;objectif actuel en vigueur jusque-là ; le passé est refusé.</p>
            </div>
          </div>
          {ancien && (
            <p className="text-xs border rounded-md p-2 bg-muted/40">
              Ancien objectif ({ancien.service}{ancien.typeDossier ? ` / ${ancien.typeDossier}` : ' / Tous'}) :
              {' '}<span className="font-medium">{fmtCible(ancien)}</span>
              {' '}— en vigueur depuis le {fmtDateKpi(ancien.valideDu)}
              {ancien.motif ? ` (motif : ${ancien.motif})` : ''}
            </p>
          )}
          <div className="space-y-1">
            <Label htmlFor="kpi-obj-motif">Motif de la modification (obligatoire, tracé)</Label>
            <Textarea id="kpi-obj-motif" value={motif} onChange={(e) => setMotif(e.target.value)} placeholder="Décision interne n°…, ajustement du délai Technique à 4 jours ouvrés…" />
          </div>
          {erreur && <p className="text-sm text-red-600 dark:text-red-400">{erreur}</p>}
          <p className="text-xs text-muted-foreground">La valeur précédente reste conservée (historique des objectifs, dans son unité d&apos;origine) et le changement est journalisé avec son auteur. Le nouvel objectif s&apos;applique à partir de sa date d&apos;entrée en vigueur ; les performances déjà calculées ne sont jamais recalculées rétroactivement.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onFerme}>Annuler</Button>
          <Button onClick={soumettre} disabled={envoi || !delai || Number(delai) <= 0 || motif.trim().length < 10}>
            {envoi ? 'Enregistrement…' : 'Enregistrer'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Calendrier de travail (jours ouvrés) — paramétrage admin ────────────────

const JOURS_SEMAINE: { iso: number; label: string }[] = [
  { iso: 1, label: 'Lundi' }, { iso: 2, label: 'Mardi' }, { iso: 3, label: 'Mercredi' },
  { iso: 4, label: 'Jeudi' }, { iso: 5, label: 'Vendredi' }, { iso: 6, label: 'Samedi' },
  { iso: 7, label: 'Dimanche' },
];

function CalendrierOuvreCard() {
  const [calendrier, setCalendrier] = useState<CalendrierKpiUI | null>(null);
  const [jours, setJours] = useState<Set<number>>(new Set([1, 2, 3, 4, 5]));
  const [minutes, setMinutes] = useState('480');
  const [nouvelleDate, setNouvelleDate] = useState('');
  const [nouveauLibelle, setNouveauLibelle] = useState('');
  const [envoi, setEnvoi] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  const charger = useCallback(async () => {
    const res = await fetch('/api/kpi/calendrier');
    if (!res.ok) return;
    const body: CalendrierKpiUI = await res.json();
    setCalendrier(body);
    setJours(new Set(body.config.joursTravailles.split(',').map((s) => Number(s.trim())).filter(Boolean)));
    setMinutes(String(body.config.minutesParJourOuvre));
  }, []);

  useEffect(() => { charger(); }, [charger]);

  const enregistrerConfig = async () => {
    setEnvoi(true); setErreur(null); setMessage(null);
    try {
      const res = await fetch('/api/kpi/calendrier', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ joursTravailles: [...jours].sort((a, b) => a - b), minutesParJourOuvre: Number(minutes) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.erreur ?? `Erreur ${res.status}`);
      }
      setMessage('Calendrier enregistré — appliqué aux prochains calculs.');
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Erreur inconnue');
    } finally { setEnvoi(false); }
  };

  const ajouterFerie = async () => {
    setEnvoi(true); setErreur(null); setMessage(null);
    try {
      const res = await fetch('/api/kpi/calendrier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: nouvelleDate, libelle: nouveauLibelle.trim() }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.erreur ?? `Erreur ${res.status}`);
      }
      setNouvelleDate(''); setNouveauLibelle('');
      setMessage('Jour férié ajouté.');
      await charger();
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Erreur inconnue');
    } finally { setEnvoi(false); }
  };

  const desactiverFerie = async (date: string) => {
    setEnvoi(true); setErreur(null); setMessage(null);
    try {
      const res = await fetch('/api/kpi/calendrier', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.erreur ?? `Erreur ${res.status}`);
      }
      setMessage('Jour férié désactivé (historique conservé).');
      await charger();
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Erreur inconnue');
    } finally { setEnvoi(false); }
  };

  const feriesActifs = calendrier?.joursFeries.filter((f) => f.actif) ?? [];
  const anneeCourante = new Date().getFullYear();
  const feriesAnnee = feriesActifs.filter((f) => f.date.startsWith(String(anneeCourante)) || f.date.startsWith(String(anneeCourante + 1)));

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium">Calendrier de travail (jours ouvrés)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted-foreground">Jours travaillés :</span>
          {JOURS_SEMAINE.map((j) => (
            <label key={j.iso} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={jours.has(j.iso)}
                onChange={(e) => {
                  const nv = new Set(jours);
                  if (e.target.checked) nv.add(j.iso); else nv.delete(j.iso);
                  setJours(nv);
                }}
                disabled={envoi}
              />
              {j.label}
            </label>
          ))}
          <span className="w-8" />
          <Label htmlFor="kpi-cal-minutes" className="text-muted-foreground">Minutes ouvrées / jour :</Label>
          <Input id="kpi-cal-minutes" type="number" min={60} max={1440} step={30} className="w-24"
            value={minutes} onChange={(e) => setMinutes(e.target.value)} disabled={envoi} />
          <Button size="sm" onClick={enregistrerConfig} disabled={envoi || jours.size === 0 || !Number(minutes) || Number(minutes) < 60}>
            Enregistrer le calendrier
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <div className="space-y-1">
            <Label htmlFor="kpi-cal-date">Nouveau jour férié</Label>
            <Input id="kpi-cal-date" type="date" value={nouvelleDate} onChange={(e) => setNouvelleDate(e.target.value)} disabled={envoi} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="kpi-cal-libelle">Libellé</Label>
            <Input id="kpi-cal-libelle" value={nouveauLibelle} onChange={(e) => setNouveauLibelle(e.target.value)} placeholder="Fête de l'Indépendance" disabled={envoi} />
          </div>
          <Button size="sm" variant="outline" onClick={ajouterFerie} disabled={envoi || !nouvelleDate || nouveauLibelle.trim().length < 2}>
            Ajouter
          </Button>
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-1">Jours fériés actifs ({anneeCourante}–{anneeCourante + 1}) :</p>
          {feriesAnnee.length === 0 && <p className="text-sm text-muted-foreground">Aucun jour férié enregistré pour ces années.</p>}
          <div className="flex flex-wrap gap-2">
            {feriesAnnee.map((f) => (
              <Badge key={f.id} variant="outline" className="gap-1">
                {new Date(`${f.date}T00:00:00Z`).toLocaleDateString('fr-FR')} — {f.libelle}
                <button className="text-muted-foreground hover:text-red-600" title="Désactiver" disabled={envoi} onClick={() => desactiverFerie(f.date)}>×</button>
              </Badge>
            ))}
          </div>
          <p className="text-xs text-muted-foreground mt-2">Les jours fériés désactivés restent conservés (aucun historique supprimé). Toute modification du calendrier est journalisée dans le Journal de Bord.</p>
        </div>
        {message && <p className="text-sm text-emerald-600 dark:text-emerald-400">{message}</p>}
        {erreur && <p className="text-sm text-red-600 dark:text-red-400">{erreur}</p>}
      </CardContent>
    </Card>
  );
}

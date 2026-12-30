'use client';

/**
 * messagerie-view.tsx — Rubrique « Messagerie & Notifications » (30/12/2026).
 * ────────────────────────────────────────────────────────────────────────────
 * Administration du service de messagerie intégré : Neon = centre de gestion
 * des notifications et des files ; GitHub Actions = traitements automatiques ;
 * deux infrastructures SMTP (Postfix InnovA + messagerie entreprise) en trois
 * modes de livraison. Onglets = les SIX modules fonctionnels de la
 * spécification consolidée :
 *   1. notifications — Centre de notifications (lecture, archivage, priorités)
 *   2. emails        — Gestion des e-mails (supervision, détail, actions)
 *   3. file          — File d'attente (réservation atomique, incertains)
 *   4. configuration — Configuration SMTP (modes, serveurs, test)
 *   5. historique    — Historique et journalisation (rapports des workers)
 *   6. automatisation— Automatisation (planification GitHub Actions)
 *
 * Rôles : ADMINISTRATEUR (écritures), DIRECTION_GENERALE (consultation — les
 * écritures sont refusées au Edge). L'API reste la garde finale.
 */

import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  Bell, Mail, Inbox, Settings, History, Bot, RefreshCw, Archive, ArchiveRestore,
  MailCheck, MailX, ShieldAlert, ShieldCheck, Plus, Pencil, Trash2,
  PlugZap, ExternalLink, AlertTriangle, Clock, CheckCircle2, Send,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/lib/auth-context';
import { useOngletUrl } from '@/lib/use-url-state';
import { formatDate } from '@/components/innova/format';
import {
  MODES_LIVRAISON, MODE_LIVRAISON_LABELS, MODE_LIVRAISON_DESCRIPTIONS,
  TYPE_SERVEUR_LABELS, SECURITE_SMTP_LABELS, ETAT_SANTE_LABELS,
  STATUT_COURRIEL_LABELS, STATUT_COURRIEL_COULEURS,
  CATEGORIE_LABELS, CATEGORIE_COULEURS,
  PRIORITE_LABELS, PRIORITE_COULEURS,
  TYPE_RAPPORT_LABELS, PLANIFICATION_WORKERS,
} from '@/lib/messagerie/referentiels';
import {
  useStatistiquesMessagerie, useMesNotifications, useSupervisionEmails,
  useRapportsMessagerie,
  type ServeurSmtpUI, type CourrielUI, type RapportUI, type NotificationUI,
} from './use-messagerie-data';

const ONGLETS = ['notifications', 'emails', 'file', 'configuration', 'historique', 'automatisation'] as const;
type Onglet = (typeof ONGLETS)[number];

const LBL_ONGLET: Record<Onglet, string> = {
  notifications: 'Centre de notifications',
  emails: 'E-mails',
  file: 'File d\u2019attente',
  configuration: 'Configuration SMTP',
  historique: 'Historique',
  automatisation: 'Automatisation',
};

const heureFmt = (d: string | Date | null | undefined) =>
  d
    ? new Intl.DateTimeFormat('fr-FR', { timeZone: 'Indian/Antananarivo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(d))
    : '—';

/** Libellé d'un mode de livraison (tolérant aux valeurs inconnues). */
const labelMode = (m: string) => MODE_LIVRAISON_LABELS[m as keyof typeof MODE_LIVRAISON_LABELS] ?? m;

export default function MessagerieView() {
  const [onglet, setOngletUrl] = useOngletUrl(ONGLETS as readonly string[], 'notifications');
  const { role } = useAuth();
  const estAdmin = role === 'ADMINISTRATEUR';

  const { stats, loading: statsLoading, erreur: statsErreur, recharger: rechargerStats } = useStatistiquesMessagerie();
  const notif = useMesNotifications();
  const emails = useSupervisionEmails();
  const rapports = useRapportsMessagerie();

  // Dialogs
  const [serveurDialogOuvert, setServeurDialogOuvert] = useState(false);
  const [serveurEdition, setServeurEdition] = useState<ServeurSmtpUI | null>(null);
  const [courrielDetail, setCourrielDetail] = useState<CourrielUI & { evenements?: EvenementUI[] } | null>(null);
  const [rapportDetail, setRapportDetail] = useState<RapportUI | null>(null);
  const [motifDialog, setMotifDialog] = useState<{ courrielId: string; action: string } | null>(null);
  const [motifSaisi, setMotifSaisi] = useState('');
  const [testEnCours, setTestEnCours] = useState<string | null>(null);

  // ── Actions serveurs ─────────────────────────────────────────────────────
  const chargerServeursConfig = useCallback(async () => {
    try {
      const r = await fetch('/api/messagerie/configuration');
      if (r.ok) return (await r.json()) as ConfigurationResponse;
      throw new Error('Chargement impossible');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erreur de chargement de la configuration');
      return null;
    }
  }, []);

  const [configResponse, setConfigResponse] = useState<ConfigurationResponse | null>(null);
  const rechargerConfiguration = useCallback(async () => {
    const r = await chargerServeursConfig();
    setConfigResponse(r);
  }, [chargerServeursConfig]);

  useEffect(() => { void rechargerConfiguration(); }, [rechargerConfiguration]);

  const testerServeur = async (id: string) => {
    setTestEnCours(id);
    try {
      const r = await fetch(`/api/messagerie/serveurs/${id}/tester`, { method: 'POST' });
      const body = await r.json();
      if (r.ok && body.ok) toast.success(`Connexion réussie — latence ${body.latenceMs} ms`);
      else toast.error(body.erreur || body.erreurVerif || 'Test de connexion échoué');
    } catch {
      toast.error('Test de connexion échoué');
    } finally {
      setTestEnCours(null);
    }
  };

  const supprimerServeur = async (serveur: ServeurSmtpUI) => {
    if (!confirm(`Supprimer le serveur « ${serveur.nom} » ? Cette action ne supprime pas l'historique des envois.`)) return;
    try {
      const r = await fetch(`/api/messagerie/serveurs/${serveur.id}`, { method: 'DELETE' });
      const body = await r.json();
      if (!r.ok) throw new Error(body.erreur || 'Suppression refusée');
      toast.success('Serveur supprimé');
      await Promise.all([rechargerConfiguration(), rechargerStats()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Suppression refusée');
    }
  };

  // ── Actions e-mails ──────────────────────────────────────────────────────
  const ouvrirDetail = async (id: string) => {
    try {
      const r = await fetch(`/api/messagerie/emails/${id}`);
      if (!r.ok) throw new Error('Détail indisponible');
      setCourrielDetail(await r.json());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Détail indisponible');
    }
  };

  const appliquerAction = async (id: string, action: string, motif?: string) => {
    try {
      await emails.action(id, action, motif);
      toast.success('Action appliquée');
      setMotifDialog(null);
      setMotifSaisi('');
      await Promise.all([rechargerStats(), emails.recharger()]);
      if (courrielDetail?.id === id) await ouvrirDetail(id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Action refusée');
    }
  };

  const actionAvecMotif = (courrielId: string, action: string) => {
    setMotifSaisi('');
    setMotifDialog({ courrielId, action });
  };

  // ── Centre de notifications (personnel) ──────────────────────────────────

  if (statsLoading || (!stats && !statsErreur)) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-72" />
        <div className="grid gap-4 md:grid-cols-4"><Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" /></div>
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (statsErreur || !stats) {
    return (
      <Card>
        <CardContent className="py-10 text-center space-y-3">
          <ShieldAlert className="mx-auto h-10 w-10 text-red-500" />
          <p className="text-sm text-muted-foreground">{statsErreur ?? 'Service de messagerie indisponible.'}</p>
          <Button variant="outline" onClick={() => void rechargerStats()}><RefreshCw className="mr-2 h-4 w-4" />Réessayer</Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* ── En-tête + onglets (6 modules fonctionnels) ── */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Messagerie &amp; Notifications</h1>
        <p className="text-sm text-muted-foreground">
          Neon = centre de gestion des notifications · GitHub Actions = traitements automatiques ·
          Mode actuel : <span className="font-semibold">{labelMode(stats.configuration.modeLivraison)}</span>
          {stats.configuration.actif
            ? <Badge className="ml-2 bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">Service actif</Badge>
            : <Badge className="ml-2 bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">Chaîne legacy active</Badge>}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {ONGLETS.map((o) => (
          <Button key={o} variant={onglet === o ? 'default' : 'outline'} size="sm" onClick={() => setOngletUrl(o)}>
            {o === 'notifications' && <Bell className="mr-2 h-4 w-4" />}
            {o === 'emails' && <Mail className="mr-2 h-4 w-4" />}
            {o === 'file' && <Inbox className="mr-2 h-4 w-4" />}
            {o === 'configuration' && <Settings className="mr-2 h-4 w-4" />}
            {o === 'historique' && <History className="mr-2 h-4 w-4" />}
            {o === 'automatisation' && <Bot className="mr-2 h-4 w-4" />}
            {LBL_ONGLET[o]}
          </Button>
        ))}
      </div>

      {/* ── 1. Centre de notifications ── */}
      {onglet === 'notifications' && (
        <OngletNotifications notif={notif} estAdmin={estAdmin} />
      )}

      {/* ── 2. E-mails ── */}
      {onglet === 'emails' && (
        <OngletEmails emails={emails} estAdmin={estAdmin} ouvrirDetail={ouvrirDetail} actionAvecMotif={actionAvecMotif} />
      )}

      {/* ── 3. File d'attente ── */}
      {onglet === 'file' && (
        <OngletFile stats={stats} rechargerStats={rechargerStats} emails={emails} estAdmin={estAdmin} ouvrirDetail={ouvrirDetail} actionAvecMotif={actionAvecMotif} />
      )}

      {/* ── 4. Configuration SMTP ── */}
      {onglet === 'configuration' && (
        <OngletConfiguration
          estAdmin={estAdmin}
          stats={stats}
          configResponse={configResponse}
          rechargerConfiguration={rechargerConfiguration}
          rechargerStats={rechargerStats}
          onNouveauServeur={() => { setServeurEdition(null); setServeurDialogOuvert(true); }}
          onEditerServeur={(s) => { setServeurEdition(s); setServeurDialogOuvert(true); }}
          onTesterServeur={testerServeur}
          onSupprimerServeur={supprimerServeur}
          testEnCours={testEnCours}
        />
      )}

      {/* ── 5. Historique ── */}
      {onglet === 'historique' && (
        <OngletHistorique rapports={rapports} onOuvrirRapport={setRapportDetail} />
      )}

      {/* ── 6. Automatisation ── */}
      {onglet === 'automatisation' && (
        <OngletAutomatisation stats={stats} rapports={rapports} />
      )}

      {/* ── Dialog serveur (création / édition) ── */}
      <DialogServeur
        ouvert={serveurDialogOuvert}
        setOuvert={setServeurDialogOuvert}
        serveurEdition={serveurEdition}
        apresSauvegarde={async () => { await Promise.all([rechargerConfiguration(), rechargerStats()]); }}
      />

      {/* ── Dialog détail e-mail ── */}
      <Dialog open={!!courrielDetail} onOpenChange={(o) => !o && setCourrielDetail(null)}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-left">{courrielDetail?.sujet}</DialogTitle>
          </DialogHeader>
          {courrielDetail && (
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-2">
                <div><span className="text-muted-foreground">Destinataire principal :</span> {courrielDetail.destinatairePrincipal}</div>
                <div><span className="text-muted-foreground">Statut :</span> <Badge className={STATUT_COURRIEL_COULEURS[courrielDetail.statut as keyof typeof STATUT_COURRIEL_COULEURS] ?? ''}>{STATUT_COURRIEL_LABELS[courrielDetail.statut as keyof typeof STATUT_COURRIEL_LABELS] ?? courrielDetail.statut}</Badge></div>
                <div><span className="text-muted-foreground">Tentatives :</span> {courrielDetail.tentatives}/{courrielDetail.maxTentatives}</div>
                <div><span className="text-muted-foreground">Catégorie :</span> {courrielDetail.categorie ?? '—'}</div>
                <div><span className="text-muted-foreground">Serveur :</span> {courrielDetail.serveur?.nom ?? 'Chaîne legacy'}</div>
                <div><span className="text-muted-foreground">Message-ID :</span> <span className="font-mono text-xs">{courrielDetail.messageId ?? '—'}</span></div>
                <div><span className="text-muted-foreground">Clé d&apos;idempotence :</span> <span className="font-mono text-xs">{courrielDetail.cleIdempotence ?? '—'}</span></div>
                <div><span className="text-muted-foreground">Créé le :</span> {heureFmt(courrielDetail.createdAt)}</div>
                <div><span className="text-muted-foreground">Envoyé le :</span> {heureFmt(courrielDetail.envoyeLe)}</div>
                {courrielDetail.prochaineTentative && <div><span className="text-muted-foreground">Prochaine tentative :</span> {heureFmt(courrielDetail.prochaineTentative)}</div>}
              </div>
              {courrielDetail.derniereErreur && (
                <div className="rounded-md bg-red-50 p-3 text-xs text-red-800 dark:bg-red-950 dark:text-red-300">
                  {courrielDetail.derniereErreur}
                </div>
              )}
              <div>
                <p className="mb-2 font-semibold">Journal des événements</p>
                <ol className="space-y-1 border-l-2 border-muted pl-4">
                  {(courrielDetail.evenements ?? []).map((ev) => (
                    <li key={ev.id} className="text-xs">
                      <span className="font-semibold">{ev.type}</span>
                      {ev.fournisseur && <span className="text-muted-foreground"> — {ev.fournisseur}</span>}
                      <span className="text-muted-foreground"> · {heureFmt(ev.createdAt)}</span>
                      {ev.message && <p className="text-muted-foreground">{ev.message}</p>}
                    </li>
                  ))}
                  {(courrielDetail.evenements ?? []).length === 0 && <li className="text-xs text-muted-foreground">Aucun événement.</li>}
                </ol>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog motif (actions sur e-mail) ── */}
      <Dialog open={!!motifDialog} onOpenChange={(o) => !o && setMotifDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirmer l&apos;action « {motifDialog?.action} »</DialogTitle>
          </DialogHeader>
          {motifDialog?.action === 'RENVOYER' && (
            <div className="rounded-md bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-300">
              Anti-doublon : ne renvoyez ce message qu&apos;après confirmation auprès du destinataire qu&apos;il n&apos;a RIEN reçu.
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="motif-action">Motif (consigné dans le journal)</Label>
            <Textarea id="motif-action" value={motifSaisi} onChange={(e) => setMotifSaisi(e.target.value)} placeholder="Ex. : vérifié auprès du destinataire le…" rows={3} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMotifDialog(null)}>Annuler</Button>
            <Button onClick={() => motifDialog && appliquerAction(motifDialog.courrielId, motifDialog.action, motifSaisi)}>Confirmer</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog détail rapport ── */}
      <Dialog open={!!rapportDetail} onOpenChange={(o) => !o && setRapportDetail(null)}>
        <DialogContent className="max-w-xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-left">{rapportDetail ? TYPE_RAPPORT_LABELS[rapportDetail.type as keyof typeof TYPE_RAPPORT_LABELS] ?? rapportDetail.type : ''}</DialogTitle>
          </DialogHeader>
          {rapportDetail && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-2">
                <div><span className="text-muted-foreground">Journée :</span> {formatDate(rapportDetail.dateRapport)}</div>
                <div><span className="text-muted-foreground">Généré le :</span> {heureFmt(rapportDetail.createdAt)}</div>
                <div><span className="text-muted-foreground">Envoyés :</span> {rapportDetail.totalEnvoyes}</div>
                <div><span className="text-muted-foreground">Échecs :</span> {rapportDetail.totalEchecs}</div>
                <div><span className="text-muted-foreground">En attente :</span> {rapportDetail.totalEnAttente}</div>
                <div><span className="text-muted-foreground">Incertains :</span> {rapportDetail.totalIncertain}</div>
                <div><span className="text-muted-foreground">E-mail de synthèse :</span> {rapportDetail.emailEnfile ? 'mis en file' : 'non émis'}</div>
              </div>
              <pre className="whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{contenuFormate(rapportDetail.contenu)}</pre>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Types locaux ────────────────────────────────────────────────────────────

interface EvenementUI { id: string; type: string; fournisseur?: string | null; message?: string | null; createdAt: string; }

interface ConfigurationResponse {
  configuration: {
    id: string; modeLivraison: string; serveurPrincipalId: string | null;
    serveurSecoursId: string | null; basculeAutoSecours: boolean; actif: boolean;
    relanceApresHeures: number; destinatairesAdministration: string[];
  };
  serveurs: ServeurSmtpUI[];
}

function contenuFormate(contenu: string): string {
  try {
    return JSON.stringify(JSON.parse(contenu), null, 2);
  } catch {
    return contenu;
  }
}

// ─── Onglet 1 — Centre de notifications ──────────────────────────────────────

function OngletNotifications({
  notif, estAdmin,
}: {
  notif: ReturnType<typeof useMesNotifications>;
  estAdmin: boolean;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Mes notifications ({notif.nonLues} non lue{notif.nonLues > 1 ? 's' : ''})</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={notif.mode} onValueChange={(v) => notif.setMode(v as 'courantes' | 'archivees' | 'toutes')}>
              <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="courantes">Courantes</SelectItem>
                <SelectItem value="archivees">Archivées</SelectItem>
                <SelectItem value="toutes">Toutes</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" onClick={() => void notif.recharger()}><RefreshCw className="mr-2 h-4 w-4" />Actualiser</Button>
            {notif.nonLues > 0 && <Button variant="outline" size="sm" onClick={() => void marquerToutesLues(notif)}><MailCheck className="mr-2 h-4 w-4" />Tout marquer lu</Button>}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {notif.erreur && <p className="text-sm text-red-600">{notif.erreur}</p>}
        {notif.loading && <Skeleton className="h-40 w-full" />}
        {!notif.loading && notif.notifications.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">Aucune notification {notif.mode === 'archivees' ? 'archivée' : 'courante'}.</p>
        )}
        <ul className="space-y-2">
          {notif.notifications.map((n) => <LigneNotification key={n.id} n={n} notif={notif} estAdmin={estAdmin} />)}
        </ul>
      </CardContent>
    </Card>
  );
}

async function marquerToutesLues(notif: ReturnType<typeof useMesNotifications>) {
  try {
    const r = await fetch('/api/notifications/lire-tout', { method: 'POST' });
    if (!r.ok) throw new Error();
    toast.success('Toutes les notifications sont marquées lues');
    await notif.recharger();
  } catch {
    toast.error('Impossible de tout marquer comme lu');
  }
}

function LigneNotification({ n, notif }: { n: NotificationUI; notif: ReturnType<typeof useMesNotifications>; estAdmin: boolean }) {
  return (
    <li className={`rounded-md border p-3 text-sm ${n.lue ? 'opacity-70' : ''} ${n.priorite === 'URGENTE' ? 'border-red-300 dark:border-red-800' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge className={CATEGORIE_COULEURS[n.categorie as keyof typeof CATEGORIE_COULEURS] ?? ''}>{CATEGORIE_LABELS[n.categorie as keyof typeof CATEGORIE_LABELS] ?? n.categorie}</Badge>
        {(n.priorite === 'HAUTE' || n.priorite === 'URGENTE') && (
          <Badge className={PRIORITE_COULEURS[n.priorite as keyof typeof PRIORITE_COULEURS] ?? ''}>{PRIORITE_LABELS[n.priorite as keyof typeof PRIORITE_LABELS] ?? n.priorite}</Badge>
        )}
        {!n.lue && <Badge variant="secondary">Non lue</Badge>}
        <span className="text-xs text-muted-foreground">{heureFmt(n.createdAt)}</span>
        {n.numeroDossier && <span className="font-mono text-xs">{n.numeroDossier}</span>}
        {n.relanceeLe && <span className="text-xs text-amber-600 dark:text-amber-400">(relancée {heureFmt(n.relanceeLe)})</span>}
      </div>
      <p className={`mt-1 font-medium ${n.lue ? '' : 'font-semibold'}`}>{n.titre}</p>
      <p className="text-muted-foreground">{n.message}</p>
      {n.expediteurNom && <p className="mt-1 text-xs text-muted-foreground">Par {n.expediteurNom} ({n.expediteurRole})</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {n.lien && (
          <Button variant="outline" size="sm" asChild>
            <a href={n.lien}><ExternalLink className="mr-2 h-3 w-3" />Ouvrir</a>
          </Button>
        )}
        {!n.lue && <Button variant="outline" size="sm" onClick={() => void notif.marquerLue(n.id)}><MailCheck className="mr-2 h-3 w-3" />Marquer lu</Button>}
        {n.archivee
          ? <Button variant="outline" size="sm" onClick={() => void notif.archiver(n.id, false).then(() => toast.success('Restaurée')).catch(() => toast.error('Restauration refusée'))}><ArchiveRestore className="mr-2 h-3 w-3" />Restaurer</Button>
          : <Button variant="outline" size="sm" onClick={() => void notif.archiver(n.id, true).then(() => toast.success('Archivée')).catch(() => toast.error('Archivage refusé'))}><Archive className="mr-2 h-3 w-3" />Archiver</Button>}
      </div>
    </li>
  );
}

// ─── Onglet 2 — E-mails ──────────────────────────────────────────────────────

function OngletEmails({
  emails, estAdmin, ouvrirDetail, actionAvecMotif,
}: {
  emails: ReturnType<typeof useSupervisionEmails>;
  estAdmin: boolean;
  ouvrirDetail: (id: string) => Promise<void>;
  actionAvecMotif: (id: string, action: string) => void;
}) {
  const tousStatuts = Object.entries(STATUT_COURRIEL_LABELS);
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">E-mails ({emails.total})</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Input placeholder="Sujet…" value={emails.recherche} onChange={(e) => { emails.setRecherche(e.target.value); emails.setPage(1); }} className="w-44" />
            <Select value={emails.statut || 'TOUS'} onValueChange={(v) => { emails.setStatut(v === 'TOUS' ? '' : v); emails.setPage(1); }}>
              <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="TOUS">Tous les statuts</SelectItem>
                {tousStatuts.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" onClick={() => void emails.recharger()}><RefreshCw className="mr-2 h-4 w-4" />Actualiser</Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {emails.erreur && <p className="text-sm text-red-600">{emails.erreur}</p>}
        {emails.loading && <Skeleton className="h-40 w-full" />}
        {!emails.loading && emails.courriels.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">Aucun e-mail pour ces filtres.</p>}
        {!emails.loading && emails.courriels.length > 0 && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Sujet</TableHead>
                  <TableHead>Destinataire</TableHead>
                  <TableHead>Statut</TableHead>
                  <TableHead>Serveur</TableHead>
                  <TableHead>Tent.</TableHead>
                  <TableHead>Créé</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {emails.courriels.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="max-w-52 truncate font-medium">{c.sujet}</TableCell>
                    <TableCell className="text-xs">{c.destinatairePrincipal}</TableCell>
                    <TableCell>
                      <Badge className={STATUT_COURRIEL_COULEURS[c.statut as keyof typeof STATUT_COURRIEL_COULEURS] ?? ''}>
                        {STATUT_COURRIEL_LABELS[c.statut as keyof typeof STATUT_COURRIEL_LABELS] ?? c.statut}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">{c.serveur?.nom ?? 'Legacy'}</TableCell>
                    <TableCell className="text-xs">{c.tentatives}/{c.maxTentatives}</TableCell>
                    <TableCell className="text-xs">{heureFmt(c.createdAt)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => void ouvrirDetail(c.id)} title="Détail et journal"><Clock className="h-4 w-4" /></Button>
                        {estAdmin && c.statut === 'INCERTAIN' && (
                          <>
                            <Button variant="ghost" size="sm" title="Vérifié : marquer livré" onClick={() => actionAvecMotif(c.id, 'MARQUER_ENVOYE')}><CheckCircle2 className="h-4 w-4 text-emerald-600" /></Button>
                            <Button variant="ghost" size="sm" title="Renvoyer (après confirmation destinataire)" onClick={() => actionAvecMotif(c.id, 'RENVOYER')}><Send className="h-4 w-4 text-amber-600" /></Button>
                          </>
                        )}
                        {estAdmin && (c.statut === 'ECHEC' || c.statut === 'BLOQUE' || c.statut === 'EN_ATTENTE') && (
                          <>
                            <Button variant="ghost" size="sm" title="Replanifier" onClick={() => actionAvecMotif(c.id, 'REPLANIFIER')}><RefreshCw className="h-4 w-4 text-blue-600" /></Button>
                            <Button variant="ghost" size="sm" title="Bloquer" onClick={() => actionAvecMotif(c.id, 'BLOQUER')}><MailX className="h-4 w-4 text-rose-600" /></Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="mt-3 flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Page {emails.page} / {emails.pages}</span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={emails.page <= 1} onClick={() => emails.setPage(emails.page - 1)}>Précédent</Button>
                <Button variant="outline" size="sm" disabled={emails.page >= emails.pages} onClick={() => emails.setPage(emails.page + 1)}>Suivant</Button>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Onglet 3 — File d'attente ───────────────────────────────────────────────

function OngletFile({
  stats, rechargerStats, emails, estAdmin, ouvrirDetail, actionAvecMotif,
}: {
  stats: NonNullable<ReturnType<typeof useStatistiquesMessagerie>['stats']>;
  rechargerStats: () => Promise<void>;
  emails: ReturnType<typeof useSupervisionEmails>;
  estAdmin: boolean;
  ouvrirDetail: (id: string) => Promise<void>;
  actionAvecMotif: (id: string, action: string) => void;
}) {
  const [traitementEnCours, setTraitementEnCours] = useState(false);
  const f = stats.file;
  const cartes = [
    { label: 'En attente', valeur: f.enAttente, icone: Clock, classe: 'text-slate-600' },
    { label: 'En cours', valeur: f.enCours, icone: RefreshCw, classe: 'text-blue-600' },
    { label: 'Envoyés (file)', valeur: f.envoye, icone: CheckCircle2, classe: 'text-emerald-600' },
    { label: 'Échecs', valeur: f.echec, icone: MailX, classe: 'text-red-600' },
    { label: 'Incertains', valeur: f.incertain, icone: AlertTriangle, classe: 'text-amber-600' },
    { label: 'Bloqués', valeur: f.bloque, icone: MailX, classe: 'text-rose-600' },
  ];

  const declencherTraitement = async () => {
    // ADMINISTRATEUR seulement — appelle le worker avec CRON_SECRET impossible
    // depuis le navigateur : cette action n'est pas disponible côté client.
    toast.info('Le traitement est exécuté automatiquement par GitHub Actions toutes les 5 minutes (workflow « Messagerie — Traitement » → Run workflow).');
  };
  void declencherTraitement;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {cartes.map((c) => (
          <Card key={c.label}>
            <CardContent className="flex items-center gap-3 p-4">
              <c.icone className={`h-6 w-6 ${c.classe}`} />
              <div>
                <p className="text-2xl font-bold">{c.valeur}</p>
                <p className="text-xs text-muted-foreground">{c.label}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Messages à surveiller (incertains et en attente)</CardTitle>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => void rechargerStats()}><RefreshCw className="mr-2 h-4 w-4" />Actualiser</Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <p className="mb-3 text-xs text-muted-foreground">
            Réservation atomique des messages dans Neon (FOR UPDATE SKIP LOCKED) — deux workers ne traitent jamais le même message.
            Un message incertain n&apos;est JAMAIS renvoyé automatiquement (anti-doublon) : une vérification humaine tranche.
          </p>
          <OngletEmails emails={emails} estAdmin={estAdmin} ouvrirDetail={ouvrirDetail} actionAvecMotif={actionAvecMotif} />
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Onglet 4 — Configuration SMTP ───────────────────────────────────────────

function OngletConfiguration({
  estAdmin, stats, configResponse, rechargerConfiguration, rechargerStats,
  onNouveauServeur, onEditerServeur, onTesterServeur, onSupprimerServeur, testEnCours,
}: {
  estAdmin: boolean;
  stats: NonNullable<ReturnType<typeof useStatistiquesMessagerie>['stats']>;
  configResponse: ConfigurationResponse | null;
  rechargerConfiguration: () => Promise<void>;
  rechargerStats: () => Promise<void>;
  onNouveauServeur: () => void;
  onEditerServeur: (s: ServeurSmtpUI) => void;
  onTesterServeur: (id: string) => Promise<void>;
  onSupprimerServeur: (s: ServeurSmtpUI) => Promise<void>;
  testEnCours: string | null;
}) {
  const [modeSaisi, setModeSaisi] = useState(stats.configuration.modeLivraison);
  const [principalSaisi, setPrincipalSaisi] = useState(stats.configuration.serveurPrincipalId ?? '');
  const [secoursSaisi, setSecoursSaisi] = useState(stats.configuration.serveurSecoursId ?? '');
  const [bascule, setBascule] = useState(stats.configuration.basculeAutoSecours);
  const [serviceActif, setServiceActif] = useState(stats.configuration.actif);
  const [relanceHeures, setRelanceHeures] = useState(stats.configuration.relanceApresHeures);
  const [destinataires, setDestinataires] = useState('');
  const [enregistrement, setEnregistrement] = useState(false);

  useEffect(() => {
    if (configResponse) {
      setModeSaisi(configResponse.configuration.modeLivraison);
      setPrincipalSaisi(configResponse.configuration.serveurPrincipalId ?? '');
      setSecoursSaisi(configResponse.configuration.serveurSecoursId ?? '');
      setBascule(configResponse.configuration.basculeAutoSecours);
      setServiceActif(configResponse.configuration.actif);
      setRelanceHeures(configResponse.configuration.relanceApresHeures);
      setDestinataires(configResponse.configuration.destinatairesAdministration.join(', '));
    }
  }, [configResponse]);

  const serveurs = configResponse?.serveurs ?? [];

  const enregistrerConfiguration = async () => {
    if (!estAdmin) return;
    setEnregistrement(true);
    try {
      const listeDest = destinataires.split(/[,;\s]+/).map((v) => v.trim()).filter(Boolean);
      const r = await fetch('/api/messagerie/configuration', {
        method: 'PUT',
        body: JSON.stringify({
          modeLivraison: modeSaisi,
          serveurPrincipalId: principalSaisi || null,
          serveurSecoursId: secoursSaisi || null,
          basculeAutoSecours: bascule,
          actif: serviceActif,
          relanceApresHeures: relanceHeures,
          destinatairesAdministration: listeDest,
        }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.erreur || 'Enregistrement refusé');
      toast.success('Configuration enregistrée — le routage s\u2019applique aux prochains envois sans redéploiement');
      await Promise.all([rechargerConfiguration(), rechargerStats()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Enregistrement refusé');
    } finally {
      setEnregistrement(false);
    }
  };

  const couleurSante = (s: string) =>
    s === 'OK' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
      : s === 'INDISPONIBLE' ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300'
        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';

  return (
    <div className="space-y-4">
      {/* Mode de livraison */}
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Mode de livraison (administrable sans modification du code)</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            {Object.values(MODES_LIVRAISON).map((m) => (
              <button
                key={m}
                type="button"
                disabled={!estAdmin}
                onClick={() => setModeSaisi(m)}
                className={`rounded-md border p-3 text-left transition-colors ${modeSaisi === m ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-muted/50'} ${!estAdmin ? 'cursor-not-allowed opacity-60' : ''}`}
              >
                <p className="font-semibold text-sm">{MODE_LIVRAISON_LABELS[m]}</p>
                <p className="mt-1 text-xs text-muted-foreground">{MODE_LIVRAISON_DESCRIPTIONS[m]}</p>
              </button>
            ))}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <Label>Serveur principal</Label>
              <Select value={principalSaisi || 'AUCUN'} onValueChange={(v) => setPrincipalSaisi(v === 'AUCUN' ? '' : v)} disabled={!estAdmin}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="AUCUN">— Aucun —</SelectItem>
                  {serveurs.map((s) => <SelectItem key={s.id} value={s.id}>{s.nom} ({TYPE_SERVEUR_LABELS[s.type as keyof typeof TYPE_SERVEUR_LABELS] ?? s.type})</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Serveur de secours</Label>
              <Select value={secoursSaisi || 'AUCUN'} onValueChange={(v) => setSecoursSaisi(v === 'AUCUN' ? '' : v)} disabled={!estAdmin || modeSaisi !== 'PRINCIPAL_SECOURS'}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="AUCUN">— Aucun —</SelectItem>
                  {serveurs.filter((s) => s.id !== principalSaisi).map((s) => <SelectItem key={s.id} value={s.id}>{s.nom}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          {modeSaisi === 'PRINCIPAL_SECOURS' && (
            <div className="flex items-center gap-2">
              <Checkbox id="bascule" checked={bascule} onCheckedChange={(v) => setBascule(!!v)} disabled={!estAdmin} />
              <Label htmlFor="bascule" className="text-sm font-normal">Bascule automatique vers le secours si le principal est indisponible (jamais pour un message incertain)</Label>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <Checkbox id="service-actif" checked={serviceActif} onCheckedChange={(v) => setServiceActif(!!v)} disabled={!estAdmin} />
              <Label htmlFor="service-actif" className="text-sm font-normal">Service actif (décocher : retour à la chaîne legacy Resend/SMTP)</Label>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="relance" className="text-sm font-normal">Relance notifications non lues après</Label>
              <Input id="relance" type="number" min={1} max={168} value={relanceHeures} onChange={(e) => setRelanceHeures(Math.min(168, Math.max(1, parseInt(e.target.value || '24', 10))))} className="w-20" disabled={!estAdmin} />
              <span className="text-sm text-muted-foreground">heures</span>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="dest-admins">Destinataires des alertes et du rapport quotidien (séparés par des virgules)</Label>
            <Input id="dest-admins" value={destinataires} onChange={(e) => setDestinataires(e.target.value)} placeholder="direction@innovapp.mg, admin@innovapp.mg" disabled={!estAdmin} />
          </div>
          {estAdmin && (
            <div className="flex justify-end">
              <Button onClick={() => void enregistrerConfiguration()} disabled={enregistrement}>{enregistrement ? 'Enregistrement…' : 'Enregistrer la configuration'}</Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Serveurs SMTP */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Infrastructures SMTP ({serveurs.length})</CardTitle>
            {estAdmin && <Button size="sm" onClick={onNouveauServeur}><Plus className="mr-2 h-4 w-4" />Ajouter un serveur</Button>}
          </div>
        </CardHeader>
        <CardContent>
          {serveurs.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Aucune infrastructure configurée : les e-mails passent par la chaîne legacy (Resend ou SMTP de la Configuration). Ajoutez « Postfix InnovA » et « SMTP Entreprise » pour activer le routage administré.
            </p>
          )}
          {serveurs.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nom</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Hôte</TableHead>
                  <TableHead>Sécurité</TableHead>
                  <TableHead>Santé</TableHead>
                  <TableHead>Dernière vérif.</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {serveurs.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="font-medium">
                      {s.nom} {!s.actif && <Badge variant="secondary">désactivé</Badge>}
                      {stats.configuration.serveurPrincipalId === s.id && <Badge className="ml-1 bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">principal</Badge>}
                      {stats.configuration.serveurSecoursId === s.id && <Badge className="ml-1 bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">secours</Badge>}
                    </TableCell>
                    <TableCell className="text-xs">{TYPE_SERVEUR_LABELS[s.type as keyof typeof TYPE_SERVEUR_LABELS] ?? s.type}</TableCell>
                    <TableCell className="text-xs">{s.hote}:{s.port}</TableCell>
                    <TableCell className="text-xs">{SECURITE_SMTP_LABELS[s.securite as keyof typeof SECURITE_SMTP_LABELS] ?? s.securite}</TableCell>
                    <TableCell>
                      <Badge className={couleurSante(s.statutSante)}>{ETAT_SANTE_LABELS[s.statutSante as keyof typeof ETAT_SANTE_LABELS] ?? s.statutSante}{s.statutSante === 'OK' && s.latenceMs != null ? ` · ${s.latenceMs} ms` : ''}</Badge>
                    </TableCell>
                    <TableCell className="text-xs">{heureFmt(s.derniereVerification)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="sm" title="Tester la connexion (handshake, aucun envoi)" disabled={testEnCours === s.id} onClick={() => void onTesterServeur(s.id)}><PlugZap className={`h-4 w-4 ${testEnCours === s.id ? 'animate-pulse text-blue-600' : ''}`} /></Button>
                        {estAdmin && (
                          <>
                            <Button variant="ghost" size="sm" title="Modifier" onClick={() => onEditerServeur(s)}><Pencil className="h-4 w-4" /></Button>
                            <Button variant="ghost" size="sm" title="Supprimer" onClick={() => void onSupprimerServeur(s)}><Trash2 className="h-4 w-4 text-red-600" /></Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {serveurs.some((s) => s.statutSante === 'INDISPONIBLE') && (
            <div className="mt-3 rounded-md bg-red-50 p-3 text-xs text-red-800 dark:bg-red-950 dark:text-red-300">
              <AlertTriangle className="mr-2 inline h-4 w-4" />
              Un serveur est indisponible : la surveillance GitHub Actions (30 min) alerte l&apos;administration et le routage applique le mode configuré.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Dialog serveur ──────────────────────────────────────────────────────────

function DialogServeur({
  ouvert, setOuvert, serveurEdition, apresSauvegarde,
}: {
  ouvert: boolean;
  setOuvert: (o: boolean) => void;
  serveurEdition: ServeurSmtpUI | null;
  apresSauvegarde: () => Promise<void>;
}) {
  const [nom, setNom] = useState('');
  const [type, setType] = useState('POSTFIX');
  const [hote, setHote] = useState('');
  const [port, setPort] = useState('587');
  const [securite, setSecurite] = useState('STARTTLS');
  const [utilisateur, setUtilisateur] = useState('');
  const [motDePasse, setMotDePasse] = useState('');
  const [emailExpediteur, setEmailExpediteur] = useState('');
  const [actif, setActif] = useState(true);
  const [enregistrement, setEnregistrement] = useState(false);

  useEffect(() => {
    if (serveurEdition) {
      setNom(serveurEdition.nom);
      setType(serveurEdition.type);
      setHote(serveurEdition.hote);
      setPort(String(serveurEdition.port));
      setSecurite(serveurEdition.securite);
      setUtilisateur(serveurEdition.utilisateur ?? '');
      setMotDePasse('');
      setEmailExpediteur(serveurEdition.emailExpediteur ?? '');
      setActif(serveurEdition.actif);
    } else {
      setNom(''); setType('POSTFIX'); setHote(''); setPort('587');
      setSecurite('STARTTLS'); setUtilisateur(''); setMotDePasse('');
      setEmailExpediteur(''); setActif(true);
    }
  }, [serveurEdition, ouvert]);

  const enregistrer = async () => {
    setEnregistrement(true);
    try {
      const payload: Record<string, unknown> = {
        nom, type, hote, port: parseInt(port, 10), securite,
        utilisateur: utilisateur || null,
        emailExpediteur: emailExpediteur || null,
        actif,
      };
      if (motDePasse) payload.motDePasse = motDePasse;
      const url = serveurEdition ? `/api/messagerie/serveurs/${serveurEdition.id}` : '/api/messagerie/serveurs';
      const r = await fetch(url, { method: serveurEdition ? 'PUT' : 'POST', body: JSON.stringify(payload) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.erreur || 'Enregistrement refusé');
      toast.success(serveurEdition ? 'Serveur mis à jour' : 'Serveur créé — testez la connexion');
      setOuvert(false);
      await apresSauvegarde();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Enregistrement refusé');
    } finally {
      setEnregistrement(false);
    }
  };

  return (
    <Dialog open={ouvert} onOpenChange={setOuvert}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{serveurEdition ? `Modifier « ${serveurEdition.nom} »` : 'Nouvelle infrastructure SMTP'}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Nom</Label><Input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Postfix InnovA" /></div>
            <div className="space-y-1"><Label>Type</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="POSTFIX">Postfix (autonome InnovA)</SelectItem>
                  <SelectItem value="ENTREPRISE">Messagerie entreprise</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2 space-y-1"><Label>Hôte</Label><Input value={hote} onChange={(e) => setHote(e.target.value)} placeholder="smtp.innovapp.mg" /></div>
            <div className="space-y-1"><Label>Port</Label><Input type="number" value={port} onChange={(e) => setPort(e.target.value)} /></div>
          </div>
          <div className="space-y-1"><Label>Sécurité</Label>
            <Select value={securite} onValueChange={setSecurite}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(SECURITE_SMTP_LABELS).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Utilisateur (optionnel)</Label><Input value={utilisateur} onChange={(e) => setUtilisateur(e.target.value)} /></div>
            <div className="space-y-1"><Label>Mot de passe {serveurEdition?.motDePasseDefini && <span className="text-xs text-muted-foreground">(défini — vide = inchangé)</span>}</Label><Input type="password" value={motDePasse} onChange={(e) => setMotDePasse(e.target.value)} /></div>
          </div>
          <div className="space-y-1"><Label>Expéditeur par défaut</Label><Input value={emailExpediteur} onChange={(e) => setEmailExpediteur(e.target.value)} placeholder="InnovA &lt;no-reply@innovapp.mg&gt;" /></div>
          <div className="flex items-center gap-2">
            <Checkbox id="serveur-actif" checked={actif} onCheckedChange={(v) => setActif(!!v)} />
            <Label htmlFor="serveur-actif" className="text-sm font-normal">Serveur actif (utilisé par le routage)</Label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOuvert(false)}>Annuler</Button>
          <Button onClick={() => void enregistrer()} disabled={enregistrement}>{enregistrement ? 'Enregistrement…' : 'Enregistrer'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Onglet 5 — Historique ───────────────────────────────────────────────────

function OngletHistorique({
  rapports, onOuvrirRapport,
}: {
  rapports: ReturnType<typeof useRapportsMessagerie>;
  onOuvrirRapport: (r: RapportUI) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Rapports et alertes des workers ({rapports.total})</CardTitle>
          <div className="flex items-center gap-2">
            <Select value={rapports.type || 'TOUS'} onValueChange={(v) => rapports.setType(v === 'TOUS' ? '' : v)}>
              <SelectTrigger className="w-52"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="TOUS">Tous les types</SelectItem>
                {Object.entries(TYPE_RAPPORT_LABELS).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" onClick={() => void rapports.recharger()}><RefreshCw className="mr-2 h-4 w-4" />Actualiser</Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {rapports.erreur && <p className="text-sm text-red-600">{rapports.erreur}</p>}
        {rapports.loading && <Skeleton className="h-40 w-full" />}
        {!rapports.loading && rapports.rapports.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">Aucun rapport : les workers GitHub Actions publient ici l&apos;alerte du matin et le rapport du soir.</p>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Type</TableHead>
              <TableHead>Journée</TableHead>
              <TableHead>Envoyés</TableHead>
              <TableHead>Échecs</TableHead>
              <TableHead>En attente</TableHead>
              <TableHead>Incertains</TableHead>
              <TableHead>E-mail</TableHead>
              <TableHead className="text-right">Détail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rapports.rapports.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="font-medium">{TYPE_RAPPORT_LABELS[r.type as keyof typeof TYPE_RAPPORT_LABELS] ?? r.type}</TableCell>
                <TableCell className="text-xs">{formatDate(r.dateRapport)}</TableCell>
                <TableCell>{r.totalEnvoyes}</TableCell>
                <TableCell>{r.totalEchecs}</TableCell>
                <TableCell>{r.totalEnAttente}</TableCell>
                <TableCell>{r.totalIncertain}</TableCell>
                <TableCell className="text-xs">{r.emailEnfile ? 'Mis en file' : '—'}</TableCell>
                <TableCell className="text-right">
                  <Button variant="ghost" size="sm" onClick={() => onOuvrirRapport(r)}><Clock className="h-4 w-4" /></Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ─── Onglet 6 — Automatisation ───────────────────────────────────────────────

function OngletAutomatisation({
  stats, rapports,
}: {
  stats: NonNullable<ReturnType<typeof useStatistiquesMessagerie>['stats']>;
  rapports: ReturnType<typeof useRapportsMessagerie>;
}) {
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Planification GitHub Actions (traitements exclusifs)</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Workflow</TableHead>
                <TableHead>Fréquence</TableHead>
                <TableHead>Cron (UTC)</TableHead>
                <TableHead>Rôle</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {PLANIFICATION_WORKERS.map((w) => (
                <TableRow key={w.workflow}>
                  <TableCell className="font-mono text-xs">{w.workflow}</TableCell>
                  <TableCell className="text-xs">{w.frequence}</TableCell>
                  <TableCell className="font-mono text-xs">{w.cronUtc}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{w.role}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-3 space-y-2 text-xs text-muted-foreground">
            <p>
              Les workers sont appelés en HTTPS avec <span className="font-mono">Bearer CRON_SECRET</span> — fail-closed au pare-feu
              Edge : aucune session navigateur ne peut les déclencher, aucune API métier n&apos;envoie d&apos;e-mail directement.
            </p>
            <p>
              Exécuter un worker manuellement : dépôt GitHub → Actions → workflow concerné → <span className="font-semibold">Run workflow</span>.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Dernière exécution connue</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-md border p-3">
              <p className="text-xs text-muted-foreground">Dernier rapport / alerte</p>
              <p className="font-semibold">{stats.dernierRapport ? (TYPE_RAPPORT_LABELS[stats.dernierRapport.type as keyof typeof TYPE_RAPPORT_LABELS] ?? stats.dernierRapport.type) : 'Aucun'}</p>
              <p className="text-xs text-muted-foreground">{stats.dernierRapport ? heureFmt(stats.dernierRapport.createdAt) : '—'}</p>
            </div>
            <div className="rounded-md border p-3">
              <p className="text-xs text-muted-foreground">Volume de ce rapport</p>
              <p className="font-semibold">{stats.dernierRapport ? `${stats.dernierRapport.totalEnvoyes} envoyé(s) · ${stats.dernierRapport.totalEchecs} échec(s)` : '—'}</p>
            </div>
            <div className="rounded-md border p-3">
              <p className="text-xs text-muted-foreground">Rapports archivés</p>
              <p className="font-semibold">{rapports.total} ligne(s)</p>
            </div>
          </div>
          <div className="rounded-md bg-muted/50 p-3 text-xs text-muted-foreground">
            <ShieldCheck className="mr-2 inline h-4 w-4" />
            Santé des infrastructures : {stats.serveurs.length === 0
              ? 'aucune infrastructure administrée configurée (chaîne legacy)'
              : stats.serveurs.map((s) => `${s.nom} = ${ETAT_SANTE_LABELS[s.statutSante as keyof typeof ETAT_SANTE_LABELS] ?? s.statutSante}`).join(' · ')}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

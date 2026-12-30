'use client';

/**
 * use-messagerie-data.ts — Chargement des données de la vue Messagerie.
 * ────────────────────────────────────────────────────────────────────────────
 * Un hook par bloc : statistiques (file + serveurs + configuration), centre
 * de notifications personnel, supervision des e-mails, rapports des workers,
 * configuration complète d'administration. Recharger() par bloc ; aucune
 * dépendance externe (fetch natif, même convention que les autres vues).
 */

import { useCallback, useEffect, useState } from 'react';

// ─── Types UI ────────────────────────────────────────────────────────────────

export interface ServeurSmtpUI {
  id: string;
  nom: string;
  type: string;
  hote: string;
  port: number;
  securite: string;
  utilisateur?: string | null;
  emailExpediteur?: string | null;
  actif: boolean;
  statutSante: string;
  derniereVerification?: string | null;
  latenceMs?: number | null;
  verificationsEchouees: number;
  derniereErreurVerif?: string | null;
  motDePasseDefini?: boolean;
}

export interface StatistiquesUI {
  file: {
    enAttente: number; enCours: number; envoye: number; echec: number;
    incertain: number; bloque: number;
    parStatut: { statut: string; total: number }[];
  };
  volumes24h: { envoyes: number; echecs: number };
  serveurs: ServeurSmtpUI[];
  configuration: {
    modeLivraison: string;
    serveurPrincipalId: string | null;
    serveurSecoursId: string | null;
    basculeAutoSecours: boolean;
    actif: boolean;
    relanceApresHeures: number;
    destinatairesAdministration: string;
  };
  dernierRapport?: { id: string; type: string; createdAt: string; totalEnvoyes: number; totalEchecs: number } | null;
}

export interface NotificationUI {
  id: string;
  type: string;
  titre: string;
  message: string;
  categorie: string;
  priorite: string;
  lue: boolean;
  lueLe?: string | null;
  archivee: boolean;
  archiveeLe?: string | null;
  relanceeLe?: string | null;
  lien?: string | null;
  numeroDossier?: string | null;
  commentaire?: string | null;
  expediteurNom?: string | null;
  expediteurRole?: string | null;
  createdAt: string;
  destinataire?: { id: string; nom: string; email: string; role: string };
}

export interface CourrielUI {
  id: string;
  destinatairePrincipal: string;
  sujet: string;
  statut: string;
  tentatives: number;
  maxTentatives: number;
  prochaineTentative?: string | null;
  derniereErreur?: string | null;
  messageId?: string | null;
  priorite: number;
  categorie?: string | null;
  source?: string | null;
  serveurSmtpId?: string | null;
  serveur?: { nom: string; type: string } | null;
  incertainDepuis?: string | null;
  cleIdempotence?: string | null;
  createdAt: string;
  updatedAt: string;
  envoyeLe?: string | null;
}

export interface RapportUI {
  id: string;
  type: string;
  dateRapport: string;
  contenu: string;
  totalEnvoyes: number;
  totalEchecs: number;
  totalEnAttente: number;
  totalIncertain: number;
  emailEnfile: boolean;
  destinataires?: string | null;
  createdAt: string;
}

// ─── Helpers fetch ───────────────────────────────────────────────────────────

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { erreur?: string; error?: string }).erreur || (body as { erreur?: string; error?: string }).error || `Erreur ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// ─── Statistiques (file + serveurs + configuration résumée) ──────────────────

export function useStatistiquesMessagerie() {
  const [stats, setStats] = useState<StatistiquesUI | null>(null);
  const [loading, setLoading] = useState(true);
  const [erreur, setErreur] = useState<string | null>(null);

  const recharger = useCallback(async () => {
    try {
      setLoading(true);
      setErreur(null);
      setStats(await fetchJson<StatistiquesUI>('/api/messagerie/statistiques'));
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Erreur de chargement');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void recharger(); }, [recharger]);
  return { stats, loading, erreur, recharger };
}

// ─── Centre de notifications personnel ───────────────────────────────────────

export function useMesNotifications() {
  const [notifications, setNotifications] = useState<NotificationUI[]>([]);
  const [nonLues, setNonLues] = useState(0);
  const [mode, setMode] = useState<'courantes' | 'archivees' | 'toutes'>('courantes');
  const [loading, setLoading] = useState(true);
  const [erreur, setErreur] = useState<string | null>(null);

  const recharger = useCallback(async () => {
    try {
      setLoading(true);
      setErreur(null);
      const params = new URL({ courantes: 'limit=50', archivees: 'limit=50&archivees=1', toutes: 'limit=50&toutes=1' }[mode]);
      const r = await fetchJson<{ notifications: NotificationUI[]; nonLues: number }>(`/api/notifications?${params}`);
      setNotifications(r.notifications);
      setNonLues(r.nonLues);
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Erreur de chargement');
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => { void recharger(); }, [recharger]);

  const archiver = useCallback(async (id: string, archivee: boolean) => {
    await fetchJson(`/api/notifications/${id}/archiver`, { method: 'POST', body: JSON.stringify({ archivee }) });
    await recharger();
  }, [recharger]);

  const marquerLue = useCallback(async (id: string) => {
    await fetchJson(`/api/notifications/${id}/lire`, { method: 'POST' });
    await recharger();
  }, [recharger]);

  return { notifications, nonLues, mode, setMode, loading, erreur, recharger, archiver, marquerLue };
}

// ─── Supervision des e-mails (file complète) ─────────────────────────────────

export function useSupervisionEmails() {
  const [courriels, setCourriels] = useState<CourrielUI[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statut, setStatut] = useState('');
  const [categorie, setCategorie] = useState('');
  const [recherche, setRecherche] = useState('');
  const [loading, setLoading] = useState(true);
  const [erreur, setErreur] = useState<string | null>(null);
  const pageSize = 20;

  const recharger = useCallback(async () => {
    try {
      setLoading(true);
      setErreur(null);
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (statut) params.set('statut', statut);
      if (categorie) params.set('categorie', categorie);
      if (recherche) params.set('q', recherche);
      const r = await fetchJson<{ total: number; courriels: CourrielUI[] }>(`/api/messagerie/emails?${params}`);
      setCourriels(r.courriels);
      setTotal(r.total);
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Erreur de chargement');
    } finally {
      setLoading(false);
    }
  }, [page, statut, categorie, recherche]);

  useEffect(() => { void recharger(); }, [recharger]);

  const action = useCallback(async (id: string, actionName: string, motif?: string) => {
    await fetchJson(`/api/messagerie/emails/${id}/action`, {
      method: 'POST',
      body: JSON.stringify({ action: actionName, motif: motif || undefined }),
    });
    await recharger();
  }, [recharger]);

  const pages = Math.max(1, Math.ceil(total / pageSize));
  return { courriels, total, page, setPage, pages, statut, setStatut, categorie, setCategorie, recherche, setRecherche, loading, erreur, recharger, action };
}

// ─── Rapports des workers ────────────────────────────────────────────────────

export function useRapportsMessagerie() {
  const [rapports, setRapports] = useState<RapportUI[]>([]);
  const [total, setTotal] = useState(0);
  const [type, setType] = useState('');
  const [loading, setLoading] = useState(true);
  const [erreur, setErreur] = useState<string | null>(null);

  const recharger = useCallback(async () => {
    try {
      setLoading(true);
      setErreur(null);
      const params = new URLSearchParams({ pageSize: '20' });
      if (type) params.set('type', type);
      const r = await fetchJson<{ total: number; rapports: RapportUI[] }>(`/api/messagerie/rapports?${params}`);
      setRapports(r.rapports);
      setTotal(r.total);
    } catch (e) {
      setErreur(e instanceof Error ? e.message : 'Erreur de chargement');
    } finally {
      setLoading(false);
    }
  }, [type]);

  useEffect(() => { void recharger(); }, [recharger]);
  return { rapports, total, type, setType, loading, erreur, recharger };
}

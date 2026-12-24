'use client';

/**
 * assistant-supervision.tsx — Section « Paramètres et supervision IA » (2.0).
 *  - ADMINISTRATEUR : état du canal LLM (configuré — JAMAIS de valeur de clé),
 *    quota du jour, intégrité du catalogue (200 questions), volume de
 *    conversations, rappel des garde-fous de sécurité.
 *  - Autres rôles : profil IA dérivé du rôle/service + usage personnel.
 * Toutes les données proviennent de GET /api/assistant/supervision (serveur).
 */
import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Loader2, Settings2, ShieldCheck, Sparkles, Database, MessageSquareText, TriangleAlert } from 'lucide-react';

interface ProfilIa {
  id: string;
  libelle: string;
  description: string;
  capacites: string[];
  limites: string[];
  variante?: string;
}

interface SupervisionData {
  date: string;
  profil: ProfilIa;
  canalLLM?: {
    actif: boolean;
    fournisseur?: string;
    modele?: string;
    encadrement?: { timeoutMs: number; quotaJournalier: boolean; debitMinute: boolean; contenuJournalise: boolean };
    quotaDuJour?: { utilise: number; backend: string };
  };
  catalogue?: { total: number; uniques: number; conforme: boolean };
  usage?: { conversations: number; messages: number; conversationsActives24h?: number; conservationJours: number };
}

export default function AssistantSupervision() {
  const [data, setData] = useState<SupervisionData | null>(null);
  const [chargement, setChargement] = useState(true);

  useEffect(() => {
    let annule = false;
    (async () => {
      try {
        const res = await fetch('/api/assistant/supervision');
        if (!annule && res.ok) setData(await res.json());
      } catch { /* silencieux : la section affiche l'indisponibilité */ } finally {
        if (!annule) setChargement(false);
      }
    })();
    return () => { annule = true; };
  }, []);

  if (chargement) {
    return (
      <Card className="p-4 flex items-center gap-2 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span className="text-xs">Chargement de la supervision IA...</span>
      </Card>
    );
  }
  if (!data) {
    return (
      <Card className="p-4 flex items-center gap-2 text-muted-foreground">
        <TriangleAlert className="h-4 w-4 text-amber-500" />
        <span className="text-xs">Supervision indisponible pour le moment.</span>
      </Card>
    );
  }

  const admin = Boolean(data.catalogue);

  return (
    <Card className="p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Settings2 className="h-4 w-4 text-brand-600" />
        <h3 className="text-sm font-semibold">Paramètres et supervision IA</h3>
        <Badge variant="outline" className="text-[10px] border-brand-300 dark:border-brand-800 text-brand-600 dark:text-brand-400">
          {data.profil.libelle}
        </Badge>
      </div>

      <p className="text-xs text-muted-foreground">{data.profil.description}</p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
        {/* Profil et périmètre */}
        <div className="rounded-lg border p-2.5 space-y-1">
          <p className="font-medium flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5 text-brand-600" /> Votre profil IA</p>
          <ul className="text-[11px] text-muted-foreground list-disc list-inside space-y-0.5">
            {data.profil.capacites.slice(0, 3).map((c) => <li key={c}>{c}</li>)}
          </ul>
        </div>
        {/* Usage */}
        <div className="rounded-lg border p-2.5 space-y-1">
          <p className="font-medium flex items-center gap-1.5"><MessageSquareText className="h-3.5 w-3.5 text-brand-600" /> Usage</p>
          {data.usage ? (
            <ul className="text-[11px] text-muted-foreground list-disc list-inside space-y-0.5">
              <li>{data.usage.conversations} conversation(s) archivée(s)</li>
              <li>{data.usage.messages} échange(s) enregistré(s)</li>
              <li>Conservation : {data.usage.conservationJours} jours (purge automatique)</li>
            </ul>
          ) : (
            <p className="text-[11px] text-muted-foreground">Chargement…</p>
          )}
        </div>
      </div>

      {admin && data.canalLLM && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          {/* Canal LLM — aucun secret renvoyé */}
          <div className="rounded-lg border p-2.5 space-y-1">
            <p className="font-medium flex items-center gap-1.5"><Sparkles className="h-3.5 w-3.5 text-brand-600" /> Canal de reformulation (LLM)</p>
            <ul className="text-[11px] text-muted-foreground list-disc list-inside space-y-0.5">
              <li>État : {data.canalLLM.actif ? 'configuré' : 'non configuré (mode déterministe)'} — aucune clé affichée</li>
              <li>Fournisseur : {data.canalLLM.fournisseur ?? '—'} · modèle : {data.canalLLM.modele ?? '—'}</li>
              <li>Quota du jour : {data.canalLLM.quotaDuJour?.utilise ?? 0} appel(s)</li>
              <li>Contenu des messages journalisé : jamais</li>
            </ul>
          </div>
          {/* Catalogue */}
          <div className="rounded-lg border p-2.5 space-y-1">
            <p className="font-medium flex items-center gap-1.5"><Database className="h-3.5 w-3.5 text-brand-600" /> Catalogue de questions</p>
            <ul className="text-[11px] text-muted-foreground list-disc list-inside space-y-0.5">
              <li>{data.catalogue?.total} questions · {data.catalogue?.uniques} identifiants uniques</li>
              <li>Intégrité : {data.catalogue?.conforme ? 'conforme (10 rôles × 20)' : 'ANOMALIE — vérifier le catalogue'}</li>
              <li>Sécurité : moteur déterministe, zéro SQL libre, périmètre forcé</li>
            </ul>
          </div>
        </div>
      )}

      {/* Limites affichées (règle §8 du prompt) */}
      <div className="rounded-lg bg-muted/50 border p-2.5">
        <p className="text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground">Limites garanties :</span>{' '}
          {data.profil.limites.join(' · ')}
        </p>
      </div>
    </Card>
  );
}

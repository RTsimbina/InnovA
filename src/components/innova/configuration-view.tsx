'use client';

/**
 * Vue Configuration — page d'assemblage (refactoring P2 : le monolithe de 637
 * lignes est découpé dans le dossier `configuration/`).
 *
 * Rôle de cette page principale :
 *  - orchestration : le hook use-bots-config (messages bots, statut serveur) ;
 *  - délégation : BotsStatut et BotsHistorique (composants dédiés).
 *
 * 30/12/2026 — REMPLACEMENT du service de messagerie legacy : la configuration
 * SMTP, les e-mails de test, le monitoring de file et le rapport mensuel
 * manuel vivaient ici ; tout cela est désormais administré EXCLUSIVEMENT dans
 * la rubrique « Messagerie & Notifications » (routage administré ServeurSmtp,
 * automatisation GitHub Actions, historique). Les anciens composants
 * (SmtpForm, EmailActions, MailServiceCard) ont été retirés.
 */
import { Zap } from 'lucide-react';
import BotsStatut from './configuration/bots-statut';
import BotsHistorique from './configuration/bots-historique';
import { useBotsConfig } from './configuration/use-bots-config';

export default function ConfigurationView() {
  const cfg = useBotsConfig();

  return (
    <div className="space-y-6">
      {/* Statut des bots */}
      <div>
        <h3 className="text-base font-semibold mb-3 flex items-center gap-2">
          <Zap className="h-4 w-4 text-brand-600" />
          Bots de communication
        </h3>
        <BotsStatut bots={cfg.bots} botStatus={cfg.botStatus} />
      </div>

      {/* Historique des messages bots */}
      <BotsHistorique
        messages={cfg.messages}
        loading={cfg.loading}
        filterCanal={cfg.filterCanal}
        onFilterCanalChange={cfg.setFilterCanal}
        deleteConfirm={cfg.deleteConfirm}
        onDeleteConfirmChange={cfg.setDeleteConfirm}
        onRefresh={cfg.fetchMessages}
        onDelete={cfg.handleDelete}
      />
    </div>
  );
}

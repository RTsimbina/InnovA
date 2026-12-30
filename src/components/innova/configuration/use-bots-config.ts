'use client';

/**
 * Hook de la vue Configuration (refactoring P2 — extrait du monolithe
 * configuration-view.tsx) : historique des messages bots (filtre par canal,
 * suppression) et statut serveur des bots.
 *
 * 30/12/2026 — REMPLACEMENT du service legacy : toute la partie SMTP
 * (configuration DB/env, test de connexion, e-mail de test, envoi manuel du
 * rapport mensuel) est retirée — elle vit désormais dans la rubrique
 * « Messagerie & Notifications » (routage administré, /api/messagerie/*).
 */
import { useState, useEffect, useCallback } from 'react';
import { MessageSquare, Send, Bot } from 'lucide-react';
import type { BotStatus, MessageBot } from './types';

export function useBotsConfig() {
  const [messages, setMessages] = useState<MessageBot[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterCanal, setFilterCanal] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [botStatus, setBotStatus] = useState<Record<string, { actif: boolean; details?: string }>>({});

  const fetchMessages = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (filterCanal) params.set('canal', filterCanal);
      const res = await fetch(`/api/bot-messages?${params}`);
      if (res.status === 401 || res.status === 403) return;
      const data = await res.json();
      setMessages(data.messages || []);
    } catch { /* silent */ } finally {
      setLoading(false);
    }
  }, [filterCanal]);

  useEffect(() => {
    fetchMessages();
    // Vérifier statut bots côté serveur
    fetch('/api/bot-status')
      .then(r => r.json())
      .then(setBotStatus)
      .catch(() => {});
  }, [fetchMessages]);

  async function handleDelete(id: string) {
    await fetch(`/api/bot-messages?id=${id}`, { method: 'DELETE' });
    setDeleteConfirm(null);
    fetchMessages();
  }

  const bots: BotStatus[] = [
    { nom: 'WhatsApp Bot', canal: 'WHATSAPP', actif: botStatus?.whatsapp?.actif || false, messagesTotal: messages.filter(m => m.canal === 'WHATSAPP').length, icon: MessageSquare, couleur: 'text-green-600 bg-green-50' },
    { nom: 'Telegram Bot', canal: 'TELEGRAM', actif: botStatus?.telegram?.actif || false, messagesTotal: messages.filter(m => m.canal === 'TELEGRAM').length, icon: Send, couleur: 'text-info-600 bg-info-50 dark:bg-info-950/40' },
    { nom: 'Messenger Bot', canal: 'MESSENGER', actif: botStatus?.messenger?.actif || false, messagesTotal: messages.filter(m => m.canal === 'MESSENGER').length, icon: Bot, couleur: 'text-violet-600 bg-violet-50' },
  ];

  return {
    // messages bots
    messages, loading, filterCanal, setFilterCanal,
    deleteConfirm, setDeleteConfirm, handleDelete, fetchMessages,
    // statut bots
    botStatus, bots,
  };
}

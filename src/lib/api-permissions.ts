/**
 * api-permissions.ts — Permissions des routes API (module PUR).
 * ────────────────────────────────────────────────────────────────────────────
 * Contenu extrait de src/lib/authorize.ts (P1 révocation de sessions) :
 * le middleware Edge (src/proxy.ts) importe matchPermission — un module
 * Edge ne peut pas dépendre de Prisma (src/lib/db). authorize.ts garde le
 * re-export pour la compatibilité des imports existants (routes + tests)
 * tout en ajoutant la vérification serveur de révocation de session.
 *
 * ⚠️  Ce module doit rester SANS dépendance Node (aucun import de db, fs,
 *     crypto Node) : il est évalué dans le runtime Edge.
 */

import type { RoleType } from './auth-context';

// ─── Définition des permissions par rôle ────────────────────────────────────

/**
 * Définit quel rôle peut accéder à quelle ressource API.
 * Chaque clé est un préfixe de route API.
 * La valeur est un objet avec :
 *   - roles: liste des rôles autorisés
 *   - methods: (optionnel) méthodes HTTP restrictives { method: [roles] }
 *
 * ⚠️ RÈGLE STRICTE : Le rôle SANTE ne doit JAMAIS avoir accès aux rapports financiers.
 *    Routes financières (réservées ADMINISTRATEUR + COMPTABILITE uniquement) :
 *    - /api/reporting (rapports PDF, suivi contrats, appels de fonds)
 *    - /api/appels-fonds (CRUD appels de fonds)
 *    - /api/comptabilite/* (imports comptables, suivi paiements)
 *    - /api/kpis (indicateurs financiers : montants, paiements)
 *    SANTE a un accès LECTURE SEULE (GET) à : /api/contrats, /api/assures,
 *    /api/prestataires, /api/technique/societes, /api/societes, /api/ia,
 *    /api/portail, /api/dossiers.
 *    L'assistant (/api/assistant) est accessible aux 8 rôles : l'isolation
 *    des données est appliquée côté serveur par le moteur (scope par rôle).
 */
export const API_PERMISSIONS: Record<
  string,
  {
    roles: RoleType[];
    methods?: Partial<Record<string, RoleType[]>>;
    /**
     * Rôles en LECTURE SEULE sur la ressource (consultation de modules,
     * cahier des charges « deux niveaux d'administration ») : le rôle obtient
     * GET/HEAD même s'il n'est pas dans `roles`, mais toute écriture est
     * refusée au middleware Edge. Le raffinement individuel (matrice
     * d'accès, surcharges par utilisateur) s'applique ensuite côté Node
     * (src/lib/authorize.ts) — jamais à l'inverse.
     */
    readOnly?: RoleType[];
    /**
     * Méthodes réellement exportées par la route (allowlist) : toute méthode
     * hors liste est refusée au Edge (403) au lieu d'atteindre la route pour
     * un 405 — la config reflète la réalité des handlers et l'invariant de la
     * matrice reste vrai (une écriture fantôme n'est jamais « passable »).
     */
    only?: string[];
  }
> = {
  '/api/portail-client': {
    roles: ['PORTAIL_CLIENT', 'CONTACT_ENTREPRISE', 'ADMINISTRATEUR'],
  },
  // P2-02 : export CSV/PDF des dossiers autorisés — mêmes rôles que la
  // lecture (périmètre société et confidentialité NSS identiques).
  '/api/portail-client/export': {
    roles: ['PORTAIL_CLIENT', 'CONTACT_ENTREPRISE', 'ADMINISTRATEUR'],
  },
  // ─── Portail Prestataire (rôles externes prestataires de soins) ─────────
  // L'identité du prestataire est résolue CÔTÉ SERVEUR (JWT → liaison par
  // e-mail) : aucun prestataireId transmis par le navigateur n'est accepté.
  '/api/portail-prestataire': {
    roles: ['PRESTATAIRE', 'ADMINISTRATEUR'],
  },
  // ─── Audit 16/12/2026 §10 — suivi des anomalies à régulariser ─────────────
  // Rôles internes concernés uniquement (SANTE et rôles externes : hors
  // périmètre — la matrice de vue « anomalies » est AUCUN pour SANTE). Le
  // raffinement fin (service responsable de chaque anomalie, décision de
  // direction, verrou des dossiers clôturés) est appliqué CÔTÉ ROUTE.
  '/api/dossiers': {
    // Matrice 14/12/2026 : DG et RS sur le module « dossiers » en
    // MODIFICATION — readOnly DG retiré, écritures ouvertes (POST/PUT/PATCH).
    // RESPONSABLE_SERVICE (R2) : consultation de la Table des Dossiers +
    // actions de DISPATCHING du service TECHNIQUE (workflow REÇU 2026-12,
    // Étape 4) — les écritures restent bornées côté route par la garde
    // applicative serviceResponsable === 'TECHNIQUE'. La suppression
    // (DELETE) reste un acte d'ADMINISTRATION.
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE', 'PORTAIL_CLIENT', 'CONTACT_ENTREPRISE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'], // Créer un dossier
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR'],
      PATCH: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'], // Changer statut + dispatching technique (gardes applicatives)
      // ACCUEIL sur PATCH (A-03) : uniquement le glisser-déposer Kanban —
      // transitions RECU → EN_ANALYSE / REJETE (DOSSIER_ROLE_TRANSITIONS).
      // La route /api/dossiers/[id] borne ce rôle au seul champ `statut` :
      // aucune modification générale de dossier n'est ouverte à ACCUEIL.
      // SANTE sur PATCH (R3) : uniquement le champ `gestionnaireControleMedicalId`
      // (assignation native du contrôle médical, onglet Traitement KPI) — garde
      // applicatif symétrique dans la route /api/dossiers/[id] : statut,
      // montants et assignations des services du circuit restent refusés.
      // PORTAIL_CLIENT et CONTACT_ENTREPRISE : lecture seule (GET)
    },
  },
  // ─── Workflow REÇU 2026-12 — Notifications in-app ──────────────────────────
  // Strictement personnelles (filtre destinataireId = JWT dans la route) :
  // tous les rôles internes, y compris DG — « marquer comme lue » est une
  // action personnelle, pas une mutation de données métier.
  '/api/notifications': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
  },
  // Annuaire minimal (id/nom/email/role des comptes ACTIFS) pour les
  // sélecteurs du dispatching technique et des retours : gestionnaire de
  // portefeuille (TECHNIQUE) et directeur médical (SANTE). R2 gardé côté
  // route (serviceResponsable === 'TECHNIQUE' inutile ici : lecture de
  // noms de comptes uniquement, données non sensibles).
  '/api/annuaire': {
    // ACCUEIL : affectation nominative du médecin-conseil à la transmission
    // (refonte espaces de travail). SANTE : destinataires des retours (au
    // directeur médical / au gestionnaire de portefeuille) — lecture de noms
    // de comptes uniquement, données non sensibles.
    roles: ['ADMINISTRATEUR', 'TECHNIQUE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'SANTE'],
    only: ['GET'],
  },
  '/api/kpis': {
    // Tableau de bord — le CONTENU est scopé par rôle DANS LA ROUTE
    // (kpis/route.ts) : ADMINISTRATEUR + DIRECTION_GENERALE (lecture seule)
    // reçoivent les agrégats stratégiques globaux ; TECHNIQUE, COMPTABILITE
    // et RESPONSABLE_SERVICE ne reçoivent que la section de leur périmètre ;
    // ACCUEIL (réception) et SANTE (productivité contrôle médical) ont une
    // branche scopée SANS montants — matrice 14/12/2026, colonne
    // « direction » = CONSULTATION pour tous les rôles internes, pare-feu
    // financier maintenu (aucun montant hors ADMIN/DG/TECH/COMPTA).
    roles: ['ADMINISTRATEUR', 'TECHNIQUE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    readOnly: ['DIRECTION_GENERALE', 'ACCUEIL', 'SANTE'],
    only: ['GET'],
  },
  // Espace de travail personnel (« Mon tableau de bord ») : le serveur mesure
  // l'utilisateur authentifié (JWT) — le périmètre est fail-closed
  // (src/lib/espace-travail.ts) : DG / Administrateur en consultation.
  '/api/tableau-de-bord': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    only: ['GET'],
  },
  // ─── Module KPI — Performance des collaborateurs ─────────────────────────
  // Consultation GLOBALE (tableaux de bord, exports, alertes) :
  // ADMINISTRATEUR + DIRECTION_GENERALE (R1 — consultation globale sans le
  // compte admin) + RESPONSABLE_SERVICE (R2 — portée FORCÉE côté serveur à
  // son service, cf. resoudrePerimetreKpi / routes : tout paramètre service
  // contradictoire est écrasé, fail-closed si aucun service associé).
  // Le PARAMÉTRAGE (objectifs, seuils) reste réservé à ADMINISTRATEUR :
  // aucune entrée DIRECTION_GENERALE / RESPONSABLE_SERVICE ici.
  '/api/kpi/performance': {
    // Audit permissions 18/12/2026 (I-3) : consultation GLOBALE (ADMIN + DG),
    // SERVICE (RESPONSABLE_SERVICE — portée forcée, rôles de service bornés
    // à LEUR service par resoudrePerimetreKpi). Le module « kpi-collaborateurs »
    // est en CONSULTATION pour tous les rôles non-administrateurs (plafond
    // aligné) : le PARAMÉTRAGE (objectifs, seuils) reste réservé à
    // ADMINISTRATEUR — aucune écriture n'existe pour les autres rôles.
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    only: ['GET'],
  },
  // Fiche individuelle (bouton « Voir ») : mêmes rôles que le tableau de
  // synthèse (la fiche s'ouvre DEPUIS ce tableau — les rôles internes n'ont
  // pas ce module ; leur espace personnel reste /api/kpi/ma-performance).
  // R2 : consultation bornée à son service, fail-closed sans service associé.
  // La route force de toute façon le périmètre (resoudrePerimetreKpi).
  '/api/kpi/performance/detail': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    only: ['GET'],
  },
  '/api/kpi/export': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    only: ['GET'],
  },
  '/api/kpi/alertes': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    only: ['GET'],
  },
  '/api/kpi/calendrier': {
    // Calendrier de travail (jours ouvrés) : paramétrage du module,
    // ADMINISTRATEUR uniquement — consommation par le moteur (chargerCalendrier).
    roles: ['ADMINISTRATEUR'],
  },
  '/api/kpi/objectifs': {
    roles: ['ADMINISTRATEUR'],
  },
  '/api/kpi/seuils': {
    roles: ['ADMINISTRATEUR'],
  },
  // Espace personnel : l'identifiant mesuré est TOUJOURS celui du JWT
  // (côté serveur, cf. /api/kpi/ma-performance) — aucun contournement
  // possible via URL/paramètre, quel que soit le rôle.
  '/api/kpi/ma-performance': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
  },
  // Contrôle médical : étapes hors circuit des statuts, rôles habilités SANTE
  // (rôle « Contrôle Santé ») et ADMINISTRATEUR. Matrice 14/12/2026 (module
  // « sante » = MODIFICATION pour DG et RS) : supervision et écritures
  // ouvertes à la Direction Générale et au Responsable de service.
  '/api/controle-medical': {
    roles: ['SANTE', 'ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
  },
  '/api/ia': {
    roles: ['ADMINISTRATEUR', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'],
    readOnly: ['DIRECTION_GENERALE'],
    only: ['GET'],
  },
  '/api/assistant': {
    // Matrice 14/12/2026 : module « chat » = CONSULTATION pour tous les rôles
    // internes (RESPONSABLE_SERVICE ajouté) + comptes de portail ;
    // l'isolation des données est appliquée côté serveur par le moteur
    // (scope par rôle).
    roles: [
      'ADMINISTRATEUR',
      'DIRECTION_GENERALE',
      'RESPONSABLE_SERVICE',
      'ACCUEIL',
      'TECHNIQUE',
      'COMPTABILITE',
      'SANTE',
      'PORTAIL_CLIENT',
      'CONTACT_ENTREPRISE',
      'PRESTATAIRE',
    ],
    methods: {
      GET: [
        'ADMINISTRATEUR',
        'DIRECTION_GENERALE',
        'RESPONSABLE_SERVICE',
        'ACCUEIL',
        'TECHNIQUE',
        'COMPTABILITE',
        'SANTE',
        'PORTAIL_CLIENT',
        'CONTACT_ENTREPRISE',
        'PRESTATAIRE',
      ],
      POST: [
        'ADMINISTRATEUR',
        'DIRECTION_GENERALE',
        'RESPONSABLE_SERVICE',
        'ACCUEIL',
        'TECHNIQUE',
        'COMPTABILITE',
        'SANTE',
        'PORTAIL_CLIENT',
        'CONTACT_ENTREPRISE',
        'PRESTATAIRE',
      ],
    },
  },
  // ─── Assistant conversationnel 2.0 (sous-routes, préfixe le plus long) ──────
  '/api/assistant/chat': {
    // Le chat est une consultation (aucune écriture métier) : mêmes rôles que
    // /api/assistant. La sécurité reste dérivée du token + moteur à chaque
    // exécution (garde anti-injection + NLU limitée au catalogue du rôle).
    roles: [
      'ADMINISTRATEUR',
      'DIRECTION_GENERALE',
      'RESPONSABLE_SERVICE',
      'ACCUEIL',
      'TECHNIQUE',
      'COMPTABILITE',
      'SANTE',
      'PORTAIL_CLIENT',
      'CONTACT_ENTREPRISE',
      'PRESTATAIRE',
    ],
    methods: {
      POST: [
        'ADMINISTRATEUR',
        'DIRECTION_GENERALE',
        'RESPONSABLE_SERVICE',
        'ACCUEIL',
        'TECHNIQUE',
        'COMPTABILITE',
        'SANTE',
        'PORTAIL_CLIENT',
        'CONTACT_ENTREPRISE',
        'PRESTATAIRE',
      ],
    },
  },
  '/api/assistant/conversations': {
    // Historique de conversations : strictement personnel (filtre userId du
    // token signé côté handler ; DELETE limité à son propre périmètre).
    roles: [
      'ADMINISTRATEUR',
      'DIRECTION_GENERALE',
      'RESPONSABLE_SERVICE',
      'ACCUEIL',
      'TECHNIQUE',
      'COMPTABILITE',
      'SANTE',
      'PORTAIL_CLIENT',
      'CONTACT_ENTREPRISE',
      'PRESTATAIRE',
    ],
    methods: {
      GET: [
        'ADMINISTRATEUR',
        'DIRECTION_GENERALE',
        'RESPONSABLE_SERVICE',
        'ACCUEIL',
        'TECHNIQUE',
        'COMPTABILITE',
        'SANTE',
        'PORTAIL_CLIENT',
        'CONTACT_ENTREPRISE',
        'PRESTATAIRE',
      ],
      DELETE: [
        'ADMINISTRATEUR',
        'DIRECTION_GENERALE',
        'RESPONSABLE_SERVICE',
        'ACCUEIL',
        'TECHNIQUE',
        'COMPTABILITE',
        'SANTE',
        'PORTAIL_CLIENT',
        'CONTACT_ENTREPRISE',
        'PRESTATAIRE',
      ],
    },
  },
  '/api/assistant/actions': {
    // Actions assistées = brouillons uniquement (aucune écriture métier dans
    // la route) ; réservés aux rôles internes. La confirmation humaine passe
    // par les interfaces existantes, qui re-vérifient les permissions.
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    },
  },
  '/api/assistant/supervision': {
    // Supervision IA : vue complète pour l'ADMINISTRATEUR, usage personnel
    // pour les autres rôles (le handler différencie ; aucun secret renvoyé).
    roles: [
      'ADMINISTRATEUR',
      'DIRECTION_GENERALE',
      'RESPONSABLE_SERVICE',
      'ACCUEIL',
      'TECHNIQUE',
      'COMPTABILITE',
      'SANTE',
      'PORTAIL_CLIENT',
      'CONTACT_ENTREPRISE',
      'PRESTATAIRE',
    ],
    methods: {
      GET: [
        'ADMINISTRATEUR',
        'DIRECTION_GENERALE',
        'RESPONSABLE_SERVICE',
        'ACCUEIL',
        'TECHNIQUE',
        'COMPTABILITE',
        'SANTE',
        'PORTAIL_CLIENT',
        'CONTACT_ENTREPRISE',
        'PRESTATAIRE',
      ],
    },
  },
  '/api/import': {
    // Matrice 14/12/2026 (module « import ») : DG et RS en MODIFICATION
    // (rôles + écritures) ; Technique, Comptabilité et Contrôle Santé en
    // CONSULTATION (lecture seule).
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'RESPONSABLE_SERVICE'],
    readOnly: ['TECHNIQUE', 'COMPTABILITE', 'SANTE'],
  },
  '/api/comptabilite/import-suivi': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    },
  },
  '/api/comptabilite/import-sage': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    },
  },
  // ─── Circuit cible §1 — rapprochement ISA × Comptabilité ───────────────────
  // POST = lancer le rapprochement (acte comptable — peut déclencher
  // EN_PAIEMENT sur correspondance conforme). GET = liste de contrôle lisible
  // par TECHNIQUE et COMPTABILITE (anomalies visibles par les deux services).
  // La confirmation manuelle d'un rapprochement partiel reste comptable
  // (POST sur /confirmer, hérité du préfixe).
  '/api/comptabilite/rapprochement': {
    // POST = lancer le rapprochement (acte comptable — peut déclencher
    // EN_PAIEMENT sur correspondance conforme). GET = liste de contrôle
    // lisible par TECHNIQUE (module comptabilite = CONSULTATION pour ce
    // rôle — TECHNIQUE hors liste POST) et par DG/RS (MODIFICATION,
    // matrice 14/12/2026). La confirmation manuelle d'un rapprochement
    // partiel reste comptable (POST sur /confirmer, hérité du préfixe).
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
    only: ['GET', 'POST'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    },
  },
  '/api/technique/import-isa': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
  },
  // ─── Circuit cible §2 — DIC (demande d'informations complémentaires) ───────
  // POST = créer une DIC (médecin conseil) OU répondre à une DIC reçue
  // (destinataire). Les gardes applicatives de /api/dic et /api/dic/[dicId]/
  // reponse distinguent les deux actions ; GET = consultation des demandes et
  // échanges (membres internes). Chemin statique : la matrice est à base de
  // préfixes littéraux.
  '/api/dic': {
    // Workflow REÇU 2026-12 : le responsable du service TECHNIQUE (R2) lit
    // les DIC pour dispatcher en connaissance de cause — la RÉPONSE reste
    // gardée par la route (destinataire nommé + rôles habilités du
    // destinataire, RESPONSABLE_SERVICE volontairement hors liste POST).
    roles: ['ADMINISTRATEUR', 'SANTE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
    // DG : consultation des demandes DIC dans le circuit dossiers — GET seul.
    readOnly: ['DIRECTION_GENERALE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'SANTE', 'TECHNIQUE'],
    },
  },
  '/api/contrats': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE', 'PORTAIL_CLIENT', 'CONTACT_ENTREPRISE'],
    // GET/POST (racine) + PUT/DELETE ([id]) — PATCH n'est pas exporté.
    // Matrice 14/12/2026 (module « societes » = MODIFICATION pour DG/RS) :
    // création et rectification ouvertes ; la suppression reste admin.
    only: ['GET', 'POST', 'PUT', 'DELETE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR'],
      // SANTE, PORTAIL_CLIENT, CONTACT_ENTREPRISE : lecture seule (GET)
    },
  },
  '/api/appels-fonds': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR'],
    },
  },
  '/api/portail': {
    // Matrice 14/12/2026 : module « portail » réservé à l'ADMINISTRATEUR —
    // les rôles de service (Accueil, Technique, Comptabilité, Santé) sont
    // retirés de la baseline (CONSULTATION héritée supprimée).
    roles: ['ADMINISTRATEUR'],
    // POST = recherche de dossiers (sémantique lecture, utilisée par la vue
    // portail et le chatbot pour les rôles admis). Seules GET/POST
    // sont exportées par la route.
    only: ['GET', 'POST'],
  },
  '/api/upload': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'RESPONSABLE_SERVICE', 'SANTE'],
    // SANTE (ré)autorisé (audit 2026-12) : le médecin-conseil joint ses
    // propres pièces à une réponse/décision DIC (la route /api/dic/.../reponse
    // accepte des pièces déposées via /api/upload).
  },
  '/api/reporting': {
    roles: ['ADMINISTRATEUR', 'COMPTABILITE'],
    // Matrice 14/12/2026 (module « reporting » = CONSULTATION pour DG et
    // RS) : lecture seule au Edge — aucune écriture pour ces deux rôles.
    readOnly: ['DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
  },
  '/api/technique/exclusions': {
    roles: ['ADMINISTRATEUR', 'TECHNIQUE', 'COMPTABILITE', 'ACCUEIL'],
    readOnly: ['DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    only: ['GET'],
  },
  '/api/technique/societes': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'SANTE', 'ACCUEIL', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    only: ['GET', 'POST'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR'],
      // SANTE, ACCUEIL, COMPTABILITE : lecture seule (GET)
    },
  },
  '/api/technique/baremes': {
    // La route n'exporte que POST — CALCUL de prévisualisation du formulaire
    // de dossier (audit 2026-12 : c'est une étape de CRÉATION de dossier, pas
    // un acte d'administration des barèmes). ACCUEIL et COMPTABILITE —
    // principaux créateurs de dossiers — sont donc admis à POSTER (le 403
    // silencieux qui privait le formulaire de sa carte de calcul est corrigé).
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'ACCUEIL', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    only: ['POST'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'COMPTABILITE'],
      PUT: ['ADMINISTRATEUR'],
      DELETE: ['ADMINISTRATEUR'],
    },
  },
  '/api/assures': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE', 'PORTAIL_CLIENT', 'CONTACT_ENTREPRISE'],
    only: ['GET', 'POST', 'PUT', 'DELETE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR', 'TECHNIQUE'],
      // SANTE, PORTAIL_CLIENT, CONTACT_ENTREPRISE : lecture seule (GET)
    },
  },
  '/api/assures/import': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
    },
  },
  '/api/prestataires': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'],
    only: ['GET', 'POST', 'PUT', 'DELETE'],
    methods: {
      // CRUD : Administrateur, Service Technique, DG et RS (module
      // « prestataires » = MODIFICATION — matrice 14/12/2026).
      // ACCUEIL/COMPTABILITE/SANTE : lecture seule (GET).
      // Contrôle serveur — jamais uniquement côté interface.
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR', 'TECHNIQUE'],
    },
  },
  '/api/prestataires/verifier-doublons': {
    // Contrôle de lecture réservé aux profils de saisie (avant enregistrement)
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
  },
  '/api/prestataires/groupes': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'],
    // L'interface appelle GET (liste) et POST (création de groupe) — aucune
    // autre méthode n'est utilisée.
    only: ['GET', 'POST'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
    },
  },
  '/api/prestataires/societes/sync': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
  },
  '/api/prestataires/societes': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'],
    only: ['GET', 'POST', 'PATCH', 'DELETE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      PATCH: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR'],
      // SANTE : lecture seule (GET)
    },
  },
  '/api/bot-messages': {
    // Matrice 14/12/2026 (module « configuration » = MODIFICATION pour DG et
    // RS) : baseline ouverte à ces deux rôles — le niveau requis est appliqué
    // par la matrice côté Node (GET → CONSULTATION, écritures →
    // MODIFICATION). Rôles de service : fermés au Edge (plafond AUCUN).
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
  },
  '/api/bot-status': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
  },
  '/api/email-mensuel': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'RESPONSABLE_SERVICE'],
    methods: {
      DELETE: ['ADMINISTRATEUR'],
    },
  },
  '/api/email-config': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
  },
  // ─── Service de messagerie centralisé ────────────────────────────────────
  '/api/mail': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'], // GET = logs et suivi des envois
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    },
  },
  '/api/mail/send': {
    roles: ['ADMINISTRATEUR', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE'],
    },
  },
  '/api/mail/process': {
    roles: ['ADMINISTRATEUR', 'TECHNIQUE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'TECHNIQUE'],
    },
  },
  '/api/mail/dns-check': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'], // GET = statut SPF / DKIM / DMARC du domaine
  },
  // ─── Service de messagerie (30/12/2026) — administration & supervision ────
  // Neon = centre de gestion des notifications ; GitHub Actions = traitements
  // automatiques EXCLUSIFS (workers /api/messagerie/workers/* : accès machine
  // Bearer CRON_SECRET uniquement, fail-closed au Edge §3quater de proxy.ts —
  // aucune session navigateur n'atteint ces routes, aucune entrée ici).
  // DIRECTION_GENERALE : consultation (matrice module « messagerie ») ;
  // toute écriture (mode de livraison, serveurs, actions sur la file) reste
  // réservée à l'ADMINISTRATEUR.
  '/api/messagerie/configuration': {
    roles: ['ADMINISTRATEUR'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
      PUT: ['ADMINISTRATEUR'],
    },
    only: ['GET', 'PUT'],
  },
  '/api/messagerie/serveurs': {
    roles: ['ADMINISTRATEUR'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
      POST: ['ADMINISTRATEUR'],
    },
  },
  // Serveur [id] (PUT/DELETE) et [id]/tester (POST — diagnostic sans envoi) :
  // préfixe plus long que la collection, écrites ADMINISTRATEUR seul.
  '/api/messagerie/serveurs/': {
    roles: ['ADMINISTRATEUR'],
    methods: {
      PUT: ['ADMINISTRATEUR'],
      DELETE: ['ADMINISTRATEUR'],
      POST: ['ADMINISTRATEUR'],
    },
    only: ['PUT', 'DELETE', 'POST'],
  },
  '/api/messagerie/emails': {
    roles: ['ADMINISTRATEUR'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    },
    only: ['GET'],
  },
  // Détail [id] (GET) et actions [id]/action (POST) sur la file.
  '/api/messagerie/emails/': {
    roles: ['ADMINISTRATEUR'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
      POST: ['ADMINISTRATEUR'],
    },
  },
  '/api/messagerie/notifications': {
    roles: ['ADMINISTRATEUR'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    },
    only: ['GET'],
  },
  '/api/messagerie/statistiques': {
    roles: ['ADMINISTRATEUR'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    },
    only: ['GET'],
  },
  '/api/messagerie/rapports': {
    roles: ['ADMINISTRATEUR'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    },
    only: ['GET'],
  },
  '/api/alertes': {
    // Audit permissions 18/12/2026 (incohérence I-4) : SANTE ajouté — les
    // alertes IA sont chargées par le DÉTAIL de dossier (use-dossier-alertes-
    // ia) pour tous les rôles ouvrant un dossier ; SANTE (module « dossiers »
    // = MODIFICATION, matrice 14/12) recevait un 403 silencieux à l'ouverture
    // d'un dossier. Lecture seule dans la route.
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'],
  },
  '/api/entreprise-contacts': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'RESPONSABLE_SERVICE'],
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR'],
    },
  },
  '/api/societes': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE', 'CONTACT_ENTREPRISE'],
    // PUT/PATCH non exportés par la route (POST/DELETE suffisent au CRUD).
    only: ['GET', 'POST', 'DELETE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR'],
      // SANTE, CONTACT_ENTREPRISE : lecture seule (GET)
    },
  },
  '/api/baremes': {
    // Lecture : tous les rôles internes du circuit. Écriture : le SERVICE
    // TECHNIQUE est habilité à créer un nouveau barème (POST — nouvelle
    // version) et à rectifier un barème existant (PATCH — activer/désactiver)
    // ; la Direction Générale et le Responsable de service suivent
    // (module « technique » = MODIFICATION, matrice 14/12/2026) ; le retrait
    // administratif (DELETE) reste réservé à l'administrateur.
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'ACCUEIL', 'COMPTABILITE', 'RESPONSABLE_SERVICE'],
    methods: {
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      PATCH: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR'],
    },
  },
  '/api/sante/verifier-assure': {
    // Recherche d'assuré (flux de consultation / création de dossier) :
    // l'espace est hors matrice — utilitaire de lecture, périmètre inchangé.
    roles: ['ADMINISTRATEUR', 'SANTE', 'ACCUEIL', 'TECHNIQUE', 'DIRECTION_GENERALE'],
  },
  '/api/sante/simuler-acte': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'SANTE', 'ACCUEIL', 'TECHNIQUE', 'RESPONSABLE_SERVICE'],
    // Matrice 14/12/2026 (module « sante » = MODIFICATION pour DG et RS) :
    // simulation d'acte ouverte à ces deux rôles.
  },
  '/api/sante/actes-assure': {
    roles: ['ADMINISTRATEUR', 'SANTE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE'],
    readOnly: ['DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    only: ['GET'],
  },
  '/api/profil': {
    // DIRECTION_GENERALE + RESPONSABLE_SERVICE ajoutés (A-08) : les 2 rôles
    // créés par les évolutions R1/R2 n'avaient accès NI à la consultation de
    // leur profil NI au changement de mot de passe (403 fail-closed). Le
    // préfixe couvre aussi /profil/changer-mot-de-passe, /historique, /avatar.
    // PRESTATAIRE ajouté (comptes de démonstration, même logique A-08) :
    // le 3e rôle externe était le seul du référentiel sans accès à SON
    // propre profil (403) — l'identité reste résolue côté serveur depuis le
    // JWT (token.email) : il ne consulte et modifie que son propre compte.
    roles: ['ADMINISTRATEUR', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'PORTAIL_CLIENT', 'CONTACT_ENTREPRISE', 'PRESTATAIRE', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
  },
  '/api/utilisateurs': {
    // Matrice 14/12/2026 (module « utilisateurs » = MODIFICATION pour DG et
    // RS) : baseline COMPLÈTE pour la Direction Générale ET le Responsable de
    // service — le niveau requis est appliqué par la matrice côté Node
    // (GET → CONSULTATION, écritures → MODIFICATION ; défauts DG/RS =
    // MODIFICATION). Les autres rôles restent refusés au Edge.
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
      PATCH: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
      DELETE: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    },
  },
  '/api/historique-parametres': {
    // Journal de Bord — DG et RS : consultation des historiques (lecture
    // seule ; la purge reste un acte d'ADMINISTRATION côté matrice).
    roles: ['ADMINISTRATEUR'],
    readOnly: ['DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
  },
  '/api/entreprises': {
    roles: ['ADMINISTRATEUR', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    readOnly: ['DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'],
    only: ['GET'],
  },
  // ─── Aide & Prise en main — guides (cahier §1 et §2) ───────────────────────
  // Lecture pour tous les rôles internes. Les écritures sont posées en
  // baseline POUR TOUS (extension par surcharge, modèle /api/utilisateurs) :
  // la matrice côté Node applique le niveau requis (MODIFICATION sur le
  // module « aide ») — ADMIN + DG écrivent (défauts), les rôles de service
  // sont refusés sauf surcharge explicite de l'administrateur.
  '/api/aide': {
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
      POST: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
      PUT: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
      DELETE: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    },
  },
  // ─── Gestion des accès — matrice de permissions (ADMINISTRATEUR) ─────────
  // L'espace unique d'administration des accès (cahier §4 règle 1) : lecture
  // et écriture des surcharges individuelles, journalisées. Le raffinement
  // par utilisateur s'applique côté Node (authorize.ts) sur les modules.
  '/api/permissions': {
    roles: ['ADMINISTRATEUR'],
    methods: {
      GET: ['ADMINISTRATEUR'],
      PUT: ['ADMINISTRATEUR'],
    },
  },
  '/api/permissions/mes-permissions': {
    // Niveaux EFFECTIFS de l'utilisateur connecté (filtre des menus côté
    // client) — rôles internes uniquement (les portails externes gardent
    // leur isolation par liaison serveur, hors matrice).
    // only: la route n'exporte que GET — sans lui, une méthode non listée
    // dans `methods` (ex. POST forcé) retombe sur la liste `roles` générale
    // et serait acceptée par le pare-feu Edge (test d'intégration §13).
    only: ['GET'],
    roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    methods: {
      GET: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'],
    },
  },
};

export interface PermissionCheckResult {
  allowed: boolean;
  error: string;
  status: number;
}

/**
 * Vérifie si un rôle est autorisé à accéder à une route API avec une méthode HTTP.
 *
 * Utilise le PLUS LONG préfixe correspondant dans API_PERMISSIONS pour gérer
 * correctement les sous-routes (ex: /api/assures/import doit matcher
 * /api/assures/import et non /api/assures).
 *
 * ⚠️  DÉFAUT D'ACCÈS (default-deny) : toute route API non déclarée
 *     dans API_PERMISSIONS est automatiquement refusée (403).
 *
 * ⚠️  FONCTION PARTAGÉE : utilisée par `authorizeRequest` (routes API, Node)
 *     ET par le middleware `src/proxy.ts` (Edge). Ne pas y introduire de
 *     dépendance Node-specific.
 */
export function matchPermission(
  pathname: string,
  method: string,
  userRole: RoleType
): PermissionCheckResult {
  // Trouver le préfixe le plus long qui correspond
  let matchedPrefix = '';
  for (const prefix of Object.keys(API_PERMISSIONS)) {
    if (pathname.startsWith(prefix) && prefix.length > matchedPrefix.length) {
      matchedPrefix = prefix;
    }
  }

  // Route non définie dans les permissions → accès refusé par défaut
  if (!matchedPrefix) {
    return {
      allowed: false,
      error: 'Route API non reconnue.',
      status: 403,
    };
  }

  const permission = API_PERMISSIONS[matchedPrefix];
  const upperMethod = method.toUpperCase();
  const estLecture = upperMethod === 'GET' || upperMethod === 'HEAD';

  // Allowlist des méthodes réellement exportées par la route (si déclarée).
  if (permission.only && !permission.only.includes(upperMethod)) {
    return {
      allowed: false,
      error: `Méthode ${upperMethod} non supportée sur cette ressource.`,
      status: 403,
    };
  }

  // Rôles en lecture seule (DG — consultation des modules) : GET/HEAD ok,
  // toute écriture refusée au Edge — même si les `methods` étaient élargies.
  if (permission.readOnly?.includes(userRole)) {
    if (estLecture) {
      return { allowed: true, error: '', status: 200 };
    }
    return {
      allowed: false,
      error: `Consultation seule : le rôle '${userRole}' ne peut pas effectuer l'action ${upperMethod} sur cette ressource.`,
      status: 403,
    };
  }

  // Vérifier les permissions par méthode (si défini)
  if (permission.methods && permission.methods[upperMethod]) {
    const allowedRoles = permission.methods[upperMethod];
    if (!allowedRoles.includes(userRole)) {
      return {
        allowed: false,
        error: `Accès refusé. Le rôle '${userRole}' ne peut pas effectuer l'action ${upperMethod} sur cette ressource.`,
        status: 403,
      };
    }
    return { allowed: true, error: '', status: 200 };
  }

  // Sinon vérifier les rôles généraux
  if (!permission.roles.includes(userRole)) {
    return {
      allowed: false,
      error: `Accès refusé. Le rôle '${userRole}' n'est pas autorisé à accéder à cette ressource.`,
      status: 403,
    };
  }

  return { allowed: true, error: '', status: 200 };
}

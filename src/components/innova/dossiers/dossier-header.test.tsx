// @vitest-environment jsdom
/**
 * Tests de l'en-tête du détail dossier — nouveaux repères « cartographie » :
 * badge catégorie TP/RD (CATEGORIES_DOSSIER), circuit visuel et sélecteur de
 * statut limité aux transitions autorisées par la matrice du circuit cible.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Dialog } from '@/components/ui/dialog';
import DossierHeader from './dossier-header';
import type { DossierDetail } from './types';

// Rôle connecté mocké (audit 2026-12 §14 : le sélecteur de statut est filtré
// par la matrice DOSSIER_ROLE_TRANSITIONS + le niveau du module « dossiers »).
const roleMock = vi.hoisted(() => ({ courant: 'ADMINISTRATEUR' as string | null }));
const niveauMock = vi.hoisted(() => ({ dossiers: 'MODIFICATION' as string }));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ role: roleMock.courant, user: null, isAuthenticated: true, isLoading: false, hasRole: () => false, roleLabel: '' }),
}));
vi.mock('@/lib/permissions-context', () => ({
  usePeutModifier: () => ['MODIFICATION', 'ADMINISTRATION'].includes(niveauMock.dossiers),
  useNiveauVue: () => niveauMock.dossiers,
}));

// Radix Select en jsdom : les APIs de capture de pointeur n'existent pas.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
});

/** Dossier minimal valide pour l'en-tête. */
function dossierMinimal(surcharges: Partial<DossierDetail> = {}): DossierDetail {
  return {
    id: 'd1',
    numeroDossier: 'DOS-2026-001',
    dateReception: '2026-12-01T00:00:00.000Z',
    beneficiaire: 'Rakoto Jean',
    assure: null,
    nSS: null,
    typeDossier: 'HOSPITALISATION',
    statut: 'RECU',
    categorieDossier: null,
    source: 'MANUEL',
    prestataire: null,
    dateSoins: null,
    moyenPaiement: null,
    observations: null,
    montantReclame: 100000,
    montantValide: null,
    ticketModerateur: null,
    partPatient: null,
    partEntreprise: null,
    motifRejet: null,
    dateTraitementTechnique: null,
    dateReceptionDecompte: null,
    datePaiement: null,
    referencePaiement: null,
    montantPaye: null,
    historiqueParsed: [],
    societe: { id: 's1', nom: 'CNAPS' },
    gestionnaireAccueil: null,
    gestionnaireTechnique: null,
    gestionnaireCompta: null,
    createur: null,
    commentaires: [],
    justificatifs: [],
    ...surcharges,
  };
}

function rendreHeader(dossier: DossierDetail) {
  return render(
    <Dialog open>
      <DossierHeader
        dossier={dossier}
        nbAlertesIa={0}
        ongletActif="info"
        onOngletChange={() => {}}
        onStatutChange={() => {}}
      />
    </Dialog>,
  );
}

describe('DossierHeader — badge catégorie TP/RD', () => {
  it('affiche la catégorie « Règlement Prestataire (TP) » pour un dossier tiers payant', () => {
    rendreHeader(dossierMinimal({ categorieDossier: 'REGLEMENT_PRESTATAIRE' }));
    expect(screen.getByText('Règlement Prestataire (TP)')).toBeInTheDocument();
  });

  it('affiche la catégorie « Remboursement Assuré (RD) » pour un remboursement direct', () => {
    rendreHeader(dossierMinimal({ categorieDossier: 'REMBOURSEMENT_ASSURE' }));
    expect(screen.getByText('Remboursement Assuré (RD)')).toBeInTheDocument();
  });

  it('n\'affiche pas de badge catégorie quand le dossier n\'en a pas (imports anciens)', () => {
    rendreHeader(dossierMinimal({ categorieDossier: null }));
    expect(screen.queryByText(/Règlement Prestataire \(TP\)/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Remboursement Assuré \(RD\)/)).not.toBeInTheDocument();
  });
});

describe('DossierHeader — sélecteur de statut aligné sur le circuit + verrou par rôle', () => {
  it('depuis RECU, propose seulement : statut actuel, En analyse, Rejeté', async () => {
    const user = userEvent.setup();
    rendreHeader(dossierMinimal({ statut: 'RECU' }));
    await user.click(screen.getByRole('combobox', { name: 'Changer le statut du dossier' }));
    expect(await screen.findByRole('option', { name: 'Reçu (actuel)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'En analyse' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Rejeté' })).toBeInTheDocument();
    // Transitions du circuit non accessibles depuis RECU
    expect(screen.queryByRole('option', { name: 'Validé' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Payé' })).not.toBeInTheDocument();
  });

  it('depuis PAYE (statut terminal), ne propose plus aucune transition', async () => {
    const user = userEvent.setup();
    rendreHeader(dossierMinimal({ statut: 'PAYE' }));
    await user.click(screen.getByRole('combobox', { name: 'Changer le statut du dossier' }));
    expect(await screen.findByRole('option', { name: 'Payé (actuel)' })).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  it('audit §14 — rôle TECHNIQUE depuis RECU : aucune transition de décision médicale proposée', async () => {
    const user = userEvent.setup();
    roleMock.courant = 'TECHNIQUE';
    rendreHeader(dossierMinimal({ statut: 'RECU' }));
    await user.click(screen.getByRole('combobox', { name: 'Changer le statut du dossier' }));
    expect(await screen.findByRole('option', { name: 'Reçu (actuel)' })).toBeInTheDocument();
    // RECU → EN_ANALYSE (accueil) et RECU → REJETE (accueil) : interdits au technique
    expect(screen.queryByRole('option', { name: 'En analyse' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Rejeté' })).not.toBeInTheDocument();
    roleMock.courant = 'ADMINISTRATEUR';
  });

  it('audit §14 — CONSULTATION seule (DG) : pas de sélecteur de statut du tout', () => {
    roleMock.courant = 'DIRECTION_GENERALE';
    niveauMock.dossiers = 'CONSULTATION';
    rendreHeader(dossierMinimal({ statut: 'RECU' }));
    expect(screen.queryByRole('combobox', { name: 'Changer le statut du dossier' })).not.toBeInTheDocument();
    roleMock.courant = 'ADMINISTRATEUR';
    niveauMock.dossiers = 'MODIFICATION';
  });
});

describe('DossierHeader — dérogation au passage en paiement (arbitrage direction 16/12/2026)', () => {
  function rendreHeaderAvecEspion(
    dossier: DossierDetail,
    onStatutChange: (...args: unknown[]) => void = () => {},
  ) {
    return render(
      <Dialog open>
        <DossierHeader
          dossier={dossier}
          nbAlertesIa={0}
          ongletActif="info"
          onOngletChange={() => {}}
          onStatutChange={onStatutChange}
        />
      </Dialog>,
    );
  }

  it('sélectionner « En paiement » ouvre le dialog de dérogation (voie normale ou justifiée)', async () => {
    const user = userEvent.setup();
    rendreHeaderAvecEspion(dossierMinimal({ statut: 'EN_COMPTABILITE' }));
    await user.click(screen.getByRole('combobox', { name: 'Changer le statut du dossier' }));
    await user.click(await screen.findByRole('option', { name: 'En paiement' }));
    expect(await screen.findByText('Passage en paiement')).toBeInTheDocument();
    expect(screen.getByLabelText('Justification de la dérogation sans rapprochement confirmé')).toBeInTheDocument();
  });

  it('confirmer avec justification ≥ 20 caractères → EN_PAIEMENT + justificationDerogation', async () => {
    const user = userEvent.setup();
    const espion = vi.fn();
    rendreHeaderAvecEspion(dossierMinimal({ statut: 'EN_COMPTABILITE' }), espion);
    await user.click(screen.getByRole('combobox', { name: 'Changer le statut du dossier' }));
    await user.click(await screen.findByRole('option', { name: 'En paiement' }));
    const zone = await screen.findByLabelText('Justification de la dérogation sans rapprochement confirmé');
    await user.type(zone, 'Imports ISA en retard — paiement urgent assumé, rattrapage planifié.');
    await user.click(screen.getByRole('button', { name: 'Passer en paiement (dérogation justifiée)' }));
    expect(espion).toHaveBeenCalledWith('EN_PAIEMENT', {
      justificationDerogation: 'Imports ISA en retard — paiement urgent assumé, rattrapage planifié.',
    });
  });

  it('confirmer sans justification (rapprochement confirmé) → EN_PAIEMENT sans extras', async () => {
    const user = userEvent.setup();
    const espion = vi.fn();
    rendreHeaderAvecEspion(dossierMinimal({ statut: 'EN_COMPTABILITE' }), espion);
    await user.click(screen.getByRole('combobox', { name: 'Changer le statut du dossier' }));
    await user.click(await screen.findByRole('option', { name: 'En paiement' }));
    await user.click(await screen.findByRole('button', { name: 'Passer en paiement' }));
    expect(espion).toHaveBeenCalledWith('EN_PAIEMENT', undefined);
  });

  it('justification < 20 caractères : le bouton reste désactivé (garde miroir du serveur)', async () => {
    const user = userEvent.setup();
    const espion = vi.fn();
    rendreHeaderAvecEspion(dossierMinimal({ statut: 'EN_COMPTABILITE' }), espion);
    await user.click(screen.getByRole('combobox', { name: 'Changer le statut du dossier' }));
    await user.click(await screen.findByRole('option', { name: 'En paiement' }));
    const zone = await screen.findByLabelText('Justification de la dérogation sans rapprochement confirmé');
    await user.type(zone, 'trop court');
    expect(screen.getByRole('button', { name: /Passer en paiement/ })).toBeDisabled();
    expect(espion).not.toHaveBeenCalled();
  });
});

describe('DossierHeader — circuit visuel intégré', () => {
  it('affiche le repère du circuit avec l\'étape courante du dossier', () => {
    rendreHeader(dossierMinimal({ statut: 'EN_COMPTABILITE' }));
    const circuit = screen.getByRole('list', { name: 'Circuit de traitement du dossier' });
    expect(circuit.querySelector('[aria-current="step"]')).toHaveTextContent('En comptabilité');
  });

  it('signale les DIC en attente dans le circuit (dossier pas prêt au paiement)', () => {
    rendreHeader(dossierMinimal({ statut: 'EN_ANALYSE', dicEnAttente: 2 }));
    expect(screen.getByText('DIC en attente (2)')).toBeInTheDocument();
  });

  it('n\'affiche aucune pastille DIC quand le compteur vaut 0', () => {
    rendreHeader(dossierMinimal({ statut: 'EN_ANALYSE', dicEnAttente: 0 }));
    expect(screen.queryByText(/DIC en attente/)).not.toBeInTheDocument();
  });
});

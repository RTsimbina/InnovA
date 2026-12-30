// @vitest-environment jsdom
/**
 * Tests fonctionnels des formulaires refondus TP/RD (refonte 2026-12) —
 * cartographie des cinq sections RD et des six sections TP.
 *
 * TP (Tiers payant / Règlement prestataire) :
 *   société D'ABORD (filtre bénéficiaires), prestataire du référentiel
 *   (bénéficiaire du paiement dérivé), facture unique OU multiples 1..N
 *   regroupées sous un numéro TP GÉNÉRÉ CÔTÉ SERVEUR, montant global = somme
 *   automatique, réception datée (date + heure), priorité NORMALE/URGENTE,
 *   récapitulatif + confirmation avant création.
 *
 * RD (Remboursement assuré) :
 *   recherche du bénéficiaire (assurés principaux + ayants droit), NSS/
 *   souscripteur/contrat récupérés en lecture seule, type RD prérempli non
 *   modifiable (le choix TP/RD a disparu du corps du formulaire), numéro de
 *   demande généré côté serveur, montant Ariary formaté, récapitulatif +
 *   confirmation.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DossierForm from './dossier-form';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.setPointerCapture = vi.fn();
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
  }
});

afterEach(() => vi.unstubAllGlobals());

function jsonOk(body: unknown) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
}

/** Router fetch : référentiels au montage + recherches serveur + POST capturé. */
function installerFetch() {
  const postDossier = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve({
      ok: true,
      status: 201,
      json: () =>
        Promise.resolve({ id: 'd-new', numeroDossier: 'DOS-2026-099', numeroTP: 'TP-2026-000099', numeroDemande: 'RD-2026-000099' }),
    })
  );
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/api/dossiers/societes')) return jsonOk([{ id: 'soc-1', nom: 'CNAPS', actif: true }]);
    if (u.includes('/api/dossiers/gestionnaires')) return jsonOk([{ id: 'g1', nom: 'Ravao', service: 'ACCUEIL' }]);
    if (u.includes('/api/contrats')) {
      return jsonOk([{ id: 'c1', societeId: 'soc-1', reference: 'CTR-2026-01', statut: 'ACTIF', dateDebut: '2026-01-01T00:00:00.000Z', dateFin: '2026-12-31T00:00:00.000Z' }]);
    }
    if (u.includes('/api/assures')) {
      return jsonOk({
        assures: [
          { id: 'a1', nom: 'Rakoto', prenom: 'Jean', nSS: 'SS-1', matricule: 'MAT-001', societeId: 'soc-1', typeBeneficiaire: 'ASSURE', actif: true },
          { id: 'a2', nom: 'Rakoto', prenom: 'Lila', nSS: 'SS-2', matricule: 'MAT-002', societeId: 'soc-1', typeBeneficiaire: 'CONJOINT', assurePrincipalNom: 'Rakoto Jean', actif: true },
        ],
      });
    }
    if (u.includes('/api/prestataires')) {
      return jsonOk({ prestataires: [{ id: 'p1', nom: 'Clinique A', type: 'CLINIQUE', actif: true, statut: 'CONVENTIONNE' }] });
    }
    if (u === '/api/dossiers' && init?.method === 'POST') return postDossier(url, init);
    // calcul barème debouncé et routes inconnues : sans réponse utile
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, postDossier };
}

/** Sélectionne une option du combobox de recherche (liste ouverte). */
async function choisirRecherche(user: ReturnType<typeof userEvent.setup>, champ: HTMLElement, texte: string, resultatAttendu: string) {
  await user.click(champ);
  await user.type(champ, texte);
  // Le debounce serveur (300 ms) puis le rendu de la liste.
  await screen.findByText(resultatAttendu, {}, { timeout: 2000 });
  await user.click(screen.getByRole('button', { name: new RegExp(resultatAttendu.split(' — ')[0].replace(/[()]/g, '\\$&')) }));
}

describe('Choix du flux — point d\u2019entrée commun', () => {
  it('propose deux cartes TP/RD et ouvre le formulaire choisi', async () => {
    installerFetch();
    const user = userEvent.setup();
    render(<DossierForm />);

    expect(screen.getByText(/choisir le flux de réception/i)).toBeInTheDocument();
    await user.click(screen.getByTestId('choix-flux-REMBOURSEMENT_ASSURE'));
    expect(await screen.findByText(/Formulaire de réception – RD/)).toBeInTheDocument();

    // Retour au choix puis TP
    await user.click(screen.getByRole('button', { name: 'Changer de flux' }));
    await user.click(screen.getByTestId('choix-flux-REGLEMENT_PRESTATAIRE'));
    expect(await screen.findByText(/Formulaire de réception – TP/)).toBeInTheDocument();
  });
});

describe('Formulaire RD — 5 sections (remboursement assuré)', () => {
  const RENDRE_RD = () => {
    const mocks = installerFetch();
    render(<DossierForm defaultCategorie="REMBOURSEMENT_ASSURE" />);
    return mocks as unknown as { postDossier: ReturnType<typeof vi.fn> };
  };

  it('affiche les 5 sections numérotées et le type RD prérempli non modifiable', async () => {
    RENDRE_RD();
    await screen.findByText(/Bénéficiaire et contrat/);
    expect(screen.getByText('Informations sur les soins')).toBeInTheDocument();
    expect(screen.getByText('Détails de la demande')).toBeInTheDocument();
    expect(screen.getByText('Pièces justificatives')).toBeInTheDocument();
    expect(screen.getByText('Observations et récapitulatif')).toBeInTheDocument();
    // Cartographie RD : type de dossier prérempli, NON modifiable.
    expect(screen.getByTestId('rd-flux-lecture')).toHaveTextContent('Remboursement Assuré (RD)');
    expect(screen.queryByText(/Flux de réception \(TP ou RD\)/)).not.toBeInTheDocument();
    // Le numéro de demande n'est plus saisi : générée à l'enregistrement.
    expect(screen.getByTestId('rd-numero-demande-auto')).toHaveTextContent(/généré automatiquement/i);
    // Aucun champ moyen de paiement à la réception (spec §8).
    expect(screen.queryByText(/Moyen de paiement/)).not.toBeInTheDocument();
    // Contrat et société : affichés après sélection.
    expect(screen.getByText(/Contrat du souscripteur/)).toBeInTheDocument();
  });

  it('récupère automatiquement NSS et souscripteur (lecture seule) à la sélection du bénéficiaire', async () => {
    RENDRE_RD();
    const user = userEvent.setup();
    const champ = await screen.findByTestId('rd-recherche-assure');
    await choisirRecherche(user, champ, 'rakoto', 'Jean Rakoto');

    // NSS dérivé en lecture seule ; souscripteur dérivé (badge auto).
    const nss = screen.getByLabelText(/Numéro de sécurité sociale/) as HTMLInputElement;
    expect(nss.value).toBe('SS-1');
    expect(nss.readOnly).toBe(true);
    expect(screen.getByTestId('rd-societe-lecture')).toHaveTextContent('CNAPS');
    // Identification complète affichée.
    expect(screen.getByTestId('rd-identification-assure')).toHaveTextContent('MAT-001');
    // Le bénéficiaire est dérivé de la sélection.
    const beneficiaire = screen.getByLabelText(/Bénéficiaire des soins/) as HTMLInputElement;
    expect(beneficiaire.value).toBe('Jean Rakoto');
  });

  it('envoie le POST complet (bénéficiaire rattaché) avec le montant formaté', async () => {
    const { postDossier } = RENDRE_RD();
    const user = userEvent.setup();
    const champ = await screen.findByTestId('rd-recherche-assure');
    await choisirRecherche(user, champ, 'rakoto', 'Jean Rakoto');

    // Type de soins + montant formaté FR
    await user.selectOptions(screen.getByLabelText(/Type de soins/), 'CONSULTATION_SIMPLE');
    const montant = screen.getByTestId('rd-montant-input');
    await user.type(montant, '150 000');
    // Aperçu formaté en direct (le séparateur FR est une espace insécable étroite).
    const apercu = await screen.findByText(/Valeur saisie/, { selector: 'p[aria-live="polite"]' });
    expect(apercu.textContent).toMatch(/150\s*000\s*Ar/);

    await user.click(screen.getByTestId('rd-enregistrer'));
    // Confirmation avant création
    await screen.findByText('Confirmer la création du dossier RD ?');
    await user.click(screen.getByTestId('rd-confirmer'));

    await waitFor(() => expect(postDossier).toHaveBeenCalledTimes(1), { timeout: 2000 });
    const body = JSON.parse(String(postDossier.mock.calls[0]?.[1]?.body ?? '{}'));
    expect(body.categorieDossier).toBe('REMBOURSEMENT_ASSURE');
    expect(body.beneficiaire).toBe('Jean Rakoto');
    expect(body.assureId).toBe('a1');
    expect(body.nSS).toBe('SS-1');
    expect(body.societeId).toBe('soc-1');
    expect(body.typeDossier).toBe('CONSULTATION_SIMPLE');
    expect(body.montantReclame).toBe(150000);
    // Aucun numéro de demande saisi : généré côté serveur.
    expect(body.numeroDemande).toBeUndefined();
    expect(body.factures).toBeUndefined();
    // Aucun moyen de paiement imposé à la réception.
    expect(body.moyenPaiement).toBeUndefined();
  });

  it('bloque la soumission avec une erreur inline sous le champ fautif (sans POST)', async () => {
    RENDRE_RD();
    const user = userEvent.setup();
    await screen.findByText(/Bénéficiaire et contrat/);

    // Saisie incomplète : aucune garde ne passe (bénéficiaire libre sans société).
    const beneficiaire = screen.getByLabelText(/Bénéficiaire des soins/);
    await user.type(beneficiaire, 'Patient non rattaché');
    const montant = screen.getByTestId('rd-montant-input');
    await user.type(montant, '100');

    await user.click(screen.getByTestId('rd-enregistrer'));

    // Erreurs inline sous les champs concernés (rendu dans le champ ET dans
    // le récapitulatif — « champs obligatoires à compléter ») : aucune
    // requête envoyée, aucune boîte de confirmation ouverte.
    await screen.findAllByText(/Le souscripteur \(société\) est obligatoire/);
    expect(screen.getAllByText(/Le type de soins est obligatoire/).length).toBeGreaterThan(0);
    // Le montant saisi (100) est VALIDE : aucune erreur ne le concerne.
    expect(screen.queryByText(/Le montant réclamé/)).not.toBeInTheDocument();
    expect(screen.queryByText('Confirmer la création du dossier RD ?')).not.toBeInTheDocument();
  });

  it('signale des soins postérieurs à la demande (cohérence des dates)', async () => {
    RENDRE_RD();
    const user = userEvent.setup();
    await screen.findByText(/Bénéficiaire et contrat/);

    await user.type(screen.getByLabelText(/Bénéficiaire des soins/), 'Rakoto Jean');
    await user.selectOptions(screen.getByLabelText(/^Souscripteur/), 'soc-1');
    await user.selectOptions(screen.getByLabelText(/Type de soins/), 'CONSULTATION_SIMPLE');
    await user.type(screen.getByTestId('rd-montant-input'), '150000');
    // Soins DEMAIN : date demandée aujourd'hui → incohérence (date future).
    const demain = new Date(Date.now() + 24 * 3600 * 1000).toISOString().split('T')[0];
    const soins = screen.getByLabelText(/Date des soins/) as HTMLInputElement;
    await user.type(soins, demain);

    await user.click(screen.getByTestId('rd-enregistrer'));
    await screen.findAllByText(/ne peut pas être dans le futur/);
  });
});

describe('Formulaire TP — 6 sections (règlement prestataire)', () => {
  const RENDRE_TP = () => {
    const mocks = installerFetch();
    render(<DossierForm defaultCategorie="REGLEMENT_PRESTATAIRE" />);
    return mocks as unknown as { postDossier: ReturnType<typeof vi.fn> };
  };

  async function remplirSocieteEtPrestataire(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByText(/Société et bénéficiaire/);
    await user.selectOptions(screen.getByTestId('tp-societe'), 'soc-1');
    const champPrestataire = await screen.findByTestId('tp-recherche-prestataire');
    await choisirRecherche(user, champPrestataire, 'clinique', 'Clinique A');
    await user.selectOptions(screen.getByLabelText(/Type de soins/), 'CONSULTATION_SIMPLE');
    await user.type(screen.getByLabelText(/Bénéficiaire\(s\) des soins/), 'Famille RAKOTO');
  }

  it('affiche les 6 sections, le type TP prérempli et le numéro TP généré (non saisi)', async () => {
    RENDRE_TP();
    await screen.findByText(/Société et bénéficiaire/);
    expect(screen.getByText('Prestataire médical')).toBeInTheDocument();
    expect(screen.getByText('Soins et facturation')).toBeInTheDocument();
    expect(screen.getByText('Réception et priorité')).toBeInTheDocument();
    expect(screen.getByText('Pièces justificatives')).toBeInTheDocument();
    expect(screen.getByText('Observations et récapitulatif')).toBeInTheDocument();
    // Cartographie TP : type prérempli NON modifiable, numéro TP généré.
    expect(screen.getByTestId('tp-flux-lecture')).toHaveTextContent('Règlement Prestataire (TP)');
    expect(screen.getByTestId('tp-numero-tp-auto')).toHaveTextContent(/généré automatiquement/i);
    // Réception datée : date ET heure (datetime-local).
    expect(screen.getByLabelText(/Date et heure de réception/)).toHaveAttribute('type', 'datetime-local');
    // Priorité proposée avec URGENT conservé.
    expect(screen.getByTestId('tp-priorite')).toHaveTextContent('Urgente');
    // Aucun champ moyen de paiement à la réception (spec §8).
    expect(screen.queryByText(/Moyen de paiement/)).not.toBeInTheDocument();
  });

  it('dérive le bénéficiaire du paiement du prestataire sélectionné (une seule notion)', async () => {
    RENDRE_TP();
    const user = userEvent.setup();
    await remplirSocieteEtPrestataire(user);

    const infos = await screen.findByTestId('tp-prestataire-infos');
    expect(infos).toHaveTextContent('Clinique A');
    expect(infos).toHaveTextContent('CONVENTIONNE');
    expect(infos).toHaveTextContent(/Bénéficiaire du paiement : Clinique A/);
    // Aucun champ redondant « bénéficiaire du paiement » séparé : une seule notion.
    expect(screen.queryByLabelText(/Bénéficiaire du paiement/)).not.toBeInTheDocument();
  });

  it('bascule facture unique / multiples et calcule le montant global = somme automatique', async () => {
    RENDRE_TP();
    const user = userEvent.setup();
    await remplirSocieteEtPrestataire(user);

    // Mode UNIQUE : une seule ligne.
    expect(screen.getAllByLabelText(/Numéro de la facture/)).toHaveLength(1);
    await user.click(screen.getByTestId('tp-mode-multiple'));
    await user.click(screen.getByTestId('tp-ajouter-facture'));
    expect(screen.getAllByLabelText(/Numéro de la facture/)).toHaveLength(2);

    await user.type(screen.getByLabelText('Numéro de la facture 1'), 'FAC-001');
    await user.type(screen.getByLabelText('Montant de la facture 1'), '150 000');
    await user.type(screen.getByLabelText('Numéro de la facture 2'), 'FAC-002');
    await user.type(screen.getByLabelText('Montant de la facture 2'), '250 000');

    // Le séparateur de milliers FR (espace insécable étroite) est normalisé
    // par toHaveTextContent — assertion par motif sur le textContent brut.
    expect(screen.getByTestId('total-factures').textContent).toMatch(/400\s*000\s*Ar/);
    // Retour en mode unique : une seule ligne conservée.
    await user.click(screen.getByTestId('tp-mode-unique'));
    expect(screen.getAllByLabelText(/Numéro de la facture/)).toHaveLength(1);
  });

  it('envoie les factures individuelles (avec dates propres), la priorité et NE saisit PAS le numéro TP', async () => {
    const { postDossier } = RENDRE_TP();
    const user = userEvent.setup();
    await remplirSocieteEtPrestataire(user);

    await user.type(screen.getByLabelText('Numéro de la facture 1'), 'FAC-001');
    await user.type(screen.getByLabelText('Date de la facture 1'), '2026-12-28');
    await user.type(screen.getByLabelText('Montant de la facture 1'), '150 000');
    await user.click(screen.getByTestId('tp-ajouter-facture'));
    await user.type(screen.getByLabelText('Numéro de la facture 2'), 'FAC-002');
    await user.type(screen.getByLabelText('Montant de la facture 2'), '250 000');

    await user.click(screen.getByTestId('tp-enregistrer'));
    await screen.findByText('Confirmer la création du dossier TP ?');
    await user.click(screen.getByTestId('tp-confirmer'));

    await waitFor(() => expect(postDossier).toHaveBeenCalledTimes(1), { timeout: 2000 });
    const body = JSON.parse(String(postDossier.mock.calls[0]?.[1]?.body ?? '{}'));
    expect(body.categorieDossier).toBe('REGLEMENT_PRESTATAIRE');
    // Le numéro TP n'est JAMAIS envoyé par le formulaire refondu (généré serveur).
    expect(body.numeroTP).toBeUndefined();
    expect(body.montantReclame).toBe(400000);
    expect(body.factures).toEqual([
      { numeroFacture: 'FAC-001', montant: 150000, dateFacture: '2026-12-28' },
      { numeroFacture: 'FAC-002', montant: 250000 },
    ]);
    expect(body.beneficiaire).toBe('Famille RAKOTO');
    expect(body.priorite).toBe('NORMALE');
    expect(body.motifPriorite).toBeUndefined();
    expect(body.prestataireId).toBe('p1');
    expect(body.societeId).toBe('soc-1');
    // Date de réception horodatée envoyée telle quelle (datetime-local).
    expect(body.dateReception).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });

  it('exige un motif pour la priorité URGENTE (garde client, serveur en doublon)', async () => {
    const { postDossier } = RENDRE_TP();
    const user = userEvent.setup();
    await remplirSocieteEtPrestataire(user);
    await user.type(screen.getByLabelText('Numéro de la facture 1'), 'FAC-001');
    await user.type(screen.getByLabelText('Montant de la facture 1'), '150 000');

    await user.selectOptions(screen.getByTestId('tp-priorite'), 'URGENTE');
    const champMotif = screen.getByLabelText(/Motif de la priorité URGENTE/);
    expect(champMotif).toBeInTheDocument();

    // URGENTE sans motif → bloqué avec erreur inline (champ + récapitulatif).
    await user.click(screen.getByTestId('tp-enregistrer'));
    await screen.findAllByText(/Un motif est requis pour une priorité URGENTE/);
    expect(screen.getAllByText(/Un motif est requis pour une priorité URGENTE/).length).toBeGreaterThan(0);
    expect(screen.queryByText('Confirmer la création du dossier TP ?')).not.toBeInTheDocument();

    // Avec motif → le POST porte priorite + motifPriorite.
    await user.type(champMotif, 'Intervention chirurgicale immédiate');
    await user.click(screen.getByTestId('tp-enregistrer'));
    await screen.findByText('Confirmer la création du dossier TP ?');
    await user.click(screen.getByTestId('tp-confirmer'));
    await waitFor(() => expect(postDossier).toHaveBeenCalledTimes(1), { timeout: 2000 });
    const body = JSON.parse(String(postDossier.mock.calls[0]?.[1]?.body ?? '{}'));
    expect(body.priorite).toBe('URGENTE');
    expect(body.motifPriorite).toBe('Intervention chirurgicale immédiate');
  });

  it('bloque la soumission sans prestataire du référentiel et signale les numéros de facture dupliqués', async () => {
    RENDRE_TP();
    const user = userEvent.setup();
    await screen.findByText(/Société et bénéficiaire/);
    await user.selectOptions(screen.getByTestId('tp-societe'), 'soc-1');
    await user.selectOptions(screen.getByLabelText(/Type de soins/), 'CONSULTATION_SIMPLE');
    await user.type(screen.getByLabelText(/Bénéficiaire\(s\) des soins/), 'Famille RAKOTO');

    await user.click(screen.getByTestId('tp-enregistrer'));
    await screen.findAllByText(/Le prestataire est obligatoire/);
    expect(screen.getAllByText(/Le prestataire est obligatoire/).length).toBeGreaterThan(0);

    // Numéros de facture identiques dans la saisie → erreur inline.
    await user.click(screen.getByTestId('tp-mode-multiple'));
    await user.click(screen.getByTestId('tp-ajouter-facture'));
    await user.type(screen.getByLabelText('Numéro de la facture 1'), 'FAC-001');
    await user.type(screen.getByLabelText('Numéro de la facture 2'), 'FAC-001');
    await user.type(screen.getByLabelText('Montant de la facture 1'), '100');
    await user.type(screen.getByLabelText('Montant de la facture 2'), '200');
    await user.click(screen.getByTestId('tp-enregistrer'));
    await screen.findAllByText(/Numéro « FAC-001 » déjà utilisé/);
    expect(screen.getAllByText(/Numéro « FAC-001 » déjà utilisé/).length).toBeGreaterThan(0);
  });
});

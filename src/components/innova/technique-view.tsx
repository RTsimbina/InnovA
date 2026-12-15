'use client';

/**
 * Vue Service Technique — conteneur des OUTILS MÉTIER du service technique.
 *
 * Refonte des espaces de travail (cahier des charges 2026-12) :
 *  - la FILE DE TRAVAIL (dossiers à traiter / dispatching / retours) a
 *    déménagé dans « Mon tableau de bord » — elle n'apparaît plus ici ;
 *  - le tableau de bord secondaire du service (KPI, répartition, performance
 *    gestionnaires) est supprimé : les mêmes informations existent dans le
 *    module « KPI – Performance Collaborateurs » et la vue Direction ;
 *  - l'onglet « Calcul du Ticket Modérateur » est SUPPRIMÉ (audit 2026-12,
 *    nettoyage §17) : doublon exact du simulateur d'actes de la vue
 *    Contrôle Santé (même endpoint /api/sante/simuler-acte, même moteur) —
 *    une seule surface de simulation est conservée ;
 *  - restent ici les fonctionnalités RÉELLEMENT DISTINCTES (cahier §5) :
 *    Sociétés & Barèmes, Import ISA, Exclusions / Dépassements de plafond.
 *
 * Découpée en Vague 3 (comportement inchangé) :
 * - Les hooks (état) restent appelés ICI : Radix démonte le contenu des
 *   onglets inactifs, l'état doit donc vivre au niveau du conteneur.
 * - Les onglets sont des présentateurs purs dans ./technique/.
 */

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Building2,
  Upload,
  ShieldAlert,
} from 'lucide-react';

import { useSocietesBaremes } from './technique/use-societes-baremes';
import { useImportISA } from './technique/use-import-isa';
import { useExclusions } from './technique/use-exclusions';
import { useOngletUrl } from '@/lib/use-url-state';
import SocietesBaremesTab from './technique/societes-baremes-tab';
import ImportISATab from './technique/import-isa-tab';
import ExclusionsTab from './technique/exclusions-tab';

/** Onglets de la vue, adressables par URL : /?vue=technique&onglet=<key> */
const ONGLETS_TECHNIQUE = ['societes', 'import', 'exclusions'] as const;

export default function TechniqueView() {
  // ─── Etat des onglets (hooks conteneur) ───
  // L'onglet actif vit dans l'URL (/?vue=technique&onglet=societes) :
  // restauré après actualisation, partagé par lien.
  const [onglet, setOnglet] = useOngletUrl(ONGLETS_TECHNIQUE, 'societes');
  const societesBaremes = useSocietesBaremes();
  const importISA = useImportISA();
  const exclusions = useExclusions();

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Outils métier du service technique. La liste des dossiers à traiter se
        trouve dans « Mon tableau de bord » ; la simulation d&apos;actes
        (ticket modérateur) se trouve dans « Contrôle Santé ».
      </p>

      <Tabs value={onglet} onValueChange={setOnglet} className="w-full">
        <TabsList>
          <TabsTrigger value="societes" className="gap-1.5">
            <Building2 className="h-4 w-4" />
            <span className="hidden sm:inline">Sociétés &amp; Barèmes</span>
            <span className="sm:hidden">Sociétés</span>
          </TabsTrigger>
          <TabsTrigger value="import" className="gap-1.5">
            <Upload className="h-4 w-4" />
            <span className="hidden sm:inline">Import ISA</span>
            <span className="sm:hidden">Import</span>
          </TabsTrigger>
          <TabsTrigger value="exclusions" className="gap-1.5">
            <ShieldAlert className="h-4 w-4" />
            <span className="hidden sm:inline">Exclusions / Dépassements</span>
            <span className="sm:hidden">Exclusions</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="societes">
          <SocietesBaremesTab state={societesBaremes} />
        </TabsContent>

        <TabsContent value="import">
          <ImportISATab state={importISA} />
        </TabsContent>

        <TabsContent value="exclusions">
          <ExclusionsTab state={exclusions} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

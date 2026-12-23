#!/usr/bin/env bash
# e2e-mobile-portails.sh — E2E navigateur des 3 portails externes (limitations A et D).
# ─────────────────────────────────────────────────────────────────────────────
# Parcours réels : connexion UI par portail → tous les onglets à 320 px →
# matrice de viewports en rechargement à froid (320/375/390/430/768/1280) →
# captures d'écran. Le débordement est mesuré sur documentElement
# (scrollWidth > clientWidth + 1 px de tolérance).
#
# Prérequis : serveur de recette démarré sur $PORT, agent-browser installé.
# Comptes : données de RECETTE uniquement (mots de passe de démonstration).
# Sortie : download/captures-4-limitations/*.png + e2e-mobile-resultats.json.
#
# Usage : bash scripts/e2e-mobile-portails.sh [port]
set -u
PORT="${1:-3000}"
BASE="http://localhost:${PORT}"
OUT="${OUT_DIR:-/home/z/my-project/download/captures-4-limitations}"
RES="${RES_JSON:-/home/z/my-project/download/e2e-mobile-resultats.json}"
LIGNES="$(mktemp)"
mkdir -p "$OUT"

AB="agent-browser"
$AB cookies clear >/dev/null 2>&1 || true

# Log : console + fichier de bilan (lu par le résumé JSON final).
log() { echo "$1" | tee -a "$LIGNES" >/dev/stderr; }

mesure() {
  $AB eval "JSON.stringify({over:document.documentElement.scrollWidth>document.documentElement.clientWidth+1, sw:document.documentElement.scrollWidth})" 2>/dev/null
}

# La sortie de `eval` échappe les guillemets : {\"over\":false,...}
sans_debordement() { case "$1" in *'over\":false'*) return 0 ;; *) return 1 ;; esac; }

parcours_portail() {
  local nom="$1" email="$2" mdp="$3" url="$4" url_attendue="$5"
  shift 5
  local tabs=("$@")
  echo "── PORTAIL $nom ──"
  $AB cookies clear >/dev/null 2>&1
  $AB open "$BASE/login" >/dev/null 2>&1
  $AB wait --load networkidle >/dev/null 2>&1
  $AB find first "input[type=email]" fill "$email" >/dev/null 2>&1
  $AB find first "input[type=password]" fill "$mdp" >/dev/null 2>&1
  $AB find role button click --name "Se connecter" >/dev/null 2>&1
  $AB wait --load networkidle >/dev/null 2>&1
  local url_obtenue
  url_obtenue="$($AB get url 2>/dev/null | tail -1)"
  if [[ "$url_obtenue" == *"$url_attendue"* ]]; then
    log "PASS|login|$nom|→ $url_obtenue"
  else
    log "FAIL|login|$nom|URL=$url_obtenue attendu=*$url_attendue*"
    return 0
  fi
  # Tous les onglets à 320 px (charge froide d'abord)
  $AB set viewport 320 800 >/dev/null 2>&1
  $AB reload >/dev/null 2>&1
  $AB wait --load networkidle >/dev/null 2>&1
  $AB wait 1200 >/dev/null 2>&1
  for t in "${tabs[@]}"; do
    $AB find role tab click --name "$t" >/dev/null 2>&1
    $AB wait 1000 >/dev/null 2>&1
    local m
    m="$(mesure)"
    if sans_debordement "$m"; then
      log "PASS|onglet|$nom : $t @320|$m"
    else
      log "FAIL|onglet|$nom : $t @320|$m"
    fi
  done
  # Matrice de viewports en rechargement à froid (onglet principal)
  $AB find role tab click --name "${tabs[0]}" >/dev/null 2>&1
  for v in 320 375 390 430 768 1280; do
    $AB set viewport "$v" 800 >/dev/null 2>&1
    $AB reload >/dev/null 2>&1
    $AB wait --load networkidle >/dev/null 2>&1
    $AB wait 1200 >/dev/null 2>&1
    local m2
    m2="$(mesure)"
    if sans_debordement "$m2"; then
      log "PASS|viewport|$nom @${v}px|$m2"
    else
      log "FAIL|viewport|$nom @${v}px|$m2"
    fi
  done
  # Captures : 320, 375, 1280
  $AB set viewport 320 800 >/dev/null 2>&1
  $AB screenshot "$OUT/portail-$(echo "$nom" | tr 'A-Z' 'a-z')-320.png" >/dev/null 2>&1
  $AB set viewport 375 800 >/dev/null 2>&1
  $AB screenshot "$OUT/portail-$(echo "$nom" | tr 'A-Z' 'a-z')-375.png" >/dev/null 2>&1
  $AB set viewport 1280 900 >/dev/null 2>&1
  $AB screenshot "$OUT/portail-$(echo "$nom" | tr 'A-Z' 'a-z')-1280.png" >/dev/null 2>&1
  log "PASS|captures|$nom|3 captures enregistrées"
}

parcours_portail "ASSURE" "portail.sanlam@innova.mg" "Contact@2026" \
  "$BASE/portail" "/portail" \
  "Mes dossiers" "Ma famille" "Mes garanties" "Contrats" "Assistant IA"

parcours_portail "ENTREPRISE" "contact.telma@telma.mg" "Contact@2026" \
  "$BASE/portail" "/portail" \
  "Dossiers" "Assurés" "Contrats" "Assistant IA"

parcours_portail "PRESTATAIRE" "contact@clinique-saintemarie.mg" "Contact@2026" \
  "$BASE/portail-prestataire" "/portail-prestataire" \
  "Tableau de bord" "Barèmes" "Actes médicaux" "Assurés" "Factures / Règlements" "Assistant IA"

# ─── Bilan + JSON ──
cp "$LIGNES" /tmp/e2e-mobile-lignes.txt 2>/dev/null || true
{
  echo "── BILAN ──"
  grep -c "^PASS" "$LIGNES" | xargs -I{} echo "PASS: {}"
  grep -c "^FAIL" "$LIGNES" | xargs -I{} echo "FAIL: {}"
  grep "^FAIL" "$LIGNES" || true
} | tee /dev/stderr | node -e '
const fs = require("fs");
const lignes = fs.readFileSync(process.argv[1], "utf8").trim().split("\n").filter(l => l.startsWith("PASS|") || l.startsWith("FAIL|"));
const resultats = lignes.map(l => { const [statut, type, cible, detail] = l.split("|"); return { statut, type, cible, detail }; });
const echecs = resultats.filter(r => r.statut === "FAIL");
fs.writeFileSync(process.argv[2], JSON.stringify({ date: new Date().toISOString(), total: resultats.length, passes: resultats.length - echecs.length, echecs: echecs.length, resultats }, null, 2));
console.log(`JSON écrit : ${process.argv[2]} (${resultats.length - echecs.length}/${resultats.length} PASS)`);
process.exit(echecs.length === 0 ? 0 : 1);
' "$LIGNES" "$RES"
RC=$?
rm -f "$LIGNES"
exit $RC

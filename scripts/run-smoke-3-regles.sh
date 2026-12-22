#!/bin/bash
# run-smoke-3-regles.sh — serveur de recette + smoke HTTP des 3 règles en un appel.
set -u
cd /home/z/my-project/Suivi-Sante

PORT=3112
# Nettoyer tout serveur résiduel sur le port
pkill -f "next start" 2>/dev/null || true
sleep 1

DATABASE_URL="postgresql://recette:recette@127.0.0.1:5433/suivi_recette" \
NEXTAUTH_SECRET="recette-local-secret" \
NEXTAUTH_URL="http://127.0.0.1:${PORT}" \
./node_modules/.bin/next start -p ${PORT} -H 127.0.0.1 > /tmp/next-smoke.log 2>&1 &
SRV=$!

code=000
for i in $(seq 1 40); do
  sleep 1
  code=$(curl -s -o /dev/null -w "%{http_code}" -m 3 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null)
  [ "$code" = "200" ] && break
done
echo "health=${code}"

timeout 180 node scripts/smoke-3-regles.mjs 2>&1
SMOKE=$?

kill ${SRV} 2>/dev/null
wait ${SRV} 2>/dev/null
echo "EXIT_SMOKE=${SMOKE}"

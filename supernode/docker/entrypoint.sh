#!/bin/sh
# Entrada do container do supernó Onyx.
#  1. Na primeira vez, copia as chaves geradas pelo `npm run create-supernode` (pasta ./chaves, montada só leitura em
#     /seed) para o volume de dados. Depois disso, o volume é a fonte: as chaves de /seed não sobrescrevem nada.
#  2. Ajusta dono e permissões (o Tor recusa a pasta do Onion Service se ela for aberta demais).
#  3. Roda o supernó como o usuário "node", sem root.
set -eu

if [ -f /seed/identity.json ]; then
  if [ ! -f /data/identity.json ]; then
    cp -R /seed/. /data/
    echo "[onyx] chaves importadas de /seed para o volume de dados"
  elif ! cmp -s /seed/identity.json /data/identity.json; then
    echo "[onyx] AVISO: o volume de dados já tem OUTRA identidade; as chaves de /seed foram ignoradas" >&2
  fi
fi

chown -R node:node /data
chmod 700 /data
if [ -d /data/tor ]; then chmod 700 /data/tor; fi
if [ -d /data/tor/hs ]; then
  chmod 700 /data/tor/hs
  chmod 600 /data/tor/hs/*
fi
if [ -f /data/identity.json ]; then chmod 600 /data/identity.json; fi

cd /app
exec setpriv --reuid=node --regid=node --init-groups -- \
  node --disable-warning=ExperimentalWarning --import tsx src/main.ts

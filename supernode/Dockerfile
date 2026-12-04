# Supernó Onyx: Node 22 + Tor (Debian). Funciona em amd64 e arm64 (ex.: Oracle Ampere, Raspberry Pi).
#
#   docker build -t onyx-supernode .
#   docker run -d --name onyx -v onyx-dados:/data --restart unless-stopped onyx-supernode
#
# O jeito recomendado é `npm run create-supernode`, que gera uma pasta pronta (chaves, .env, docker-compose.yml).
# Não precisa abrir porta nenhuma: o supernó é um Onion Service e só faz conexões de saída.
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends tor ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
COPY scripts/admin.ts ./scripts/admin.ts
COPY docker/entrypoint.sh /entrypoint.sh
# (o arquivo pode chegar com CRLF de um checkout no Windows)
RUN sed -i 's/\r$//' /entrypoint.sh && chmod 755 /entrypoint.sh && mkdir -p /data && chown node:node /data

ENV NODE_ENV=production \
    DATA_DIR=/data \
    TOR_MODE=spawn \
    TOR_BIN=/usr/bin/tor \
    PORT=7070 \
    ADMIN_PORT=7071
VOLUME /data

# Saudável = o servidor responde E o Tor terminou de subir (o bootstrap pode levar alguns minutos na 1ª vez).
HEALTHCHECK --interval=60s --timeout=15s --start-period=300s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||7070)+'/health').then(r=>r.json()).then(j=>process.exit(j.ok&&j.tor==='pronto'?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/entrypoint.sh"]

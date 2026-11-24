# 0008 — Modelo social

**Status:** aceita · 2026-11-23

- **Seguidores** (modelo Instagram/Twitter), sem grupos/comunidades por ora.
- **Contas públicas ou privadas.** Privada: seguir exige aprovação.
- **Posts** são assinados pelo autor e servidos pelo **nó do autor**. Distribuição:
  - *push* para seguidores online; o resto busca depois;
  - cópias em cache nos seguidores e no supernó para disponibilidade;
  - supernó agrega o feed quando online; offline, o feed vem do cache e de buscas diretas (mais lento).
- **Posts privados** são cifrados com chave de grupo (*sender keys*) entregue só aos seguidores aprovados; a chave
  gira quando alguém deixa de seguir/é removido.
- Moderação: bloquear/silenciar no cliente; denúncia e lista de bloqueio no supernó.
- Limite conhecido: puxar posts de centenas de perfis via Tor é lento; o supernó é a otimização.

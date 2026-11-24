# 0003 — Identidade e usernames

**Status:** aceita · 2026-11-23

## Requisitos do proprietário
Usernames **globalmente únicos**, **imutáveis** (o usuário deve ser avisado com clareza), com checagem de
disponibilidade na criação.

## Problema
Nomes legíveis + únicos globalmente + sem autoridade central é o "triângulo de Zooko": só se resolve com consenso
(blockchain) ou com uma autoridade. DHT pura sofre ataques Sybil e corridas de registro.

## Decisão
1. **Identidade = par de chaves Ed25519** (chave raiz, derivada da frase de recuperação — ver 0009).
2. **Cartório de nomes** no supernó (0004): verifica disponibilidade e emite um **certificado de nome**:
   `{username, identityPubKey, issuedAt, logIndex}` assinado pela chave do cartório.
3. **Log de transparência** (append-only, árvore de Merkle, no estilo Certificate Transparency). Cada certificado
   inclui prova de inclusão. Clientes e nós guardam o *tree head* assinado e conferem consistência: se o cartório
   emitir o mesmo nome duas vezes, isso fica **provável e detectável**.
4. A **chave pública do cartório** vem embutida no app. Certificados se verificam **offline**.
5. **Declaração de localização** (separada e mutável): `{identityPubKey, devices[{deviceKey, onion}], mailboxes[], seq,
   expiresAt}` assinada pela identidade. Número de sequência crescente impede *rollback*.
6. **Resolução de `@nome`**, em ordem: cache local → supernó (se online) → pares conhecidos que guardam
   certificados e declarações (fofoca) → link/QR compartilhado (contém certificado + declaração).
7. Regras do nome: `[a-z0-9_]{3,20}`, minúsculas, normalização Unicode recusada (só ASCII) para evitar homógrafos.

## Consequências
- **Criar conta exige o supernó online** (uma única vez, já que o nome é imutável). Explicar isso no onboarding.
- Todo o resto (resolver nomes já emitidos, conversar, publicar) funciona com o supernó offline.
- O operador do cartório pode **recusar** registros (censura de nomes), mas não pode **falsificar** sem ser detectado.
- Futuro: cartórios federados ou espelhos do log para reduzir dependência.

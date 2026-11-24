# Fase 0 — Prova de viabilidade (Tor em Android real)

## Objetivo
Dois Androids reais, cada um com seu próprio Onion Service, trocando mensagens por WebSocket sobre Tor — e medir
tempo de inicialização, latência, estabilidade e consumo.

## O que já existe
- Módulo nativo `app/modules/onyx-tor` (Kotlin): Tor embutido, Onion Service com chave persistente (Keystore),
  servidor WebSocket local e cliente via SOCKS. Protocolo provisório descrito em `PeerLink.kt`.
- Tela **Laboratório Tor** (Perfil → Laboratório, ou Mensagens → Abrir laboratório).

## Como instalar nos celulares (sem cabo)
1. Uma vez: `npm install -g eas-cli` e `eas login` (conta Expo gratuita).
2. Em `app/`: `eas build --platform android --profile development` (na primeira vez, `eas init` vincula o projeto).
3. Ao terminar, o EAS mostra um **link/QR code**. Abra nos dois celulares e instale o APK (permita "instalar apps
   desconhecidos").
4. No PC: `npm start` em `app/`. No celular, abra o app Onyx e escaneie o QR do terminal (mesma rede Wi-Fi).
5. Mudou Kotlin/dependência nativa? Repita o passo 2. Mudou só TS/TSX? Basta recarregar.

> Alternativa local (sem EAS): `npm run android` com o celular pareado via `adb pair` por Wi-Fi (Android 11+).

## Roteiro de teste
1. Nos dois aparelhos: Laboratório → **Iniciar nó**. Anote o tempo até "Nó ativo" (aparece no detalhe).
2. Copie o endereço `.onion` do aparelho A e mande para o B (ex.: por um mensageiro qualquer).
3. No B, cole o endereço de A e envie mensagens. Anote o tempo de conexão e o **RTT** de cada mensagem.
4. Responda de A para B (A precisa colar o `.onion` de B).
5. Feche e reabra o app: o `.onion` deve ser **o mesmo**.
6. Teste com Wi-Fi e com dados móveis; teste trocando de rede no meio.
7. Deixe o nó ligado 1 h com a tela apagada e verifique se ainda recebe (esperado: **não** com app em segundo plano
   por muito tempo — isso motiva o Foreground Service).

## Planilha de medições
| Medida | Aparelho A | Aparelho B |
|---|---|---|
| Modelo / Android | | |
| 1º bootstrap do Tor (s) | | |
| Bootstraps seguintes (s) | | |
| Conexão a um .onion (s) | | |
| RTT médio de mensagem (s) | | |
| Bateria em 1 h com nó ligado (%) | | |
| Memória do app (MB) | | |
| Recebe com app em 2º plano após 5 min / 30 min? | | |

## Resultados

### Rodada 1 — 2026-11-23 (Galaxy S24+ e Redmi Note 8 Pro)
- S24+ → Redmi: 8–15 s para conectar e entregar a 1ª mensagem.
- Redmi → S24+: **109 s** na 1ª mensagem.
- Mensagens seguintes nos dois sentidos: < 0,8 s de RTT (circuito reaproveitado).
- `.onion` estável depois de fechar e reabrir o app ✔.
- Problemas: conteúdo sob a barra do sistema; estado do laboratório se perdia ao sair da tela.
- Ajustes para a rodada 2: "Nó ativo" só com bootstrap do Tor em 100%; log de eventos de descritor onion
  (`RECEIVED`/`FAILED`/`UPLOADED`); conexão aberta assim que um `.onion` válido é informado (aquecimento);
  estado do laboratório num store global; último `.onion` persistido; safe areas corrigidas.

## Limitações conhecidas (propositais na Fase 0)
- Sem E2EE e sem autenticação do remetente (campo `from` é só alegação).
- Mensagens só em memória.
- Nó para quando o Android mata o processo do app.

# Fase 1 — Identidade e conexão

Detalhes técnicos: [ADR 0011](decisions/0011-identidade-fase-1.md).

## O que entrou
- Onboarding: criar identidade (nome + frase de 24 palavras + confirmação de 3 palavras) ou restaurar pela frase.
- Nó inicia sozinho quando há identidade (com o app aberto).
- **Meu cartão:** QR code assinado com chave raiz, chave do aparelho, `.onion` e nome.
- **Adicionar contato:** escanear QR ou colar o cartão; assinatura verificada antes de salvar (SQLite).
- **Conversas:** lista de contatos + chat com handshake autenticado, estado da conexão e reenvio de falhas.
- Rede: sessão bidirecional, timeout 45 s com até 3 tentativas, aquecimento ao abrir a conversa.
- Diagnóstico do nó (antigo laboratório): status, progresso do bootstrap, eventos de descritor, log copiável.

## Roteiro de teste (dois aparelhos)
1. Instale o APK novo nos dois (o build anterior não tem as funções de identidade).
2. Em cada um: criar identidade. Anote a frase de verdade (ou use uma descartável só para teste).
3. A: Conversas → ícone de pessoa (Meu cartão). B: Conversas → **+** → Escanear QR.
   Basta um lado escanear: quando B mandar mensagem, A recebe um **pedido de mensagem** (identidade já verificada
   pelo handshake) e pode aceitar, bloquear ou simplesmente responder (responder = aceitar).
4. Confira que a impressão digital mostrada ao adicionar bate com a do "Meu cartão" do outro.
5. Abra a conversa nos dois e troque mensagens nos **dois sentidos**. Anote:
   - tempo até "conectado · identidade verificada";
   - tempo da 1ª mensagem do Redmi → S24+ (antes: 109 s / timeout).
6. Feche o app de um lado e mande mensagem do outro: deve aparecer "tentando de novo…" e depois "falhou";
   reabra o app e toque na mensagem para reenviar.
7. Restauração: em um aparelho, Perfil → Apagar identidade → restaurar com a frase. A impressão digital deve ser a
   **mesma**. (O contato do outro lado atualiza o `.onion` sozinho quando você se conectar a ele — mas ele só tem o
   seu `.onion` antigo, então nesse teste é ele quem precisa escanear seu cartão novo, ou você inicia a conversa.)

## Fora do escopo desta fase
@username e busca (Fase 3), E2EE e histórico persistente (Fase 2), mensagens offline (Fase 4),
execução em segundo plano (ADR 0007).

# 0004 — Supernó opcional (Onyx-Backend)

**Status:** aceita · 2026-11-23

## Decisão
- O "servidor central" é um **supernó**: fala o **mesmo protocolo** dos celulares e adiciona serviços de otimização:
  cartório de nomes + log de transparência (0003), busca de usuários e posts públicos, cache de posts, agregação de
  feed e mailbox sempre disponível (0006).
- **O app deve funcionar com o supernó offline.** Ele é otimização, não dependência — exceto o registro de novos
  usernames (0003).
- Linguagem: **TypeScript (Node.js)**, em `../Onyx-Backend`. O protocolo fica implementado duas vezes (Kotlin no
  celular, TS aqui). Mitigação: especificação escrita em `docs/protocolo/` + **vetores de teste compartilhados**
  que as duas implementações precisam passar.
- Exposto **apenas como Onion Service** (não precisa de IP público nem domínio).

## Onde hospedar
| Opção | Serve? | Observação |
|---|---|---|
| AWS Lambda | **Não** | Função efêmera (máx. 15 min), sem processo persistente nem conexões TCP de entrada. O supernó precisa de um processo `tor` sempre ligado mantendo o Onion Service publicado. |
| Máquina local / Raspberry Pi | Sim | Custo zero; funciona atrás de NAT (Onion Service não precisa de porta aberta). Disponibilidade = da sua casa. |
| VPS pequena (Hetzner, Oracle Cloud Free Tier, AWS Lightsail/EC2 t4g) | **Recomendado** | 1 vCPU / 1 GB basta no início. Oracle Free Tier e o free tier de 12 meses da AWS custam zero. |

Entrega via Docker Compose (`supernode` + `tor`), para mover entre máquinas sem retrabalho.

## Consequências
- Um ponto de confiança para nomes (mitigado pelo log de transparência).
- Moderação: o operador responde pelo que indexa/serve; o supernó terá denúncia e lista de bloqueio.

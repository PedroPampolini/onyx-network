# 0009 — Recuperação de conta e múltiplos dispositivos

**Status:** aceita · 2026-11-23

- **Frase de recuperação de 24 palavras** (BIP-39) gera a chave raiz da identidade. Mostrada uma vez na criação, com
  confirmação. Sem ela e sem outro aparelho vinculado, **a conta não pode ser recuperada** — e o app diz isso.
- Não é preciso servidor para recuperar a **identidade**. Para recuperar **dados** (seguidos, posts, conversas):
  backup cifrado no aparelho com chave derivada da frase, guardado no supernó e/ou exportado em arquivo. O supernó não
  consegue ler o backup.
- **Múltiplos dispositivos:** a chave raiz assina uma chave por aparelho; cada aparelho tem seu próprio `.onion`.
  Vincular aparelho novo por QR code a partir de um já vinculado. Revogação publicada na declaração (0003).
- Trocar de celular = restaurar pela frase ou vincular pelo aparelho antigo.

# Design system — Obsidian

Origem: das três direções exploradas (A Obsidian, B Terminal, C Monolito — mockups privados em
https://claude.ai/artifact/5eQxhiNN4Lko2GZMbYitXm), o proprietário escolheu **A — Obsidian**, com tema escuro
padrão e tema claro ([ADR 0010](decisions/0010-design-system-obsidian.md)).

Código: `app/src/design-system/`. Importe tudo de um lugar só:

```ts
import { Button, Card, Text, useTheme } from '../design-system';
```

## Camadas

| Arquivo | Papel |
|---|---|
| `tokens.ts` | Primitivos: escala neutra (`neutral`), espaçamento (`space`, base 4), raios (`radius`), fontes e escala tipográfica (`typeScale`). |
| `themes.ts` | Tema **semântico** (`background`, `surface`, `text`, `primary`, `bubbleOut`…) em `darkTheme` e `lightTheme`. |
| `ThemeProvider.tsx` | Contexto do tema. Preferência `dark` (padrão) · `light` · `system`, persistida em `expo-sqlite/kv-store`. |
| `components/` | Componentes. Só leem cores do tema semântico. |

**Regra:** componente nunca usa hex direto nem `neutral[...]` — só `theme.color.*`. Assim os dois temas funcionam sem `if`.

## Componentes

| Componente | Uso |
|---|---|
| `Text` | `variant` (wordmark, title, heading, body, bodyStrong, label, caption, micro, mono) e `tone` (default, secondary, muted, inverse, danger). |
| `Icon` | Ícones de traço fino em SVG. Para adicionar, inclua o nome em `IconName` e o desenho em `render()`. |
| `Button` | `primary` (branco no escuro / preto no claro), `secondary`, `ghost`; `icon`, `loading`. Altura mínima 48. |
| `IconButton` | `outline`, `solid`, `active`, `plain`. Exige `accessibilityLabel`. |
| `Card`, `Divider`, `GridPlaceholder` | Superfícies. |
| `Avatar`, `StatusDot`, `Pill` | Identidade e estado ("Nó ativo", "assinado"). |
| `Input` | Campo em pílula ou caixa, opção `mono` para endereços. |
| `MessageBubble`, `SystemNotice` | Conversa, com estados de entrega de [0006](decisions/0006-mensagens-offline.md). |
| `SegmentedTabs`, `FloatingTabBar`, `ScreenHeader` | Navegação. |
| `Screen` | Estrutura da tela: safe area, status bar conforme o tema, rolagem, espaço para a barra flutuante. |

Catálogo vivo no app: **Perfil → Catálogo do design system** (troque o tema em Perfil → Aparência para revisar os dois).

## Acessibilidade
- Alvos de toque ≥ 44 px; botões só com ícone sempre com `accessibilityLabel`.
- Contraste: texto `muted` (#8A8A8A sobre #000, #5E5E5E sobre #FAFAFA) passa 4.5:1.

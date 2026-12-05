/**
 * Página da raiz do .onion (GET /): quem abrir o endereço de um supernó no Tor Browser vê o que é o Onyx e onde
 * baixar o app. Sem JavaScript e sem nada externo (funciona no Tor Browser em "Mais seguro"): a logo é um SVG
 * desenhado aqui e a animação é só CSS. Nada sobre usuários; só o nome do supernó.
 */
export const REPO_URL = 'https://github.com/PedroPampolini/onyx-network';
// /releases (não /releases/latest): as versões 0.x saem como pre-release, e "latest" ignora pre-releases.
export const DOWNLOAD_URL = `${REPO_URL}/releases`;

/** Cabeçalhos da página: nada de script, imagem, formulário ou moldura; nenhum referer para o GitHub. */
export const LANDING_HEADERS = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/*
 * Logo: o hexágono lapidado do ícone do app (app/assets/icon.png), em vetor. Contorno, 6 arestas internas e a mesa
 * (hexágono do centro). Coordenadas no mesmo quadro de 1024 do ícone.
 */
const OUT = [
  [512, 172],
  [806, 342],
  [806, 682],
  [512, 852],
  [218, 682],
  [218, 342],
];
const IN = [
  [512, 382],
  [624, 447],
  [624, 577],
  [512, 642],
  [400, 577],
  [400, 447],
];
const pts = (p: number[][]) => p.map(([x, y]) => `${x},${y}`).join(' ');
// Arestas: barras retas do vértice da mesa ao vértice da borda; as pontas ficam escondidas sob a borda e a mesa.
const spokes = IN.map(([x, y], i) => `<line class="spoke" style="animation-delay:${(0.75 + i * 0.08).toFixed(2)}s" x1="${x}" y1="${y}" x2="${OUT[i][0]}" y2="${OUT[i][1]}"/>`).join('');
// Borda animada: o traço começa no meio do lado direito (emenda num trecho reto, nunca num vértice).
const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const RING = [mid(OUT[1], OUT[2]), OUT[2], OUT[3], OUT[4], OUT[5], OUT[0], OUT[1], mid(OUT[1], OUT[2])];
const ringPath = 'M' + RING.map(([x, y]) => `${x},${y}`).join(' L') + 'Z';

export function landingPage(nodeName: string): string {
  const name = esc(nodeName);
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Onyx</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; background: radial-gradient(ellipse at 50% 35%, #15171c 0%, #08090b 60%); color: #e8e9ec;
    font: 16px/1.5 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; }
  main { text-align: center; padding: 32px 20px; max-width: 520px; }
  .logo { width: 168px; height: 168px; margin: 0 auto 18px; filter: drop-shadow(0 0 18px rgba(255,255,255,.10)); }
  .logo svg { width: 100%; height: 100%; overflow: visible; }
  .edge { fill: none; stroke: #fff; stroke-width: 44; stroke-linejoin: round; stroke-linecap: round; stroke-dasharray: 2100; stroke-dashoffset: 2100;
    animation: draw 1.4s cubic-bezier(.6,.1,.2,1) forwards; }
  /* Depois de desenhada, a borda vira um hexágono sólido (sem emenda nenhuma). */
  .ring { fill: none; stroke: #fff; stroke-width: 44; stroke-linejoin: round; opacity: 0; animation: fade .2s linear 1.35s forwards; }
  .spoke { stroke: #fff; stroke-width: 30; stroke-linecap: butt; opacity: 0; animation: fade .45s ease-out forwards; }
  .table { fill: #fff; transform-origin: 512px 512px; transform: scale(0); animation: pop .6s cubic-bezier(.3,1.5,.5,1) 1.25s forwards, breathe 4s ease-in-out 2.2s infinite; }
  .sheen { fill: url(#sh); mix-blend-mode: overlay; transform: translateX(-700px); animation: sheen 6s ease-in-out 2.4s infinite; }
  h1 { font-size: 44px; letter-spacing: .32em; margin: 0 0 4px; padding-left: .32em; font-weight: 600; opacity: 0; animation: rise .7s ease-out 1.5s forwards; }
  .tag { color: #a3a8b3; margin: 0 0 28px; opacity: 0; animation: rise .7s ease-out 1.7s forwards; }
  .cta { opacity: 0; animation: rise .7s ease-out 1.9s forwards; }
  a.btn { display: inline-block; background: #fff; color: #0b0c0f; text-decoration: none; font-weight: 600; padding: 12px 26px; border-radius: 999px; }
  a.btn:hover { background: #dfe2e7; }
  a.btn:focus-visible, a.src:focus-visible { outline: 2px solid #8ab4ff; outline-offset: 3px; }
  .url { display: block; margin-top: 10px; font: 12px ui-monospace, Consolas, monospace; color: #7d8390; word-break: break-all; }
  a.src { color: #a3a8b3; font-size: 14px; display: inline-block; margin-top: 14px; }
  footer { margin-top: 40px; font-size: 12px; color: #6b707b; opacity: 0; animation: rise .7s ease-out 2.1s forwards; }
  footer a { color: #8b909c; }
  @keyframes draw { to { stroke-dashoffset: 0; } }
  @keyframes fade { to { opacity: 1; } }
  @keyframes pop { to { transform: scale(1); } }
  @keyframes breathe { 0%, 100% { opacity: 1; } 50% { opacity: .86; } }
  @keyframes sheen { 0% { transform: translateX(-700px); } 45%, 100% { transform: translateX(700px); } }
  @keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) {
    .edge, .ring, .spoke, .table, h1, .tag, .cta, footer { animation: none; opacity: 1; transform: none; stroke-dashoffset: 0; }
    .sheen { display: none; }
  }
</style>
</head>
<body>
<main>
  <div class="logo" role="img" aria-label="Logo do Onyx">
    <svg viewBox="180 140 664 744" aria-hidden="true">
      <defs>
        <linearGradient id="sh" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
        </linearGradient>
        <clipPath id="cut"><polygon points="${pts(OUT)}"/></clipPath>
      </defs>
      ${spokes}
      <path class="edge" d="${ringPath}"/>
      <polygon class="ring" points="${pts(OUT)}"/>
      <polygon class="table" points="${pts(IN)}"/>
      <g clip-path="url(#cut)"><rect class="sheen" x="200" y="120" width="260" height="800" transform="skewX(-18)"/></g>
    </svg>
  </div>
  <h1>ONYX</h1>
  <p class="tag">Rede social descentralizada, sobre Tor.<br>Sem servidor central, sem anúncios, cifrada de ponta a ponta.</p>
  <div class="cta">
    <a class="btn" href="${DOWNLOAD_URL}" rel="noreferrer noopener">Baixar o app (Android)</a>
    <span class="url">${DOWNLOAD_URL}</span>
    <a class="src" href="${REPO_URL}" rel="noreferrer noopener">Código-fonte no GitHub</a>
  </div>
  <footer>Este endereço é um supernó da rede Onyx (${name}). Ele conversa com o app; pelo navegador, só esta página.
    · <a href="/health">estado</a></footer>
</main>
</body>
</html>`;
}

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { config } from '../src/config.ts';

/**
 * Comandos de administração do supernó que está rodando NESTA máquina (ou neste container):
 *   npm run admin -- peers
 *   npm run admin -- status
 *   npm run admin -- ajuda
 * No Docker: docker compose exec supernode npm run admin -- peers
 * Usa o admin.json que o supernó grava em DATA_DIR (porta local + token).
 */
const file = join(config.dataDir, 'admin.json');
if (!existsSync(file)) {
  console.error(`Não achei ${file}. O supernó está rodando? (e o ADMIN_PORT não está em -1?)`);
  process.exit(1);
}
const a = JSON.parse(readFileSync(file, 'utf8')) as { port: number; token: string };
const line = process.argv.slice(2).join(' ').trim() || 'ajuda';
const headers = { 'x-admin-token': a.token, 'content-type': 'application/json' };
try {
  if (line === 'status') {
    const r = await fetch(`http://127.0.0.1:${a.port}/status`, { headers });
    console.log(JSON.stringify(await r.json(), null, 2));
  } else {
    const r = await fetch(`http://127.0.0.1:${a.port}/cmd`, { method: 'POST', headers, body: JSON.stringify({ line }) });
    console.log(((await r.json()) as { text: string }).text);
  }
} catch (e) {
  console.error(`O supernó não respondeu em 127.0.0.1:${a.port} (${(e as Error).message}).`);
  process.exit(1);
}

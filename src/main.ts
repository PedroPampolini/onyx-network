import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { config } from './config.ts';
import { loadOrCreateKeys } from './identity.ts';
import { log } from './log.ts';
import { encodeCard, issueCard, type IdentityCard } from './protocol/card.ts';
import { Backups } from './backup/backup.ts';
import { Mailbox } from './mailbox/mailbox.ts';
import { Registry } from './registry/registry.ts';
import { startServer } from './server.ts';
import { startTor } from './tor.ts';

mkdirSync(config.dataDir, { recursive: true });
const keys = loadOrCreateKeys(config.dataDir);
const db = new DatabaseSync(join(config.dataDir, 'supernode.db'));
db.exec('PRAGMA journal_mode = WAL;');
const registry = new Registry(db, keys.rootSeed, keys.root);
const mailbox = new Mailbox(db);
const backups = new Backups(db);
// Limpeza de envelopes vencidos (14 dias) a cada hora.
const purge = () => {
  const n = mailbox.purgeExpired();
  if (n) log.info(`mailbox: ${n} envelope(s) vencido(s) removido(s)`);
};
purge();
setInterval(purge, 60 * 60 * 1000).unref();

let card: IdentityCard | null = null;
let cardEncoded = '';

const server = await startServer({
  port: config.port,
  registry,
  mailbox,
  backups,
  myCard: () => card!,
  myCardEncoded: () => cardEncoded,
  deviceSeed: keys.deviceSeed,
});
const localPort = (server.address() as { port: number }).port;
log.info(`servidor local em 127.0.0.1:${localPort}`);

const tor = await startTor({
  mode: config.torMode,
  torBin: config.torBin,
  dataDir: config.dataDir,
  localPort,
  hostnameFile: config.torHostnameFile,
});
card = issueCard(keys.rootSeed, Buffer.from(keys.device, 'base64url'), tor.onion, config.nodeName, Date.now());
cardEncoded = encodeCard(card);

console.log('\n================ SUPERNÓ ONYX ================');
console.log(`.onion        : ${tor.onion}.onion`);
console.log(`chave cartório: ${keys.root}`);
console.log(`usernames     : ${registry.size}`);
console.log('\nNo app (app/app.json → expo.extra.supernode):');
console.log(JSON.stringify({ onion: tor.onion, registryKey: keys.root }, null, 2));
console.log('==============================================\n');

const shutdown = () => {
  log.info('encerrando…');
  tor.stop();
  server.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  await tor.ready;
  log.info('Onion Service publicado — supernó pronto. (Ctrl+C para sair)');
} catch (e) {
  log.error(String(e));
  shutdown();
}

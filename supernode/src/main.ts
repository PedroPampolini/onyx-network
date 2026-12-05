import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { startAdmin } from './admin.ts';
import { config } from './config.ts';
import { loadOrCreateKeys } from './identity.ts';
import { log } from './log.ts';
import { encodeCard, issueCard, type IdentityCard } from './protocol/card.ts';
import { Backups } from './backup/backup.ts';
import { Cards } from './cards.ts';
import { Mailbox } from './mailbox/mailbox.ts';
import { countBand, Network, NET_PROFILES } from './net/network.ts';
import { signNodeRecord } from './net/nodeRecord.ts';
import { RecordStore } from './net/store.ts';
import { makeTransport } from './net/transport.ts';
import { ConnStats, startServer } from './server.ts';
import { startTor, type TorHandle } from './tor.ts';

const startedAt = Date.now();
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
let torReady = false;
mkdirSync(config.dataDir, { recursive: true });
const keys = loadOrCreateKeys(config.dataDir);
const db = new DatabaseSync(join(config.dataDir, 'supernode.db'));
db.exec('PRAGMA journal_mode = WAL;');
const cards = new Cards(db);
const mailbox = new Mailbox(db);
const backups = new Backups(db);
const store = new RecordStore(db);
const stats = new ConnStats();
// Limpeza de envelopes vencidos (14 dias) a cada hora.
const purge = () => {
  const n = mailbox.purgeExpired();
  if (n) log.info(`mailbox: ${n} envelope(s) vencido(s) removido(s)`);
};
purge();
setInterval(purge, 60 * 60 * 1000).unref();

let card: IdentityCard | null = null;
let cardEncoded = '';
let network: Network | null = null;
let tor: TorHandle | null = null;

const server = await startServer({
  port: config.port,
  cards,
  mailbox,
  backups,
  myCard: () => card!,
  myCardEncoded: () => cardEncoded,
  deviceSeed: keys.deviceSeed,
  net: () => network,
  stats,
  health: () => {
    const peers = network?.peerList() ?? [];
    return {
      name: config.nodeName,
      version: VERSION,
      onion: tor ? `${tor.onion}.onion` : null,
      uptimeS: Math.round((Date.now() - startedAt) / 1000),
      tor: torReady ? 'pronto' : tor ? 'iniciando' : 'desligado',
      net: { joined: network?.joinedAt != null, active: peers.filter((p) => p.state === 'ativo').length },
    };
  },
});
const localPort = (server.address() as { port: number }).port;
log.info(`servidor local em 127.0.0.1:${localPort}`);

const direct = config.netTransport === 'direct';
let socksPort = 0;
let addr: string;
if (direct) {
  addr = `127.0.0.1:${localPort}`;
  log.warn('NET_TRANSPORT=direct: sem Tor, só para testes locais');
} else {
  socksPort = config.socksPort || (await freePort());
  tor = await startTor({
    mode: config.torMode,
    torBin: config.torBin,
    dataDir: config.dataDir,
    localPort,
    hostnameFile: config.torHostnameFile,
    socksPort: config.torMode === 'spawn' ? socksPort : 0,
  });
  addr = tor.onion;
}
// No modo direto o app não conecta; o cartão usa um endereço fictício só para o handshake existir.
card = issueCard(keys.rootSeed, Buffer.from(keys.device, 'base64url'), tor ? tor.onion : 'x'.repeat(56), config.nodeName, Date.now());
cardEncoded = encodeCard(card);

const profile = NET_PROFILES[config.netProfile];
const limits = { ...profile.limits, ...(config.joinsPerWindow !== null ? { joinsPerWindow: config.joinsPerWindow } : {}) };
const transport = makeTransport({ mode: direct ? 'direct' : 'tor', socksPort, timeoutMs: profile.timing.rpcTimeoutMs });
network = new Network({
  self: signNodeRecord(keys.rootSeed, addr, config.nodeName, Date.now()),
  seed: keys.rootSeed,
  db,
  store,
  transport,
  seeds: config.seeds,
  timing: profile.timing,
  limits,
  allowDirect: direct,
  // Público (net.status, observador): pessoas só em faixa (<5, 5–19, …), nunca quem nem quantas exatamente.
  status: () => ({
    version: VERSION,
    uptimeS: Math.round((Date.now() - startedAt) / 1000),
    apps: countBand(new Set(stats.apps.values()).size),
  }),
});
const admin = await startAdmin({
  dataDir: config.dataDir,
  port: config.adminPort,
  net: network,
  store,
  stats,
  startedAt,
  transportMode: direct ? 'direct' : 'tor',
  outbound: () => transport.open(),
});

console.log('\n================ SUPERNÓ ONYX ================');
console.log(`nome          : ${network.self.name}`);
console.log(`endereço      : ${direct ? addr : `${addr}.onion`}`);
console.log(`id na rede    : ${network.selfId.toString('hex').slice(0, 16)}…  (perfil ${config.netProfile})`);
console.log(`sementes      : ${config.seeds.length ? config.seeds.map((s) => s.slice(0, 8) + '…').join(', ') : '(nenhuma: rede nova)'}`);
console.log(`chave        : ${keys.root}`);
if (tor) {
  console.log('\nNo app, como semente da rede (app/app.json → expo.extra.supernode.seeds):');
  console.log(`  "${tor.onion}"`);
}
console.log('==============================================\n');

const shutdown = () => {
  log.info('encerrando…');
  network?.stop();
  transport.close();
  tor?.stop();
  admin?.close();
  server.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  if (tor) {
    await tor.ready;
    torReady = true;
    log.info('Onion Service publicado — supernó pronto. (Ctrl+C para sair)');
  }
  network.start();
} catch (e) {
  log.error(String(e));
  shutdown();
}

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
}

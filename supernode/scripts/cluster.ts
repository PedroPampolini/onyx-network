import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';

import * as C from './cluster-lib.ts';

/**
 * npm run cluster -- <comando>
 *   up [n] [--direto]          sobe sn1..snN (padrão 6). --direto: sem Tor (só teste rápido)
 *   add [--via snX]            sobe o próximo supernó entrando por snX (padrão sn1)
 *   add --fake [--via snX]     pedido de entrada com .onion inexistente (deve ser recusado)
 *   add --flood N [--via snX]  N pedidos falsos seguidos (devem bater no limite)
 *   stop snN | start snN       derruba / religa um supernó
 *   down                       derruba todos
 *   remove snN --confirmar     para e apaga um supernó (pasta inteira)
 *   reset --confirmar          para todos e apaga a pasta cluster/
 *   status                     tabela de todos
 *   logs [snN]                 acompanha o log ao vivo (todos, com prefixo, se sem nome)
 *   seeds                      endereços dos supernós (para o app)
 *   snN <comando de admin>     ex.: sn3 peers | sn3 registros | sn3 posts <autor> | sn3 ajuda
 */
const argv = process.argv.slice(2);
const flag = (f: string) => argv.includes(f);
const opt = (f: string) => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};
const print = (s: string) => console.log(s);

async function main() {
  const [c, ...rest] = argv;
  switch (c) {
    case 'up':
      await C.up(Number(rest[0]) || 6, flag('--direto'), print);
      print('\npronto. Acompanhe: npm run cluster -- status  |  npm run painel');
      return;
    case 'add': {
      const via = opt('--via') ?? 'sn1';
      if (flag('--fake')) return print(await C.cmd(via, 'teste-join-falso 1'));
      if (opt('--flood')) return print(await C.cmd(via, `teste-join-falso ${Number(opt('--flood')) || 20}`));
      await C.add(via, print);
      return;
    }
    case 'stop':
      return print(C.stop(rest[0]) ? `${rest[0]} derrubado` : `${rest[0]} não estava rodando`);
    case 'start':
      C.start(rest[0]);
      return print(`${rest[0]} em ${(await C.waitAdmin(rest[0])).addr}`);
    case 'down':
      return print(`derrubados: ${C.down().join(', ') || '(nenhum)'}`);
    case 'reset':
      if (!flag('--confirmar')) return print('isto PARA todos e apaga cluster/ (bancos, chaves, .onion). Rode: npm run cluster -- reset --confirmar');
      await C.resetAll();
      return print('cluster parado e cluster/ apagada');
    case 'remove':
      if (!rest[0] || !flag('--confirmar')) return print(`isto para ${rest[0] ?? 'snN'} e apaga a pasta dele. Rode: npm run cluster -- remove snN --confirmar`);
      await C.remove(rest[0]);
      return print(`${rest[0]} parado e apagado`);
    case 'status':
      return status();
    case 'logs':
      return follow(rest[0] ? [rest[0]] : C.names());
    case 'seeds':
      return print(JSON.stringify({ seeds: C.names().map((n) => C.readAdmin(n)?.addr).filter(Boolean) }, null, 2));
    case undefined:
    case 'ajuda':
      return print(HELP);
    default:
      if (/^sn\d+$/.test(c)) return print(await C.cmd(c, rest.join(' ')));
      print(`comando desconhecido: ${c}\n${HELP}`);
  }
}

const HELP = `uso: npm run cluster -- <comando>
  up [n] [--direto] | add [--via snX] [--fake | --flood N] | stop snN | start snN | down
  remove snN --confirmar | reset --confirmar | status | logs [snN] | seeds | snN <comando de admin> (snN ajuda)`;

async function status() {
  const rows: string[][] = [['nome', 'rodando', 'entrou', 'ativos', 'quarentena', 'falhando', 'registros', 'endereço']];
  for (const n of C.names()) {
    const running = C.isRunning(n);
    let s: any = null;
    if (running) s = await C.adminCall(n, '/status').catch(() => null);
    rows.push([
      n,
      running ? 'sim' : 'não',
      s ? (s.joined ? (s.joinedVia ? `via ${s.joinedVia}` : 'primeiro') : 'ainda não') : '-',
      s ? String(s.peers.ativo) : '-',
      s ? String(s.peers.quarentena) : '-',
      s ? String(s.peers.falhando) : '-',
      s ? String(s.records.n) : '-',
      C.readAdmin(n)?.addr ?? '-',
    ]);
  }
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  print(rows.map((r) => r.map((x, i) => x.padEnd(w[i])).join('  ')).join('\n'));
}

/** tail -f de um ou vários logs (com prefixo [snN]). */
async function follow(list: string[]) {
  const pos = new Map<string, number>();
  for (const n of list) {
    const f = C.logFile(n);
    const size = existsSync(f) ? statSync(f).size : 0;
    pos.set(n, Math.max(0, size - 4000));
  }
  const prefix = list.length > 1;
  for (;;) {
    for (const n of list) {
      const f = C.logFile(n);
      if (!existsSync(f)) continue;
      const size = statSync(f).size;
      const from = pos.get(n)!;
      if (size <= from) continue;
      const fd = openSync(f, 'r');
      const buf = Buffer.alloc(size - from);
      readSync(fd, buf, 0, buf.length, from);
      closeSync(fd);
      pos.set(n, size);
      const text = buf.toString('utf8').replace(/\n$/, '');
      process.stdout.write((prefix ? text.split('\n').map((l) => `[${n}] ${l}`).join('\n') : text) + '\n');
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

main().catch((e) => {
  console.error(`erro: ${(e as Error).message}`);
  process.exit(1);
});

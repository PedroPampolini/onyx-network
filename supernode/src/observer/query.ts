import type { LogRead } from '../net/network.ts';
import type { ObsNode, Observer } from './observer.ts';

/**
 * Consultas do observador (aba "Consultas"). Uma linha por comando; tudo só leitura.
 *
 * Do cache (não consulta a rede):
 *   nos [onde <campo> <op> <valor> [e ...]] [ordenar <campo> [desc]] [limite <n>]
 *   arestas [de <nó>] [para <nó>]       vizinhos <nó>        historico <nó>
 *   sql <SELECT ...>                    (banco do observador, aberto só para leitura)
 * Na rede (consultas pequenas, sob demanda):
 *   explorar <nó>|novos    status <nó>|todos    testar <nó>    divulgacao <nó>    passo
 *   caixa <raiz>    responsaveis <rótulo>    registro <perfil|cartao|cabeca|backup> <raiz>    autor <raiz>
 */
export type QueryResult = { text?: string; table?: { cols: string[]; rows: unknown[][] } };

export type QueryCtx = {
  obs: Observer;
  /** SELECT no banco do observador, conexão só leitura. */
  sql?: (q: string) => Record<string, unknown>[];
  formatLog?: (author: string, r: LogRead, ms: number) => string;
  now?: () => number;
};

export const HELP = `Consultas (só leitura). <nó> = nome, começo da chave ou do .onion.

DO CACHE (não consulta a rede)
  nos                                   todos os supernós conhecidos
  nos onde vivo = sim e rtt > 2000      filtrar (e = "and"; op: = != > < >= <= ~ contém)
  nos ordenar disponib desc limite 5    ordenar / limitar
  nos colunas nome,rtt,apps             escolher colunas
      campos: nome chave endereco versao vivo rtt disponib testes vizinhos conhecidopor
              explorado pares registros apps leituras uptime visto
  arestas [de <nó>] [para <nó>]         quem conhece quem (visto pelo observador)
  vizinhos <nó>                         quem ele conhece / quem o conhece
  historico <nó>                        últimos testes de vida (ok, tempo de resposta)
  sql SELECT ...                        SQL direto no cache (obs_nodes, obs_edges, obs_checks, obs_samples)
  esquecer <nó>|mortos                  tira do cache (a rede não muda); "mortos" = fora do ar no último teste
                                        (sozinho: quem está fora do ar e sumido há 7 dias)

NA REDE (consultas pequenas, sob demanda)
  explorar <nó>        pede os vizinhos dele (net.seeds) e põe no grafo
  explorar novos       explora até 8 supernós ainda não explorados
  status <nó>|todos    resumo público (net.status): vizinhos, registros, faixa de apps; "todos" = até 16 vivos
  testar <nó>          teste de vida (desafio assinado)
  divulgacao <nó>      quantos supernós o conhecem
  passo                um passo de exploração agora
  caixa <raiz>         em quais supernós fica a mailbox dessa raiz (os K de mbox:<raiz>; não lê nada)
  responsaveis <rótulo>   os K de qualquer rótulo (ex.: profile:<raiz>, name:fulano#1234)
  registro <perfil|cartao|cabeca|backup> <raiz>   o registro como cada responsável o tem
  autor <raiz>         saúde dos posts (cabeça nos responsáveis → corrente)`;

const TYPE: Record<string, string> = { perfil: 'profile', cartao: 'card', cartão: 'card', cabeca: 'head', cabeça: 'head', backup: 'backup' };
const ROOT_RE = /^[A-Za-z0-9_-]{43}$/;

/** Divide em palavras, respeitando "aspas". */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

type Row = Record<string, string | number | null>;

function nodeRows(obs: Observer, now: number): Row[] {
  const st = obs.state();
  const out = new Map<string, number>();
  const inn = new Map<string, number>();
  for (const e of st.edges) {
    out.set(e.a, (out.get(e.a) ?? 0) + 1);
    inn.set(e.b, (inn.get(e.b) ?? 0) + 1);
  }
  return st.nodes.map((n: ObsNode) => {
    const s = (n.status ?? {}) as any;
    return {
      nome: n.name,
      vivo: n.alive === null ? '?' : n.alive ? 'sim' : 'nao',
      rtt: n.rtt,
      disponib: n.checks24h.n ? Math.round((100 * n.checks24h.ok) / n.checks24h.n) : null,
      testes: n.checks24h.n,
      vizinhos: out.get(n.key) ?? 0,
      conhecidopor: inn.get(n.key) ?? 0,
      explorado: n.exploredAt ? 'sim' : 'nao',
      pares: s.peers?.active ?? null,
      registros: s.records?.n ?? null,
      apps: s.apps ?? null,
      leituras: s.reads10m ?? null,
      uptime: typeof s.uptimeS === 'number' ? fmtDur(s.uptimeS) : null,
      visto: fmtDur(Math.round((now - n.lastSeen) / 1000)),
      versao: n.ver,
      endereco: n.addr,
      chave: n.key,
    };
  });
}

export const NODE_FIELDS = ['nome', 'vivo', 'rtt', 'disponib', 'testes', 'vizinhos', 'conhecidopor', 'explorado', 'pares', 'registros', 'apps', 'leituras', 'uptime', 'visto', 'versao', 'endereco', 'chave'];
const DEFAULT_COLS = ['nome', 'vivo', 'rtt', 'disponib', 'vizinhos', 'conhecidopor', 'pares', 'registros', 'apps', 'versao', 'endereco'];

export function fmtDur(s: number): string {
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}min` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
}

const OPS = ['>=', '<=', '!=', '=', '>', '<', '~'];

/** Compara: número com número; senão texto (sem diferenciar maiúsculas). */
export function matches(v: unknown, op: string, want: string): boolean {
  if (op === '~') return String(v ?? '').toLowerCase().includes(want.toLowerCase());
  const a = typeof v === 'number' ? v : Number.NaN;
  const b = Number(want);
  const numeric = !Number.isNaN(a) && want.trim() !== '' && !Number.isNaN(b);
  const x: any = numeric ? a : String(v ?? '').toLowerCase();
  const y: any = numeric ? b : want.toLowerCase();
  if (v === null && op !== '=' && op !== '!=') return false;
  switch (op) {
    case '=':
      return v === null ? want === 'null' || want === '-' : x === y;
    case '!=':
      return v === null ? !(want === 'null' || want === '-') : x !== y;
    case '>':
      return x > y;
    case '<':
      return x < y;
    case '>=':
      return x >= y;
    case '<=':
      return x <= y;
  }
  return false;
}

/** "nos onde a > 1 e b = x ordenar c desc limite 5" → filtros, ordem, limite. */
export function parseNos(words: string[]) {
  // Aceita "rtt>2000" colado: separa campo, operador e valor.
  const t = words.flatMap((w) => {
    const m = /^([a-z]+)(>=|<=|!=|=|>|<|~)(.*)$/i.exec(w);
    return m ? [m[1], m[2], ...(m[3] ? [m[3]] : [])] : [w];
  });
  const where: { f: string; op: string; v: string }[] = [];
  let order: { f: string; desc: boolean } | null = null;
  let limit = Infinity;
  let i = 0;
  const field = (f: string | undefined) => {
    if (!f || !NODE_FIELDS.includes(f)) throw new Error(`campo inválido: ${f ?? '(nada)'} — campos: ${NODE_FIELDS.join(' ')}`);
    return f;
  };
  while (i < t.length) {
    const w = t[i].toLowerCase();
    if (w === 'onde' || w === 'e') {
      const [f, op, v] = [t[i + 1], t[i + 2], t[i + 3]];
      i += 4;
      if (!op || !OPS.includes(op)) throw new Error(`operador inválido: ${op ?? '(nada)'} — use ${OPS.join(' ')}`);
      if (v === undefined) throw new Error(`falta o valor depois de "${f} ${op}"`);
      where.push({ f: field(f), op, v });
    } else if (w === 'ordenar') {
      const desc = t[i + 2]?.toLowerCase() === 'desc';
      order = { f: field(t[i + 1]), desc };
      i += desc || t[i + 2]?.toLowerCase() === 'asc' ? 3 : 2;
    } else if (w === 'limite') {
      limit = Number(t[i + 1]);
      if (!Number.isInteger(limit) || limit < 1) throw new Error('limite inválido');
      i += 2;
    } else if (w === 'colunas') {
      i += 2; // tratado à parte
    } else {
      throw new Error(`não entendi "${t[i]}" — veja "ajuda"`);
    }
  }
  return { where, order, limit };
}

function table(rows: Row[], cols: string[]): QueryResult {
  return { table: { cols, rows: rows.map((r) => cols.map((c) => r[c] ?? null)) } };
}

export async function runQuery(line: string, ctx: QueryCtx): Promise<QueryResult> {
  const now = (ctx.now ?? Date.now)();
  const { obs } = ctx;
  const t = tokenize(line.trim());
  if (!t.length) return { text: HELP };
  const cmd = t[0].toLowerCase();
  const arg = t.slice(1).join(' ');
  const node = () => obs.resolve(arg);
  const root = () => {
    if (!ROOT_RE.test(t[t.length - 1] ?? '')) throw new Error('informe a raiz completa (43 caracteres)');
    return t[t.length - 1];
  };

  switch (cmd) {
    case 'ajuda':
    case 'help':
    case '?':
      return { text: HELP };

    case 'nos':
    case 'nós': {
      const ci = t.findIndex((w) => w.toLowerCase() === 'colunas');
      const cols = ci > 0 ? (t[ci + 1] ?? '').split(',').filter((c) => NODE_FIELDS.includes(c)) : DEFAULT_COLS;
      const q = parseNos(t.slice(1));
      let rows = nodeRows(obs, now).filter((r) => q.where.every((w) => matches(r[w.f], w.op, w.v)));
      if (q.order) {
        const { f, desc } = q.order;
        rows = rows.sort((a, b) => {
          const x = a[f];
          const y = b[f];
          if (x === y) return 0;
          if (x === null) return 1;
          if (y === null) return -1;
          const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
          return desc ? -c : c;
        });
      }
      rows = rows.slice(0, q.limit);
      return table(rows, cols.length ? cols : DEFAULT_COLS);
    }

    case 'arestas': {
      const names = new Map(obs.nodes().map((n) => [n.key, n.name]));
      let from: string | null = null;
      let to: string | null = null;
      for (let i = 1; i < t.length; i += 2) {
        const w = t[i].toLowerCase();
        if (w === 'de') from = obs.resolve(t[i + 1] ?? '').key;
        else if (w === 'para') to = obs.resolve(t[i + 1] ?? '').key;
        else throw new Error('use: arestas [de <nó>] [para <nó>]');
      }
      const edges = obs.edgeList().filter((e) => (!from || e.a === from) && (!to || e.b === to));
      const pair = new Set(obs.edgeList().map((e) => `${e.a}|${e.b}`));
      return {
        table: {
          cols: ['conhece', '→', 'conhecido', 'mútuo', 'visto há'],
          rows: edges.map((e) => [names.get(e.a) ?? e.a.slice(0, 8), '→', names.get(e.b) ?? e.b.slice(0, 8), pair.has(`${e.b}|${e.a}`) ? 'sim' : 'não', fmtDur(Math.round((now - e.seen) / 1000))]),
        },
      };
    }

    case 'vizinhos': {
      const n = node();
      const names = new Map(obs.nodes().map((x) => [x.key, x.name]));
      const edges = obs.edgeList();
      const knows = edges.filter((e) => e.a === n.key).map((e) => names.get(e.b) ?? e.b.slice(0, 8));
      const known = edges.filter((e) => e.b === n.key).map((e) => names.get(e.a) ?? e.a.slice(0, 8));
      return {
        text: `${n.name} ${n.exploredAt ? `(explorado há ${fmtDur(Math.round((now - n.exploredAt) / 1000))})` : '(nunca explorado: a lista pode estar incompleta — "explorar ' + n.name + '")'}

conhece (${knows.length}):       ${knows.sort().join(', ') || '—'}
é conhecido por (${known.length}): ${known.sort().join(', ') || '—'}`,
      };
    }

    case 'historico':
    case 'histórico': {
      const n = node();
      const rows = obs.checks(n.key);
      return {
        table: {
          cols: ['quando', 'vivo', 'rtt (ms)'],
          rows: rows.map((r) => [`há ${fmtDur(Math.round((now - r.at) / 1000))}`, r.ok ? 'sim' : 'não', r.rtt]),
        },
      };
    }

    case 'sql': {
      if (!ctx.sql) throw new Error('sql indisponível');
      const q = line.trim().slice(3).trim();
      if (!/^(select|with|pragma\s+table_info)\b/i.test(q)) throw new Error('só SELECT (o banco é aberto só para leitura)');
      const rows = ctx.sql(q).slice(0, 500);
      const cols = rows.length ? Object.keys(rows[0]) : [];
      return { table: { cols, rows: rows.map((r) => cols.map((c) => r[c])) } };
    }

    case 'explorar': {
      if (arg.toLowerCase() === 'novos') {
        const todo = obs
          .nodes()
          .filter((n) => !n.exploredAt && n.alive !== false)
          .slice(0, 8);
        if (!todo.length) return { text: 'nenhum supernó vivo por explorar' };
        const lines = [];
        for (const n of todo) {
          try {
            const r = await obs.explore(n.key);
            lines.push(`${r.name}: ${r.neighbors.length} vizinho(s)${r.added.length ? `, novos: ${r.added.join(', ')}` : ''}`);
          } catch (e) {
            lines.push(`${n.name}: sem resposta (${(e as Error).message})`);
          }
        }
        return { text: lines.join('\n') };
      }
      const r = await obs.explore(node().key);
      return { text: `${r.name}: ${r.neighbors.length} vizinho(s): ${r.neighbors.join(', ') || '—'}\nnovos para o observador: ${r.added.join(', ') || 'nenhum'}` };
    }

    case 'status': {
      const targets = arg.toLowerCase() === 'todos' ? obs.nodes().filter((n) => n.alive !== false).slice(0, 16) : [node()];
      const rows: unknown[][] = [];
      await Promise.all(
        targets.map(async (n) => {
          try {
            const s = (await obs.fetchStatus(n.key)) as any;
            rows.push(
              s
                ? [n.name, s.version ?? s.ver ?? '-', s.joined ? 'sim' : 'não', s.peers?.active ?? '-', s.peers?.probation ?? '-', s.records?.n ?? '-', s.apps ?? '-', s.reads10m ?? '-', typeof s.uptimeS === 'number' ? fmtDur(s.uptimeS) : '-']
                : [n.name, 'antigo (sem net.status)', '-', '-', '-', '-', '-', '-', '-'],
            );
          } catch (e) {
            rows.push([n.name, `sem resposta: ${(e as Error).message}`, '-', '-', '-', '-', '-', '-', '-']);
          }
        }),
      );
      rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      return { table: { cols: ['nome', 'versão', 'na rede', 'pares', 'quarentena', 'registros', 'apps', 'leituras 10 min', 'no ar há'], rows } };
    }

    case 'testar': {
      const n = node();
      const ok = await obs.checkAlive(n.key);
      return { text: `${n.name}: ${ok ? `VIVO (respondeu no endereço, com a chave certa; ${obs.nodes().find((x) => x.key === n.key)?.rtt} ms)` : 'NÃO respondeu'}` };
    }

    case 'divulgacao':
    case 'divulgação': {
      const n = node();
      const r = await obs.propagation(n.key);
      return {
        text: `${n.name}: ${r.know.length} de ${r.asked.length} o conhecem\n\nconhecem:      ${r.know.join(', ') || '—'}\nnão conhecem:  ${r.dontKnow.join(', ') || '—'}\nsem resposta:  ${r.failed.join(', ') || '—'}`,
      };
    }

    case 'passo':
      return { text: await obs.step() };

    case 'esquecer': {
      const list = arg.toLowerCase() === 'mortos' ? obs.staleDead(0) : [node()];
      obs.forget(list.map((n) => n.key));
      return { text: list.length ? `esquecido(s) no cache: ${list.map((n) => n.name).join(', ')}` : 'nenhum supernó fora do ar no cache' };
    }

    case 'caixa':
    case 'responsaveis':
    case 'responsáveis': {
      const label = cmd === 'caixa' ? `mbox:${root()}` : arg;
      if (!label) throw new Error('informe o rótulo (ex.: profile:<raiz>)');
      const k = await obs.responsible(label);
      const nodes = new Map(obs.nodes().map((n) => [n.key, n]));
      return {
        table: {
          cols: ['#', 'supernó', 'vivo', 'endereço'],
          rows: k.map((r, i) => {
            const n = nodes.get(r.key);
            return [i + 1, r.name, n?.alive === null || !n ? '?' : n.alive ? 'sim' : 'não', r.addr];
          }),
        },
      };
    }

    case 'registro': {
      const type = TYPE[(t[1] ?? '').toLowerCase()];
      if (!type) throw new Error('use: registro <perfil|cartao|cabeca|backup> <raiz>');
      const res = await obs.readRecord(type, root());
      const rows = res.map((r) => {
        if (r.error) return [r.node, 'erro', r.error];
        if (!r.rec) return [r.node, 'não tem', ''];
        const b = r.rec.body ?? {};
        // Backup é cifrado: mostra só tamanho e data.
        const what =
          type === 'backup'
            ? `${String(b.data ?? '').length} caracteres cifrados`
            : type === 'head'
              ? `seq ${b.seq}`
              : JSON.stringify(b).slice(0, 160);
        return [r.node, new Date(r.rec.ts).toISOString().replace('T', ' ').slice(0, 19), what];
      });
      return { table: { cols: ['supernó', 'versão (ts)', 'conteúdo'], rows } };
    }

    case 'autor': {
      const a = root();
      if (!ctx.formatLog) throw new Error('indisponível');
      const t0 = Date.now();
      return { text: ctx.formatLog(a, await obs.author(a), Date.now() - t0) };
    }
  }
  throw new Error(`comando desconhecido: ${t[0]} — veja "ajuda"`);
}

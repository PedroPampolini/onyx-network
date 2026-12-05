import type { LogRead } from '../net/network.ts';
import type { ObsNode, Observer } from './observer.ts';

/**
 * ONQ — Onyx Network Query: a linguagem da aba "Consultas" do observador. Palavras em inglês, uma linha por
 * comando, tudo só leitura. A lista COMMANDS é a fonte única: `help` e o guia do painel saem dela.
 */
export type QueryResult = { text?: string; table?: { cols: string[]; rows: unknown[][] } };

export type QueryCtx = {
  obs: Observer;
  /** SELECT no banco do observador, conexão só leitura. */
  sql?: (q: string) => Record<string, unknown>[];
  formatLog?: (author: string, r: LogRead, ms: number) => string;
  now?: () => number;
};

export type CommandSpec = {
  name: string;
  aliases?: string[];
  syntax: string;
  /** true: fala com a rede (consultas pequenas); false: só lê o cache local. */
  network: boolean;
  group: 'cache' | 'rede' | 'cache local';
  desc: string;
  examples: string[];
};

export const COMMANDS: CommandSpec[] = [
  {
    name: 'help',
    aliases: ['?'],
    syntax: 'help [<comando>]',
    network: false,
    group: 'cache',
    desc: 'Lista os comandos, ou explica um deles com exemplos.',
    examples: ['help', 'help nodes'],
  },
  {
    name: 'nodes',
    syntax: 'nodes [where <campo> <op> <valor> [and ...]] [order by <campo> [asc|desc]] [limit <n>] [cols <c1,c2,...>]',
    network: false,
    group: 'cache',
    desc: 'Supernós conhecidos, como uma tabela. Filtre com where/and, ordene com order by, corte com limit e escolha colunas com cols. Os campos estão no guia ("help fields").',
    examples: ['nodes', 'nodes where alive = no', 'nodes where avail < 90 and checks >= 5', 'nodes order by rtt desc limit 5', 'nodes where name ~ pi cols name,rtt,apps'],
  },
  {
    name: 'edges',
    syntax: 'edges [from <nó>] [to <nó>]',
    network: false,
    group: 'cache',
    desc: 'Quem conhece quem, como o observador viu (cada lista que um supernó devolveu vira arestas dele).',
    examples: ['edges', 'edges from pi', 'edges to oracle'],
  },
  {
    name: 'neighbors',
    syntax: 'neighbors <nó>',
    network: false,
    group: 'cache',
    desc: 'Quem o supernó conhece e quem o conhece. Se ele nunca foi explorado, a lista pode estar incompleta.',
    examples: ['neighbors oracle'],
  },
  {
    name: 'history',
    syntax: 'history <nó>',
    network: false,
    group: 'cache',
    desc: 'Os últimos 50 testes de vida: quando, se respondeu e em quanto tempo.',
    examples: ['history oracle'],
  },
  {
    name: 'timeline',
    syntax: 'timeline <nó> [<dias>]',
    network: false,
    group: 'cache',
    desc: 'Por hora: testes, disponibilidade e mediana do tempo de resposta (padrão 7 dias). Horas sem teste não aparecem.',
    examples: ['timeline oracle', 'timeline oracle 1'],
  },
  {
    name: 'alerts',
    syntax: 'alerts',
    network: false,
    group: 'cache',
    desc: 'Problemas calculados do cache: fora do ar, disponibilidade < 90%, resposta lenta, quarentena, rede partida, versões diferentes, carga torta.',
    examples: ['alerts'],
  },
  {
    name: 'load',
    syntax: 'load',
    network: false,
    group: 'cache',
    desc: 'Registros guardados por supernó (do último status) comparados com a mediana: mostra distribuição torta.',
    examples: ['load'],
  },
  {
    name: 'versions',
    syntax: 'versions',
    network: false,
    group: 'cache',
    desc: 'Quantos supernós em cada versão (do status; sem status, a versão do protocolo).',
    examples: ['versions'],
  },
  {
    name: 'sql',
    syntax: 'sql <SELECT ...>',
    network: false,
    group: 'cache',
    desc: 'SQL direto no cache do observador, por uma conexão só leitura. Tabelas: obs_nodes, obs_edges, obs_checks, obs_samples. Até 500 linhas.',
    examples: ['sql SELECT name, rtt FROM obs_nodes ORDER BY rtt DESC', 'sql SELECT key, COUNT(*) AS n, AVG(ok) AS avail FROM obs_checks GROUP BY key'],
  },
  {
    name: 'forget',
    syntax: 'forget <nó> | forget dead',
    network: false,
    group: 'cache local',
    desc: 'Tira do cache do observador (a rede não muda). "dead" = todos fora do ar no último teste. Sozinho, o observador esquece quem está fora do ar e sumido há 7 dias.',
    examples: ['forget dead'],
  },
  {
    name: 'explore',
    syntax: 'explore <nó> | explore new',
    network: true,
    group: 'rede',
    desc: 'Pede ao supernó a lista de vizinhos ativos dele (net.seeds, o mesmo que o app pede para entrar) e põe no grafo. "new" explora até 8 ainda não explorados.',
    examples: ['explore oracle', 'explore new'],
  },
  {
    name: 'pending',
    syntax: 'pending <nó>',
    network: true,
    group: 'rede',
    desc: 'Quem pediu entrada nesse supernó e ainda está em quarentena (net.pending): há quanto tempo e quanto falta para sair. Só observação: em quarentena, ninguém passa o supernó adiante. "explore" já traz essa fila junto.',
    examples: ['pending oracle'],
  },
  {
    name: 'add',
    syntax: 'add <endereço .onion>',
    network: true,
    group: 'rede',
    desc: 'Acrescenta um supernó pelo endereço, com o desafio assinado (só entra se a assinatura conferir). Serve para um supernó novo que ainda está em quarentena e que os outros ainda não passam adiante. Depois, "explore <nó>" mostra os vizinhos dele.',
    examples: ['add j2ldogzxj4rlboopg5mujxsfsxwgsy3humlemozhda77clnzu76jsqid.onion'],
  },
  {
    name: 'status',
    syntax: 'status <nó> | status all',
    network: true,
    group: 'rede',
    desc: 'Resumo público (net.status): pares, registros, faixa de apps, leituras, tempo no ar, versão. "all" = até 16 vivos. O supernó guarda a resposta por 60 s.',
    examples: ['status oracle', 'status all'],
  },
  {
    name: 'check',
    syntax: 'check <nó>',
    network: true,
    group: 'rede',
    desc: 'Teste de vida: desafio assinado. Responde no endereço que diz ter, com a chave que diz ter?',
    examples: ['check oracle'],
  },
  {
    name: 'reach',
    syntax: 'reach <nó>',
    network: true,
    group: 'rede',
    desc: 'Divulgação: pergunta a até 8 supernós vivos se conhecem esse supernó.',
    examples: ['reach oracle'],
  },
  {
    name: 'step',
    syntax: 'step',
    network: true,
    group: 'rede',
    desc: 'Um passo de exploração agora: 1 busca por ID aleatório, 2 testes de vida e 1 status.',
    examples: ['step'],
  },
  {
    name: 'mailbox',
    syntax: 'mailbox <raiz>',
    network: true,
    group: 'rede',
    desc: 'Em quais supernós fica a caixa de mensagens offline dessa raiz (os K de mbox:<raiz>) e se estão vivos. Não lê nada da caixa.',
    examples: ['mailbox <raiz de 43 caracteres>'],
  },
  {
    name: 'responsible',
    syntax: 'responsible <rótulo>',
    network: true,
    group: 'rede',
    desc: 'Os K supernós responsáveis por qualquer rótulo da rede: profile:<raiz>, card:<raiz>, log:<raiz>, backup:<raiz>, name:<nome#tag>, mbox:<raiz>.',
    examples: ['responsible name:fulano#1234', 'responsible profile:<raiz>'],
  },
  {
    name: 'record',
    syntax: 'record <profile|card|head|backup> <raiz>',
    network: true,
    group: 'rede',
    desc: 'O registro público como cada responsável o tem (versão e conteúdo). Backup é cifrado: mostra só tamanho e data.',
    examples: ['record profile <raiz>', 'record head <raiz>'],
  },
  {
    name: 'author',
    syntax: 'author <raiz>',
    network: true,
    group: 'rede',
    desc: 'Saúde dos posts de um autor: cabeça nos responsáveis e corrente conferida, como o "ler" do admin.',
    examples: ['author <raiz>'],
  },
];

export type FieldSpec = { name: string; desc: string; type: 'número' | 'texto' | 'yes/no' };
export const FIELDS: FieldSpec[] = [
  { name: 'name', type: 'texto', desc: 'nome do supernó' },
  { name: 'alive', type: 'yes/no', desc: 'último teste de vida (? = nunca testado)' },
  { name: 'rtt', type: 'número', desc: 'tempo da última resposta, ms (pelo Tor inclui o circuito)' },
  { name: 'avail', type: 'número', desc: 'disponibilidade nas últimas 24 h, % dos testes' },
  { name: 'checks', type: 'número', desc: 'testes de vida nas últimas 24 h' },
  { name: 'knows', type: 'número', desc: 'quantos ele conhece (arestas que saem)' },
  { name: 'knownby', type: 'número', desc: 'quantos o conhecem (arestas que chegam)' },
  { name: 'explored', type: 'yes/no', desc: 'já foi explorado' },
  { name: 'pending', type: 'yes/no', desc: 'em quarentena em algum supernó (pediu entrada e ainda não foi aprovado)' },
  { name: 'peers', type: 'número', desc: 'pares ativos (status)' },
  { name: 'probation', type: 'número', desc: 'pares em quarentena (status)' },
  { name: 'records', type: 'número', desc: 'registros guardados (status)' },
  { name: 'apps', type: 'texto', desc: 'apps conectados, em faixa: <5, 5–19, 20–99, 100–499, 500+ (status)' },
  { name: 'reads', type: 'texto', desc: 'leituras nos últimos 10 min, em faixa (status)' },
  { name: 'uptime', type: 'número', desc: 'segundos no ar (status); a tabela mostra legível' },
  { name: 'seen', type: 'número', desc: 'segundos desde a última vez que apareceu numa lista' },
  { name: 'version', type: 'texto', desc: 'versão do supernó (status) ou do protocolo' },
  { name: 'addr', type: 'texto', desc: 'endereço .onion' },
  { name: 'key', type: 'texto', desc: 'chave (raiz) do supernó' },
];
export const OPS = [
  { op: '=', desc: 'igual (texto sem diferenciar maiúsculas)' },
  { op: '!=', desc: 'diferente' },
  { op: '>  <  >=  <=', desc: 'comparação; com número, compara como número' },
  { op: '~', desc: 'contém (texto)' },
];

const FIELD_NAMES = FIELDS.map((f) => f.name);
const DEFAULT_COLS = ['name', 'alive', 'rtt', 'avail', 'knows', 'knownby', 'peers', 'records', 'apps', 'version', 'addr'];
const OP_LIST = ['>=', '<=', '!=', '=', '>', '<', '~'];
const ROOT_RE = /^[A-Za-z0-9_-]{43}$/;
const REC_TYPES = ['profile', 'card', 'head', 'backup'];

function findCommand(word: string): CommandSpec | undefined {
  const w = word.toLowerCase();
  return COMMANDS.find((c) => c.name === w || c.aliases?.includes(w));
}

export function helpText(topic?: string): string {
  if (topic === 'fields' || topic === 'campos') {
    return `Campos de "nodes" (where / order by / cols):\n\n${FIELDS.map((f) => `  ${f.name.padEnd(10)} ${f.type.padEnd(7)} ${f.desc}`).join('\n')}\n\nOperadores:\n${OPS.map((o) => `  ${o.op.padEnd(14)} ${o.desc}`).join('\n')}`;
  }
  if (topic) {
    const c = findCommand(topic);
    if (!c) throw new Error(`comando desconhecido: ${topic}`);
    return `${c.syntax}\n\n${c.desc}\n${c.network ? '\nFala com a rede (consulta pequena, sob demanda).' : '\nSó lê o cache: não consulta a rede.'}\n\nExemplos:\n${c.examples.map((e) => '  ' + e).join('\n')}${c.name === 'nodes' ? '\n\nCampos: help fields' : ''}`;
  }
  const by = (g: string) =>
    COMMANDS.filter((c) => c.group === g)
      .map((c) => `  ${c.syntax}`)
      .join('\n');
  return `ONQ — consultas do observador (só leitura). <nó> = nome, parte do nome, começo da chave ou do .onion.
"help <comando>" explica um comando; "help fields" lista os campos.

DO CACHE (não consulta a rede)
${by('cache')}

NA REDE (consultas pequenas, sob demanda)
${by('rede')}

CACHE LOCAL
${by('cache local')}`;
}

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
  const pend = new Set(st.pending.map((p) => p.b));
  const out = new Map<string, number>();
  const inn = new Map<string, number>();
  for (const e of st.edges) {
    out.set(e.a, (out.get(e.a) ?? 0) + 1);
    inn.set(e.b, (inn.get(e.b) ?? 0) + 1);
  }
  return st.nodes.map((n: ObsNode) => {
    const s = (n.status ?? {}) as any;
    return {
      name: n.name,
      alive: n.alive === null ? '?' : n.alive ? 'yes' : 'no',
      rtt: n.rtt,
      avail: n.checks24h.n ? Math.round((100 * n.checks24h.ok) / n.checks24h.n) : null,
      checks: n.checks24h.n,
      knows: out.get(n.key) ?? 0,
      knownby: inn.get(n.key) ?? 0,
      explored: n.exploredAt ? 'yes' : 'no',
      pending: pend.has(n.key) ? 'yes' : 'no',
      peers: s.peers?.active ?? null,
      probation: s.peers?.probation ?? null,
      records: s.records?.n ?? null,
      apps: s.apps ?? null,
      reads: s.reads10m ?? null,
      uptime: typeof s.uptimeS === 'number' ? s.uptimeS : null,
      seen: Math.round((now - n.lastSeen) / 1000),
      version: s.version ?? n.ver,
      addr: n.addr,
      key: n.key,
    };
  });
}

export function fmtDur(s: number): string {
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}min` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
}

/** Compara: número com número; senão texto (sem diferenciar maiúsculas). Faixas ("<5", "20–99") comparam pelo começo. */
export function matches(v: unknown, op: string, want: string): boolean {
  if (op === '~') return String(v ?? '').toLowerCase().includes(want.toLowerCase());
  if (v === null || v === undefined) {
    const isNull = want === 'null' || want === '-';
    return op === '=' ? isNull : op === '!=' ? !isNull : false;
  }
  const num = typeof v === 'number' ? v : typeof v === 'string' && /^<?\d/.test(v) && /^[<\d]/.test(want) ? bandStart(v) : Number.NaN;
  const b = Number(want);
  const numeric = !Number.isNaN(num) && want.trim() !== '' && !Number.isNaN(b);
  const x: any = numeric ? num : String(v).toLowerCase();
  const y: any = numeric ? b : want.toLowerCase();
  switch (op) {
    case '=':
      return numeric && typeof v === 'string' ? String(v).toLowerCase() === want.toLowerCase() : x === y;
    case '!=':
      return numeric && typeof v === 'string' ? String(v).toLowerCase() !== want.toLowerCase() : x !== y;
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
/** "<5" → 0, "20–99" → 20, "500+" → 500. */
const bandStart = (s: string) => (s.startsWith('<') ? 0 : parseInt(s, 10));

export type NodesQuery = { where: { f: string; op: string; v: string }[]; order: { f: string; desc: boolean } | null; limit: number; cols: string[] | null };

/** "where a > 1 and b = x order by c desc limit 5 cols a,b" → filtros, ordem, limite, colunas. */
export function parseNodes(words: string[]): NodesQuery {
  // Aceita "rtt>2000" colado: separa campo, operador e valor.
  const t = words.flatMap((w) => {
    const m = /^([a-z]+)(>=|<=|!=|=|>|<|~)(.*)$/i.exec(w);
    return m ? [m[1], m[2], ...(m[3] ? [m[3]] : [])] : [w];
  });
  const q: NodesQuery = { where: [], order: null, limit: Infinity, cols: null };
  const field = (f: string | undefined) => {
    const x = f?.toLowerCase();
    if (!x || !FIELD_NAMES.includes(x)) throw new Error(`campo inválido: ${f ?? '(nada)'} — "help fields" lista os campos`);
    return x;
  };
  let i = 0;
  while (i < t.length) {
    const w = t[i].toLowerCase();
    if (w === 'where' || w === 'and') {
      if (w === 'and' && !q.where.length) throw new Error('"and" sem "where" antes');
      const [f, op, v] = [t[i + 1], t[i + 2], t[i + 3]];
      if (!op || !OP_LIST.includes(op)) throw new Error(`operador inválido: ${op ?? '(nada)'} — use ${OP_LIST.join(' ')}`);
      if (v === undefined) throw new Error(`falta o valor depois de "${f} ${op}"`);
      q.where.push({ f: field(f), op, v });
      i += 4;
    } else if (w === 'order') {
      if (t[i + 1]?.toLowerCase() === 'by') i++;
      const f = field(t[i + 1]);
      const dir = t[i + 2]?.toLowerCase();
      q.order = { f, desc: dir === 'desc' };
      i += dir === 'desc' || dir === 'asc' ? 3 : 2;
    } else if (w === 'limit') {
      q.limit = Number(t[i + 1]);
      if (!Number.isInteger(q.limit) || q.limit < 1) throw new Error('limit inválido');
      i += 2;
    } else if (w === 'cols') {
      q.cols = (t[i + 1] ?? '').split(',').filter(Boolean).map(field);
      i += 2;
    } else {
      throw new Error(`não entendi "${t[i]}" — veja "help nodes"`);
    }
  }
  return q;
}

export async function runQuery(line: string, ctx: QueryCtx): Promise<QueryResult> {
  const now = (ctx.now ?? Date.now)();
  const { obs } = ctx;
  const t = tokenize(line.trim());
  if (!t.length) return { text: helpText() };
  const spec = findCommand(t[0]);
  if (!spec) throw new Error(`comando desconhecido: ${t[0]} — veja "help"`);
  const arg = t.slice(1).join(' ');
  const node = () => obs.resolve(arg);
  const root = () => {
    if (!ROOT_RE.test(t[t.length - 1] ?? '')) throw new Error('informe a raiz completa (43 caracteres)');
    return t[t.length - 1];
  };
  const names = () => new Map(obs.nodes().map((n) => [n.key, n.name]));

  switch (spec.name) {
    case 'help':
      return { text: helpText(t[1]?.toLowerCase()) };

    case 'nodes': {
      const q = parseNodes(t.slice(1));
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
      const cols = q.cols ?? DEFAULT_COLS;
      return {
        table: {
          cols,
          rows: rows.slice(0, q.limit).map((r) => cols.map((c) => (c === 'uptime' || c === 'seen') && typeof r[c] === 'number' ? fmtDur(r[c] as number) : r[c] ?? null)),
        },
      };
    }

    case 'edges': {
      const nm = names();
      let from: string | null = null;
      let to: string | null = null;
      for (let i = 1; i < t.length; i += 2) {
        const w = t[i].toLowerCase();
        if (w === 'from') from = obs.resolve(t[i + 1] ?? '').key;
        else if (w === 'to') to = obs.resolve(t[i + 1] ?? '').key;
        else throw new Error('use: edges [from <nó>] [to <nó>]');
      }
      const all = obs.edgeList();
      const pair = new Set(all.map((e) => `${e.a}|${e.b}`));
      return {
        table: {
          cols: ['from', '→', 'to', 'mutual', 'seen'],
          rows: all
            .filter((e) => (!from || e.a === from) && (!to || e.b === to))
            .map((e) => [nm.get(e.a) ?? e.a.slice(0, 8), '→', nm.get(e.b) ?? e.b.slice(0, 8), pair.has(`${e.b}|${e.a}`) ? 'yes' : 'no', fmtDur(Math.round((now - e.seen) / 1000))]),
        },
      };
    }

    case 'neighbors': {
      const n = node();
      const nm = names();
      const edges = obs.edgeList();
      const knows = edges.filter((e) => e.a === n.key).map((e) => nm.get(e.b) ?? e.b.slice(0, 8));
      const known = edges.filter((e) => e.b === n.key).map((e) => nm.get(e.a) ?? e.a.slice(0, 8));
      return {
        text: `${n.name} ${n.exploredAt ? `(explorado há ${fmtDur(Math.round((now - n.exploredAt) / 1000))})` : `(nunca explorado: a lista pode estar incompleta — "explore ${n.name}")`}

conhece (${knows.length}):         ${knows.sort().join(', ') || '—'}
é conhecido por (${known.length}): ${known.sort().join(', ') || '—'}`,
      };
    }

    case 'history': {
      const n = node();
      return {
        table: {
          cols: ['when', 'alive', 'rtt (ms)'],
          rows: obs.checks(n.key).map((r) => [`há ${fmtDur(Math.round((now - r.at) / 1000))}`, r.ok ? 'yes' : 'no', r.rtt]),
        },
      };
    }

    case 'timeline': {
      const days = /^\d+$/.test(t[t.length - 1]) && t.length > 2 ? Number(t.pop()) : 7;
      const n = obs.resolve(t.slice(1).join(' '));
      return {
        table: {
          cols: ['hour', 'checks', 'avail %', 'rtt median (ms)'],
          rows: obs
            .timeline(n.key, days)
            .reverse()
            .map((h) => [new Date(h.t).toISOString().slice(0, 13).replace('T', ' ') + 'h', h.n, Math.round((100 * h.ok) / h.n), h.rtt]),
        },
      };
    }

    case 'alerts': {
      const a = obs.alerts();
      return { table: { cols: ['level', 'node', 'alert'], rows: a.map((x) => [x.level, x.node ?? '(rede)', x.text]) } };
    }

    case 'load': {
      const l = obs.load();
      return {
        table: {
          cols: ['node', 'records', 'KB', '× median'],
          rows: l.nodes.map((x) => [x.name, x.records, Math.round(x.bytes / 1024), x.ratio]),
        },
      };
    }

    case 'versions': {
      const c = new Map<string, number>();
      for (const n of obs.nodes()) {
        const v = String((n.status as any)?.version ?? n.ver);
        c.set(v, (c.get(v) ?? 0) + 1);
      }
      return { table: { cols: ['version', 'nodes'], rows: [...c.entries()].sort((a, b) => b[1] - a[1]) } };
    }

    case 'sql': {
      if (!ctx.sql) throw new Error('sql indisponível');
      const q = line.trim().slice(t[0].length).trim();
      if (!/^(select|with|pragma\s+table_info)\b/i.test(q)) throw new Error('só SELECT (o banco é aberto só para leitura)');
      const rows = ctx.sql(q).slice(0, 500);
      const cols = rows.length ? Object.keys(rows[0]) : [];
      return { table: { cols, rows: rows.map((r) => cols.map((c) => r[c])) } };
    }

    case 'forget': {
      const list = arg.toLowerCase() === 'dead' ? obs.staleDead(0) : [node()];
      obs.forget(list.map((n) => n.key));
      return { text: list.length ? `esquecido(s) no cache: ${list.map((n) => n.name).join(', ')}` : 'nenhum supernó fora do ar no cache' };
    }

    case 'explore': {
      if (arg.toLowerCase() === 'new') {
        const todo = obs
          .nodes()
          .filter((n) => !n.exploredAt && n.alive !== false)
          .slice(0, 8);
        if (!todo.length) return { text: 'nenhum supernó vivo por explorar' };
        const lines = [];
        for (const n of todo) {
          try {
            const r = await obs.explore(n.key);
            lines.push(`${r.name}: ${r.neighbors.length} vizinho(s)${r.pending?.length ? `, ${r.pending.length} em quarentena` : ''}${r.added.length ? `, novos: ${r.added.join(', ')}` : ''}`);
          } catch (e) {
            lines.push(`${n.name}: sem resposta (${(e as Error).message})`);
          }
        }
        return { text: lines.join('\n') };
      }
      const r = await obs.explore(node().key);
      const pend = r.pending === null ? 'supernó antigo (sem net.pending)' : r.pending.join(', ') || 'ninguém';
      return { text: `${r.name}: ${r.neighbors.length} vizinho(s) ativo(s): ${r.neighbors.join(', ') || '—'}\nem quarentena nele: ${pend}\nnovos para o observador: ${r.added.join(', ') || 'nenhum'}` };
    }

    case 'pending': {
      const n = node();
      const list = await obs.fetchPending(n.key);
      if (list === null) return { text: `${n.name}: supernó antigo (sem net.pending)` };
      return {
        table: {
          cols: ['node', 'in probation for', 'leaves in about', 'key'],
          rows: list.map((x) => [x.name, fmtDur(x.sinceS), x.leftS ? fmtDur(x.leftS) : 'no próximo teste (≤ 5 min)', x.key]),
        },
      };
    }

    case 'add': {
      if (!arg) throw new Error('informe o endereço .onion');
      const r = await obs.addByAddr(arg);
      return { text: `${r.name}: ${r.isNew ? 'acrescentado' : 'já era conhecido; registro atualizado'} (assinatura conferida, ${r.rtt} ms)\nchave: ${r.key}\nPróximo passo: "explore ${r.key.slice(0, 8)}" para ver os vizinhos dele.` };
    }

    case 'status': {
      const targets = arg.toLowerCase() === 'all' ? obs.nodes().filter((n) => n.alive !== false).slice(0, 16) : [node()];
      const rows: unknown[][] = [];
      await Promise.all(
        targets.map(async (n) => {
          try {
            const s = (await obs.fetchStatus(n.key)) as any;
            rows.push(
              s
                ? [n.name, s.version ?? s.ver ?? '-', s.joined ? 'yes' : 'no', s.peers?.active ?? '-', s.peers?.probation ?? '-', s.records?.n ?? '-', s.apps ?? '-', s.reads10m ?? '-', typeof s.uptimeS === 'number' ? fmtDur(s.uptimeS) : '-']
                : [n.name, 'antigo (sem net.status)', '-', '-', '-', '-', '-', '-', '-'],
            );
          } catch (e) {
            rows.push([n.name, `sem resposta: ${(e as Error).message}`, '-', '-', '-', '-', '-', '-', '-']);
          }
        }),
      );
      rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      return { table: { cols: ['node', 'version', 'joined', 'peers', 'probation', 'records', 'apps', 'reads 10 min', 'uptime'], rows } };
    }

    case 'check': {
      const n = node();
      const ok = await obs.checkAlive(n.key);
      return { text: `${n.name}: ${ok ? `VIVO (respondeu no endereço, com a chave certa; ${obs.nodes().find((x) => x.key === n.key)?.rtt} ms)` : 'NÃO respondeu'}` };
    }

    case 'reach': {
      const n = node();
      const r = await obs.propagation(n.key);
      return {
        text: `${n.name}: ${r.know.length} de ${r.asked.length} o conhecem\n\nconhecem:      ${r.know.join(', ') || '—'}\nnão conhecem:  ${r.dontKnow.join(', ') || '—'}\nsem resposta:  ${r.failed.join(', ') || '—'}`,
      };
    }

    case 'step':
      return { text: await obs.step() };

    case 'mailbox':
    case 'responsible': {
      const label = spec.name === 'mailbox' ? `mbox:${root()}` : arg;
      if (!label) throw new Error('informe o rótulo (ex.: profile:<raiz>)');
      const k = await obs.responsible(label);
      const nodes = new Map(obs.nodes().map((n) => [n.key, n]));
      return {
        table: {
          cols: ['#', 'node', 'alive', 'addr'],
          rows: k.map((r, i) => {
            const n = nodes.get(r.key);
            return [i + 1, r.name, !n || n.alive === null ? '?' : n.alive ? 'yes' : 'no', r.addr];
          }),
        },
      };
    }

    case 'record': {
      const type = (t[1] ?? '').toLowerCase();
      if (!REC_TYPES.includes(type)) throw new Error(`use: record <${REC_TYPES.join('|')}> <raiz>`);
      const res = await obs.readRecord(type, root());
      return {
        table: {
          cols: ['node', 'version (ts)', 'content'],
          rows: res.map((r) => {
            if (r.error) return [r.node, 'erro', r.error];
            if (!r.rec) return [r.node, 'não tem', ''];
            const b = r.rec.body ?? {};
            // Backup é cifrado: mostra só tamanho e data.
            const what = type === 'backup' ? `${String(b.data ?? '').length} caracteres cifrados` : type === 'head' ? `seq ${b.seq}` : JSON.stringify(b).slice(0, 160);
            return [r.node, new Date(r.rec.ts).toISOString().replace('T', ' ').slice(0, 19), what];
          }),
        },
      };
    }

    case 'author': {
      const a = root();
      if (!ctx.formatLog) throw new Error('indisponível');
      const t0 = Date.now();
      return { text: ctx.formatLog(a, await obs.author(a), Date.now() - t0) };
    }
  }
  throw new Error(`comando sem implementação: ${spec.name}`);
}

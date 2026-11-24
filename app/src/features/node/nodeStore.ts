import { OnyxTor, type NodeState, type PeerEvent } from '../../../modules/onyx-tor';
import type { DeliveryState } from '../../design-system';
import { contactsStore } from '../contacts/useContacts';

/**
 * Store único do nó, fora da árvore React: sobrevive à navegação.
 * Conversas indexadas pela chave RAIZ do contato.
 *
 * Fase 1: mensagens só em memória — somem ao fechar o app (persistência: Fase 2).
 */
export type ChatMessage = {
  id: string;
  direction: 'in' | 'out';
  text: string;
  at: number;
  state?: DeliveryState;
  rttMs?: number;
  error?: string;
};

export type LogLine = { at: number; line: string };

export type NodeSnapshot = {
  available: boolean;
  state: NodeState;
  /** root -> mensagens */
  chats: Record<string, ChatMessage[]>;
  /** root -> último estado de conexão */
  peers: Record<string, PeerEvent>;
  /** root -> não lidas */
  unread: Record<string, number>;
  log: LogLine[];
};

const MAX_LOG = 300;

let snapshot: NodeSnapshot = {
  available: OnyxTor != null,
  state: OnyxTor?.getState() ?? { status: 'off' },
  chats: {},
  peers: {},
  unread: {},
  log: [],
};

const listeners = new Set<() => void>();
let openChat: string | null = null;

function set(patch: Partial<NodeSnapshot> | ((s: NodeSnapshot) => Partial<NodeSnapshot>)) {
  const p = typeof patch === 'function' ? patch(snapshot) : patch;
  snapshot = { ...snapshot, ...p };
  listeners.forEach((l) => l());
}

function pushLog(line: string, at = Date.now()) {
  set((s) => ({ log: [{ at, line }, ...s.log].slice(0, MAX_LOG) }));
}

function updateMessages(root: string, fn: (ms: ChatMessage[]) => ChatMessage[]) {
  set((s) => ({ chats: { ...s.chats, [root]: fn(s.chats[root] ?? []) } }));
}

let initialized = false;

/** Assina os eventos nativos uma única vez, durante toda a vida do app. */
function init() {
  if (initialized || !OnyxTor) return;
  initialized = true;

  OnyxTor.addListener('onStatus', (state) => {
    set({ state });
    pushLog(`status: ${state.status}${state.detail ? ` — ${state.detail}` : ''}`);
  });
  OnyxTor.addListener('onLog', (e) => pushLog(e.line, e.at));
  OnyxTor.addListener('onPeer', (e) => {
    if (e.root) {
      set((s) => ({ peers: { ...s.peers, [e.root!]: e } }));
      // Contato conhecido que se autenticou de um .onion novo: atualiza o endereço.
      if (e.state === 'open' && e.onion && contactsStore.byRoot(e.root)) {
        contactsStore.noteSender(e.root, e.onion, e.name ?? '').catch(() => {});
      }
    }
    const who = e.name || (e.root ? contactsStore.byRoot(e.root)?.name : null) || e.root?.slice(0, 8) || '?';
    pushLog(`peer ${who}: ${e.state}${e.detail ? ` (${e.detail})` : ''}`);
  });
  OnyxTor.addListener('onMessage', async (m) => {
    // Remetente já foi autenticado pelo handshake: desconhecido vira "pedido de mensagem".
    let status = 'request';
    try {
      status = await contactsStore.noteSender(m.root, m.onion, m.name);
    } catch (e) {
      pushLog(`erro ao registrar remetente: ${String(e)}`);
    }
    if (status === 'blocked') {
      pushLog(`mensagem de contato bloqueado ignorada (${m.name || m.root.slice(0, 8)})`);
      return;
    }
    updateMessages(m.root, (ms) => [...ms, { id: m.id, direction: 'in', text: m.text, at: m.receivedAt }]);
    if (openChat !== m.root) set((s) => ({ unread: { ...s.unread, [m.root]: (s.unread[m.root] ?? 0) + 1 } }));
  });
  OnyxTor.addListener('onDelivery', (d) => {
    updateMessages(d.root, (ms) => ms.map((m) => (m.id === d.id ? { ...m, state: 'delivered', rttMs: d.rttMs } : m)));
  });
  OnyxTor.addListener('onSendFailed', (f) => {
    const ids = new Set(f.ids);
    updateMessages(f.root, (ms) => ms.map((m) => (ids.has(m.id) ? { ...m, state: 'failed', error: f.reason } : m)));
  });
}

export const nodeStore = {
  subscribe(listener: () => void) {
    init();
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: () => snapshot,

  async start() {
    init();
    try {
      await OnyxTor?.start();
    } catch (e) {
      pushLog(`erro ao iniciar: ${String(e)}`);
    }
  },

  async stop() {
    await OnyxTor?.stop();
  },

  /** Abre o circuito antes da 1ª mensagem (aquecimento). */
  async warmUp(root: string, onion: string) {
    if (!OnyxTor || snapshot.state.status !== 'ready') return;
    const st = snapshot.peers[root]?.state;
    if (st === 'open' || st === 'connecting' || st === 'retrying') return;
    try {
      await OnyxTor.connect(root, onion);
    } catch (e) {
      pushLog(`erro ao conectar: ${String(e)}`);
    }
  },

  async send(root: string, onion: string, text: string) {
    const body = text.trim();
    if (!OnyxTor || !body) return;
    try {
      const id = await OnyxTor.send(root, onion, body);
      updateMessages(root, (ms) => [...ms, { id, direction: 'out', text: body, at: Date.now(), state: 'sending' }]);
    } catch (e) {
      pushLog(`erro ao enviar: ${String(e)}`);
    }
  },

  /** Reenvia uma mensagem que falhou (gera novo id). */
  async retry(root: string, onion: string, messageId: string) {
    const msg = snapshot.chats[root]?.find((m) => m.id === messageId);
    if (!msg) return;
    updateMessages(root, (ms) => ms.filter((m) => m.id !== messageId));
    await nodeStore.send(root, onion, msg.text);
  },

  setOpenChat(root: string | null) {
    openChat = root;
    if (root && snapshot.unread[root]) set((s) => ({ unread: { ...s.unread, [root]: 0 } }));
  },
};

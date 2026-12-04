import { AppState } from 'react-native';

import { OnyxTor, type E2eeEvent, type InboundMessage, type NodeState, type PeerEvent } from '../../../modules/onyx-tor';
import { contactsStore } from '../contacts/useContacts';
import {
  deleteMessage,
  insertMessage,
  loadRecent,
  markSeen,
  updateMessageState,
  type ChatMessage,
} from '../messages/messagesDb';

export type { ChatMessage };

/**
 * Store único do nó, fora da árvore React: sobrevive à navegação.
 * Conversas indexadas pela chave RAIZ do contato e persistidas no banco cifrado
 * (SQLCipher) — o estado em memória é um espelho para a UI.
 */
export type LogLine = { at: number; line: string };

export type NodeSnapshot = {
  available: boolean;
  state: NodeState;
  /** root -> mensagens (as mais recentes carregadas do banco + novas) */
  chats: Record<string, ChatMessage[]>;
  /** root -> último estado de conexão */
  peers: Record<string, PeerEvent>;
  /** root -> não lidas */
  unread: Record<string, number>;
  /** root -> estado da criptografia ponta a ponta */
  e2ee: Record<string, E2eeEvent>;
  /** roots cuja chave de criptografia mudou (alerta até o usuário dispensar) */
  keyChanged: Record<string, boolean>;
  log: LogLine[];
  /** Histórico já carregado do banco. */
  historyLoaded: boolean;
};

const MAX_LOG = 300;

let snapshot: NodeSnapshot = {
  available: OnyxTor != null,
  state: OnyxTor?.getState() ?? { status: 'off' },
  chats: {},
  peers: {},
  unread: {},
  e2ee: {},
  keyChanged: {},
  log: [],
  historyLoaded: false,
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

/** Aplica um patch na mensagem em memória e no banco. */
function patchMessage(root: string, id: string, patch: Partial<ChatMessage>) {
  updateMessages(root, (ms) => ms.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  if (patch.state) {
    updateMessageState(id, patch.state, { rttMs: patch.rttMs, error: patch.error }).catch((e) =>
      pushLog(`erro ao gravar estado: ${String(e)}`),
    );
  }
}

const persistError = (e: unknown) => pushLog(`erro ao gravar mensagem: ${String(e)}`);

let initialized = false;
let historyPromise: Promise<void> | null = null;

function loadHistory() {
  const pending = new Set(OnyxTor?.outboxIds() ?? []);
  historyPromise ??= loadRecent(200, pending)
    .then(({ chats, unread }) => {
      // Mescla com o que chegou enquanto o banco abria (evento antes do load).
      set((s) => {
        const merged: Record<string, ChatMessage[]> = { ...chats };
        for (const [root, ms] of Object.entries(s.chats)) {
          const known = new Set((merged[root] ?? []).map((m) => m.id));
          merged[root] = [...(merged[root] ?? []), ...ms.filter((m) => !known.has(m.id))];
        }
        return { chats: merged, unread: { ...unread, ...s.unread }, historyLoaded: true };
      });
    })
    .catch((e) => {
      historyPromise = null;
      pushLog(`erro ao abrir histórico: ${String(e)}`);
    });
  return historyPromise;
}

/** Assina os eventos nativos uma única vez, durante toda a vida do app. */
function init() {
  if (initialized || !OnyxTor) return;
  initialized = true;
  loadHistory();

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
        contactsStore.noteSender(e.root, e.onion, e.name ?? '', e.username).catch(() => {});
      }
    }
    const who = e.name || (e.root ? contactsStore.byRoot(e.root)?.name : null) || e.root?.slice(0, 8) || '?';
    pushLog(`peer ${who}: ${e.state}${e.detail ? ` (${e.detail})` : ''}`);
  });
  OnyxTor.addListener('onMessage', (m) => {
    handleInbound(m).catch((e) => pushLog(`erro ao receber mensagem: ${String(e)}`));
  });
  // Mensagens que chegaram mas não foram gravadas (ex.: o app morreu no meio): reentrega.
  loadHistory().then(() => {
    for (const m of OnyxTor?.pendingInbound() ?? []) handleInbound(m).catch(() => {});
  });

  OnyxTor.addListener('onQueued', (q) => {
    for (const id of q.ids) patchMessage(q.root, id, { state: 'queued', error: q.reason });
  });

  async function handleInbound(m: InboundMessage) {
    // Remetente já foi autenticado pelo handshake: desconhecido vira "pedido de mensagem".
    let status = 'request';
    try {
      status = await contactsStore.noteSender(m.root, m.onion, m.name, m.username);
    } catch (e) {
      pushLog(`erro ao registrar remetente: ${String(e)}`);
    }
    if (status === 'blocked') {
      pushLog(`mensagem de contato bloqueado ignorada (${m.name || m.root.slice(0, 8)})`);
      OnyxTor?.ackInbound([m.id]);
      return;
    }
    const msg: ChatMessage = { id: m.id, direction: 'in', text: m.text, at: m.receivedAt };
    const seen = openChat === m.root;
    let isNew = true;
    try {
      isNew = await insertMessage(m.root, msg, seen);
      OnyxTor?.ackInbound([m.id]); // gravada (ou já existia): pode sair da fila de entrada nativa
    } catch (e) {
      persistError(e); // não confirma: será reentregue na próxima abertura
    }
    if (!isNew) return; // duplicata (reenvio após reinício)
    updateMessages(m.root, (ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, msg]));
    if (!seen) set((s) => ({ unread: { ...s.unread, [m.root]: (s.unread[m.root] ?? 0) + 1 } }));
  }
  OnyxTor.addListener('onDelivery', (d) => {
    // rttMs < 0: recibo que veio pela mailbox (sem medição de ida e volta).
    patchMessage(d.root, d.id, { state: 'delivered', rttMs: d.rttMs >= 0 ? d.rttMs : undefined, error: undefined });
  });
  OnyxTor.addListener('onStored', (st) => {
    // Para "guardada", o campo error leva o detalhe de ONDE (ex.: "em 3 supernós + 2 amigos").
    for (const id of st.ids) patchMessage(st.root, id, { state: 'stored', error: st.detail });
  });

  // Mailbox de amigos: só contatos aceitos (com .onion) podem guardar/receber a lista (ADR 0018).
  const syncFriends = () => {
    const friends: Record<string, string> = {};
    for (const c of contactsStore.getSnapshot()) if (c.status === 'accepted' && c.onion) friends[c.root] = c.onion;
    const key = JSON.stringify(friends);
    if (key === lastFriends) return;
    lastFriends = key;
    try {
      OnyxTor?.setMailboxFriends(friends);
    } catch (e) {
      pushLog(`erro ao atualizar mailbox de amigos: ${String(e)}`);
    }
  };
  let lastFriends = '';
  contactsStore.subscribe(syncFriends);
  contactsStore.ensureLoaded().then(syncFriends).catch(() => {});

  // Ao voltar para o app, busca o que chegou na mailbox enquanto estava fora.
  AppState.addEventListener('change', (s) => {
    if (s === 'active') OnyxTor?.fetchMailbox();
  });
  OnyxTor.addListener('onSendFailed', (f) => {
    for (const id of f.ids) patchMessage(f.root, id, { state: 'failed', error: f.reason });
  });
  OnyxTor.addListener('onE2ee', (e) => {
    if (e.state === 'identity-changed') {
      set((s) => ({ keyChanged: { ...s.keyChanged, [e.root]: true } }));
    } else {
      set((s) => ({ e2ee: { ...s.e2ee, [e.root]: e } }));
    }
    if (e.state !== 'ready' || e.detail) {
      const who = contactsStore.byRoot(e.root)?.name ?? e.root.slice(0, 8);
      pushLog(`e2ee ${who}: ${e.state}${e.detail ? ` (${e.detail})` : ''}`);
    }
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
      const msg: ChatMessage = { id, direction: 'out', text: body, at: Date.now(), state: 'sending' };
      updateMessages(root, (ms) => [...ms, msg]);
      insertMessage(root, msg, true).catch(persistError);
    } catch (e) {
      pushLog(`erro ao enviar: ${String(e)}`);
    }
  },

  /** Reenvia uma mensagem que falhou (gera novo id; a antiga é removida). */
  async retry(root: string, onion: string, messageId: string) {
    const msg = snapshot.chats[root]?.find((m) => m.id === messageId);
    if (!msg) return;
    updateMessages(root, (ms) => ms.filter((m) => m.id !== messageId));
    deleteMessage(messageId).catch(persistError);
    await nodeStore.send(root, onion, msg.text);
  },

  /** Linha no diagnóstico (outros módulos: backup, atualização de cartão). */
  log(line: string) {
    pushLog(line);
  },

  setOpenChat(root: string | null) {
    openChat = root;
    if (root && snapshot.unread[root]) {
      set((s) => ({ unread: { ...s.unread, [root]: 0 } }));
    }
    if (root) markSeen(root).catch(() => {});
  },

  /** Some com a conversa em memória (o banco já foi limpo ao remover o contato). */
  forgetChat(root: string) {
    set((s) => {
      const drop = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== root));
      return { chats: drop(s.chats), unread: drop(s.unread), e2ee: drop(s.e2ee), keyChanged: drop(s.keyChanged) };
    });
  },

  dismissKeyChanged(root: string) {
    set((s) => ({ keyChanged: { ...s.keyChanged, [root]: false } }));
  },

  /** Esquece o histórico em memória (após apagar identidade/contatos). */
  resetHistory() {
    historyPromise = null;
    set({ chats: {}, unread: {}, historyLoaded: false });
    loadHistory();
  },
};

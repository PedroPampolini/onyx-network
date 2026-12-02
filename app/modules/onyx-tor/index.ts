import { NativeModule, requireOptionalNativeModule } from 'expo';

/**
 * Ponte JS para o nó nativo (identidade + Tor + Onion Service) — ver android/src/main/java/app/onyx/tor.
 *
 * Só existe em development builds Android. No Expo Go / web, `OnyxTor` é `null`.
 */

export type NodeStatus = 'off' | 'starting' | 'publishing' | 'ready' | 'stopping' | 'error';

export type NodeState = {
  status: NodeStatus;
  detail?: string | null;
  /** Endereço onion v3 SEM o sufixo ".onion". */
  onion?: string | null;
  socksPort?: number;
  torVersion?: string;
};

export type IdentityStatus = {
  exists: boolean;
  /** Chave pública raiz (base64url) — identifica a PESSOA. */
  root?: string | null;
  /** Chave pública do aparelho (base64url). */
  device?: string | null;
  name?: string;
  /** @username verificado pelo cartório (imutável), se já registrado. */
  username?: string | null;
  usernameCert?: string | null;
};

/** Cartão de identidade já com assinatura verificada pelo nativo. */
export type VerifiedCard = {
  root: string;
  device: string;
  onion: string;
  name: string;
  issuedAt: number;
  /** Só preenchido se o certificado do cartório for válido e da mesma identidade. */
  username: string | null;
  hasUsernameCert: boolean;
};

export type InboundMessage = {
  id: string;
  /** Remetente AUTENTICADO pelo handshake. */
  root: string;
  onion: string;
  name: string;
  username: string | null;
  text: string;
  sentAt: number;
  receivedAt: number;
};

export type PeerState = 'connecting' | 'retrying' | 'open' | 'closed' | 'failed';
export type DeliveryEvent = { root: string; id: string; rttMs: number };
export type PeerEvent = {
  root: string | null;
  onion: string | null;
  name: string | null;
  username?: string | null;
  state: PeerState;
  detail?: string | null;
};
/** Frame não tratado pelo nativo (ex.: respostas "rpc-r" do supernó). `frame` é JSON. */
export type FrameEvent = { root: string; frame: string };
export type SendFailedEvent = { root: string; ids: string[]; reason: string };
/** Mensagens guardadas numa mailbox para entrega posterior (destinatário offline). */
export type StoredEvent = { root: string; ids: string[]; via: 'mailbox'; /** ex.: "no supernó + 2 amigos" */ detail: string };
/** Mailbox de amigos (ADR 0018). */
export type MailboxStatus = {
  hosting: boolean;
  /** .onion de mailbox já publicado. */
  hostReady: boolean;
  useContacts: boolean;
  target: number;
  hosted: { boxes: number; items: number; bytes: number };
  /** Raízes dos contatos cujas caixas este aparelho guarda. */
  hostedFor: string[];
  /** Caixas que amigos me concederam. */
  myBoxes: { host: string; since: number; state: string }[];
  /** Pedidos de caixa ainda sem resposta. */
  pending: string[];
};
/** Ainda não entregue nem guardado: fica na fila de saída e tenta de novo sozinho (ADR 0017). */
export type QueuedEvent = { root: string; ids: string[]; reason: string };
/** Estado da criptografia ponta a ponta com um contato. */
export type E2eeState = 'negotiating' | 'ready' | 'error' | 'identity-changed';
export type E2eeEvent = { root: string; state: E2eeState; detail?: string | null };
export type LogEvent = { line: string; at: number };

type OnyxTorEvents = {
  onStatus(state: NodeState): void;
  onMessage(msg: InboundMessage): void;
  onDelivery(evt: DeliveryEvent): void;
  onPeer(evt: PeerEvent): void;
  onSendFailed(evt: SendFailedEvent): void;
  onStored(evt: StoredEvent): void;
  onQueued(evt: QueuedEvent): void;
  onE2ee(evt: E2eeEvent): void;
  onFrame(evt: FrameEvent): void;
  onLog(evt: LogEvent): void;
};

declare class OnyxTorNativeModule extends NativeModule<OnyxTorEvents> {
  // identidade
  identityStatus(): IdentityStatus;
  /** Retorna as 24 palavras. Mostre UMA vez; não persista no JS. */
  createIdentity(name: string): Promise<string[]>;
  restoreIdentity(words: string, name: string): Promise<void>;
  setName(name: string): Promise<void>;
  wipeIdentity(): Promise<void>;
  myCard(): Promise<string>;
  /** Número de segurança (60 dígitos); null antes da primeira sessão cifrada. */
  safetyNumber(root: string): Promise<string | null>;
  /** Supernó: .onion + chave do cartório. Liga a mailbox nativa (ADR 0016). */
  setSupernode(onion: string | null, registryKey: string | null): void;
  /** Busca agora as mensagens guardadas na mailbox. */
  fetchMailbox(): void;
  /** Mailbox de amigos: guardar mensagens de amigos, usar amigos como mailbox e quantos (1–5). */
  setMailboxPolicy(hosting: boolean, useContacts: boolean, target: number): void;
  /** Contatos aceitos (raiz → .onion). */
  setMailboxFriends(friends: Record<string, string>): void;
  mailboxStatus(): MailboxStatus;
  /** Ids ainda na fila de saída nativa. */
  outboxIds(): string[];
  /** Mensagens recebidas que o app ainda não confirmou ter gravado (reentrega após o app morrer). */
  pendingInbound(): InboundMessage[];
  /** Confirma que essas mensagens recebidas já estão no banco. */
  ackInbound(ids: string[]): void;
  /** Chave pública do cartório de @username (null desliga a verificação). */
  setRegistryKey(key: string | null): void;
  /** Guarda o certificado do próprio @username (confere assinatura e identidade). */
  setUsernameCert(cert: string): Promise<void>;
  /** Certificado + prova de inclusão + tree head assinado do log de transparência. */
  verifyUsernameInLog(
    cert: string,
    proof: string[],
    size: number,
    root: string,
    ts: number,
    sig: string,
  ): Promise<{ username: string; root: string; inLog: boolean }>;
  /** O tree head novo (assinado) estende o antigo? false = log reescrito ou assinatura inválida. */
  verifyLogConsistency(
    oldSize: number,
    oldRoot: string,
    newSize: number,
    newRoot: string,
    newTs: number,
    newSig: string,
    proof: string[],
  ): Promise<boolean>;
  /** Frame JSON cru (sem E2EE) pela sessão autenticada — RPC com o supernó. */
  sendFrame(root: string, onion: string, frame: string): Promise<void>;
  /** Cifra o backup com chave derivada da frase (ADR 0019). */
  sealBackup(plain: string): Promise<string>;
  /** null = backup de outra identidade ou adulterado. */
  openBackup(blob: string): Promise<string | null>;
  /** O contato mudou de .onion: a fila de saída passa a usar o novo e tenta já. */
  updatePeerOnion(root: string, onion: string): void;
  // rede de supernós (ADR 0020) — sessões anônimas, registros assinados pela raiz
  /** Sementes da rede (qualquer supernó serve de entrada). */
  netSetSeeds(seeds: string[]): void;
  netStatus(): { ready: boolean; known: number; seeds: number };
  /** Grava o backup (já cifrado) nos K supernós responsáveis. */
  netBackupPut(blob: string, ts: number): Promise<{ nodes: string[]; stored: number; failed: string[] }>;
  /** Backup mais novo na rede (null = nenhum). `stale` = supernós que tinham uma versão mais antiga. */
  netBackupGet(): Promise<{ blob: string; ts: number; nodes: string[]; stale: string[] } | null>;
  /** Chave hex do banco SQLCipher (gerada e guardada no Keystore). */
  databaseKey(): string;
  parseCard(text: string): Promise<VerifiedCard>;
  // nó
  getState(): NodeState;
  start(): Promise<void>;
  stop(): Promise<void>;
  connect(root: string, onion: string): Promise<void>;
  /** Retorna o id da mensagem; confirmação via `onDelivery`, falha via `onSendFailed`. */
  send(root: string, onion: string, text: string): Promise<string>;
}

export const OnyxTor = requireOptionalNativeModule<OnyxTorNativeModule>('OnyxTor');

const ONION_RE = /^[a-z2-7]{56}$/;

export function normalizeOnion(input: string): string | null {
  const host = input.trim().toLowerCase().replace(/^(ws|http):\/\//, '').split('/')[0].replace(/\.onion$/, '');
  return ONION_RE.test(host) ? host : null;
}

/** Impressão digital curta e legível da chave raiz (para comparar pessoalmente). */
export function fingerprint(root: string): string {
  return root.replace(/[-_]/g, '').slice(0, 16).toUpperCase().match(/.{1,4}/g)!.join(' ');
}

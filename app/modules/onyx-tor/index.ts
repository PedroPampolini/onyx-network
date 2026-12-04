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
};

/** Cartão de identidade já com assinatura verificada pelo nativo. */
export type VerifiedCard = {
  root: string;
  device: string;
  onion: string;
  name: string;
  issuedAt: number;
};

export type InboundMessage = {
  id: string;
  /** Remetente AUTENTICADO pelo handshake. */
  root: string;
  onion: string;
  name: string;
  /** Sempre null desde o ADR 0021 (o @ do cartório saiu; nome#tag vem do perfil público). */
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

/** Entrada do log de um autor (Fase 5c). `deleted` = apagada pelo autor (sobra só a marca). */
export type LogEntry = {
  seq: number;
  hash: string;
  prev: string;
  kind: 'post' | 'delete' | 'deleted' | 'reply' | 'like';
  text: string | null;
  target: string | null;
  ts: number;
  deleted: boolean;
  /** Registro assinado (JSON) — null para apagadas. */
  rec: string | null;
};
export type LogRead = { headSeq: number; headHash: string; entries: LogEntry[]; stale: string[]; from: string[] };
export type Ref = { author: string; kind: 'reply' | 'like'; seq: number; hash: string; text: string | null; ts: number };
export type PostResult = { entry: string; seq: number; hash: string; ts: number; nodes: string[]; failed: string[] };

/** Perfil público (registro "profile" da rede, ADR 0021). */
export type PublicProfile = { name: string; display: string; bio: string; photo: string; tag: string; nonce: string; ts: number };

type OnyxTorEvents = {
  onStatus(state: NodeState): void;
  /** Internet do aparelho caiu/voltou (APKs antigos não emitem). */
  onConnectivity(e: { online: boolean }): void;
  onMessage(msg: InboundMessage): void;
  onDelivery(evt: DeliveryEvent): void;
  onPeer(evt: PeerEvent): void;
  onSendFailed(evt: SendFailedEvent): void;
  onStored(evt: StoredEvent): void;
  onQueued(evt: QueuedEvent): void;
  onE2ee(evt: E2eeEvent): void;
  onFrame(evt: FrameEvent): void;
  onLog(evt: LogEvent): void;
  /** Prova de trabalho da tag: tentativas feitas até agora (~64 em média). */
  onTagProgress(evt: { tries: number }): void;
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
  // 5a — perfil público e nome#tag (ADR 0021)
  /** Tag já gerada para este nome de usuário (null = ainda não). A tag é da chave E do nome (tag v2). */
  myTag(name: string): { nonce: string; tag: string } | null;
  /** Prova de trabalho da tag do nome de usuário (~30–60 s em média; é sorteio). Progresso em onTagProgress. */
  mineTag(name: string): Promise<{ nonce: string; tag: string; ms: number }>;
  cancelMineTag(): void;
  /** Último perfil publicado por este aparelho. */
  myProfile(): PublicProfile | null;
  /** photo = hash de foto já publicada ou ""; photoData/photoMime = foto nova (base64url). */
  publishProfile(
    name: string,
    display: string,
    bio: string,
    photo: string,
    photoData: string | null,
    photoMime: string | null,
  ): Promise<{ nodes: string[]; failed: string[]; name: string; tag: string; photo: string }>;
  getProfile(author: string): Promise<(PublicProfile & { author: string; nodes: string[] }) | null>;
  /**
   * Depois de restaurar a frase: lê o MEU perfil na rede e guarda perfil + tag neste aparelho (null = não há).
   * `recovered` = veio da rede agora (false = o aparelho já tinha). APKs antigos não têm esta função.
   */
  recoverMyProfile?(): Promise<(PublicProfile & { recovered: boolean }) | null>;
  /** Busca exata por nome normalizado; só volta quem tem a prova da tag válida. */
  searchName(name: string): Promise<{ name: string; tag: string; author: string; ts: number }[]>;
  /** Cartão do autor publicado na rede (para "Conversar"). */
  getCard(author: string): Promise<string | null>;
  getBlob(hash: string): Promise<{ mime: string; data: string } | null>;
  // 5c — posts e feed
  /** Assina e publica um post no meu log. `entry` = registro assinado (o app guarda para republicar). */
  postPublish(text: string): Promise<PostResult>;
  /** Apaga um post meu (entrada "delete" assinada apontando para o hash dele). */
  postDelete(targetHash: string): Promise<PostResult>;
  /**
   * Fila de envio: só ASSINA a próxima entrada do meu log (rápido, sem rede). O app guarda e publica depois com
   * logRepublish. `to` = post alvo (reply/like) ou entrada apagada (delete). APKs antigos não têm esta função.
   */
  entrySign?(kind: 'post' | 'reply' | 'like' | 'delete', text: string | null, to: string | null, toAuthor: string | null): Promise<PostResult>;
  /** Republica minhas entradas + cabeça nova (mantém réplicas; cobre publicações que falharam). */
  logRepublish(entries: string[]): Promise<{ nodes: string[]; failed: string[]; stored: number }>;
  // 5d — interações (a entrada mora no MEU log; o "ref" vai para o índice do post)
  postReply(text: string, to: string, toAuthor: string): Promise<PostResult & { refNodes: string[] }>;
  postLike(to: string, toAuthor: string): Promise<PostResult & { refNodes: string[] }>;
  /** Desfaz curtida/resposta minha (entrada "delete" + ref inativo). */
  undoInteraction(kind: 'like' | 'reply', seq: number, hash: string, to: string, toAuthor: string): Promise<PostResult & { refNodes: string[] }>;
  /** Interações ativas de um post (assinaturas conferidas). Contagens aproximadas. */
  getRefs(to: string): Promise<Ref[]>;
  /** Lê o log de um autor a partir de `fromSeq`, com a corrente conferida. Lança erro se o log foi adulterado. */
  logRead(author: string, fromSeq: number, knownHash: string, max: number): Promise<LogRead>;
  /** O aparelho tem internet agora? (APKs antigos não têm esta função.) */
  isOnline?(): boolean;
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

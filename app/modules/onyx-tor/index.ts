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
export type VerifiedCard = { root: string; device: string; onion: string; name: string; issuedAt: number };

export type InboundMessage = {
  id: string;
  /** Remetente AUTENTICADO pelo handshake. */
  root: string;
  onion: string;
  name: string;
  text: string;
  sentAt: number;
  receivedAt: number;
};

export type PeerState = 'connecting' | 'retrying' | 'open' | 'closed' | 'failed';
export type DeliveryEvent = { root: string; id: string; rttMs: number };
export type PeerEvent = { root: string | null; onion: string | null; name: string | null; state: PeerState; detail?: string | null };
export type SendFailedEvent = { root: string; ids: string[]; reason: string };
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
  onE2ee(evt: E2eeEvent): void;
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

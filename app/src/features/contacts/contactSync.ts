import { OnyxTor } from '../../../modules/onyx-tor';
import { followsStore, type Follow } from '../follows/follows';
import { recovery } from '../identity/recovery';
import { nodeStore } from '../node/nodeStore';
import { contactsStore, type Contact } from './useContacts';

/**
 * Contatos que sobrevivem à troca de aparelho (ADR 0019), pela rede de supernós (ADR 0020 e 0023):
 *
 *  - BACKUP: a lista de contatos (e de quem eu sigo, Fase 5b) vai cifrada com chave derivada da frase (o supernó não
 *    lê), como registro assinado nos K supernós responsáveis por "backup:<raiz>". Ao restaurar a frase, os contatos
 *    voltam. Regra de segurança: nada é enviado antes de ler o backup que já existe; senão um aparelho
 *    recém-restaurado (lista vazia) apagaria o backup.
 *  - CARTÃO NOVO: contato inalcançável → pede à rede o registro "card" mais recente dele. Assinatura, raiz e data
 *    são conferidas; o .onion novo passa a valer.
 */

type BackupContact = Pick<Contact, 'root' | 'name' | 'onion' | 'device' | 'card' | 'status' | 'username'>;
type BackupFollow = Pick<Follow, 'root' | 'name' | 'tag' | 'display' | 'photo' | 'followedAt'>;
/** `follows` (Fase 5b) é opcional: backups antigos não têm. */
type Snapshot = { v: 1; ts: number; contacts: BackupContact[]; follows?: BackupFollow[] };

const UPLOAD_DELAY_MS = 10_000;
const CARD_RETRY_MS = 10 * 60 * 1000;

const hasNet = () => typeof OnyxTor?.netBackupGet === 'function';

let restored = false;
let restoring: Promise<boolean> | null = null;
let lastUploaded = '';
let uploadTimer: ReturnType<typeof setTimeout> | null = null;
const cardTried = new Map<string, number>();

function snapshotKey(list: BackupContact[]): string {
  return JSON.stringify([...list].sort((a, b) => (a.root < b.root ? -1 : 1)));
}

function currentContacts(): BackupContact[] {
  return contactsStore.getSnapshot().map(({ root, name, onion, device, card, status, username }) => ({
    root,
    name,
    onion,
    device,
    card,
    status,
    username,
  }));
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Lê o backup na rede (uma vez por execução) e traz os contatos que faltam aqui. */
function restoreOnce(): Promise<boolean> {
  if (restored) return Promise.resolve(true);
  if (!restoring) {
    restoring = (async () => {
      recovery.report('backup', 'run');
      const r = await OnyxTor!.netBackupGet();
      let contacts = 0;
      let follows = 0;
      if (r?.blob) {
        if (r.stale.length) nodeStore.log(`backup: ${r.stale.join(', ')} tinham uma versão antiga`);
        const where = `rede (${r.nodes.join(', ')})`;
        const plain = await OnyxTor!.openBackup(r.blob);
        if (plain == null) {
          nodeStore.log(`backup em ${where} não abre com esta frase — ignorado`);
        } else {
          // Só ADICIONA contatos que faltam: os que já existem no aparelho não mudam.
          const snap = JSON.parse(plain) as Snapshot;
          contacts = await contactsStore.importBackup(Array.isArray(snap.contacts) ? snap.contacts : []);
          if (contacts) nodeStore.log(`backup: ${contacts} contato(s) restaurado(s) de ${where}`);
          follows = await followsStore.importBackup(Array.isArray(snap.follows) ? snap.follows : []);
          if (follows) nodeStore.log(`backup: voltou a seguir ${follows} perfil(is)`);
        }
      }
      if (!r?.blob) recovery.report('backup', 'none', 'nenhum backup na rede');
      else recovery.report('backup', 'ok', `${contacts} contato(s) · seguindo ${follows}`);
      restored = true;
      return true;
    })()
      .catch((e) => {
        nodeStore.log(`backup: não deu para ler agora (${errText(e)})`);
        recovery.report('backup', 'fail', 'a rede não respondeu; tentando de novo em 1 min');
        return false;
      })
      .finally(() => {
        restoring = null;
      });
  }
  return restoring;
}

async function upload() {
  if (!OnyxTor || !hasNet()) return;
  await contactsStore.ensureLoaded();
  // Nunca grava sem antes ler o que já existe na rede.
  if (!(await restoreOnce())) {
    scheduleUpload(60_000);
    return;
  }
  await followsStore.ensureLoaded();
  const contacts = currentContacts();
  const follows: BackupFollow[] = followsStore
    .getSnapshot()
    .map(({ root, name, tag, display, photo, followedAt }) => ({ root, name, tag, display, photo, followedAt }));
  const key = snapshotKey(contacts) + JSON.stringify([...follows].sort((a, b) => (a.root < b.root ? -1 : 1)));
  if (key === lastUploaded) return;
  const ts = Date.now();
  const snap: Snapshot = { v: 1, ts, contacts, follows };
  const blob = await OnyxTor.sealBackup(JSON.stringify(snap));
  try {
    const r = await OnyxTor.netBackupPut(blob, ts);
    if (r.nodes.length) {
      nodeStore.log(`backup salvo na rede: ${r.nodes.join(', ')}${r.failed.length ? ` (falhou em ${r.failed.join(', ')})` : ''}`);
      lastUploaded = key;
      return;
    }
    nodeStore.log('backup na rede: nenhum supernó aceitou');
  } catch (e) {
    nodeStore.log(`backup na rede: falhou (${errText(e)})`);
  }
  scheduleUpload(60_000); // tenta de novo em 1 min
}

function scheduleUpload(delay = UPLOAD_DELAY_MS) {
  if (!hasNet()) return;
  if (uploadTimer) clearTimeout(uploadTimer);
  uploadTimer = setTimeout(() => {
    uploadTimer = null;
    upload().catch(() => {});
  }, delay);
}

/** Contato inalcançável: a rede tem um cartão mais novo dele? */
async function refreshCard(root: string) {
  if (!OnyxTor || typeof OnyxTor.getCard !== 'function') return;
  const c = contactsStore.byRoot(root);
  if (!c || c.status === 'blocked') return;
  const now = Date.now();
  if (now - (cardTried.get(root) ?? 0) < CARD_RETRY_MS) return;
  cardTried.set(root, now);
  try {
    const encoded = await OnyxTor.getCard(root);
    if (!encoded) return;
    const card = await contactsStore.applyCard(root, encoded);
    if (!card) return;
    OnyxTor.updatePeerOnion(root, card.onion);
    nodeStore.log(`${c.name}: endereço atualizado pela rede (cartão mais recente)`);
  } catch (e) {
    cardTried.delete(root); // tenta de novo na próxima falha
    nodeStore.log(`cartão de ${c.name}: ${errText(e)}`);
  }
}

let started = false;
function start() {
  if (started || !OnyxTor) return;
  started = true;
  OnyxTor.addListener('onStatus', (st) => {
    if (st.status === 'ready') scheduleUpload(2_000); // lê (restaura) e depois grava se mudou
  });
  contactsStore.subscribe(() => scheduleUpload());
  followsStore.subscribe(() => scheduleUpload());
  OnyxTor.addListener('onQueued', (q) => {
    refreshCard(q.root).catch(() => {});
  });
  OnyxTor.addListener('onPeer', (e) => {
    if (e.root && e.state === 'failed') refreshCard(e.root).catch(() => {});
  });
}

start();

export const contactSync = { refreshCard, backupNow: () => upload() };

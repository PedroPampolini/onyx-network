import { OnyxTor } from '../../../modules/onyx-tor';
import { nodeStore } from '../node/nodeStore';
import { rpc, supernode } from '../supernode/supernode';
import { contactsStore, type Contact } from './useContacts';

/**
 * Contatos que sobrevivem à troca de aparelho (ADR 0019), via supernó:
 *
 *  - BACKUP: a lista de contatos vai cifrada com chave derivada da frase (o supernó não lê).
 *    Ao restaurar a frase, os contatos voltam. Regra de segurança: nada é enviado antes de ler o
 *    backup que já existe; senão um aparelho recém-restaurado (lista vazia) apagaria o backup.
 *  - CARTÃO NOVO: contato inalcançável → pede ao supernó o cartão mais recente dele (o supernó
 *    guarda o de cada conexão). Assinatura, raiz e data são conferidas; o .onion novo passa a valer.
 */

type BackupContact = Pick<Contact, 'root' | 'name' | 'onion' | 'device' | 'card' | 'status' | 'username'>;
type Snapshot = { v: 1; ts: number; contacts: BackupContact[] };

const UPLOAD_DELAY_MS = 10_000;
const CARD_RETRY_MS = 10 * 60 * 1000;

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

/** Lê o backup do supernó (uma vez por execução) e traz os contatos que faltam aqui. */
function restoreOnce(): Promise<boolean> {
  if (restored) return Promise.resolve(true);
  if (!restoring) {
    restoring = (async () => {
      const r = await rpc<{ blob: string; ts: number } | null>('backup.get');
      if (r?.blob) {
        const plain = await OnyxTor!.openBackup(r.blob);
        if (plain == null) {
          nodeStore.log('backup no supernó não abre com esta frase — ignorado');
        } else {
          const snap = JSON.parse(plain) as Snapshot;
          const n = await contactsStore.importBackup(Array.isArray(snap.contacts) ? snap.contacts : []);
          if (n) nodeStore.log(`backup: ${n} contato(s) restaurado(s)`);
        }
      }
      restored = true;
      return true;
    })()
      .catch((e) => {
        nodeStore.log(`backup: não deu para ler agora (${errText(e)})`);
        return false;
      })
      .finally(() => {
        restoring = null;
      });
  }
  return restoring;
}

async function upload() {
  if (!OnyxTor || !supernode) return;
  await contactsStore.ensureLoaded();
  if (!(await restoreOnce())) return; // nunca grava sem antes ler o que já existe
  const contacts = currentContacts();
  const key = snapshotKey(contacts);
  if (key === lastUploaded) return;
  const ts = Date.now();
  const snap: Snapshot = { v: 1, ts, contacts };
  const blob = await OnyxTor.sealBackup(JSON.stringify(snap));
  try {
    await rpc('backup.put', { blob, ts });
    lastUploaded = key;
  } catch (e) {
    nodeStore.log(`backup: falhou ao salvar (${errText(e)})`);
  }
}

function scheduleUpload(delay = UPLOAD_DELAY_MS) {
  if (!supernode) return;
  if (uploadTimer) clearTimeout(uploadTimer);
  uploadTimer = setTimeout(() => {
    uploadTimer = null;
    upload().catch(() => {});
  }, delay);
}

/** Contato inalcançável: o supernó tem um cartão mais novo dele? */
async function refreshCard(root: string) {
  if (!OnyxTor || !supernode || root === supernode.registryKey) return;
  const c = contactsStore.byRoot(root);
  if (!c || c.status === 'blocked') return;
  const now = Date.now();
  if (now - (cardTried.get(root) ?? 0) < CARD_RETRY_MS) return;
  cardTried.set(root, now);
  try {
    const r = await rpc<{ card: string | null }>('card.get', { root });
    if (!r?.card) return;
    const card = await contactsStore.applyCard(root, r.card);
    if (!card) return;
    OnyxTor.updatePeerOnion(root, card.onion);
    nodeStore.log(`${c.name}: endereço atualizado pelo supernó (cartão mais recente)`);
  } catch (e) {
    cardTried.delete(root); // tenta de novo na próxima falha
    nodeStore.log(`cartão de ${c.name}: ${errText(e)}`);
  }
}

let started = false;
function start() {
  if (started || !OnyxTor || !supernode) return;
  started = true;
  OnyxTor.addListener('onStatus', (st) => {
    if (st.status === 'ready') scheduleUpload(2_000); // lê (restaura) e depois grava se mudou
  });
  contactsStore.subscribe(() => scheduleUpload());
  OnyxTor.addListener('onQueued', (q) => {
    refreshCard(q.root).catch(() => {});
  });
  OnyxTor.addListener('onPeer', (e) => {
    if (e.root && e.state === 'failed') refreshCard(e.root).catch(() => {});
  });
}

start();

export const contactSync = { refreshCard, backupNow: () => upload() };

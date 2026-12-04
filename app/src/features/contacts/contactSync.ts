import { OnyxTor } from '../../../modules/onyx-tor';
import { followsStore, type Follow } from '../follows/follows';
import { recovery } from '../identity/recovery';
import { nodeStore } from '../node/nodeStore';
import { rpc, supernode } from '../supernode/supernode';
import { contactsStore, type Contact } from './useContacts';

/**
 * Contatos que sobrevivem à troca de aparelho (ADR 0019), via supernó:
 *
 *  - BACKUP: a lista de contatos (e de quem eu sigo, Fase 5b) vai cifrada com chave derivada da frase (o supernó não lê).
 *    Ao restaurar a frase, os contatos voltam. Regra de segurança: nada é enviado antes de ler o
 *    backup que já existe; senão um aparelho recém-restaurado (lista vazia) apagaria o backup.
 *  - CARTÃO NOVO: contato inalcançável → pede ao supernó o cartão mais recente dele (o supernó
 *    guarda o de cada conexão). Assinatura, raiz e data são conferidas; o .onion novo passa a valer.
 */

type BackupContact = Pick<Contact, 'root' | 'name' | 'onion' | 'device' | 'card' | 'status' | 'username'>;
type BackupFollow = Pick<Follow, 'root' | 'name' | 'tag' | 'display' | 'photo' | 'followedAt'>;
/** `follows` (Fase 5b) é opcional: backups antigos não têm. */
type Snapshot = { v: 1; ts: number; contacts: BackupContact[]; follows?: BackupFollow[] };

const UPLOAD_DELAY_MS = 10_000;
const CARD_RETRY_MS = 10 * 60 * 1000;

/**
 * Fase 5.0b (ADR 0020): o backup também vai como registro assinado para os K supernós responsáveis da rede.
 * Durante a transição, grava nos DOIS (rede e supernó fixo) e, ao ler, fica com o mais novo.
 * Cada destino só é gravado se foi LIDO antes — falha de leitura num lado nunca apaga o backup de lá.
 */
const read = { net: false, old: false };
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

/** Lê o backup (rede e supernó fixo, uma vez por execução) e traz os contatos que faltam aqui. */
function restoreOnce(): Promise<boolean> {
  if (restored) return Promise.resolve(true);
  if (!restoring) {
    restoring = (async () => {
      recovery.report('backup', 'run');
      const found: { blob: string; ts: number; where: string }[] = [];
      const errors: string[] = [];
      if (hasNet() && !read.net) {
        try {
          const r = await OnyxTor!.netBackupGet();
          read.net = true;
          if (r?.blob) {
            found.push({ blob: r.blob, ts: r.ts, where: `rede (${r.nodes.join(', ')})` });
            if (r.stale.length) nodeStore.log(`backup: ${r.stale.join(', ')} tinham uma versão antiga`);
          }
        } catch (e) {
          errors.push(`rede: ${errText(e)}`);
        }
      }
      if (!read.old) {
        try {
          const r = await rpc<{ blob: string; ts: number } | null>('backup.get');
          read.old = true;
          if (r?.blob) found.push({ ...r, where: 'supernó' });
        } catch (e) {
          errors.push(`supernó: ${errText(e)}`);
        }
      }
      if (!read.net && !read.old) throw new Error(errors.join('; '));
      // Importa todos (só ADICIONA contatos que faltam), do mais novo para o mais antigo.
      let contacts = 0;
      let follows = 0;
      for (const b of found.sort((a, z) => z.ts - a.ts)) {
        const plain = await OnyxTor!.openBackup(b.blob);
        if (plain == null) {
          nodeStore.log(`backup em ${b.where} não abre com esta frase — ignorado`);
          continue;
        }
        const snap = JSON.parse(plain) as Snapshot;
        const n = await contactsStore.importBackup(Array.isArray(snap.contacts) ? snap.contacts : []);
        if (n) nodeStore.log(`backup: ${n} contato(s) restaurado(s) de ${b.where}`);
        const nf = await followsStore.importBackup(Array.isArray(snap.follows) ? snap.follows : []);
        if (nf) nodeStore.log(`backup: voltou a seguir ${nf} perfil(is)`);
        contacts += n;
        follows += nf;
      }
      if (!found.length) recovery.report('backup', 'none', 'nenhum backup na rede');
      else recovery.report('backup', 'ok', `${contacts} contato(s) · seguindo ${follows}`);
      // Só dá por lido quando os dois lados responderam (ou não há rede neste APK): senão tenta de novo depois.
      restored = read.old && (read.net || !hasNet());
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
  if (!OnyxTor || !supernode) return;
  await contactsStore.ensureLoaded();
  // Nunca grava sem antes ler o que já existe. Se um lado ainda não foi lido, ele fica de fora desta vez.
  if (!(await restoreOnce()) && !read.net && !read.old) return;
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
  let ok = true;
  if (read.net) {
    try {
      const r = await OnyxTor.netBackupPut(blob, ts);
      if (r.nodes.length) nodeStore.log(`backup salvo na rede: ${r.nodes.join(', ')}${r.failed.length ? ` (falhou em ${r.failed.join(', ')})` : ''}`);
      else ok = false;
    } catch (e) {
      ok = false;
      nodeStore.log(`backup na rede: falhou (${errText(e)})`);
    }
  }
  if (read.old) {
    try {
      await rpc('backup.put', { blob, ts });
    } catch (e) {
      ok = false;
      nodeStore.log(`backup no supernó: falhou (${errText(e)})`);
    }
  }
  // Algum lado falhou ou ainda não foi lido (ex.: rede iniciando): tenta de novo em 1 min.
  if (ok && restored) lastUploaded = key;
  else scheduleUpload(60_000);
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

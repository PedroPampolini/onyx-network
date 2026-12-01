import { useSyncExternalStore } from 'react';

import { OnyxTor, type VerifiedCard } from '../../../modules/onyx-tor';
import {
  clearContacts,
  deleteContact,
  listContacts,
  setContactStatus,
  upsertContact,
  type Contact,
  type ContactStatus,
} from './contactsDb';

/** Store em memória espelhando a tabela de contatos. */
let contacts: Contact[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function reload() {
  loading = listContacts().then((list) => {
    contacts = list;
    loaded = true;
    notify();
  });
  return loading;
}

export const contactsStore = {
  subscribe(l: () => void) {
    listeners.add(l);
    if (!loaded && !loading) reload().catch(() => {});
    return () => listeners.delete(l);
  },
  getSnapshot: () => contacts,
  byRoot: (root: string) => contacts.find((c) => c.root === root),
  /** Garante que a lista foi carregada do banco (eventos podem chegar antes da UI). */
  ensureLoaded: () => (loaded ? Promise.resolve() : (loading ?? reload())),

  /**
   * Valida o cartão (assinatura) no nativo e salva como contato aceito. Lança erro legível.
   * `knownUsername`: @username já verificado por outra via (busca no supernó com prova do log).
   */
  async addFromCard(cardText: string, myRoot?: string | null, knownUsername?: string | null): Promise<Contact> {
    if (!OnyxTor) throw new Error('Módulo nativo indisponível');
    const card = await OnyxTor.parseCard(cardText.trim());
    if (myRoot && card.root === myRoot) throw new Error('Esse é o seu próprio cartão.');
    await upsertContact({
      root: card.root,
      name: card.name || 'Sem nome',
      onion: card.onion,
      device: card.device,
      card: cardText.trim(),
      status: 'accepted',
      username: card.username ?? knownUsername ?? null,
    });
    await reload();
    return contactsStore.byRoot(card.root)!;
  },

  /**
   * Alguém AUTENTICADO (handshake ou envelope da mailbox verificado) escreveu sem estar nos
   * contatos: vira pedido. Retorna o status atual do contato (para ignorar bloqueados).
   * `onion`/`name` vazios = desconhecidos (ex.: mensagem normal vinda da mailbox) — não sobrescrevem.
   */
  async noteSender(root: string, onion: string, name: string, username?: string | null): Promise<ContactStatus> {
    await contactsStore.ensureLoaded();
    const c = contactsStore.byRoot(root);
    if (c) {
      if ((onion && c.onion !== onion) || (name && c.name !== name) || (username && c.username !== username)) {
        await upsertContact({ ...c, onion: onion || c.onion, name: name || c.name, username: username ?? c.username });
        await reload();
      }
      return c.status;
    }
    await upsertContact({ root, name: name || 'Sem nome', onion, device: '', card: '', status: 'request', username: username ?? null });
    await reload();
    return 'request';
  },

  /**
   * Cartão mais recente de um contato (ex.: do supernó, depois que ele restaurou a frase ou trocou de
   * aparelho). Só aplica se a assinatura confere, é a mesma raiz e é mais novo que o salvo.
   * Retorna o cartão aplicado, ou null se nada mudou.
   */
  async applyCard(root: string, cardText: string): Promise<VerifiedCard | null> {
    if (!OnyxTor) return null;
    await contactsStore.ensureLoaded();
    const c = contactsStore.byRoot(root);
    if (!c) return null;
    const card = await OnyxTor.parseCard(cardText.trim());
    if (card.root !== root) throw new Error('cartão de outra identidade');
    const current = c.card ? await OnyxTor.parseCard(c.card).catch(() => null) : null;
    if (current && card.issuedAt <= current.issuedAt) return null;
    if (card.onion === c.onion && card.device === c.device && c.card) return null;
    await upsertContact({
      ...c,
      name: card.name || c.name,
      onion: card.onion,
      device: card.device,
      card: cardText.trim(),
      username: card.username ?? c.username,
    });
    await reload();
    return card;
  },

  /** Restaura contatos de um backup (ADR 0019). Não mexe nos que já existem aqui. Retorna quantos entraram. */
  async importBackup(list: Omit<Contact, 'addedAt' | 'updatedAt'>[]): Promise<number> {
    await contactsStore.ensureLoaded();
    let n = 0;
    for (const c of list) {
      if (!c?.root || contactsStore.byRoot(c.root)) continue;
      if (!['accepted', 'request', 'blocked'].includes(c.status)) continue;
      await upsertContact({
        root: c.root,
        name: c.name || 'Sem nome',
        onion: c.onion ?? '',
        device: c.device ?? '',
        card: c.card ?? '',
        status: c.status,
        username: c.username ?? null,
      });
      n++;
    }
    if (n) await reload();
    return n;
  },

  async setStatus(root: string, status: ContactStatus) {
    await setContactStatus(root, status);
    await reload();
  },

  async remove(root: string) {
    await deleteContact(root);
    await reload();
  },

  async clear() {
    await clearContacts();
    await reload();
  },
};

export function useContacts(): Contact[] {
  return useSyncExternalStore(contactsStore.subscribe, contactsStore.getSnapshot);
}

export type { Contact, ContactStatus };

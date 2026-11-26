import { useSyncExternalStore } from 'react';

import { OnyxTor } from '../../../modules/onyx-tor';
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

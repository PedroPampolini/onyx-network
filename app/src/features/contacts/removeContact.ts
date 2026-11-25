import { Alert } from 'react-native';

import { nodeStore } from '../node/nodeStore';
import { contactsStore, type Contact } from './useContacts';

/**
 * Remove o contato E o histórico da conversa neste aparelho, após confirmação.
 * A outra pessoa não é avisada; se ela escrever de novo, aparece como pedido de mensagem.
 */
export function confirmRemoveContact(contact: Contact, onDone?: () => void) {
  Alert.alert(
    `Remover ${contact.name}?`,
    'Apaga o contato e o histórico da conversa neste aparelho. A pessoa não é avisada; se ela te escrever de novo, aparece como pedido de mensagem.',
    [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Remover',
        style: 'destructive',
        onPress: async () => {
          await contactsStore.remove(contact.root);
          nodeStore.forgetChat(contact.root);
          onDone?.();
        },
      },
    ],
  );
}

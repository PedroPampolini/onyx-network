import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Share, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { OnyxTor, fingerprint } from '../../modules/onyx-tor';
import { Button, Card, IconButton, Screen, Text, radius, space, useTheme } from '../design-system';
import { useIdentity } from '../features/identity/identityStore';
import { useOnyxNode } from '../features/node/useOnyxNode';
import { useMyProfile } from '../features/profile/profileStore';

/** Mostra o cartão de identidade assinado (QR) para outra pessoa adicionar você. */
export default function MyCardScreen() {
  const { color } = useTheme();
  const identity = useIdentity();
  const node = useOnyxNode();
  const { profile } = useMyProfile();
  const [card, setCard] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const ready = node.state.status === 'ready';

  useEffect(() => {
    if (ready && OnyxTor) OnyxTor.myCard().then(setCard).catch(() => setCard(null));
  }, [ready, node.state.onion, identity.name]);

  return (
    <Screen
      header={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
          <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
          <Text variant="heading" accessibilityRole="header">
            Meu cartão
          </Text>
        </View>
      }>
      <Card style={{ alignItems: 'center', paddingVertical: space[6] }}>
        <Text variant="title">{identity.name}</Text>
        {profile ? (
          <Text variant="heading" tone="secondary">
            {profile.name}#{profile.tag}
          </Text>
        ) : null}
        {identity.root ? (
          <Text variant="mono" tone="muted">
            {fingerprint(identity.root)}
          </Text>
        ) : null}
        {card ? (
          <View style={{ padding: space[4], borderRadius: radius.lg, backgroundColor: '#FFFFFF', marginTop: space[2] }}>
            <QRCode value={card} size={240} color="#000000" backgroundColor="#FFFFFF" ecl="M" />
          </View>
        ) : (
          <Text tone="secondary" style={{ textAlign: 'center' }}>
            {ready ? 'Gerando cartão…' : 'O cartão aparece quando o nó estiver ativo (ele inclui o seu endereço .onion).'}
          </Text>
        )}
      </Card>

      <Text variant="caption" tone="muted">
        O cartão leva tudo para te adicionar mesmo sem a rede: nome, endereço .onion e chaves, assinado pela sua chave
        raiz. Compare a impressão digital acima com a que aparece no
        aparelho da outra pessoa.
      </Text>

      {card ? (
        <View style={{ gap: space[2] }}>
          <Button
            label={copied ? 'Copiado' : 'Copiar cartão'}
            icon="copy"
            variant="secondary"
            onPress={async () => {
              await Clipboard.setStringAsync(card);
              setCopied(true);
            }}
          />
          <Button label="Compartilhar" icon="send" variant="ghost" onPress={() => Share.share({ message: card })} />
        </View>
      ) : null}
    </Screen>
  );
}

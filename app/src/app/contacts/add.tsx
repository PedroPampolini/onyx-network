import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { KeyboardAvoidingView, View } from 'react-native';

import { fingerprint } from '../../../modules/onyx-tor';
import { Button, Card, IconButton, Input, Screen, Text, radius, space, useTheme } from '../../design-system';
import { contactsStore, type Contact } from '../../features/contacts/useContacts';
import { useIdentity } from '../../features/identity/identityStore';

/** Adiciona contato escaneando o QR do cartão ou colando o texto "onyx1:…". */
export default function AddContactScreen() {
  const { color } = useTheme();
  const identity = useIdentity();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<Contact | null>(null);
  const handling = useRef(false);

  const add = async (cardText: string) => {
    if (handling.current) return;
    handling.current = true;
    setError(null);
    try {
      const c = await contactsStore.addFromCard(cardText, identity.root);
      setScanning(false);
      setAdded(c);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      handling.current = false;
    }
  };

  const startScan = async () => {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        setError('Sem permissão de câmera. Você ainda pode colar o cartão abaixo.');
        return;
      }
    }
    setError(null);
    setScanning(true);
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.background }} behavior="padding">
      <Screen
        header={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
            <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
            <Text variant="heading" accessibilityRole="header">
              Adicionar contato
            </Text>
          </View>
        }>
        {added ? (
          <Card>
            <Text variant="heading">{added.name} adicionado</Text>
            {added.username ? (
              <Text variant="label" tone="secondary">
                @{added.username} · verificado pelo cartório
              </Text>
            ) : null}
            <Text variant="caption" tone="secondary">
              Assinatura do cartão verificada. Impressão digital:
            </Text>
            <Text variant="mono">{fingerprint(added.root)}</Text>
            <Text variant="caption" tone="muted">
              Confira com a pessoa que ela vê a mesma sequência no "Meu cartão" dela.
            </Text>
            <Button label="Abrir conversa" icon="chat" onPress={() => router.replace({ pathname: '/chat/[root]', params: { root: added.root } })} />
          </Card>
        ) : (
          <>
            {scanning ? (
              <View style={{ height: 320, borderRadius: radius.xl, overflow: 'hidden', borderWidth: 1, borderColor: color.borderStrong }}>
                <CameraView
                  style={{ flex: 1 }}
                  facing="back"
                  barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                  onBarcodeScanned={({ data }) => add(data)}
                />
              </View>
            ) : (
              <Button label="Escanear QR code" icon="search" onPress={startScan} />
            )}

            <Card>
              <Input
                label="Ou cole o cartão"
                placeholder="onyx1:…"
                value={text}
                onChangeText={setText}
                autoCapitalize="none"
                autoCorrect={false}
                mono
                shape="box"
              />
              <View style={{ flexDirection: 'row', gap: space[2] }}>
                <Button
                  label="Colar"
                  icon="copy"
                  variant="secondary"
                  style={{ flex: 1 }}
                  onPress={async () => setText(await Clipboard.getStringAsync())}
                />
                <Button label="Adicionar" style={{ flex: 1 }} disabled={!text.trim()} onPress={() => add(text)} />
              </View>
            </Card>
          </>
        )}

        {error ? (
          <Text variant="caption" tone="danger">
            {error}
          </Text>
        ) : null}
      </Screen>
    </KeyboardAvoidingView>
  );
}

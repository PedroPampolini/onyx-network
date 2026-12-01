import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, Switch, View } from 'react-native';

import { OnyxTor, fingerprint, type MailboxStatus } from '../../modules/onyx-tor';
import { Card, Divider, IconButton, Screen, Text, radius, space, useTheme } from '../design-system';
import { contactsStore, useContacts } from '../features/contacts/useContacts';

/**
 * Mailbox de amigos (ADR 0018). Duas escolhas, ambas ligadas por padrão:
 *  - guardar mensagens de amigos (este aparelho publica um 2º .onion, sem ligação com a identidade);
 *  - usar amigos como mailbox (pede caixas a contatos aceitos e entrega a lista só a eles).
 * Reciprocidade: só usa quem também guarda (o nativo força `useContacts=false` sem `hosting`).
 */
export default function MailboxScreen() {
  const { color } = useTheme();
  const contacts = useContacts();
  const [st, setSt] = useState<MailboxStatus | null>(() => read());

  useEffect(() => {
    const t = setInterval(() => setSt(read()), 3000);
    return () => clearInterval(t);
  }, []);

  const apply = (patch: Partial<Pick<MailboxStatus, 'hosting' | 'useContacts' | 'target'>>) => {
    if (!OnyxTor || !st) return;
    const next = { hosting: st.hosting, useContacts: st.useContacts, target: st.target, ...patch };
    OnyxTor.setMailboxPolicy(next.hosting, next.useContacts, next.target);
    setSt(read());
  };

  const nameOf = (root: string) => {
    const c = contactsStore.byRoot(root);
    return c ? (c.username ? `@${c.username}` : c.name) : fingerprint(root);
  };
  const accepted = contacts.filter((c) => c.status === 'accepted').length;

  return (
    <Screen
      header={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
          <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
          <Text variant="heading" accessibilityRole="header">
            Mailbox de amigos
          </Text>
        </View>
      }>
      {!st ? (
        <Card>
          <Text tone="secondary">Módulo nativo indisponível.</Text>
        </Card>
      ) : (
        <>
          <Card>
            <ToggleRow
              label="Usar amigos como mailbox"
              value={st.useContacts}
              disabled={!st.hosting}
              onChange={(v) => apply({ useContacts: v })}
            />
            {!st.hosting ? (
              <Text variant="caption" tone="secondary">
                Para usar amigos como mailbox, ative também "Guardar mensagens de amigos": quem usa, guarda.
              </Text>
            ) : null}
            <Text variant="caption" tone="muted">
              Quando você estiver offline, contatos aceitos que guardam mensagens recebem cópias cifradas para você, além do
              supernó. A lista dessas caixas só vai para os seus contatos aceitos. Quem guarda não lê o conteúdo nem sabe quem
              mandou.
            </Text>
            {st.useContacts ? (
              <>
                <Text variant="label" tone="secondary">
                  Quantas caixas em amigos
                </Text>
                <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: space[2] }}>
                  {[1, 2, 3, 4, 5].map((n) => {
                    const active = st.target === n;
                    return (
                      <Pressable
                        key={n}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: active }}
                        onPress={() => apply({ target: n })}
                        style={{
                          flex: 1,
                          minHeight: 44,
                          borderRadius: radius.pill,
                          borderWidth: 1,
                          borderColor: active ? color.primary : color.borderStrong,
                          backgroundColor: active ? color.primary : 'transparent',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}>
                        <Text variant="label" style={{ color: active ? color.onPrimary : color.text }}>
                          {n}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Divider />
                <Text variant="label" tone="secondary">
                  Minhas caixas ({st.myBoxes.length}/{st.target})
                </Text>
                {st.myBoxes.length === 0 ? (
                  <Text variant="caption" tone="muted">
                    {accepted === 0
                      ? 'Adicione contatos para pedir caixas.'
                      : st.pending.length > 0
                        ? `Aguardando resposta de ${st.pending.map(nameOf).join(', ')}.`
                        : 'Nenhum contato aceitou ainda. Peça para um amigo ativar "Guardar mensagens de amigos".'}
                  </Text>
                ) : (
                  st.myBoxes.map((b) => (
                    <View key={b.host} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space[2] }}>
                      <Text numberOfLines={1} style={{ flex: 1 }}>
                        {nameOf(b.host)}
                      </Text>
                      <Text variant="caption" tone={b.state === 'ok' ? 'secondary' : 'muted'} numberOfLines={1} style={{ flexShrink: 1 }}>
                        {b.state === 'ok' ? 'busca ok' : b.state}
                      </Text>
                    </View>
                  ))
                )}
                {st.myBoxes.length > 0 && st.pending.length > 0 ? (
                  <Text variant="caption" tone="muted">
                    Aguardando: {st.pending.map(nameOf).join(', ')}
                  </Text>
                ) : null}
              </>
            ) : null}
          </Card>

          <Card>
            <ToggleRow
              label="Guardar mensagens de amigos"
              value={st.hosting}
              onChange={(v) => apply(v ? { hosting: true, useContacts: true } : { hosting: false })}
            />
            <Text variant="caption" tone="muted">
              Este aparelho guarda, por até 14 dias, mensagens cifradas para contatos aceitos que pedirem (até 20 caixas,
              100 MB). Usa um endereço .onion separado, sem ligação com a sua identidade. Só funciona enquanto o app estiver
              aberto. Desativar apaga tudo o que está guardado e também desliga o uso de amigos como mailbox.
            </Text>
            {st.hosting ? (
              <>
                <Divider />
                <Text variant="caption" tone="secondary">
                  {st.hostReady ? 'Endereço de mailbox publicado' : 'Publicando endereço de mailbox…'} · {st.hosted.boxes}{' '}
                  caixa(s) · {st.hosted.items} mensagem(ns) · {Math.round(st.hosted.bytes / 1024)} KB
                </Text>
                {st.hostedFor.length > 0 ? (
                  <Text variant="caption" tone="muted">
                    Guardando para: {st.hostedFor.map(nameOf).join(', ')}
                  </Text>
                ) : null}
              </>
            ) : null}
          </Card>
        </>
      )}
    </Screen>
  );
}

function read(): MailboxStatus | null {
  try {
    return OnyxTor?.mailboxStatus() ?? null;
  } catch {
    return null;
  }
}

function ToggleRow({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  const { color } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 44, opacity: disabled ? 0.5 : 1 }}>
      <Text variant="bodyStrong" style={{ flex: 1 }}>
        {label}
      </Text>
      <Switch
        accessibilityLabel={label}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ false: color.borderStrong, true: color.primary }}
        thumbColor={value ? color.onPrimary : color.textMuted}
      />
    </View>
  );
}

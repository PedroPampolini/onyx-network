import { Pill } from '../../design-system';
import { useOnline } from '../net/connectivity';
import { useOnyxNode } from './useOnyxNode';

/**
 * Selo do nó no topo das telas. "Sem internet" tem prioridade: o nó pode estar "pronto" para o Tor, mas sem rede
 * nada sai do aparelho (a fila de envio guarda e manda quando a internet voltar).
 */
export function NodePill({ readyLabel = 'Nó ativo', notReadyLabel }: { readyLabel?: string; notReadyLabel?: (status: string) => string }) {
  const node = useOnyxNode();
  const online = useOnline();
  const ready = node.state.status === 'ready';
  if (online === false) return <Pill label="Sem internet" dot dotActive={false} />;
  return <Pill label={ready ? readyLabel : notReadyLabel ? notReadyLabel(node.state.status) : 'Nó offline'} dot dotActive={ready} />;
}

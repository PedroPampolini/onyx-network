export { NetError } from './nodeRecord.ts';

/** O que o servidor WebSocket precisa da rede (evita importar a classe inteira). */
export type NetworkLike = { handle(op: string, args: Record<string, unknown>): Promise<unknown> };

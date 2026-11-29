import type { provider } from './providers/mercado-livre.ts';
type Api = ReturnType<typeof provider>;
interface Writer {
  order(value: Awaited<ReturnType<Api['order']>>): Promise<void>;
  item(value: Awaited<ReturnType<Api['item']>>): Promise<void>;
}
export async function dispatch([topic, path]: string[], api: Api, writer: Writer) {
  if (topic === 'orders_v2' && /^\/orders\/\d+$/.test(path)) {
    return writer.order(await api.order(path.slice(8)));
  }
  if (topic === 'items' && /^\/items\/MLB\d+$/.test(path)) return writer.item(await api.item(path.slice(7)));
  throw Error('invalid_job');
}
if (import.meta.main) void import('./runtime.ts').then((runtime) => runtime.serveWorker());

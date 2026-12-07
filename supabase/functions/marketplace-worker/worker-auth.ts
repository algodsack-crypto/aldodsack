type Query = (parts: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

export async function authorizeWorker(db: Query, configuredKey: string | undefined, candidate: string) {
  if (!/^[a-f0-9]{64}$/.test(candidate)) return false;
  if (configuredKey && candidate === configuredKey) return true;
  const [row] = await db`select public.authorize_sync_scheduler_key(${candidate}) authorized`;
  return row?.authorized === true;
}

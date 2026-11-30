import type { Database } from './ml-server.ts';

export type StoredProviderConfiguration = {
  clientId?: string; clientSecret?: string; partnerId?: string; partnerKey?: string;
  redirect: string; encryptionKey: string; host?: string; verifiedAt?: string; scopes?: string[]; approved?: boolean;
};

export function parseProviderConfiguration(value: unknown): StoredProviderConfiguration | null {
  if (!value || typeof value !== 'object') return null;
  const config = value as Record<string, unknown>;
  if (typeof config.redirect !== 'string' || !config.redirect.startsWith('https://') ||
    typeof config.encryptionKey !== 'string' || !config.encryptionKey) return null;
  return config as StoredProviderConfiguration;
}

export async function loadProviderConfiguration(db: Database, organizationId: string, channel: 'ML'|'Shopee'|'MP') {
  const [row] = await db`select s.decrypted_secret from public.integration_provider_configurations c
    join vault.decrypted_secrets s on s.name=c.secret_name
    where c.organization_id=${organizationId} and c.channel=${channel}`;
  if (!row) return null;
  try { return parseProviderConfiguration(JSON.parse(String(row.decrypted_secret))); } catch { return null; }
}

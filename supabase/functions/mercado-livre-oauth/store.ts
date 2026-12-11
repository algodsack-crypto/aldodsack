import type { Database, Vault } from '../_shared/integrations/ml-server.ts';
import type { Transaction } from './index.ts';
type Grant = { access_token: string; refresh_token: string; expires_in: number; user_id: number; scope?: string };

const READ_CAPABILITIES = [
  'catalog.read', 'orders.read', 'stock.read', 'price.read', 'shipping.read', 'returns.read', 'payments.read',
] as const;
const WRITE_CAPABILITIES = [
  'stock.write', 'price.write', 'listing.create', 'listing.edit', 'payments.refund',
] as const;

export function capabilitiesFromScope(scope: unknown): string[] {
  if (typeof scope !== 'string') return [];
  const granted = new Set(scope.toLowerCase().split(/[\s,]+/).filter(Boolean));
  return [
    ...(granted.has('read') ? READ_CAPABILITIES : []),
    ...(granted.has('write') ? WRITE_CAPABILITIES : []),
  ];
}
export function oauthStore(db: Database, vault: Vault) {
  return {
    async start(t: Transaction) {
      const [actor] = t.session.split('/');
      const verifier = await vault.seal(t.verifier, t.hash);
      await db.begin(async (sql) => {
        await sql`insert into public.integration_oauth(state_hash,organization_id,channel,account_id,expires_at)
          values(${t.hash},${t.org},'ML',${t.account},to_timestamp(${t.expires}/1000.0))`;
        await sql`insert into ml_private.transactions(hash,session,actor,verifier) values(${t.hash},${t.session},${actor},${verifier})`;
      });
    },
    async consume(hash: string) {
      const [t] =
        await db`select o.organization_id as org,o.account_id as account,t.session,t.verifier,o.expires_at
        from public.integration_oauth o join ml_private.transactions t on t.hash=o.state_hash
        where t.hash=${hash} and public.consume_oauth_state(o.organization_id,'ML',o.account_id,t.hash)`;
      return t
        ? {
          hash,
          org: t.org,
          account: t.account,
          session: t.session,
          expires: +t.expires_at,
          verifier: await vault.open(t.verifier, hash),
        }
        : null;
    },
    async connect(t: Transaction, seller: string, g: Grant) {
      const cipher = await vault.seal(g, t.org + '/' + t.account);
      const capabilities = capabilitiesFromScope(g.scope);
      const listingWriteEnabled = capabilities.includes('listing.edit');
      await db.begin(async (sql) => {
        const [saved] = await sql`insert into ml_private.accounts(org,account,seller,actor,cipher,expires_at)
          select ${t.org},${t.account},${seller},m.user_id,${cipher},now()+${g.expires_in}*interval '1 second'
          from public.organization_members m join ml_private.transactions t on t.actor=m.user_id
          where t.hash=${t.hash} and m.organization_id=${t.org} and m.role in ('member','owner')
          on conflict(org,account) do update set actor=excluded.actor,cipher=excluded.cipher,expires_at=excluded.expires_at,
          recovery=false,rotation=null where ml_private.accounts.seller=excluded.seller returning token_ref`;
        if (!saved) throw Error('ownership');
        await sql`insert into integration_token_refs values(${t.org},'ML',${t.account},${saved.token_ref}) on conflict do nothing`;
        await sql`update marketplace_accounts set status='connected',capabilities=${sql.json(capabilities)},
          listing_write_enabled=${listingWriteEnabled}
          where organization_id=${t.org} and channel='ML' and id=${t.account}`;
        await sql`select public.record_integration_event(${t.org},'ML',${t.account},${
          JSON.stringify(['identity', seller, t.hash])
        })`;
        await sql`select public.record_integration_event(${t.org},'ML',${t.account},${
          JSON.stringify(['catalog', seller, t.hash])
        })`;
        await sql`update ml_private.transactions set handoff_until=now()+interval '2 minutes' where hash=${t.hash}`;
      });
    },
    async redeem(session: string) {
      const rows =
        await db`update ml_private.transactions set handoff_until=null where session=${session} and handoff_until>now() returning hash`;
      return rows.length > 0;
    },
    async disconnect(org: string, account: string) {
      const [row] = await db`select seller,cipher from ml_private.accounts where org=${org} and account=${account}`;
      if (!row) {
        await db`update marketplace_accounts set status='disconnected',listing_write_enabled=false,capabilities='[]'::jsonb
          where organization_id=${org} and channel='ML' and id=${account}`;
        return null;
      }
      const grant = await vault.open(row.cipher, org + '/' + account);
      await db.begin(async (sql) => {
        await sql`delete from integration_token_refs where organization_id=${org} and channel='ML' and account_id=${account}`;
        await sql`delete from ml_private.accounts where org=${org} and account=${account}`;
        await sql`update marketplace_accounts set status='disconnected',listing_write_enabled=false,capabilities='[]'::jsonb
          where organization_id=${org} and channel='ML' and id=${account}`;
      });
      return { seller: String(row.seller), accessToken: String(grant.access_token) };
    },
  };
}

export function rotationStore(db: Database, vault: Vault, org: string, seller: string) {
  const nonce = crypto.randomUUID();
  return {
    async reserve(account: string) {
      const [row] = await db`update ml_private.accounts set rotation=${nonce},recovery=true
        where org=${org} and account=${account} and seller=${seller} and not recovery and rotation is null
        and expires_at<=now()+interval '1 minute' returning cipher`;
      return row ? (await vault.open(row.cipher, org + '/' + account)).refresh_token : null;
    },
    async replace(account: string, g: Grant) {
      if (String(g.user_id) !== seller) throw Error('ownership');
      const cipher = await vault.seal(g, org + '/' + account);
      const rows =
        await db`update ml_private.accounts set cipher=${cipher},expires_at=now()+${g.expires_in}*interval '1 second',
        rotation=null,recovery=false where org=${org} and account=${account} and rotation=${nonce} returning account`;
      if (!rows.length) throw Error('stale_rotation');
    },
    async release(account: string) {
      await db`update ml_private.accounts set rotation=null,recovery=false
        where org=${org} and account=${account} and rotation=${nonce} returning account`;
    },
    async recover(account: string) {
      await db.begin(async (sql) => {
        const rows =
          await sql`update ml_private.accounts set rotation=null where org=${org} and account=${account} and rotation=${nonce} returning account`;
        if (rows.length) {
          await sql`update marketplace_accounts set status='expired' where organization_id=${org} and id=${account} and channel='ML'`;
        }
      });
    },
  };
}

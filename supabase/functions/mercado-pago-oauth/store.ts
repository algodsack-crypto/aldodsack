import type { Database, Vault } from '../_shared/integrations/ml-server.ts';
import type { MercadoPagoGrant, MercadoPagoTransaction } from './index.ts';

export function mercadoPagoStore(db: Database, vault: Vault) {
  return {
    async start(transaction: MercadoPagoTransaction) {
      const [actor] = transaction.session.split('/');
      const verifier = await vault.seal(transaction.verifier, transaction.hash);
      await db.begin(async sql => {
        await sql`insert into public.integration_oauth(state_hash,organization_id,channel,account_id,expires_at)
          values(${transaction.hash},${transaction.org},'MP',${transaction.account},to_timestamp(${transaction.expires}/1000.0))`;
        await sql`insert into mp_private.transactions(hash,session,actor,verifier)
          values(${transaction.hash},${transaction.session},${actor},${verifier})`;
      });
    },
    async consume(hash: string) {
      const [row] = await db`select o.organization_id org,o.account_id account,t.session,t.verifier,o.expires_at
        from public.integration_oauth o join mp_private.transactions t on t.hash=o.state_hash
        where t.hash=${hash} and public.consume_oauth_state(o.organization_id,'MP',o.account_id,t.hash)`;
      return row ? {
        hash, org: row.org, account: row.account, session: row.session, expires: +row.expires_at,
        verifier: await vault.open(row.verifier, hash),
      } : null;
    },
    async connect(transaction: MercadoPagoTransaction, seller: string, value: MercadoPagoGrant) {
      const cipher = await vault.seal(value, transaction.org + '/' + transaction.account);
      await db.begin(async sql => {
        const [saved] = await sql`insert into mp_private.accounts(org,account,seller,actor,cipher,expires_at)
          select ${transaction.org},${transaction.account},${seller},m.user_id,${cipher},
            now()+${value.expires_in}*interval '1 second'
          from public.organization_members m join mp_private.transactions t on t.actor=m.user_id
          where t.hash=${transaction.hash} and m.organization_id=${transaction.org} and m.role in ('member','owner')
          on conflict(org,account) do update set actor=excluded.actor,cipher=excluded.cipher,
            expires_at=excluded.expires_at,rotation=null,recovery=false
          where mp_private.accounts.seller=excluded.seller returning token_ref`;
        if (!saved) throw Error('ownership');
        await sql`insert into public.integration_token_refs values(${transaction.org},'MP',${transaction.account},${saved.token_ref})
          on conflict(organization_id,channel,account_id) do update set token_ref=excluded.token_ref`;
        await sql`update public.marketplace_accounts set status='connected',payment_read_enabled=true,
          refund_read_enabled=true where organization_id=${transaction.org} and channel='MP' and id=${transaction.account}`;
        await sql`update mp_private.transactions set handoff_until=now()+interval '2 minutes' where hash=${transaction.hash}`;
      });
    },
    async connectOwn(org: string, account: string, actor: string, seller: string, value: MercadoPagoGrant) {
      const cipher = await vault.seal(value, org + '/' + account);
      await db.begin(async sql => {
        const [saved] = await sql`insert into mp_private.accounts(org,account,seller,actor,cipher,expires_at)
          select ${org},${account},${seller},m.user_id,${cipher},now()+${value.expires_in}*interval '1 second'
          from public.organization_members m where m.organization_id=${org} and m.user_id=${actor}
            and m.role in ('member','owner')
          on conflict(org,account) do update set actor=excluded.actor,cipher=excluded.cipher,
            expires_at=excluded.expires_at,rotation=null,recovery=false
          where mp_private.accounts.seller=excluded.seller returning token_ref`;
        if (!saved) throw Error('ownership');
        await sql`insert into public.integration_token_refs values(${org},'MP',${account},${saved.token_ref})
          on conflict(organization_id,channel,account_id) do update set token_ref=excluded.token_ref`;
        await sql`update public.marketplace_accounts set status='connected',payment_read_enabled=true,
          refund_read_enabled=true where organization_id=${org} and channel='MP' and id=${account}`;
      });
    },
    async disconnect(org: string, account: string, actor: string) {
      const [row] = await db`select mp_private.disconnect_account(${org},${account},${actor}) disconnected`;
      return Boolean(row?.disconnected);
    },
    async status(org: string, account: string) {
      const [row] = await db`select status,payment_read_enabled,refund_read_enabled from public.marketplace_accounts
        where organization_id=${org} and channel='MP' and id=${account}`;
      if (!row) throw Error('unknown_account');
      return { status: row.status, capabilities: [
        ...(row.payment_read_enabled ? ['payment.read'] : []),
        ...(row.refund_read_enabled ? ['refund.read'] : []),
      ] };
    },
  };
}

export function mercadoPagoRotationStore(db: Database, vault: Vault, org: string, seller: string) {
  const nonce = crypto.randomUUID();
  return {
    async reserve(account: string) {
      const [row] = await db`update mp_private.accounts set rotation=${nonce},recovery=true
        where org=${org} and account=${account} and seller=${seller} and not recovery and rotation is null
          and expires_at<=now()+interval '5 minutes' returning cipher`;
      if (!row) return null;
      const grant = await vault.open(row.cipher, org + '/' + account) as MercadoPagoGrant;
      return { grant_type: grant.grant_type, refresh_token: grant.refresh_token };
    },
    async replace(account: string, grant: MercadoPagoGrant) {
      if (String(grant.user_id) !== seller) throw Error('ownership');
      const cipher = await vault.seal(grant, org + '/' + account);
      const rows = await db`update mp_private.accounts set cipher=${cipher},expires_at=now()+${grant.expires_in}*interval '1 second',
        rotation=null,recovery=false where org=${org} and account=${account} and rotation=${nonce} returning account`;
      if (!rows.length) throw Error('stale_rotation');
    },
    async recover(account: string) {
      await db.begin(async sql => {
        const rows = await sql`update mp_private.accounts set rotation=null where org=${org} and account=${account}
          and rotation=${nonce} returning account`;
        if (rows.length) await sql`update public.marketplace_accounts set status='expired',payment_read_enabled=false,
          refund_read_enabled=false where organization_id=${org} and channel='MP' and id=${account}`;
      });
    },
  };
}

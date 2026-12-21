import type { Database, Vault } from '../_shared/integrations/ml-server.ts';
import { providerError } from '../_shared/integrations/helpers.ts';
import { mercadoPagoRotationStore } from '../mercado-pago-oauth/store.ts';
import { createMercadoPagoClientToken, ingestMercadoPagoEvents, mercadoPagoProvider,
  refreshMercadoPagoToken } from './providers/mercado-pago.ts';

type Config = { clientId: string; clientSecret: string };
type LinkedOrder = { channel: string; external_order_id: string };

export function renewMercadoPagoGrant(
  config: Config,
  current: { grant_type?: string; refresh_token?: string },
  http: typeof fetch,
) {
  if (current.grant_type === 'client_credentials') return createMercadoPagoClientToken(config, http);
  if (typeof current.refresh_token !== 'string' || !current.refresh_token) throw Error('reauthorization_required');
  return refreshMercadoPagoToken(config, current.refresh_token, http);
}

export function createOrderLinkResolver(
  query: (org: string, mpAccount: string, reference: string, channel: string, marketplaceAccount: string) =>
    Promise<LinkedOrder[]>,
  scope: { org: string; account: string },
) {
  return (reference: string,channel: string,marketplaceAccount: string) =>
    query(scope.org,scope.account,reference,channel,marketplaceAccount);
}

export async function processMercadoPago(db: Database, vault: Vault, config: Config, http: typeof fetch) {
  const worker = crypto.randomUUID();
  const [job] = await db`select * from mp_private.claim_jobs(${worker},1)`;
  if (!job) return 'idle';
  let scope: { org: string; account: string } | null = null;
  try {
    const [event] = await db`select e.organization_id org,e.account_id account,w.resource_id
      from public.webhook_inbox e join mp_private.webhook_events w on w.event_id=e.id
      where e.id=${job.event_id} and e.channel='MP'`;
    if (!event) throw Error('unknown_provider');
    scope = { org: event.org, account: event.account };
    let [account] = await db`select seller,expires_at from mp_private.accounts
      where org=${event.org} and account=${event.account}`;
    if (!account) throw Error('reauthorization_required');
    if (+account.expires_at <= Date.now() + 300_000) {
      const rotation = mercadoPagoRotationStore(db, vault, event.org, account.seller);
      const current = await rotation.reserve(event.account);
      if (!current) throw Error('rotation_unavailable');
      try {
        await rotation.replace(event.account, await renewMercadoPagoGrant(config, current, http));
      } catch {
        await rotation.recover(event.account);
        throw Error('reauthorization_required');
      }
      [account] = await db`select seller,expires_at from mp_private.accounts
        where org=${event.org} and account=${event.account}`;
    }
    await db.begin(async sql => {
      const [lease] = await sql`select 1 from public.sync_jobs where id=${job.id} and attempt=${job.attempt}
        and worker_id=${worker} and available_at>clock_timestamp() for update`;
      if (!lease) throw Error('lease_expired');
      const [locked] = await sql`select * from mp_private.accounts where org=${event.org} and account=${event.account}
        and seller=${account.seller} and not recovery for update`;
      if (!locked) throw Error('reauthorization_required');
      const token = (await vault.open(locked.cipher, event.org + '/' + event.account)).access_token as string;
      const events = await mercadoPagoProvider({ seller: locked.seller, token }, http).fetchPayment(event.resource_id);
      await sql`select set_config('request.jwt.claim.sub',${locked.actor},true)`;
      const resolveOrder = createOrderLinkResolver(
        async (org,mpAccount,externalReference,marketplaceChannel,marketplaceAccountId) =>
          await sql`select * from mp_private.ensure_order_link(${org},${mpAccount},
            ${externalReference},${marketplaceChannel},${marketplaceAccountId})`,
        { org: event.org, account: event.account },
      );
      await ingestMercadoPagoEvents(events, { organizationId: event.org }, resolveOrder, async payload => {
        await sql`select public.record_payment_event(${sql.json(payload)})`;
      });
      const [finished] = await sql`select public.finish_sync_job(${job.id},${job.attempt},${worker},'done') ok`;
      if (!finished.ok) throw Error('lease_expired');
    });
    return 'done';
  } catch (error) {
    const { status, message, review } = error as { status?: number; message?: string; review?: {
      external_payment_id: string;external_reference: string;marketplace_channel: string;
      marketplace_account_id: string;reason: string;
    } };
    if (message === 'payment_review_required' && review && scope) {
      await db`insert into mp_private.payment_reviews(org,mp_account,external_reference,external_payment_id,reason)
        select ${scope.org},${scope.account},${review.external_reference},${review.external_payment_id},${review.reason}
        from mp_private.resolve_order_link(${scope.org},${scope.account},${review.external_reference},
          ${review.marketplace_channel},${review.marketplace_account_id})
        on conflict(org,mp_account,external_payment_id,reason) do nothing`;
    }
    const retry = job.attempt < 10 && (status ? providerError(status).retryable :
      !['ownership','account_not_linked','ambiguous_order_link','reauthorization_required','invalid_payment',
        'invalid_order_link','invalid_refunds','payment_review_required'].includes(message ?? ''));
    const outcome = retry ? 'retry' : 'failed';
    await db`select public.finish_sync_job(${job.id},${job.attempt},${worker},${outcome})`;
    return outcome;
  }
}

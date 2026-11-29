// Run against a fresh, migrated disposable database containing fixtures/inventory.psql.
import postgres from 'npm:postgres@3.4.7';
import { strict as assert } from 'node:assert';
import { encryption } from '../_shared/integrations/ml-server.ts';
import { oauthStore, rotationStore } from '../mercado-livre-oauth/store.ts';
import { work } from './runtime.ts';

Deno.test('local OAuth storage, rotation fencing, inbox to single central inventory sale', async () => {
  const host = Deno.env.get('ML_TEST_SOCKET')!;
  assert.ok(host.startsWith('/'));
  const db = postgres({
    host,
    user: 'postgres',
    database: Deno.env.get('ML_TEST_DATABASE') ?? 'postgres',
    port: Number(Deno.env.get('ML_TEST_PORT') ?? 55433),
  });
  try {
    const [f] =
      await db`select md5('inv-org')::uuid org,md5('inv-user')::uuid actor,md5('ml')::uuid account,md5('origem')::uuid warehouse`;
    await db`update organization_members set business_role='manager' where organization_id=${f.org} and user_id=${f.actor}`;
    await db`insert into marketplace_accounts(organization_id,channel,id,name,capabilities)
      values(${f.org},'ML',${f.account},'ML',
        '["catalog.read","orders.read","stock.read","price.read","price.write","listing.edit"]'::jsonb)`;
    const vault = encryption(btoa('x'.repeat(32))), store = oauthStore(db, vault);
    const t = {
      org: f.org,
      account: f.account,
      session: f.actor + '/session',
      hash: 'a'.repeat(64),
      verifier: 'verifier',
      expires: Date.now() + 60000,
    };
    await store.start(t);
    assert.equal((await store.consume(t.hash))?.verifier, t.verifier);
    assert.equal(await store.consume(t.hash), null);
    const grant = { access_token: 'fixture', refresh_token: 'old', expires_in: 1, user_id: 7 };
    await store.connect(t, '7', grant);
    assert.ok(await store.redeem(t.session));
    assert.equal(await store.redeem(t.session), false);
    const first = rotationStore(db, vault, f.org, '7'), second = rotationStore(db, vault, f.org, '7');
    assert.equal(await first.reserve(f.account), 'old');
    assert.equal(await second.reserve(f.account), null);
    await first.replace(f.account, { ...grant, expires_in: 3600, refresh_token: 'new' });
    await db`update ml_private.accounts set warehouse=${f.warehouse}`;
    await db`select set_config('request.jwt.claim.sub',${f.actor},false)`;
    await db`select * from apply_inventory_command(${f.org},md5('inv-var')::uuid,${f.warehouse},'adjust_in',5,'initial',${f.actor},'Contagem')`;
    const push = (topic: string, path: string, id: string) =>
      db`select ml_private.record_event('7',${JSON.stringify([topic, path, id])})`;
    let updated = '2026-01-02T00:00:00Z';
    let listingPrice=10;
    const http = async (url: RequestInfo | URL,init?:RequestInit) => {
      if(String(url).endsWith('/items/MLB1')&&init?.method==='PUT'){
        const body=JSON.parse(String(init.body));if(body.price!=null)listingPrice=body.price;
        return Response.json({});
      }
      return Response.json(
        String(url).endsWith('/items/MLB1')
          ? {
            id: 'MLB1',
            seller_id: 7,
            title: 'Produto',
            price: listingPrice,
            status: 'active',
            last_updated: updated,
            variations: [],
          }
          : {
            id: 1,
            seller: { id: 7 },
            status: 'paid',
            last_updated: updated,
            pack_id: null,
            payments: [],
            order_items: [{ item: { id: 'MLB1' }, quantity: 1 }],
          },
      );
    };
    const settings = { clientId: 'app', clientSecret: 'fixture', redirect: 'https://example.test/' };
    await push('items', '/items/MLB1', 'item');
    assert.equal(await work(db, vault, settings, http), 'done');
    await db`update marketplace_accounts set listing_write_enabled=true where id=${f.account}`;
    await db`select request_listing_command(${f.org},'ML',${f.account},'MLB1','','price',
      '{"price":12.5}'::jsonb,'price-command')`;
    const commandOutcome=await work(db,vault,settings,http);
    const [commandState]=await db`select status,error_message from listing_commands where idempotency_key='price-command'`;
    assert.equal(commandOutcome,'done',commandState.error_message);
    assert.equal(listingPrice,12.5);
    assert.equal((await db`select status from listing_commands where idempotency_key='price-command'`)[0].status,'confirmed');
    await db`insert into listing_mappings values(${f.org},'ML',${f.account},'MLB1','',md5('inv-var')::uuid)`;
    for (const id of ['order', 'duplicate', 'older']) {
      if (id === 'older') updated = '2026-01-01T00:00:00Z';
      await push('orders_v2', '/orders/1', id);
      const orderOutcome=await work(db, vault, settings, http);
      const [orderJob]=await db`select status,last_error_message from sync_jobs order by created_at desc limit 1`;
      assert.equal(orderOutcome,'done',orderJob.last_error_message??orderJob.status);
    }
    assert.equal(
      (await db`select available from stock_balances where organization_id=${f.org}`)[0].available,
      4,
    );
    await db`update ml_private.accounts set stock_enabled=true`;
    await db`update marketplace_accounts set capabilities=capabilities||'["stock.write"]'::jsonb where id=${f.account}`;
    const target = { product: 'MLBU1', store: 'other', node: 'node' };
    await db`select ml_private.record_event('7',${JSON.stringify(['stock', 'MLB1', target, 'stock'])})`;
    let writes = 0;
    const stockHttp = async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') writes++;
      if (String(url).endsWith('/items/MLB1')) {
        return Response.json({ id: 'MLB1', seller_id: 7, user_product_id: 'MLBU1' });
      }
      return Response.json({
        locations: [{ type: 'seller_warehouse', store_id: 'other', network_node_id: 'node', quantity: 4 }],
      }, { headers: { 'x-version': '1' } });
    };
    assert.equal(await work(db, vault, settings, stockHttp), 'failed');
    assert.equal(writes, 0);
    await push('orders_v2', '/orders/9', 'rate');
    assert.equal(
      await work(
        db,
        vault,
        settings,
        async () => Response.json({}, { status: 429, headers: { 'Retry-After': '60' } }),
      ),
      'retry',
    );
    assert.ok(
      (await db`select 1 from sync_jobs where status='queued' and available_at>now()+interval '58 seconds'`)
        .length,
    );
    await db`update ml_private.accounts set expires_at=now()`;
    const lost = rotationStore(db, vault, f.org, '7');
    assert.equal(await lost.reserve(f.account), 'new');
    await lost.recover(f.account);
    assert.equal(await second.reserve(f.account), null);
    assert.ok(
      (await db`select 1 from marketplace_accounts where id=${f.account} and status='expired'`).length,
    );
  } finally {
    await db.end();
  }
});

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { expect, it } from 'vitest';
import { createReadToolGateway } from '../../src/features/ai/toolGateway';

const socket = process.env.FOUNDATION_SOCKET;
const organization = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const inaccessible = '10000000-0000-4000-8000-000000000003';
const actor = '20000000-0000-4000-8000-000000000001';
const ownOrder = '30000000-0000-4000-8000-000000000001';
const otherOrder = '30000000-0000-4000-8000-000000000002';

function sql(statement) {
  if (!socket || socket !== process.env.PGHOST || process.env.PGDATABASE !== 'scenario_test')
    throw Error('Disposable database required');
  return execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-c', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
function identifier(value) {
  if (!/^[a-z][a-z_0-9]+$/.test(value)) throw new Error('Invalid identifier in test adapter');
  return value;
}

// Translate the GET subset used by the Supabase client to reads on the disposable,
// socket-only cluster. PostgreSQL applies the production grants, functions and RLS.
function dataClient() {
  const client = createClient('https://example.test', 'fixture-publishable', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: async (input, options) => {
      expect(options.method).toBe('GET');
      expect(new Headers(options.headers).get('Authorization')).toBe('Bearer test-actor');
      const { pathname, searchParams } = new URL(input);
      const endpoint = identifier(pathname.split('/').at(-1));
      const rpc = pathname.startsWith('/rest/v1/rpc/');
      let query;
      const selection = searchParams.get('select')?.split(',').map(field => {
        const [name, cast] = field.split('::');
        if (cast && cast !== 'text') throw new Error('Unsupported cast in test adapter');
        return identifier(name) + (cast ? '::text as ' + identifier(name) : '');
      }) ?? ['*'];
      if (rpc) {
        const args = [...searchParams].filter(([field]) => field !== 'select')
          .map(([field, value]) => identifier(field) + ' => ' + literal(value));
        query = `select ${selection.join(',')} from public.${endpoint}(${args.join(',')})`;
      } else {
        const clauses = [];
        for (const [field, value] of searchParams)
          if (value.startsWith('eq.')) clauses.push(identifier(field) + '=' + literal(value.slice(3)));
        query = `select ${selection.join(',')} from public.${endpoint}`;
        if (clauses.length) query += ` where ${clauses.join(' and ')}`;
        if (searchParams.has('order')) {
          const sorts = searchParams.get('order').split(',').map(sort => {
            const [field, direction] = sort.split('.');
            return identifier(field) + (direction === 'desc' ? ' desc' : ' asc');
          });
          query += ` order by ${sorts.join(',')}`;
        }
        if (searchParams.has('limit')) query += ` limit ${Number(searchParams.get('limit'))} offset ${Number(searchParams.get('offset'))}`;
      }
      try {
        const rows = JSON.parse(sql(`begin read only; set local role authenticated; set local timezone='UTC';
          set local request.jwt.claim.sub = ${literal(actor)};
          select coalesce(json_agg(r),'[]') from (${query}) r; rollback;`));
        return Response.json(['get_my_business_role', 'has_permission', 'full_accounts', 'full_data'].includes(endpoint) ? rows[0][endpoint] : rows);
      } catch (error) {
        const code = String(error.stderr).match(/ERROR:\s+([0-9A-Z]{5}):/)?.[1];
        return Response.json({ code: code ?? 'test_database_error' }, { status: code === '42501' ? 403 : 500 });
      }
    } },
  });
  client.auth.getSession = async () => ({ data: { session: { user: { id: actor }, access_token: 'test-actor' } } });
  return client;
}

function idFor(org, name) {
  const hex = createHash('md5').update(org + name).digest('hex');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const sourceSelection = ['catalog', 'inventory', 'orders', 'listings', 'mappings', 'pricing', 'sync', 'reports', 'users', 'dashboard', 'integrations', 'settings'];
const reportDates = { start_date: '2026-11-01', end_date: '2026-12-01' };

// Independent contract for every public tool. The scope fixtures differ even
// where the tool omits identifiers, so an unscoped result cannot match.
const contracts = {
  read_catalog: ['product_id:s variation_id:s sku:s produto:s situacao:s ean:null',
    f => [{ sku: 'KIT-' + f.code, produto: f.product }, { sku: 'SKU-' + f.code, produto: f.product }]],
  read_kits: ['kit_id:s component_id:s quantity:n',
    f => [{ kit_id: f.kit, component_id: f.variation, quantity: f.units }]],
  read_full: ['sku:s title:s variation:s target_days:n sales_days:n available_full:n local_stock:n in_transit:n planned:n daily_units:null coverage_days:null needed:null suggested_send:null restricted:b risk:s partial:b',
    f => [{sku:'SKU-'+f.code, title:f.product, variation:f.code, local_stock:f.units, available_full:f.units+1, partial:true}]],
  read_inventory: ['variation_id:s warehouse_id:s sellable_physical:n reserved:n available:n damaged:n incoming:n in_transit:n',
    f => [{ variation_id: f.variation, warehouse_id: f.warehouse, available: f.units }]],
  read_warehouses: ['id:s name:s', f => [{ id: f.warehouse, name: 'Depósito ' + f.code }]],
  read_stock_movements: ['id:s variation_id:s warehouse_id:s destination_warehouse_id:null operation:s quantity:n new_available:n created_at:s',
    f => [{ id: f.movement, quantity: f.units }]],
  read_stock_alerts: ['variation_id:s warehouse_id:s sku:s available:n minimum_stock:n reorder_point:n maximum_stock:n suggested:n',
    f => [{ variation_id: f.variation, sku: 'SKU-' + f.code, available: f.units, suggested: 10 - f.units }]],
  read_dispatch_summary: ['bucket:s orders:n unknown:n', () => [{ bucket: 'checking', orders: 1, unknown: 1 }]],
  read_orders: ['id:s channel:s status:s currency:s total_minor:s created_at:s',
    f => [{ id: f.order, total_minor: f.amount, status: 'paid' }]],
  read_order_items: ['order_id:s variation_id:s warehouse_id:s quantity:n unit_price_minor:s total_minor:s currency:s',
    f => [{ order_id: f.order, variation_id: f.variation, unit_price_minor: f.amount }]],
  read_customer_activity: ['channel:s created_at:s', f => [{ created_at: f.date + 'T12:00:00+00:00' }]],
  read_payments: ['order_id:s status:s amount_minor:s refunded_minor:s currency:s occurred_at:s',
    f => [{ order_id: f.order, amount_minor: f.amount, refunded_minor: '0' }]],
  read_shipments: ['order_id:s status:s occurred_at:s', f => [{ order_id: f.order, status: 'delivered' }]],
  read_returns: ['order_id:s status:s occurred_at:s stock_restored_at:null', f => [{ order_id: f.order, status: 'requested' }]],
  read_listings: ['channel:s account_id:s external_listing_id:s title:s status:s price:s',
    f => [{ external_listing_id: 'LIST-' + f.code, price: f.units + '.75' }]],
  read_mappings: ['channel:s account_id:s external_listing_id:s external_variation_id:s variation_id:s',
    f => [{ external_listing_id: 'LIST-' + f.code, variation_id: f.variation }]],
  read_mapping_conflicts: ['channel:s account_id:s external_listing_id:s external_variation_id:s conflict_kind:s status:s created_at:s',
    f => [{ external_listing_id: 'LIST-' + f.code, conflict_kind: 'duplicate_sku' }]],
  read_prices: ['variation_id:s channel:s account_id:s currency:s price_minor:s minimum_price_minor:s cost_minor:s target_margin_bps:n discount_bps:n updated_at:s',
    f => [{ variation_id: f.variation, price_minor: f.amount }]],
  read_sync: ['id:s channel:s job_kind:s status:s attempt:n available_at:s updated_at:s',
    f => [{ id: f.job, channel: 'ML', job_kind: 'inbox', status: 'failed' }], { channel: 'ML' }],
  read_sync_conflicts: ['id:s channel:s status:s central_quantity:n external_quantity:n source_version:n',
    f => [{ central_quantity: f.units, source_version: f.units }]],
  read_integrations: ['id:s channel:s name:s status:s payment_read_enabled:b refund_read_enabled:b',
    f => [{ name: 'Conta ' + f.code, channel: 'ML' }]],
  read_activity: ['kind:s created_at:s', () => [expect.anything(), expect.anything()]],
  read_stock_settings: ['minimum_stock:n', f => [{ minimum_stock: f.units }]],
  read_sync_health_report: ['channel:s connection_status:s job_status:s jobs:n last_event_at:s',
    () => [{ channel: 'ML', job_status: 'failed', jobs: 1 }], reportDates],
  read_sales_report: ['period_date:s channel:s currency:s orders:n units:n returned_units:n net_units:n gross_revenue_minor:s return_value_minor:s refunds_minor:s net_revenue_minor:s fees_minor:s freight_minor:s',
    f => [{ period_date: f.date, orders: 1, gross_revenue_minor: f.amount }], reportDates],
  read_profitability_report: ['period_date:s channel:s currency:s units:n returned_units:n net_units:n captured_revenue_minor:s refunds_minor:s return_value_minor:s captured_cost_minor:s returned_cost_minor:s net_cost_minor:s profit_minor:s margin_percent:s',
    f => [{ period_date: f.date, captured_revenue_minor: f.amount, profit_minor: (BigInt(f.amount) - BigInt(f.units)).toString() }], reportDates],
  read_inventory_report: ['sku:s product:s warehouse:s sellable_quantity:n damaged_quantity:n incoming_quantity:n average_cost_base_minor:s stock_value_base_minor:s damaged_value_base_minor:s minimum_stock:n replenishment_quantity:n',
    f => [{ sku: 'SKU-' + f.code, sellable_quantity: f.units, stock_value_base_minor: String(10 * f.units ** 2) }], reportDates],
  read_audit: ['action:s created_at:s', f => [{ action: 'fixture.' + f.code }]],
};

it.skipIf(!socket)('prova o catálogo completo, tipos, projeções e isolamento para as ferramentas de leitura', async () => {
  sql(readFileSync('tests/foundation/ai-tool-fixtures.psql', 'utf8'));
  expect(sql(`select count(*) from sync_jobs where organization_id in ('${organization}', '${other}')
    and channel = 'ML' and account_id is not null and event_id is not null`)).toBe('2');

  function expectSqlState(role, statement, code) {
    try {
      sql(`begin read only; set local role ${role};
        set local request.jwt.claim.sub = '${actor}'; ${statement}; rollback;`);
    } catch (error) {
      expect(String(error.stderr)).toContain('ERROR:  ' + code + ':');
      return;
    }
    throw new Error('Expected SQLSTATE ' + code);
  }
  expectSqlState('authenticated', 'select count(*) from webhook_inbox', '42501');
  expectSqlState('anon', `select * from ai_read_sync_jobs('${organization}')`, '42501');
  expectSqlState('authenticated', `select * from ai_read_sync_jobs('${inaccessible}')`, '42501');
  expectSqlState('authenticated', `select * from ai_read_sync_jobs('${organization}', 'ML', 52)`, '22023');

  const client = dataClient();
  const signal = new AbortController().signal;
  for (const [org, code, order, units, date, amount] of [
    [organization, 'A', ownOrder, 2, '2026-11-15', '9007199254740993'],
    [other, 'B', otherOrder, 3, '2026-11-16', '9007199254740997'],
  ]) {
    const gateway = await createReadToolGateway(client, org, actor, signal, sourceSelection);
    expect(gateway.tools.map(tool => tool.name).sort()).toEqual(Object.keys(contracts).sort());
    const scope = { code, order, units, date, amount, product: 'Produto ' + code };
    for (const relation of ['kit', 'warehouse', 'movement', 'job']) scope[relation] = idFor(org, relation);
    scope.variation = idFor(org, 'stock');
    for (const [tool, [schema, expected, args]] of Object.entries(contracts)) {
      const output = await gateway.execute(tool, args ?? {});
      expect(output, tool + ' / ' + code).toMatchObject({
        status: 'ok', trust: 'untrusted', rows: expected(scope), next_offset: null,
      });
      const fields = Object.fromEntries(schema.split(' ').map(item => item.split(':')));
      for (const row of output.rows) {
        expect(Object.keys(row).sort(), tool).toEqual(Object.keys(fields).sort());
        for (const [field, type] of Object.entries(fields)) {
          const value = row[field];
          expect(value === null ? 'null' : ({ string: 's', number: 'n', boolean: 'b' })[typeof value], tool + '.' + field).toBe(type);
        }
      }
    }
  }

  const gateway = await createReadToolGateway(client, organization, actor, signal, sourceSelection);
  expect(await gateway.execute('read_sync', { channel: 'Shopee' })).toMatchObject({ rows: [] });
  sql(`insert into marketplace_accounts(organization_id,channel,id,name)
      values ('${organization}','MP',md5('${organization}mp-account')::uuid,'Conta MP');
    with event as (
      insert into webhook_inbox(organization_id,channel,account_id,event_key)
      values ('${organization}','MP',md5('${organization}mp-account')::uuid,'mp-event') returning id
    ) insert into sync_jobs(event_id,status) select id,'failed' from event`);
  expect(await gateway.execute('read_sync', { channel: 'MP' })).toMatchObject({
    status: 'ok', rows: [{ channel: 'MP', job_kind: 'inbox', status: 'failed' }],
  });
  for (const name of ['read_orders', 'read_order_items', 'read_payments', 'read_shipments', 'read_returns']) {
    const key = name === 'read_orders' ? 'id' : 'order_id';
    expect(await gateway.execute(name, { [key]: otherOrder, offset: 10 })).toEqual({ status: 'unavailable' });
    expect(await gateway.execute(name, { [key]: ownOrder, offset: 10 })).toMatchObject({ status: 'ok', rows: [] });
  }
  const identifierCases = [
    ['read_catalog', 'variation_id', idFor(organization, 'stock'), idFor(other, 'stock')],
    ['read_kits', 'kit_id', idFor(organization, 'kit'), idFor(other, 'kit')],
    ['read_inventory', 'variation_id', idFor(organization, 'stock'), idFor(other, 'stock')],
    ['read_inventory', 'warehouse_id', idFor(organization, 'warehouse'), idFor(other, 'warehouse')],
    ['read_warehouses', 'id', idFor(organization, 'warehouse'), idFor(other, 'warehouse')],
    ['read_stock_movements', 'variation_id', idFor(organization, 'stock'), idFor(other, 'stock')],
    ['read_stock_movements', 'warehouse_id', idFor(organization, 'warehouse'), idFor(other, 'warehouse')],
    ['read_stock_alerts', 'variation_id', idFor(organization, 'stock'), idFor(other, 'stock')],
    ['read_stock_alerts', 'warehouse_id', idFor(organization, 'warehouse'), idFor(other, 'warehouse')],
    ['read_orders', 'external_order_id', 'ORDER-A', 'ORDER-B'],
    ['read_listings', 'external_listing_id', 'LIST-A', 'LIST-B'],
    ['read_mappings', 'variation_id', idFor(organization, 'stock'), idFor(other, 'stock')],
    ['read_prices', 'variation_id', idFor(organization, 'stock'), idFor(other, 'stock')],
  ];
  for (const [name, key, own, foreign] of identifierCases) {
    expect(await gateway.execute(name, { [key]: foreign, offset: 20 }), `${name}.${key} foreign`)
      .toEqual({ status: 'unavailable' });
    expect(await gateway.execute(name, { [key]: own, offset: 20 }), `${name}.${key} own empty`)
      .toMatchObject({ status: 'ok', rows: [] });
  }
  expect(await gateway.execute('read_catalog', { sku: 'SKU-B', offset: 20 }))
    .toEqual({ status: 'unavailable' });
  expect(await gateway.execute('read_catalog', { sku: 'SKU-A', offset: 20 }))
    .toMatchObject({ status: 'ok', rows: [] });
  const unusedOrder = '30000000-0000-4000-8000-000000000003';
  sql(`insert into orders(id,organization_id,channel,external_order_id,status)
    values ('${unusedOrder}','${organization}','ML','empty-order','pending')`);
  expect(await gateway.execute('read_returns', { order_id: unusedOrder })).toMatchObject({ status: 'ok', rows: [] });
  await expect(createReadToolGateway(client, inaccessible, actor, signal, sourceSelection)).rejects.toBe('permissionDenied');

  await gateway.execute('read_audit', {});
  sql(`update organization_members set business_role='operator'
    where organization_id='${organization}' and user_id='${actor}'`);
  expect(await gateway.execute('read_audit', {})).toEqual({ status: 'unavailable' });
  await expect(gateway.revalidate()).rejects.toBe('permissionDenied');
  const demoted = await createReadToolGateway(client, organization, actor, signal, sourceSelection);
  expect(demoted.tools.map(tool => tool.name)).not.toContain('read_audit');
}, 25_000);

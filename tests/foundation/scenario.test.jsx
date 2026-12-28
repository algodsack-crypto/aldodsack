import { execFileSync } from 'node:child_process';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import App from '../../src/App';

const db = process.env.FOUNDATION_SOCKET;
// The disposable cluster has no TCP listener. Model the verified session at the API boundary.
function query(statement, member = true) {
  if (!db || db !== process.env.PGHOST || process.env.PGDATABASE !== 'scenario_test') throw Error('Disposable database required');
  const session = member ? "set role authenticated; set request.jwt.claim.sub = '" + userId + "';" : '';
  return execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', session + statement], {encoding:'utf8'}).trim();
}
const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
let userId;
let authChange;
let loseResponse;
let adjustments = 0;
vi.mock('../../src/lib/supabase', () => ({supabase: {
  auth: {
    onAuthStateChange(callback) {
      authChange = callback;
      callback('INITIAL_SESSION', null);
      return {data:{subscription:{unsubscribe(){}}}};
    },
    async signInWithPassword(credentials) {
      expect(credentials).toEqual({email:'loja@example.test', password:'teste'});
      userId = query("select id from auth.users where id=md5('shopper')::uuid", false);
      authChange('SIGNED_IN', {user:{id:userId}});
      return {error:null};
    },
  },
  from(table) {
    const filters = [], sorts = [];
    let columns;
    return {
      select(fields) { columns = fields; return this; },
      eq(key, value) { filters.push(key + '=' + literal(value)); return this; },
      order(key, options) { sorts.push(key + (options?.ascending === false ? ' desc' : ' asc')); return this; },
      range(from, to) {
        const where = filters.length ? ' where ' + filters.join(' and ') : '';
        const rows = query('select row_to_json(r) from (select ' + columns + ' from ' + table + where +
          ' order by ' + sorts.join(',') + ' limit ' + (to-from+1) + ' offset ' + from + ') r');
        return {data:rows ? rows.split('\n').map(row => JSON.parse(row)) : []};
      },
      insert(row) {
        query('insert into ' + table + '(' + Object.keys(row).join(',') + ') values (' + Object.values(row).map(literal).join(',') + ')');
        return {error:null};
      },
    };
  },
  rpc(name, args) {
    if(name === 'fiscal_day_queue' || name === 'fiscal_day_summary') {
      const params = Object.entries(args).map(([k,v]) => k + ' => ' + literal(v)).join(',');
      const rows = query('select row_to_json(r) from ' + name + '(' + params + ') r');
      return {data:rows ? rows.split('\n').map(row => JSON.parse(row)) : [],error:null};
    }
    query('select * from ' + name + '(' + Object.entries(args).map(([k,v]) => k + ' => ' + literal(typeof v === 'object' ? JSON.stringify(v) : v)).join(',') + ')');
    if (name === 'apply_inventory_command' && ++adjustments === 1) {
      return new Promise((_resolve, reject) => { loseResponse = () => reject(Error('Resposta perdida')); });
    }
    return {error:null};
  },
  functions:{invoke:async(_name,{body})=>({data:{results:body.orderIds.map(() => body.action==='agenda'
    ?{orders:['ML-123'],dispatchAt:new Date().toISOString(),labelAt:null,shipmentStatus:'ready_to_ship',shipmentSubstatus:'ready_to_print'}
    :{orders:['ML-123'],invoice:null})},error:null})},
}}));

it.skipIf(!db)('entra, cadastra SKU, ajusta, vincula dois canais e consulta a venda', async () => {
  const user = userEvent.setup();
  render(<App/>);
  const click = async name => user.click(await screen.findByRole('button', {name}));
  await user.type(screen.getByLabelText('E-mail'), 'loja@example.test');
  await user.type(screen.getByLabelText('Senha'), 'teste');
  await click('Entrar');
  await click('Catálogo');
  await user.type(await screen.findByLabelText('Produto'), 'Caneca');
  await user.type(screen.getByLabelText('SKU'), 'CANECA-AZUL');
  await click('Cadastrar SKU');
  await screen.findByText('SKU cadastrado.');
  await click('Estoque');
  let adjustment = within(await screen.findByRole('group',{name:'Dados do ajuste'}));
  await user.type(adjustment.getByLabelText('SKU'), 'CANECA-AZUL');
  await user.selectOptions(adjustment.getByLabelText('Depósito'), adjustment.getByRole('option',{name:'Prateleira'}));
  await user.type(screen.getByLabelText('Quantidade'), '5');
  await user.type(screen.getByLabelText('Motivo'), 'Contagem');
  await click('Registrar ajuste');
  loseResponse();
  await click('Estoque');
  const reason = await screen.findByLabelText('Motivo');
  // An operator re-enters the same adjustment if navigation cleared the form.
  if (!reason.value) {
    adjustment = within(await screen.findByRole('group',{name:'Dados do ajuste'}));
    await user.type(adjustment.getByLabelText('SKU'), 'CANECA-AZUL');
    await user.selectOptions(adjustment.getByLabelText('Depósito'), adjustment.getByRole('option',{name:'Prateleira'}));
    await user.type(screen.getByLabelText('Quantidade'), '5');
    await user.type(reason, 'Contagem');
  }
  await click('Registrar ajuste');
  await screen.findByText('Ajuste registrado.');
  expect(adjustments).toBe(2);
  expect(query('select count(*) from stock_movements')).toBe('1');
  await click('Vínculos');
  for (const channel of ['ML','Shopee']) {
    const row = within(await screen.findByRole('row',{name:new RegExp(channel)}));
    await user.type(row.getByRole('combobox'), 'Caneca · CANECA-AZUL');
    await user.click(row.getByRole('button',{name:'Vincular'}));
    await screen.findByRole('row',{name:new RegExp(channel + '.*CANECA-AZUL.*5')});
  }
  query(`select apply_order_event(organization_id,channel,'ML-123','ev-1','paid',
    jsonb_build_array(jsonb_build_object('variation_id',variation_id,'warehouse_id',md5('shelf')::uuid,'quantity',2)))
    from listing_mappings where channel='ML'`);
  expect(query("select count(*) from listing_stock where available=3 and sku='CANECA-AZUL'")).toBe('2');
  await click('Emissão de NF-e');
  await screen.findByRole('row',{name:/ML-123.*Não emitida/});
});

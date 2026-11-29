import type { provider } from './providers/mercado-livre.ts';
import type postgres from 'npm:postgres@3.4.7';
type Sql = postgres.TransactionSql;
type Api = ReturnType<typeof provider>;
export type Scope = { org: string; account: string; actor: string; warehouse: string | null };

export function imports(sql: Sql, a: Scope) {
  async function fresh(kind: string, id: string, updated: string, payload: postgres.JSONValue) {
    const [row] = await sql`select ml_private.new_snapshot(${a.org},${a.account},${kind},${id},${updated},${
      sql.json(payload)
    }) fresh`;
    return row.fresh;
  }
  return {
    async item(item: Awaited<ReturnType<Api['item']>>) {
      const variants = (item.variations ?? []).map((
        v: { id: number; user_product_id?: string; seller_custom_field?: string },
      ) => ({ id: String(v.id), product: v.user_product_id ?? null, sku: v.seller_custom_field ?? null }));
      if (
        !await fresh('item', item.id, item.last_updated, {
          variants,
          product: item.user_product_id ?? null,
          sku: item.seller_custom_field ?? null,
          tags: item.tags ?? [],
        })
      ) return;
      await sql`insert into listings values(${a.org},'ML',${a.account},${item.id},${item.title},${item.price},${item.status})
        on conflict on constraint listings_pkey do update set title=excluded.title,price=excluded.price,status=excluded.status`;
      for (const variant of variants.length ? variants : [{ id: '' }]) {
        await sql`insert into listing_variations values(${a.org},'ML',${a.account},${item.id},${variant.id}) on conflict do nothing`;
      }
    },
    async order(order: Awaited<ReturnType<Api['order']>>) {
      if (!await fresh('order', order.id, order.updated, order)) return;
      const statuses: Record<string, string> = {
        payment_required: 'pending',
        payment_in_process: 'pending',
        confirmed: 'pending',
        paid: 'paid',
        cancelled: 'cancelled',
      };
      const status = statuses[order.status];
      if (!status) throw Error('unsupported_status');
      if (!a.warehouse) throw Error('unmapped_warehouse');
      const lines = new Map<string, number>();
      for (const line of order.lines) {
        const [mapped] =
          await sql`select variation_id from listing_mappings where organization_id=${a.org} and channel='ML'
          and account_id=${a.account} and external_listing_id=${line.listing} and external_variation_id=${line.variation}`;
        if (!mapped || !Number.isSafeInteger(line.quantity) || line.quantity < 1) {
          throw Error('unmapped_line');
        }
        lines.set(mapped.variation_id, (lines.get(mapped.variation_id) ?? 0) + line.quantity);
      }
      const items = Array.from(
        lines,
        ([variation_id, quantity]) => ({ variation_id, warehouse_id: a.warehouse, quantity }),
      );
      await sql`select set_config('request.jwt.claim.sub',${a.actor},true)`;
      await sql`select apply_order_event(${a.org},'ML',${order.id},${order.updated},${status},${
        sql.json(items)
      })`;
    },
  };
}

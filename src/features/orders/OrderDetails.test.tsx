import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import OrderDetails, { formatMoney } from './OrderDetails';
import { buildOrderSearchArgs, orderExportRows } from './OrdersPage';

vi.mock('../../lib/supabase',()=>({supabase:null}));

describe('consulta e exportação de pedidos',()=>{
  it('envia filtros limitados por data, cliente, SKU, canal e situação ao servidor',()=>{
    expect(buildOrderSearchArgs('org-1',{
      dateFrom:'2026-11-01',dateTo:'2026-12-01',customer:'  Maria  ',sku:' sku-1 ',channel:'ML',status:'paid',limit:900,
    })).toEqual({org_id:'org-1',date_from:'2026-11-01T00:00:00.000Z',date_to:'2026-12-01T00:00:00.000Z',
      customer_query:'Maria',sku_query:'sku-1',channel_filter:'ML',status_filter:'paid',result_limit:500});
  });

  it('exporta valores em unidades menores e datas ISO sem depender da localidade',()=>{
    expect(orderExportRows([{id:'1',external_order_id:'ML-1',channel:'ML',status:'paid',created_at:'2026-11-29T10:00:00-03:00',
      customer_name:'Maria',currency:'BRL',total_minor:123456}])).toEqual([{pedido:'ML-1',canal:'ML',situacao:'paid',cliente:'Maria',
      moeda:'BRL',total_minor:123456,criado_em:'2026-11-29T13:00:00.000Z'}]);
  });
});

it('mostra totais comerciais, pagamento, envio, devolução, reembolso e notas em português',()=>{
  render(<OrderDetails orderId="order-1" externalId="ML-1" organizationId="org-1" initialDetails={{
    order:{currency:'BRL',subtotal_minor:10000,discount_minor:500,fee_minor:300,freight_minor:800,tax_minor:200,total_minor:10800},
    customer:{name:'Maria da Silva',email:'maria@example.test'},
    items:[{variation_id:'v1',warehouse_id:'w1',sku:'SKU-1',title:'Produto',quantity:2,unit_price_minor:5000,total_minor:10000,cost_snapshot_minor:2500,currency:'BRL'}],
    payments:[{id:'p1',status:'partially_refunded',amount_minor:10800,refunded_minor:1000,currency:'BRL',occurred_at:'2026-11-29T13:00:00Z'}],
    shipments:[{id:'s1',status:'shipped',carrier:'Correios',tracking_code:'BR123',occurred_at:'2026-11-29T14:00:00Z'}],
    returns:[{id:'r1',status:'accepted',external_return_id:'DEV-1',occurred_at:'2026-11-29T15:00:00Z'}],
    refunds:[{id:'f1',amount_minor:1000,currency:'BRL',occurred_at:'2026-11-29T16:00:00Z'}],
    notes:[{id:'n1',body:'Cliente avisado',created_at:'2026-11-29T17:00:00Z'}],
    events:[{id:'e1',kind:'order',status:'paid',occurred_at:'2026-11-29T12:00:00Z'}],
  }}/>);
  expect(screen.getByText('Maria da Silva')).toBeTruthy();
  expect(screen.getByText('R$ 108,00')).toBeTruthy();
  expect(screen.getByText(/Parcialmente reembolsado/)).toBeTruthy();
  expect(screen.getByText(/Correios.*BR123/)).toBeTruthy();
  expect(screen.getByText(/DEV-1.*Aceita/)).toBeTruthy();
  expect(screen.getByText(/Reembolso.*R\$ 10,00/)).toBeTruthy();
  expect(screen.getByText('Cliente avisado')).toBeTruthy();
  expect(screen.getByText(/SKU-1.*2 unidade/)).toBeTruthy();
});

it('formata dinheiro por moeda sem converter unidades menores em ponto flutuante antes do limite final',()=>{
  expect(formatMoney(123456,'BRL')).toBe('R$ 1.234,56');
});

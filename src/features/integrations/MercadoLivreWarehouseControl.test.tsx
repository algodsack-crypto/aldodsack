import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import MercadoLivreWarehouseControl from './MercadoLivreWarehouseControl';

afterEach(cleanup);

const principal={id:'warehouse-1',name:'Principal'};

test('exibe o vínculo automático e mantém o Full somente para leitura',async()=>{
  const invoke=vi.fn().mockResolvedValue({data:{mode:'auto_mapped',warehouse:principal,
    mapping:{warehouse:'warehouse-1',warehouseName:'Principal',store:'1',node:'seller-node'},locations:[
      {type:'seller_warehouse',store:'1',node:'seller-node',quantity:208,writable:true},
      {type:'fulfillment',store:'9',node:'full-node',quantity:12,writable:false},
    ]},error:null});
  render(<MercadoLivreWarehouseControl organizationId="org" accountId="account" invoke={invoke} />);
  expect(await screen.findByRole('heading',{name:'Depósito de estoque'})).toBeTruthy();
  expect(screen.getByText(/Principal/)).toBeTruthy();
  expect(screen.getAllByText(/1 · seller-node/).length).toBeGreaterThan(0);
  expect(screen.getByText(/Full.*Somente leitura/i)).toBeTruthy();
  expect(screen.queryByRole('option',{name:/full-node/i})).toBeNull();
});

test('exige a escolha quando existem vários depósitos comuns e salva a localização selecionada',async()=>{
  const invoke=vi.fn()
    .mockResolvedValueOnce({data:{mode:'selection_required',warehouse:principal,mapping:null,locations:[
      {type:'seller_warehouse',store:'1',node:'a',quantity:84,writable:true},
      {type:'seller_warehouse',store:'2',node:'b',quantity:208,writable:true},
    ]},error:null})
    .mockResolvedValueOnce({data:{mode:'mapped',warehouse:principal,
      mapping:{warehouse:'warehouse-1',warehouseName:'Principal',store:'2',node:'b'},locations:[]},error:null});
  render(<MercadoLivreWarehouseControl organizationId="org" accountId="account" invoke={invoke} />);
  const save=await screen.findByRole('button',{name:'Salvar vínculo'});
  expect((save as HTMLButtonElement).disabled).toBe(true);
  await userEvent.selectOptions(screen.getByLabelText('Depósito do Mercado Livre'),'2\u0000b');
  await userEvent.click(save);
  await waitFor(()=>expect(invoke).toHaveBeenCalledTimes(2));
  expect(invoke.mock.calls[1][1]).toEqual({body:{org:'org',account:'account',action:'save',
    warehouse:'warehouse-1',store:'2',node:'b'}});
  expect(await screen.findByText(/Vínculo salvo/)).toBeTruthy();
});

test('mostra falha recuperável sem esconder a ação de tentar novamente',async()=>{
  const invoke=vi.fn().mockResolvedValueOnce({data:null,error:new Error('offline')})
    .mockResolvedValueOnce({data:{mode:'no_writable_location',warehouse:principal,mapping:null,locations:[]},error:null});
  render(<MercadoLivreWarehouseControl organizationId="org" accountId="account" invoke={invoke} />);
  expect((await screen.findByRole('alert')).textContent).toContain('Não foi possível carregar os depósitos');
  await userEvent.click(screen.getByRole('button',{name:'Tentar novamente'}));
  expect(await screen.findByText(/Nenhum depósito comum editável/)).toBeTruthy();
});

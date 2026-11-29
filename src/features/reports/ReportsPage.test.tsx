import { fireEvent,render,screen } from '@testing-library/react';
import { expect,test,vi } from 'vitest';
import { reportFileRows } from './ReportsPage';
import { DashboardCards } from '../dashboard/DashboardPage';
import { NotificationList } from '../notifications/NotificationCenter';

test('prepara colunas estáveis sem vazar metadados de paginação',()=>{
  expect(reportFileRows([{channel:'ML',orders:2,total_count:90}],['channel','orders'])).toEqual([{channel:'ML',orders:2}]);
});

test('permite alterar estado e dispensar uma notificação',()=>{
  const onChange=vi.fn(); render(<NotificationList items={[{id:'1',severity:'warning',title:'Estoque baixo',message:'Repor agora'}]} onChange={onChange}/>);
  fireEvent.click(screen.getByRole('button',{name:'Marcar como lida'}));
  fireEvent.click(screen.getByRole('button',{name:'Dispensar'}));
  expect(onChange).toHaveBeenNthCalledWith(1,'1','read'); expect(onChange).toHaveBeenNthCalledWith(2,'1','dismissed');
});

test('exibe KPIs executivos em português',()=>{
  render(<DashboardCards summary={{currency:'BRL',orders:4,units:7,returned_units:2,net_units:5,gross_revenue_minor:12000,
    net_revenue_minor:11000,profit_minor:4000,stock_value_base_minor:90000,low_stock:2,out_of_stock:1,unmapped:3,integration_issues:1}}/>);
  expect(screen.getByText('Receita líquida')).toBeTruthy();
  expect(screen.getByText('Devolvidas')).toBeTruthy();
  expect(screen.getByText('Unidades líquidas')).toBeTruthy();
  expect(screen.getByText('Moeda dos indicadores financeiros: BRL')).toBeTruthy();
  expect(screen.getByText('Valor do estoque (moeda-base)')).toBeTruthy();
  expect(screen.getByText('Problemas de integração')).toBeTruthy();
});

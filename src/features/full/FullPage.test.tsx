import {cleanup,render,screen,fireEvent,within,waitFor} from '@testing-library/react';
import {it,expect,afterEach,vi} from 'vitest';
import {FullWorkspace} from './FullPage';

const rpc=vi.hoisted(()=>vi.fn());
vi.mock('../../lib/supabase',()=>({supabase:{rpc}}));
const data={now:'2026-12-28T15:00:00Z',items:[],sales:[],shipments:[],tickets:[],movements:[],errors:[],
  settings:{period:30,days:30,lead:0,safety:0,idle:30,aging:60}};
afterEach(()=>{cleanup();rpc.mockReset()});
it('abre as 14 seções sob demanda, reutiliza o cache e atualiza só a seção atual',async()=>{
  rpc.mockImplementation(name=>({abortSignal:async()=>({data:name==='full_accounts'?
    [{id:'A',connected:true,manage:true,admin:true,name:'Conta A'}]:data})}));
  render(<FullWorkspace org="org"/>);
  await screen.findByText(/anúncios consultados/);
  expect(rpc).toHaveBeenCalledTimes(2);
  const tabs=within(screen.getByRole('navigation')).getAllByRole('button');
  expect(tabs).toHaveLength(14);
  for(const tab of tabs.slice(1)){
    fireEvent.click(tab);
    await screen.findByText(/anúncios consultados/);
  }
  fireEvent.click(tabs[0]);
  expect(rpc).toHaveBeenCalledTimes(15);
  fireEvent.click(screen.getByRole('button',{name:'Atualizar'}));
  await waitFor(()=>expect(rpc).toHaveBeenLastCalledWith('full_data',{org_id:'org',account_id:'A',section:'overview'}));
  expect(rpc).toHaveBeenCalledTimes(17);
});
it('uma conta de consulta não solicita execução do servidor',async()=>{
  rpc.mockImplementation(name=>({abortSignal:async()=>({data:name==='full_accounts'?
    [{id:'B',connected:true,manage:false,admin:false,name:'Conta B'}]:data})}));
  render(<FullWorkspace org="org"/>);
  await screen.findByText(/anúncios consultados/);
  fireEvent.click(screen.getByRole('button',{name:'Atualizar'}));
  await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(3));
  expect(rpc.mock.calls.map(a=>a[0])).toEqual(['full_accounts','full_data','full_data']);
});

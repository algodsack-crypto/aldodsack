import IntegrationsPage from './features/integrations/IntegrationsPage';
import CatalogPage from './features/catalog/CatalogPage';
import { useState } from 'react';
import OrdersPage from './features/orders/OrdersPage';
import InventoryPage from './features/inventory/InventoryPage';
import MappingPage from './features/mappings/MappingPage';
import Login from './features/auth/Login';
import { useSession } from './features/auth/useSession';
import { supabase } from './lib/supabase';
import UpdateBanner from './features/update/UpdateBanner';
import DashboardPage from './features/dashboard/DashboardPage';
import ListingsPage from './features/listings/ListingsPage';
import SetupPage from './features/setup/SetupPage';
import SettingsPage from './features/settings/SettingsPage';
import PasswordRecovery from './features/auth/PasswordRecovery';

export default function App() {
  const { userId, loading, recoveryMode } = useSession();

  const [page, setPage] = useState<'dashboard' | 'catalog' | 'home' | 'orders' | 'inventory' | 'mappings' | 'listings' | 'setup' | 'integrations' | 'settings'>('home');

  const [signOutError, setSignOutError] = useState(false);
  async function signOut() {
    if (!supabase) return;
    setSignOutError(false);
    try {
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) throw error;
      setPage('home');
    } catch {
      setSignOutError(true);
    }
  }

  return (
    <div className="shell">
      <header>Gerenciador E-commerce</header>
      {userId && <UpdateBanner />}
      <main className={userId && ['dashboard','inventory','mappings','listings','orders'].includes(page) ? 'panel panel-wide' : 'panel'}>
        {!supabase ? (
          <p role="alert">Configure a URL e a chave publicável do Supabase para entrar.</p>
        ) : loading ? (
          <p role="status">Carregando sessão…</p>
        ) : recoveryMode ? (
          <PasswordRecovery auth={supabase.auth} mode="update" onBack={() => void supabase!.auth.signOut({ scope: 'local' })} />
        ) : userId ? (
          page === 'home' ? (
            <>
              <h1>Início</h1>
              <nav aria-label="Menu principal">
                <button onClick={() => setPage('catalog')}>Cadastro de SKU</button>
                <button onClick={() => setPage('dashboard')}>Painel operacional</button>
                <button onClick={() => setPage('orders')}>Pedidos</button>
                <button onClick={() => setPage('inventory')}>Estoque central</button>
                <button onClick={() => setPage('mappings')}>Vínculos de anúncios</button>
                <button onClick={() => setPage('listings')}>Anúncios e preços</button>
                <button onClick={() => setPage('integrations')}>Integrações</button>
                <button onClick={() => setPage('setup')}>Configuração e importação</button>
                <button onClick={() => setPage('settings')}>Usuários e configurações</button>
                <button onClick={signOut}>Sair</button>
              </nav>
              {signOutError && <p role="alert">Não foi possível sair. Tente novamente.</p>}
            </>
          ) : (
            <>
              <button onClick={() => setPage('home')}>Voltar ao início</button>
              {page === 'integrations' && <IntegrationsPage key={userId} />}
              {page === 'dashboard' && <DashboardPage key={userId} />}
              {page === 'catalog' && <CatalogPage key={userId} />}
              {page === 'orders' && <OrdersPage key={userId} />}
              {page === 'inventory' && <InventoryPage key={userId} userId={userId} />}
              {page === 'mappings' && <MappingPage key={userId} />}
              {page === 'listings' && <ListingsPage key={userId} />}
              {page === 'setup' && <SetupPage key={userId} />}
              {page === 'settings' && <SettingsPage key={userId} userId={userId} />}
            </>
          )
        ) : (
          <Login auth={supabase.auth} />
        )}
      </main>
    </div>
  );
}

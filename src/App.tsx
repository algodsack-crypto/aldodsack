import { useState } from 'react';
import AppShell, { AuthorizedRoute, type AppRoute } from './components/AppShell';
import { ToastProvider } from './components/ToastProvider';
import AiPage from './features/ai/AiPage';
import CatalogPage from './features/catalog/CatalogPage';
import DashboardPage from './features/dashboard/DashboardPage';
import Login from './features/auth/Login';
import PasswordRecovery from './features/auth/PasswordRecovery';
import { useSession } from './features/auth/useSession';
import IntegrationsPage from './features/integrations/IntegrationsPage';
import InventoryPage from './features/inventory/InventoryPage';
import ListingsPage from './features/listings/ListingsPage';
import MappingPage from './features/mappings/MappingPage';
import OrdersPage from './features/orders/OrdersPage';
import PricingPage from './features/pricing/PricingPage';
import ReportsPage from './features/reports/ReportsPage';
import SettingsPage from './features/settings/SettingsPage';
import SetupPage from './features/setup/SetupPage';
import SyncPage from './features/sync/SyncPage';
import UpdateBanner from './features/update/UpdateBanner';
import { OrganizationProvider, OrganizationSelector, useOrganization } from './features/organizations/OrganizationScope';
import { lockChatGptAppSession } from './lib/chatgpt';
import type { BusinessRole } from './lib/permissions';
import { supabase } from './lib/supabase';

function RouteContent({ route, userId, role, onNavigate }: {
  route: AppRoute; userId: string; role: BusinessRole; onNavigate: (route: AppRoute) => void;
}) {
  const { organizationId } = useOrganization();
  if (route === 'ai' && supabase) return <AiPage client={supabase} organizationId={organizationId}
    userId={userId} role={role} onSettings={() => onNavigate('settings')} />;
  if (route === 'home') return <section className="welcome-page"><div className="page-intro"><p className="eyebrow">Visão geral</p><h1>Início</h1><p>Use a navegação lateral para acessar estoque, pedidos, anúncios e relatórios.</p></div></section>;
  if (route === 'integrations') return <IntegrationsPage key={userId} />;
  if (route === 'dashboard') return <DashboardPage key={userId} />;
  if (route === 'reports') return <ReportsPage key={userId} />;
  if (route === 'catalog') return <CatalogPage key={userId} />;
  if (route === 'orders') return <OrdersPage key={userId} />;
  if (route === 'inventory') return <InventoryPage key={userId} userId={userId} />;
  if (route === 'mappings') return <MappingPage key={userId} />;
  if (route === 'listings') return <ListingsPage key={userId} />;
  if (route === 'pricing') return <PricingPage key={userId} />;
  if (route === 'setup') return <SetupPage key={userId} />;
  if (route === 'settings') return <SettingsPage key={userId} userId={userId} role={role} />;
  return <SyncPage key={userId} />;
}

async function signOutLocal() {
  if (!supabase) return;
  await lockChatGptAppSession();
  const { error } = await supabase.auth.signOut({ scope: 'local' });
  if (error) throw error;
}

function AuthenticatedApp({ userId }: { userId: string }) {
  const [route, setRoute] = useState<AppRoute>('home');
  const [signOutError, setSignOutError] = useState(false);
  const [mandatoryUpdate, setMandatoryUpdate] = useState(false);
  const { role } = useOrganization();

  async function signOut() {
    if (!supabase) return;
    setSignOutError(false);
    try {
      await signOutLocal();
      setRoute('home');
    } catch { setSignOutError(true); }
  }

  return <ToastProvider>
    <AuthorizedRoute route={route} role={role} onRedirect={setRoute}>{safeRoute =>
      <AppShell route={safeRoute} onNavigate={setRoute} role={role} onSignOut={() => void signOut()} blocked={mandatoryUpdate}
        organizationControl={<OrganizationSelector />} sidebarFooter={<UpdateBanner onMandatoryChange={setMandatoryUpdate} />}>
        {signOutError && <p role="alert">Não foi possível sair. Tente novamente.</p>}
        <RouteContent route={safeRoute} userId={userId} role={role} onNavigate={setRoute} />
      </AppShell>
    }</AuthorizedRoute>
  </ToastProvider>;
}

export default function App() {
  const { userId, loading, recoveryMode } = useSession();
  if (!supabase) return <main className="auth-panel"><p role="alert">Configure a URL e a chave publicável do Supabase para entrar.</p></main>;
  if (loading) return <main className="auth-panel"><p role="status">Carregando sessão…</p></main>;
  if (recoveryMode) return <main className="auth-panel"><PasswordRecovery auth={supabase.auth} mode="update" onBack={() => void signOutLocal().catch(() => {})} /></main>;
  if (!userId) return <main className="auth-panel"><Login auth={supabase.auth} /></main>;
  return <OrganizationProvider userId={userId}><AuthenticatedApp userId={userId} /></OrganizationProvider>;
}

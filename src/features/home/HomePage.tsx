import Icon, { type IconName } from '../../components/Icon';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';
import type { ReactNode } from 'react';
import { isRouteAllowed, type AppRoute } from '../../components/AppShell';
import type { BusinessRole } from '../../lib/permissions';

const actions: Array<{ route: AppRoute; icon: IconName; title: string; description: string }> = [
  { route: 'dashboard', icon: 'dashboard', title: 'Abrir painel', description: 'Acompanhe os principais indicadores da operação.' },
  { route: 'orders', icon: 'orders', title: 'Acompanhar pedidos', description: 'Consulte vendas, clientes e situação dos pedidos.' },
  { route: 'inventory', icon: 'inventory', title: 'Gerenciar estoque', description: 'Movimente saldos e consulte o histórico por SKU.' },
  { route: 'sync', icon: 'sync', title: 'Ver sincronização', description: 'Confira filas, falhas e comunicação com os canais.' },
];

export default function HomePage({ role, onNavigate, overview }: { role: BusinessRole; onNavigate: (route: AppRoute) => void; overview?: ReactNode }) {
  return <div className="home-workspace">
    <PageHeader eyebrow="Visão geral" title="Central de operações" description="Acesse rapidamente as áreas mais importantes do seu e-commerce e acompanhe o que precisa de atenção." />
    <Surface title="Atalhos operacionais" description="Escolha uma área para continuar o trabalho.">
      <div className="quick-action-grid">
        {actions.filter(action => isRouteAllowed(role, action.route)).map(action => <button className="quick-action" type="button" key={action.route} onClick={() => onNavigate(action.route)}>
          <span className="quick-action-icon"><Icon name={action.icon} size={24} /></span>
          <span><strong>{action.title}</strong><small>{action.description}</small></span>
          <Icon name="arrow-right" />
        </button>)}
      </div>
    </Surface>
    {overview && <section className="home-overview" aria-label="Resumo operacional">{overview}</section>}
  </div>;
}

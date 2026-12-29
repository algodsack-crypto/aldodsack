import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { canPerform, type BusinessRole } from '../lib/permissions';
import BrandLogo from './BrandLogo';
import Icon, { type IconName } from './Icon';

export type AppRoute = 'home' | 'dashboard' | 'catalog' | 'inventory' | 'mappings' | 'orders' | 'full' | 'automations' | 'pricing' | 'listings' | 'sync' | 'reports' | 'integrations' | 'setup' | 'settings' | 'ai';

type NavigationItem = {
  route: AppRoute;
  label: string;
  icon: IconName;
  module: string;
  action?: string;
};

const groups: Array<{ label: string; items: NavigationItem[] }> = [
  { label: 'Visão geral', items: [
    { route: 'home', label: 'Início', icon: 'home', module: 'dashboard' },
    { route: 'dashboard', label: 'Painel', icon: 'dashboard', module: 'dashboard' },
    { route: 'reports', label: 'Relatórios', icon: 'reports', module: 'reports' },
  ] },
  { label: 'Operação', items: [
    { route: 'catalog', label: 'Catálogo', icon: 'catalog', module: 'catalog' },
    { route: 'inventory', label: 'Estoque', icon: 'inventory', module: 'inventory' },
    { route: 'orders', label: 'Emissão de NF-e', icon: 'orders', module: 'orders' },
    { route: 'full', label: 'Mercado Livre FULL', icon: 'full', module: 'inventory' },
    { route: 'automations', label: 'Central de automações', icon: 'automations', module: 'orders' },
  ] },
  { label: 'Canais', items: [
    { route: 'mappings', label: 'Vínculos', icon: 'mappings', module: 'mappings' },
    { route: 'pricing', label: 'Preços', icon: 'pricing', module: 'pricing' },
    { route: 'listings', label: 'Anúncios', icon: 'listings', module: 'listings' },
    { route: 'sync', label: 'Sincronização', icon: 'sync', module: 'sync' },
  ] },
  { label: 'Administração', items: [
    { route: 'integrations', label: 'Integrações', icon: 'integrations', module: 'integrations' },
    { route: 'setup', label: 'Configuração inicial', icon: 'setup', module: 'settings', action: 'write' },
    { route: 'settings', label: 'Configurações', icon: 'settings', module: 'settings', action: 'profile' },
  ] },
];

const routeLabels = Object.fromEntries(groups.flatMap(group => group.items.map(item => [item.route, item.label]))) as Record<AppRoute, string>;
routeLabels.ai = 'Assistente IA';

export function isRouteAllowed(role: BusinessRole, route: AppRoute) {
  if (route === 'ai') return canPerform(role, 'ai', 'read');
  const item = groups.flatMap(group => group.items).find(candidate => candidate.route === route);
  if (!item) return false;
  return canPerform(role, item.module, item.action ?? 'read') || (item.route === 'settings' && canPerform(role, 'settings', 'read'));
}

export function firstAllowedRoute(role: BusinessRole): AppRoute {
  const preferred: AppRoute[] = ['dashboard', 'home', 'catalog', 'inventory', 'orders', 'reports'];
  return preferred.find(route => isRouteAllowed(role, route)) ?? 'home';
}

export function AuthorizedRoute({ route, role, onRedirect, children }: {
  route: AppRoute;
  role: BusinessRole;
  onRedirect: (route: AppRoute) => void;
  children: (route: AppRoute) => ReactNode;
}) {
  const safeRoute = isRouteAllowed(role, route) ? route : firstAllowedRoute(role);
  useLayoutEffect(() => {
    if (safeRoute !== route) onRedirect(safeRoute);
  }, [onRedirect, route, safeRoute]);
  return <>{children(safeRoute)}</>;
}

export default function AppShell({ children, route, onNavigate, onSignOut, role, blocked = false, organizationControl, sidebarFooter }: {
  children: ReactNode;
  route: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onSignOut: () => void;
  role: BusinessRole;
  blocked?: boolean;
  organizationControl?: ReactNode;
  sidebarFooter?: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('algod-sidebar-collapsed') === 'true');
  const [channel, setChannel] = useState<'stable' | 'beta'>(() => localStorage.getItem('update-channel') === 'beta' ? 'beta' : 'stable');
  const mainRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mainRef.current?.focus();
    setMenuOpen(false);
  }, [route]);

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [menuOpen]);

  function toggleCollapsed() {
    setCollapsed(value => {
      const next = !value;
      localStorage.setItem('algod-sidebar-collapsed', String(next));
      return next;
    });
  }

  const visuallyCollapsed = collapsed && !menuOpen;
  return <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''} ${menuOpen ? 'sidebar-drawer-open' : ''}`}>
    <a className="skip-link" href="#conteudo-principal">Pular para o conteúdo</a>
    <header className="topbar">
      <button ref={menuButtonRef} className="menu-toggle icon-button" type="button" aria-label={menuOpen ? 'Fechar menu' : 'Abrir menu'} aria-expanded={menuOpen} aria-controls="sidebar" onClick={() => setMenuOpen(value => !value)}><Icon name="menu" /></button>
      <div className="brand-lockup" aria-label="AlgoD — Gerenciador E-commerce">
        <BrandLogo context="shell" />
        <span><strong>AlgoD</strong><small>Gerenciador E-commerce</small></span>
      </div>
      <div className="topbar-context" aria-label="Página atual"><span>Área de trabalho</span><strong className="topbar-page-title">{routeLabels[route]}</strong></div>
      <div className="topbar-organization">{organizationControl}</div>
      <div className="topbar-controls">
        <label className="channel-picker">Canal de atualização
          <select value={channel} onChange={event => { const next = event.target.value as 'stable' | 'beta'; setChannel(next); localStorage.setItem('update-channel', next); window.dispatchEvent(new CustomEvent('update-channel-change', { detail: next })); }}>
            <option value="stable">Estável</option><option value="beta">Beta</option>
          </select>
        </label>
      </div>
    </header>
    <aside id="sidebar" className={`sidebar ${menuOpen ? 'sidebar-open' : ''}`}>
      <button className="sidebar-collapse icon-button" type="button" aria-label={visuallyCollapsed ? 'Expandir menu' : 'Recolher menu'} onClick={toggleCollapsed}><Icon name="collapse" /></button>
      <nav aria-label="Navegação principal">
        {groups.map(group => <section className="nav-group" key={group.label} aria-labelledby={`group-${group.label.replaceAll(' ', '-').toLowerCase()}`}>
          <h2 id={`group-${group.label.replaceAll(' ', '-').toLowerCase()}`}>{group.label}</h2>
          {group.items.map(item => {
            const allowed = isRouteAllowed(role, item.route);
            return <button key={item.route} type="button" disabled={!allowed} title={allowed ? item.label : `${item.label} — sem permissão para acessar`} aria-label={item.label} aria-current={route === item.route ? 'page' : undefined} onClick={() => onNavigate(item.route)}><Icon name={item.icon} /><span className="nav-label">{item.label}</span></button>;
          })}
        </section>)}
      </nav>
      <div className="sidebar-footer">
        {sidebarFooter && <div className="sidebar-update-slot">{sidebarFooter}</div>}
        {isRouteAllowed(role, 'ai') && <button className="sidebar-ai" type="button" aria-label="IA" title="Assistente IA"
          aria-current={route === 'ai' ? 'page' : undefined} onClick={() => {
            if (route === 'ai') {
              setMenuOpen(false);
              mainRef.current?.focus();
            } else onNavigate('ai');
          }}><Icon name="ai" /><span className="nav-label">IA</span></button>}
        <button className="sign-out secondary" type="button" aria-label="Sair" title="Sair" onClick={onSignOut}><Icon name="logout" /><span className="nav-label">Sair</span></button>
      </div>
    </aside>
    <button className="sidebar-backdrop" type="button" aria-label="Fechar navegação" onClick={() => { setMenuOpen(false); menuButtonRef.current?.focus(); }} />
    <main id="conteudo-principal" ref={mainRef} tabIndex={-1} aria-hidden={blocked || menuOpen || undefined} inert={blocked || menuOpen || undefined}>
      {children}
    </main>
  </div>;
}

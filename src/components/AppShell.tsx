import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { canPerform, type BusinessRole } from '../lib/permissions';

export type AppRoute = 'home' | 'dashboard' | 'catalog' | 'inventory' | 'mappings' | 'orders' | 'pricing' | 'listings' | 'sync' | 'reports' | 'integrations' | 'setup' | 'settings' | 'ai';
type ThemePreference = 'system' | 'light' | 'dark';

type NavigationItem = {
  route: AppRoute;
  label: string;
  module: string;
  action?: string;
};

const groups: Array<{ label: string; items: NavigationItem[] }> = [
  { label: 'Visão geral', items: [
    { route: 'home', label: 'Início', module: 'dashboard' },
    { route: 'dashboard', label: 'Painel', module: 'dashboard' },
    { route: 'reports', label: 'Relatórios', module: 'reports' },
  ] },
  { label: 'Operação', items: [
    { route: 'catalog', label: 'Catálogo', module: 'catalog' },
    { route: 'inventory', label: 'Estoque', module: 'inventory' },
    { route: 'orders', label: 'Pedidos', module: 'orders' },
  ] },
  { label: 'Canais', items: [
    { route: 'mappings', label: 'Vínculos', module: 'mappings' },
    { route: 'pricing', label: 'Preços', module: 'pricing' },
    { route: 'listings', label: 'Anúncios', module: 'listings' },
    { route: 'sync', label: 'Sincronização', module: 'sync' },
  ] },
  { label: 'Administração', items: [
    { route: 'integrations', label: 'Integrações', module: 'integrations' },
    { route: 'setup', label: 'Configuração inicial', module: 'settings', action: 'write' },
    { route: 'settings', label: 'Configurações', module: 'settings', action: 'profile' },
  ] },
];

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

function resolveTheme(preference: ThemePreference) {
  if (preference !== 'system') return preference;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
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
  const [theme, setTheme] = useState<ThemePreference>(() => {
    const saved = localStorage.getItem('app-theme');
    return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system';
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [channel, setChannel] = useState<'stable' | 'beta'>(() => localStorage.getItem('update-channel') === 'beta' ? 'beta' : 'stable');
  const mainRef = useRef<HTMLElement>(null);
  const effectiveTheme = useMemo(() => resolveTheme(theme), [theme]);

  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
    localStorage.setItem('app-theme', theme);
  }, [effectiveTheme, theme]);

  useEffect(() => {
    mainRef.current?.focus();
    setMenuOpen(false);
  }, [route]);

  return <div className="app-shell">
    <a className="skip-link" href="#conteudo-principal">Pular para o conteúdo</a>
    <header className="topbar">
      <button className="menu-toggle" type="button" aria-expanded={menuOpen} aria-controls="sidebar" onClick={() => setMenuOpen(value => !value)}>Menu</button>
      <div className="brand-lockup" aria-label="Gerenciador E-commerce">
        <span className="brand-mark" aria-hidden="true">EC</span>
        <span><strong>Gerenciador E-commerce</strong><small>Central de operações</small></span>
      </div>
      <div className="topbar-organization">{organizationControl}</div>
      <div className="topbar-controls">
        <label className="theme-picker">Tema
          <select value={theme} onChange={event => setTheme(event.target.value as ThemePreference)}>
            <option value="system">Sistema</option><option value="light">Claro</option><option value="dark">Escuro</option>
          </select>
        </label>
        <label className="channel-picker">Canal de atualização
          <select value={channel} onChange={event => { const next = event.target.value as 'stable' | 'beta'; setChannel(next); localStorage.setItem('update-channel', next); window.dispatchEvent(new CustomEvent('update-channel-change', { detail: next })); }}>
            <option value="stable">Estável</option><option value="beta">Beta</option>
          </select>
        </label>
      </div>
    </header>
    <aside id="sidebar" className={`sidebar ${menuOpen ? 'sidebar-open' : ''}`}>
      <nav aria-label="Navegação principal">
        {groups.map(group => <section className="nav-group" key={group.label} aria-labelledby={`group-${group.label.replaceAll(' ', '-').toLowerCase()}`}>
          <h2 id={`group-${group.label.replaceAll(' ', '-').toLowerCase()}`}>{group.label}</h2>
          {group.items.map(item => {
            const allowed = isRouteAllowed(role, item.route);
            return <button key={item.route} type="button" disabled={!allowed} title={allowed ? undefined : 'Sem permissão para acessar'} aria-current={route === item.route ? 'page' : undefined} onClick={() => onNavigate(item.route)}>{item.label}</button>;
          })}
        </section>)}
      </nav>
      <div className="sidebar-footer">
        {sidebarFooter && <div className="sidebar-update-slot">{sidebarFooter}</div>}
        {isRouteAllowed(role, 'ai') && <button className="sidebar-ai" type="button"
          aria-current={route === 'ai' ? 'page' : undefined} onClick={() => {
            if (route === 'ai') {
              setMenuOpen(false);
              mainRef.current?.focus();
            } else onNavigate('ai');
          }}>IA</button>}
        <button className="sign-out secondary" type="button" onClick={onSignOut}>Sair</button>
      </div>
    </aside>
    <main id="conteudo-principal" ref={mainRef} tabIndex={-1} aria-hidden={blocked || undefined} inert={blocked || undefined}>
      {children}
    </main>
  </div>;
}

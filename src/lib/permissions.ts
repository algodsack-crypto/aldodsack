export type BusinessRole = 'administrator' | 'manager' | 'operator' | 'viewer';

const permissions: Record<Exclude<BusinessRole, 'administrator'>, ReadonlySet<string>> = {
  manager: new Set([
    'dashboard:read','catalog:read','catalog:write','catalog:bulk_write',
    'inventory:read','inventory:adjust','inventory:transfer','inventory:receive','inventory:reserve',
    'inventory:capture','inventory:write_off','inventory:bulk_write',
    'mappings:read','mappings:write','mappings:bulk_write',
    'orders:read','orders:write','orders:export',
    'pricing:read','pricing:write','pricing:bulk_write',
    'listings:read','listings:write','listings:bulk_write',
    'reports:read','reports:export','sync:read','sync:retry','sync:resolve',
    'users:read','users:manage_operator','integrations:read','settings:read','settings:write','ai:read','ai:operate',
  ]),
  operator: new Set([
    'dashboard:read','catalog:read','catalog:write','inventory:read','inventory:transfer','inventory:receive','inventory:reserve',
    'mappings:read','mappings:write','orders:read','orders:write','pricing:read',
    'listings:read','reports:read','sync:read','sync:retry','settings:profile','ai:read','ai:operate',
  ]),
  viewer: new Set([
    'dashboard:read','catalog:read','inventory:read','mappings:read','orders:read',
    'pricing:read','listings:read','reports:read','settings:profile','ai:read',
  ]),
};

export function canPerform(role: BusinessRole, module: string, action: string) {
  return role === 'administrator' || permissions[role].has(`${module}:${action}`);
}

export const roleLabels: Record<BusinessRole, string> = {
  administrator: 'Administrador',
  manager: 'Gerente',
  operator: 'Operador',
  viewer: 'Visualizador',
};

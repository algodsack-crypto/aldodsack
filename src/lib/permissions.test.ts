import { describe, expect, it } from 'vitest';
import { canPerform } from './permissions';

describe('matriz de permissões', () => {
  it('separa administração, operação e leitura', () => {
    expect(canPerform('administrator', 'users', 'manage')).toBe(true);
    expect(canPerform('manager', 'users', 'manage_operator')).toBe(true);
    expect(canPerform('manager', 'users', 'manage_administrator')).toBe(false);
    expect(canPerform('operator', 'inventory', 'reserve')).toBe(true);
    expect(canPerform('operator', 'inventory', 'write_off')).toBe(false);
    expect(canPerform('operator', 'pricing', 'bulk_write')).toBe(false);
    expect(canPerform('viewer', 'orders', 'read')).toBe(true);
    expect(canPerform('viewer', 'orders', 'write')).toBe(false);
  });
});

it.each(['administrator', 'manager', 'operator', 'viewer'] as const)(
  'concede leitura de IA a %s e reserva operação aos papéis com escrita',
  role => {
    expect(canPerform(role, 'ai', 'read')).toBe(true);
    expect(canPerform(role, 'ai', 'operate')).toBe(role !== 'viewer');
  },
);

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

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { SettingsPanel } from './SettingsPage';

const members = [
  { userId: 'admin-1', name: 'Ana', role: 'administrator' as const },
  { userId: 'operator-1', name: 'Beto', role: 'operator' as const },
];

afterEach(cleanup);

it('permite ao administrador editar perfil, empresa e equipe', async () => {
  const saveProfile = vi.fn();
  const saveOrganization = vi.fn();
  const invite = vi.fn();
  const changeRole = vi.fn();
  const remove = vi.fn();
  render(<SettingsPanel role="administrator" profileName="Ana" organizationName="Loja A"
    members={members} onSaveProfile={saveProfile} onSaveOrganization={saveOrganization}
    onInvite={invite} onChangeRole={changeRole} onRemove={remove} />);
  expect(screen.getByRole('region', { name: 'Perfil' }).classList.contains('surface')).toBe(true);
  expect(screen.getByRole('region', { name: 'Empresa' }).classList.contains('surface')).toBe(true);
  expect(screen.getByRole('region', { name: 'Equipe' }).classList.contains('surface')).toBe(true);
  const user = userEvent.setup();
  await user.clear(screen.getByLabelText('Nome de exibição'));
  await user.type(screen.getByLabelText('Nome de exibição'), 'Ana Maria');
  await user.click(screen.getByRole('button', { name: 'Salvar perfil' }));
  expect(saveProfile).toHaveBeenCalledWith('Ana Maria');
  await user.clear(screen.getByLabelText('Nome da empresa'));
  await user.type(screen.getByLabelText('Nome da empresa'), 'Loja Nova');
  await user.click(screen.getByRole('button', { name: 'Salvar empresa' }));
  expect(saveOrganization).toHaveBeenCalledWith('Loja Nova');
  await user.type(screen.getByLabelText('E-mail do convite'), 'nova@example.com');
  await user.selectOptions(screen.getByLabelText('Papel do convite'), 'viewer');
  await user.click(screen.getByRole('button', { name: 'Convidar usuário' }));
  expect(invite).toHaveBeenCalledWith('nova@example.com', 'viewer');
  await user.selectOptions(screen.getByLabelText('Papel de Beto'), 'manager');
  expect(changeRole).toHaveBeenCalledWith('operator-1', 'manager');
  await user.click(screen.getByRole('button', { name: 'Remover Beto' }));
  expect(remove).toHaveBeenCalledWith('operator-1');
});

it('impede ações administrativas para operador', () => {
  render(<SettingsPanel role="operator" profileName="Beto" organizationName="Loja A"
    members={members} onSaveProfile={vi.fn()} onSaveOrganization={vi.fn()}
    onInvite={vi.fn()} onChangeRole={vi.fn()} onRemove={vi.fn()} />);
  expect((screen.getByRole('button', { name: 'Salvar empresa' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Convidar usuário' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('Papel de Beto') as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Remover Beto' }) as HTMLButtonElement).disabled).toBe(true);
});

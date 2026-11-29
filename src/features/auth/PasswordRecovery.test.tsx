import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import PasswordRecovery from './PasswordRecovery';

afterEach(cleanup);

it('envia o link de recuperação sem revelar se o e-mail existe', async () => {
  const resetPasswordForEmail = vi.fn().mockResolvedValue({ error: null });
  render(<PasswordRecovery auth={{ resetPasswordForEmail } as never} mode="request" onBack={vi.fn()} />);
  await userEvent.type(screen.getByLabelText('E-mail para recuperação'), 'pessoa@example.com');
  await userEvent.click(screen.getByRole('button', { name: 'Enviar link de recuperação' }));
  expect(resetPasswordForEmail).toHaveBeenCalledWith('pessoa@example.com', expect.objectContaining({ redirectTo: expect.any(String) }));
  expect(screen.getByRole('status').textContent).toContain('Se o e-mail estiver cadastrado');
});

it('atualiza a senha somente quando a confirmação coincide', async () => {
  const updateUser = vi.fn().mockResolvedValue({ error: null });
  render(<PasswordRecovery auth={{ updateUser } as never} mode="update" onBack={vi.fn()} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Nova senha'), 'senha-segura');
  await user.type(screen.getByLabelText('Confirmar nova senha'), 'senha-diferente');
  await user.click(screen.getByRole('button', { name: 'Salvar nova senha' }));
  expect(updateUser).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toBe('As senhas não coincidem.');
  await user.clear(screen.getByLabelText('Confirmar nova senha'));
  await user.type(screen.getByLabelText('Confirmar nova senha'), 'senha-segura');
  await user.click(screen.getByRole('button', { name: 'Salvar nova senha' }));
  expect(updateUser).toHaveBeenCalledWith({ password: 'senha-segura' });
});

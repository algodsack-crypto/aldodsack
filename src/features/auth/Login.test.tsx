import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../../App';

const auth = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  onAuthStateChange: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('../../lib/supabase', () => ({ supabase: { auth } }));

type AuthListener = (event: string, session: { user: { id: string } } | null) => void;
const session = { user: { id: 'usuario-1' } };
let storedSession: typeof session | null;

beforeEach(() => {
  vi.resetAllMocks();
  storedSession = null;
  auth.onAuthStateChange.mockImplementation((listener: AuthListener) => {
    queueMicrotask(() => listener('INITIAL_SESSION', storedSession));
    return { data: { subscription: { unsubscribe: vi.fn() } } };
  });
});

afterEach(cleanup);

async function submitLogin() {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('E-mail'), 'usuario@example.com');
  await user.type(screen.getByLabelText('Senha'), 'senha-de-teste');
  await user.click(screen.getByRole('button', { name: 'Entrar' }));
}

it('mostra o formulário de acesso em português', async () => {
  render(<App />);
  expect(await screen.findByLabelText('E-mail')).toBeTruthy();
  expect(screen.getByLabelText('Senha')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Entrar' })).toBeTruthy();
});

it.each([
  ['', '', 'Informe o e-mail.'],
  ['email-invalido', 'senha-de-teste', 'Informe um e-mail válido.'],
  ['usuario@example.com', '', 'Informe a senha.'],
])('valida os campos antes de entrar (%s, %s)', async (email, password, message) => {
  const user = userEvent.setup();
  render(<App />);
  const emailInput = await screen.findByLabelText<HTMLInputElement>('E-mail');
  expect(emailInput.closest('form')?.noValidate).toBe(false);
  const invalidEvents: Event[] = [];
  emailInput.form?.addEventListener('invalid', event => invalidEvents.push(event), true);
  if (email) await user.type(emailInput, email);
  if (password) await user.type(screen.getByLabelText('Senha'), password);
  await user.click(screen.getByRole('button', { name: 'Entrar' }));
  expect(screen.getByRole('alert').textContent).toBe(message);
  expect(invalidEvents.length).toBeGreaterThan(0);
  expect(invalidEvents.every(event => event.defaultPrevented)).toBe(true);
  expect(auth.signInWithPassword).not.toHaveBeenCalled();
});

it('mostra um erro em português quando o acesso falha', async () => {
  auth.signInWithPassword.mockResolvedValue({ error: { code: 'invalid_credentials' } });
  render(<App />);
  await submitLogin();
  expect((await screen.findByRole('alert')).textContent).toBe('E-mail ou senha inválidos.');
});

it('abre a tela inicial após o evento de autenticação', async () => {
  auth.signInWithPassword.mockImplementation(async () => {
    const listener: AuthListener = auth.onAuthStateChange.mock.calls[0][0];
    listener('SIGNED_IN', session);
    return { error: null };
  });
  render(<App />);
  await submitLogin();
  expect(auth.signInWithPassword).toHaveBeenCalledWith({
    email: 'usuario@example.com',
    password: 'senha-de-teste',
  });
  expect(await screen.findByRole('heading', { name: 'Início' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Entrar' })).toBeNull();
});

it('abre a tela inicial quando o Supabase restaura uma sessão', async () => {
  storedSession = session;
  render(<App />);
  expect(screen.getByRole('status').textContent).toBe('Carregando sessão…');
  expect(await screen.findByRole('heading', { name: 'Início' })).toBeTruthy();
  expect(screen.queryByLabelText('Senha')).toBeNull();
});

it('encerra a sessão neste dispositivo', async () => {
  storedSession = session;
  auth.signOut.mockImplementation(async () => {
    auth.onAuthStateChange.mock.calls[0][0]('SIGNED_OUT', null);
    return { error: null };
  });
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'Sair' }));
  await screen.findByLabelText('E-mail');
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
});

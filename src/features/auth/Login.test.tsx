import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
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
  expect(await screen.findByRole('img', { name: 'AlgoD' })).toBeTruthy();
  expect(screen.getByText('Gerenciador E-commerce')).toBeTruthy();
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
  expect(await screen.findByRole('heading', { name: 'Central de operações' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Entrar' })).toBeNull();
});

it('abre a tela inicial quando o Supabase restaura uma sessão', async () => {
  storedSession = session;
  render(<App />);
  expect(screen.getByRole('status').textContent).toBe('Carregando sessão…');
  expect(await screen.findByRole('heading', { name: 'Central de operações' })).toBeTruthy();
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

it('mantém o logout pendente até o cofre confirmar a revogação local', async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('isTauri', true);
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  const proof = { ...session, access_token: 'synthetic-proof' };
  storedSession = proof;
  try {
    render(<App />);
    const exit = await screen.findByRole('button', { name: 'Sair' });
    invoke.mockImplementation(async command => {
      if (command === 'app_session_signed_out') throw new Error('vault unavailable');
    });
    await userEvent.click(exit);
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(await screen.findByText('Não foi possível sair. Tente novamente.')).toBeTruthy();
    invoke.mockResolvedValue(undefined);
    auth.signOut.mockResolvedValue({ error: null });
    await userEvent.click(exit);
    const revocations = invoke.mock.calls.filter(([command]) => command === 'app_session_signed_out');
    expect(revocations.map(([, args]) => args)).toEqual([
      { accessToken: proof.access_token },
      { accessToken: proof.access_token },
    ]);
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  ['SIGNED_IN', 'Sair'],
  ['PASSWORD_RECOVERY', 'Voltar'],
])('aguarda revogação nativa antes de sair mesmo com falha remota (%s)', async (event, button) => {
  const proof = { ...session, access_token: 'synthetic-' + event };
  let confirm!: () => void;
  const acknowledgement = new Promise<void>(resolve => { confirm = resolve; });
  const invoke = vi.fn((command: string) => command === 'app_session_signed_out' ? acknowledgement : undefined);
  vi.stubGlobal('isTauri', true);
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  try {
    render(<App />);
    await screen.findByLabelText('E-mail');
    const change: AuthListener = auth.onAuthStateChange.mock.calls[0][0];
    act(() => { change('SIGNED_OUT', null); change(event, proof); });
    auth.signOut.mockImplementation(async () => {
      change('SIGNED_OUT', null);
      return { error: new Error('remote logout unavailable') };
    });
    await userEvent.click(await screen.findByRole('button', { name: button }));
    const calls = invoke.mock.calls.filter(([command]) => command === 'app_session_signed_out');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContainEqual({ accessToken: proof.access_token });
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(document.body.innerHTML).not.toContain(proof.access_token);
    confirm();
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' }));
    await screen.findByLabelText('E-mail');
  } finally {
    confirm();
    vi.unstubAllGlobals();
  }
});

it('libera o formulário após um segundo e aceita a restauração tardia da sessão', async () => {
  vi.useFakeTimers();
  try {
    auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByLabelText('E-mail')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('sessão salva');
    expect(screen.queryByText('Central de operações')).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
    const listener: AuthListener = auth.onAuthStateChange.mock.calls[0][0];
    await act(async () => listener('INITIAL_SESSION', session));
    expect(screen.getByRole('heading', { name: 'Central de operações' })).toBeTruthy();
    expect(screen.queryByLabelText('Senha')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('permite tentar novamente depois de falha temporária sem reenviar a senha por conta própria', async () => {
  auth.signInWithPassword.mockResolvedValue({ error: { name: 'AuthRetryableFetchError', status: 504 } });
  render(<App />);
  await submitLogin();
  expect((await screen.findByRole('alert')).textContent).toContain('servidor');
  expect(screen.getByRole('button', { name: 'Entrar' })).toHaveProperty('disabled', false);
  expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
  expect(auth.signOut).not.toHaveBeenCalled();
});

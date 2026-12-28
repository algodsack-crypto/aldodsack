import { useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import PasswordRecovery from './PasswordRecovery';

const retryMessage = 'Não foi possível entrar. Tente novamente.';

export default function Login({ auth, restoring = false }: { auth: SupabaseClient['auth']; restoring?: boolean }) {
  const [recovering, setRecovering] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const { elements } = event.currentTarget;
    const email = elements.namedItem('email') as HTMLInputElement;
    const password = elements.namedItem('password') as HTMLInputElement;
    setError('');
    setPending(true);

    try {
      const { error } = await auth.signInWithPassword({
        email: email.value.trim(),
        password: password.value,
      });
      if (error) {
        if (error.code === 'invalid_credentials') setError('E-mail ou senha inválidos.');
        else if (error.name === 'AuthRetryableFetchError' || (error.status ?? 0) >= 500) {
          setError('O servidor de acesso não respondeu a tempo. Verifique a conexão e tente novamente.');
        } else setError(retryMessage);
      }
    } catch {
      setError(retryMessage);
    } finally {
      setPending(false);
    }
  }

  if (recovering) return <PasswordRecovery auth={auth} mode="request" onBack={() => setRecovering(false)} />;

  return (
    <>
      <h1>Entrar</h1>
      {restoring && !pending && !error && <p role="status">Verificando a sessão salva. Você já pode entrar com seu e-mail e senha.</p>}
      <form onSubmit={signIn} onInvalid={event => {
        event.preventDefault();
        const input = event.target as HTMLInputElement;
        const firstInvalid = Array.from(event.currentTarget.elements).find(field =>
          field instanceof HTMLInputElement && !field.validity.valid);
        if (input !== firstInvalid) return;
        input.focus();
        setError(input.name === 'password' ? 'Informe a senha.'
          : input.validity.typeMismatch ? 'Informe um e-mail válido.' : 'Informe o e-mail.');
      }}>
        <label htmlFor="email">E-mail</label>
        <input id="email" name="email" type="email" autoComplete="username" required />
        <label htmlFor="password">Senha</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required />
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={pending}>{pending ? 'Entrando…' : 'Entrar'}</button>
        <button className="secondary" type="button" onClick={() => setRecovering(true)}>Esqueci minha senha</button>
      </form>
    </>
  );
}

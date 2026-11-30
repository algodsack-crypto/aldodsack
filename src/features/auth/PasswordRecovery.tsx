import { useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';

type Props = {
  auth: SupabaseClient['auth'];
  mode: 'request' | 'update';
  onBack: () => void;
};

export default function PasswordRecovery({ auth, mode, onBack }: Props) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError('');
    setMessage('');
    setPending(true);
    const form = new FormData(event.currentTarget);
    try {
      if (mode === 'request') {
        const email = String(form.get('recovery-email') ?? '').trim().toLowerCase();
        const { error: requestError } = await auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}${window.location.pathname}`,
        });
        if (requestError) throw requestError;
        setMessage('Se o e-mail estiver cadastrado, enviaremos um link de recuperação.');
      } else {
        const password = String(form.get('new-password') ?? '');
        const confirmation = String(form.get('confirm-password') ?? '');
        if (password.length < 8) {
          setError('A nova senha deve ter pelo menos 8 caracteres.');
          return;
        }
        if (password !== confirmation) {
          setError('As senhas não coincidem.');
          return;
        }
        const { error: updateError } = await auth.updateUser({ password });
        if (updateError) throw updateError;
        setMessage('Senha atualizada com sucesso.');
      }
    } catch {
      setError('Não foi possível concluir a recuperação. Tente novamente.');
    } finally {
      setPending(false);
    }
  }

  return <section aria-labelledby="password-recovery-title">
    <h1 id="password-recovery-title">{mode === 'request' ? 'Recuperar senha' : 'Criar nova senha'}</h1>
    <form onSubmit={submit}>
      {mode === 'request' ? <>
        <label htmlFor="recovery-email">E-mail para recuperação</label>
        <input id="recovery-email" name="recovery-email" type="email" autoComplete="email" required />
      </> : <>
        <label htmlFor="new-password">Nova senha</label>
        <input id="new-password" name="new-password" type="password" autoComplete="new-password" minLength={8} required />
        <label htmlFor="confirm-password">Confirmar nova senha</label>
        <input id="confirm-password" name="confirm-password" type="password" autoComplete="new-password" minLength={8} required />
      </>}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <button type="submit" disabled={pending}>{pending ? 'Processando…' : mode === 'request' ? 'Enviar link de recuperação' : 'Salvar nova senha'}</button>
      <button className="secondary" type="button" onClick={onBack}>{mode === 'request' ? 'Voltar para entrar' : 'Voltar'}</button>
    </form>
  </section>;
}

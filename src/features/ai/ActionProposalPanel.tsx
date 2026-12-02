import { useEffect, useRef, useState } from 'react';

type Change = { label: string; before: unknown; after: unknown };
type Preview = { title?: string; scope?: string; affected?: number; changes?: Change[];
  effect?: string; external_effect?: string; destructive?: boolean; parameters?: unknown; current_state?: unknown };
export type ActionProposal = { id: string; proposal_hash: string; status: string; reinforced: boolean;
  expires_at: string; tool: string; preview: Preview };

const terminal: Record<string, string> = {
  stale: 'A proposta ficou desatualizada. Prepare uma nova prévia.',
  expired: 'A proposta expirou. Prepare uma nova prévia.',
  failed: 'A execução falhou. Confira a auditoria antes de tentar novamente.',
  denied: 'Sua permissão foi revogada. Nenhuma alteração foi executada.',
  succeeded: 'A ação foi executada e verificada.',
  pending_external: 'A alteração foi enviada. Aguardando confirmação externa do marketplace.',
  partial_failure: 'A execução externa terminou parcialmente. Confira os itens com falha.',
};

function value(input: unknown) {
  if (input === null || input === undefined || input === '') return '—';
  if (typeof input === 'object') return JSON.stringify(input);
  return String(input);
}

function StructuredValue({ input }: { input: unknown }) {
  if (Array.isArray(input)) return <ol>{input.map((item, index) => <li key={index}><StructuredValue input={item} /></li>)}</ol>;
  if (input !== null && typeof input === 'object') return <dl>{Object.entries(input).map(([key, item]) => <div key={key}>
    <dt>{key}</dt><dd><StructuredValue input={item} /></dd>
  </div>)}</dl>;
  return <>{value(input)}</>;
}

export default function ActionProposalPanel({ proposals, execute, onChanged }: {
  proposals: ActionProposal[];
  execute: (id: string, hash: string, reinforced: boolean) => Promise<{ status: string; affected?: number }>;
  onChanged: () => void;
}) {
  if (!proposals.length) return <section aria-label="Propostas de ação"><h2>Propostas de ação</h2><p>Nenhuma ação pendente.</p></section>;
  return <section aria-label="Propostas de ação"><h2>Propostas de ação</h2>
    {proposals.map(proposal => <Proposal key={`${proposal.id}:${proposal.status}`} proposal={proposal}
      execute={execute} onChanged={onChanged} />)}
  </section>;
}

function Proposal({ proposal, execute, onChanged }: {
  proposal: ActionProposal;
  execute: (id: string, hash: string, reinforced: boolean) => Promise<{ status: string; affected?: number }>;
  onChanged: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const reinforced = proposal.reinforced || proposal.preview.destructive || (proposal.preview.affected ?? 0) > 20;
  const pending = proposal.status === 'proposed' && Date.parse(proposal.expires_at) > Date.now();
  useEffect(() => () => { mounted.current = false; }, []);
  async function run() {
    if (!pending || !confirmed || (reinforced && phrase !== 'CONFIRMAR') || busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await execute(proposal.id, proposal.proposal_hash, reinforced);
      if (!mounted.current) return;
      if (result.status === 'succeeded') setMessage('Ação executada e verificada.');
      else if (result.status === 'partial_failure') setMessage(`Ação concluída parcialmente (${result.affected ?? 0} item(ns)).`);
      else if (result.status === 'pending_external') setMessage('Alteração central confirmada. Retorno do marketplace ainda pendente.');
      else setError(terminal[result.status] ?? 'A execução não foi concluída. Nenhuma confirmação adicional foi presumida.');
      onChanged();
    } catch {
      if (mounted.current) setError('A execução não foi concluída. Atualize a proposta antes de tentar novamente.');
    } finally { if (mounted.current) setBusy(false); }
  }
  const status = proposal.status === 'proposed' && !pending ? terminal.expired : terminal[proposal.status];
  return <article className="ai-action-proposal">
    <h3>{proposal.preview.title ?? 'Ação proposta'}</h3>
    {proposal.preview.scope && <p><strong>Escopo:</strong> {proposal.preview.scope}</p>}
    <p><strong>Quantidade:</strong> {proposal.preview.affected ?? 0}</p>
    {!!proposal.preview.changes?.length && <ul>{proposal.preview.changes.map((change, index) =>
      <li key={`${change.label}:${index}`}>{change.label}: {value(change.before)} → {value(change.after)}</li>)}</ul>}
    {proposal.preview.parameters !== undefined && <section aria-label="Parâmetros exatos da ação">
      <h4>Parâmetros exatos</h4><StructuredValue input={proposal.preview.parameters} />
    </section>}
    {proposal.preview.current_state !== undefined && <section aria-label="Estado atual considerado">
      <h4>Estado atual considerado</h4><StructuredValue input={proposal.preview.current_state} />
    </section>}
    {proposal.preview.effect && <p>{proposal.preview.effect}</p>}
    {proposal.preview.external_effect && <p className="callout-warning">{proposal.preview.external_effect}</p>}
    {status && <p role={proposal.status === 'failed' ? 'alert' : 'status'}>{status}</p>}
    {pending && <>
      <label><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={event => setConfirmed(event.target.checked)} />Li e confirmo esta prévia exata</label>
      {reinforced && <label>Digite CONFIRMAR para autorizar
        <input value={phrase} disabled={busy} onChange={event => setPhrase(event.target.value)} />
      </label>}
      <button type="button" disabled={busy || !confirmed || (reinforced && phrase !== 'CONFIRMAR')} onClick={() => void run()}>
        {busy ? 'Executando…' : 'Confirmar e executar'}
      </button>
    </>}
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
  </article>;
}


import { useRef, useState, type FormEvent } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import Surface from '../../components/Surface';
import Dialog from '../../components/Dialog';
import { supabase } from '../../lib/supabase';
import type { Data, Item, Settings, Ticket } from './types';
import { day, leadDays } from './analysis';
import './records.css';

type Props = {
  section: 'issues' | 'withdrawals' | 'settings' | 'costs';
  org: string; account: string; data: Data; manage: boolean; admin: boolean; refresh: () => void;
};
type RecordData = Omit<Ticket, 'at'>;
type Signal = Pick<Ticket, 'item' | 'category' | 'qty' | 'ref' | 'notes'>;
const categories = {
  issue: ['Falta no recebimento', 'Avaria', 'Extravio', 'Pendência fiscal', 'Produto não aceito', 'Indisponibilidade', 'Outra'],
  withdrawal: ['Baixo giro', 'Excesso', 'Avaria', 'Outra'],
  cost: ['Armazenagem', 'Transporte ao FULL', 'Retirada', 'Descarte', 'Outros'],
};
const sections = {
  issues: { kind: 'issue', title: 'Divergências', add: 'Registrar divergência' },
  withdrawals: { kind: 'withdrawal', title: 'Acompanhamento de retiradas', add: 'Registrar retirada' },
  costs: { kind: 'cost', title: 'Custos manuais por SKU', add: 'Lançar custo' },
} as const;
const reasons: Record<string,string> = {
  damaged: 'Avaria', lost: 'Extravio', no_fiscal_coverage: 'Pendência fiscal', noFiscalCoverage: 'Pendência fiscal',
  not_supported: 'Produto não aceito', internal_process: 'Processamento interno', transfer: 'Transferência', withdrawal: 'Retirada',
};
const help = 'https://www.mercadolivre.com.br/ajuda/15999';
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dateLabel = (day: string) => day.split('-').reverse().join('/');
const itemLabel = (item: Item) => [item.sku || item.mlb, item.title, item.variation].filter(Boolean).join(' · ');

function inventoryItems(items: Item[]) {
  const seen = new Set<string>();
  return items.filter(i => {
    const key = i.inventory || i.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function evidence(data: Data): Signal[] {
  const rows: Signal[] = [];
  for (const shipment of data.shipments) {
    if (!['received','checking','discrepancy'].includes(shipment.status)) continue;
    for (const line of shipment.lines) {
      if (line.received >= line.qty) continue;
      rows.push({ item: line.id, category: 'Falta no recebimento', ref: shipment.reference || shipment.id,
        qty: line.qty - line.received, notes: 'Caixa ' + line.box + ' · ' + line.received + ' de ' + line.qty + ' recebidas' });
    }
  }
  for (const item of inventoryItems(data.items)) {
    for (const [code, qty] of Object.entries(item.details)) {
      if (qty <= 0) continue;
      const reason = reasons[code] ?? code;
      rows.push({ item: item.id, qty, ref: item.inventory ?? '',
        category: categories.issue.includes(reason) ? reason : 'Indisponibilidade',
        notes: 'Estoque FULL · ' + reason + (item.observed ? ' · ' + dateLabel(day(item.observed)) : '') });
    }
  }
  return rows;
}

function priorities(data: Data, today: string): Signal[] {
  const rows: Signal[] = [];
  const from = day(data.now, data.settings.idle - 1);
  const inventory = new Map(data.items.map(i => [i.id, i.inventory || i.id]));
  const sold = new Set(data.sales.filter(s => s.full && s.qty > 0 && s.day >= from && s.day <= today)
    .map(s => inventory.get(s.id) || s.id));
  const target = data.settings.days + leadDays(data) + data.settings.safety;
  const aged = day(data.now, data.settings.aging);
  for (const item of inventoryItems(data.items)) {
    const base = { item: item.id, ref: item.inventory ?? '' };
    const age = item.positiveSince && item.positiveSince <= aged
      ? ' · Saldo positivo observado desde ' + dateLabel(item.positiveSince) : '';
    if (item.details.damaged > 0) rows.push({ ...base, qty: item.details.damaged, category: 'Avaria',
      notes: 'Unidades avariadas informadas pelo FULL' });
    if (!item.available) continue;
    const weeklySale = item.history.some(h => h.end >= from && h.start <= today && h.sold > 0);
    if (data.since && data.since <= from && !weeklySale && !sold.has(item.inventory || item.id)) {
      rows.push({ ...base, qty: item.available, category: 'Baixo giro',
        notes: 'Sem venda FULL registrada nos últimos ' + data.settings.idle + ' dias' + age });
    } else if (item.daily != null && item.daily > 0 && item.available > 2 * item.daily * target) {
      const excess = item.available - Math.ceil(item.daily * target);
      if (excess > 0) rows.push({ ...base, qty: excess, category: 'Excesso',
        notes: 'Além da meta de ' + target + ' dias de cobertura · ' + item.available + ' disponíveis' + age });
    }
  }
  const order = ['Avaria', 'Baixo giro', 'Excesso'];
  return rows.sort((a,b) => order.indexOf(a.category)-order.indexOf(b.category) || b.qty-a.qty);
}

function SettingsForm({ settings, disabled, onSave }: {
  settings: Settings; disabled: boolean; onSave: (value: Settings) => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onSave({ days: Number(fields.get('days')), period: Number(fields.get('period')), lead: Number(fields.get('lead')),
      safety: Number(fields.get('safety')), idle: Number(fields.get('idle')), aging: Number(fields.get('aging')) });
  }
  return <form onSubmit={submit} key={JSON.stringify(settings)}>
    <fieldset disabled={disabled}><legend>Planejamento de reposição</legend>
      <label>Cobertura desejada<select name="days" defaultValue={settings.days}>
        {[7,15,30,45,60].map(n => <option key={n} value={n}>{n} dias</option>)}</select></label>
      <label>Período de vendas<select name="period" defaultValue={settings.period}>
        {[7,15,30,60,90].map(n => <option key={n} value={n}>{n} dias</option>)}</select></label>
      <label>Prazo de recebimento inicial (dias)<input name="lead" type="number" min={0} max={90} required defaultValue={settings.lead}/></label>
      <label>Margem de segurança (dias)<input name="safety" type="number" min={0} max={90} required defaultValue={settings.safety}/></label>
    </fieldset>
    <fieldset disabled={disabled}><legend>Revisão de estoque</legend>
      <label>Dias sem venda<input name="idle" type="number" min={1} max={90} required defaultValue={settings.idle}/></label>
      <label>Alerta de permanência (dias)<input name="aging" type="number" min={1} max={365} required defaultValue={settings.aging}/></label>
    </fieldset>
    <button disabled={disabled}>Salvar configurações</button>
  </form>;
}

function cents(input: string) {
  const parts = /^(\d{1,10})(?:[,.](\d{1,2}))?$/.exec(input.trim());
  if (!parts) return null;
  return Number(parts[1] + (parts[2] ?? '').padEnd(2, '0'));
}

function Editor({ initial, items, existing, busy, error, save, close }: {
  initial: RecordData; items: Item[]; existing: boolean; busy: boolean; error: string;
  save: (record: RecordData) => void; close: () => void;
}) {
  const [state, setState] = useState(initial.state);
  const [invalid, setInvalid] = useState('');
  const cost = initial.kind === 'cost';
  const issue = initial.kind === 'issue';
  const resolving = issue && state === 'closed';
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const read = (key: string) => String(form.get(key) ?? '').trim();
    const value = cost ? cents(read('value')) : null;
    if (cost && !value) return setInvalid('Informe um valor positivo com até duas casas decimais.');
    if (resolving && !read('resolution')) return setInvalid('Informe como a divergência foi resolvida.');
    setInvalid('');
    save({ id: initial.id, kind: initial.kind, item: read('item'), category: read('category'), ref: read('ref'),
      qty: cost ? 0 : Number(read('qty')), value, due: read('due'), state,
      notes: [read('notes'), resolving && 'Resolução — ' + read('resolution')].filter(Boolean).join('\n') });
  }
  return <form onSubmit={submit}>
    <label>Produto (SKU)<select name="item" defaultValue={initial.item} required>
      <option value="">Selecione o produto</option>
      {initial.item && !items.some(i => i.id === initial.item) && <option value={initial.item}>{initial.item}</option>}
      {items.map(i => <option key={i.id} value={i.id}>{itemLabel(i)} · {i.id}</option>)}
    </select></label>
    <div className="fr-fields">
      <label>{issue ? 'Tipo' : 'Categoria'}<select name="category" defaultValue={initial.category}>
        {Array.from(new Set([...categories[initial.kind], initial.category])).map(c => <option key={c}>{c}</option>)}
      </select></label>
      {cost ? <label>Valor (R$)<input inputMode="decimal" name="value" placeholder="0,00" required
        defaultValue={initial.value == null ? '' : (initial.value/100).toFixed(2).replace('.',',')}/></label>
        : <label>Quantidade<input type="number" name="qty" min={1} max={99999999} required defaultValue={initial.qty}/></label>}
      <label>{cost ? 'Competência' : 'Prazo'}<input type="date" name="due" required={cost || issue} defaultValue={initial.due}/></label>
      <label>Referência<input name="ref" maxLength={160} defaultValue={initial.ref}/></label>
    </div>
    <label>Observações<textarea name="notes" rows={3} maxLength={800} defaultValue={initial.notes}/></label>
    {existing && <label>Situação<select value={state} onChange={e => setState(e.target.value)}>
      <option value="open">{cost ? 'Válido' : 'Em aberto'}</option>
      {!cost && <option value="closed">{issue ? 'Resolvida' : 'Concluída'}</option>}
      <option value="cancelled">Cancelado</option>
    </select></label>}
    {resolving && <label>Resolução<textarea required name="resolution" maxLength={400}/></label>}
    {state === 'cancelled' && <p>O cancelamento encerra este registro e não pode ser desfeito.</p>}
    {initial.kind === 'withdrawal' && <p>Registro interno. Solicite a retirada no Mercado Livre.</p>}
    {(invalid || error) && <p role="alert">{invalid || error}</p>}
    <div className="fr-actions"><button type="button" className="secondary" disabled={busy} onClick={close}>Voltar</button>
      <button disabled={busy}>{busy ? 'Salvando…' : state === 'cancelled' ? 'Confirmar cancelamento' : 'Salvar registro'}</button>
    </div>
  </form>;
}

export default function Records(props: Props) {
  const { org, account, section, manage, admin } = props;
  return <ScopedRecords key={[org,account,section,manage,admin].join('/')} {...props}/>;
}

function ScopedRecords({ section, org, account, data, manage, admin, refresh }: Props) {
  const [editor, setEditor] = useState<{ record: RecordData; existing: boolean }>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [limit, setLimit] = useState(8);
  const cost = section === 'costs';
  const writable = manage && (!(cost || section === 'settings') || admin);

  async function save(payload: RecordData | Settings) {
    if (!writable || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (!supabase) throw new Error();
      const result = await supabase.rpc('full_save', {
        org_id: org, account_id: account, command: section === 'settings' ? 'settings' : 'record', payload,
      });
      if (result.error) {
        setError(result.error.code === '42501' ? 'Você não tem permissão para salvar.' :
          'Não foi possível salvar. Confira os dados e se o registro ainda está aberto.');
        return;
      }
    } catch {
      setError('Não foi possível confirmar o salvamento. Verifique a conexão e tente novamente.');
      return;
    } finally {
      pending.current = false;
      setBusy(false);
    }
    setEditor(undefined);
    setMessage(section === 'settings' ? 'Configurações salvas.' : 'Registro salvo.');
    refresh();
  }

  const feedback = <>
    {!writable && <p className="fr-muted">Somente leitura para seu perfil.</p>}
    {message && <p role="status">{message}</p>}
    {!editor && error && <p role="alert">{error}</p>}
  </>;
  if (section === 'settings') return <div className="full-records">
    <Surface title="Parâmetros do FULL" description="Estes valores se aplicam à conta selecionada.">
      {feedback}
      <SettingsForm settings={data.settings} disabled={!writable || busy} onSave={save}/>
    </Surface>
  </div>;

  const { kind, title, add } = sections[section];
  const withdrawal = section === 'withdrawals';
  const today = day(data.now);
  const tickets = data.tickets.filter(t => t.kind === kind);
  const active = tickets.filter(t => t.state === 'open');
  const names = new Map(data.items.map(i => [i.id, itemLabel(i)]));
  const signals = cost ? [] : withdrawal ? priorities(data, today) : evidence(data);
  function open(record?: RecordData, signal?: Signal) {
    setError('');
    setMessage('');
    setEditor({ existing: !!record, record: record ?? {
      id: crypto.randomUUID(), kind, state: 'open', category: categories[kind][0], item: '', qty: 1,
      due: cost ? today : '', notes: '', ref: '', value: null, ...signal,
    } });
  }
  function close() {
    if (!busy) { setEditor(undefined); setError(''); }
  }
  const total = active.reduce((sum,t) => sum + (t.value ?? 0), 0);
  const description = cost ? 'Total válido de todas as competências · ' + money.format(total/100)
    : active.length + ' em aberto · ' + active.filter(t => t.due && t.due < today).length + ' fora do prazo';
  return <div className="full-records">
    {feedback}
    {!cost && <Surface title={withdrawal ? 'Prioridades de retirada' : 'Evidências para conferência'}
      description={withdrawal ? 'Avarias, baixo giro e excesso, por quantidade. O ERP só acompanha a retirada.'
        : 'Confira as indisponibilidades do FULL e as faltas por caixa antes de abrir uma divergência.'}
      actions={withdrawal && <a href={help} target="_blank" rel="noopener noreferrer" onClick={event => {
        if (!isTauri()) return;
        event.preventDefault();
        void openUrl(help).catch(() => setError('Abra a ajuda do Mercado Livre em ' + help));
      }}>Como retirar no Mercado Livre ↗</a>}>
      {withdrawal && (!data.since || data.since > day(data.now, data.settings.idle - 1)) &&
        <p className="fr-muted">Histórico insuficiente para confirmar baixo giro em {data.settings.idle} dias.</p>}
      {signals.length === 0 ? <p className="fr-muted">{withdrawal ? 'Nenhuma prioridade identificada nos dados disponíveis.'
        : 'Sem faltas ou indisponibilidades informadas.'}</p> :
        <ol className="fr-signals">{signals.slice(0,limit).map((row,index) =>
          <li key={index}>
            <div><strong>{row.category} · {row.qty} un.</strong><span>{names.get(row.item) || row.item}</span></div>
            <div>{row.notes}{row.ref && <small>Ref. {row.ref}</small>}</div>
            {writable && <button className="secondary" onClick={() => open(undefined,row)}
              aria-label={add + ' · ' + row.category + ' · ' + row.item}>{withdrawal ? 'Acompanhar' : 'Registrar'}</button>}
          </li>)}</ol>}
      {signals.length > limit && <button className="secondary" onClick={() => setLimit(limit+20)}>Mostrar mais ({signals.length-limit})</button>}
    </Surface>}
    <Surface title={title} description={description}
      actions={writable && <button onClick={() => open()}>{add}</button>}>
      {!tickets.length ? <p className="fr-muted">Nenhum registro nesta conta.</p> :
        <div className="table-scroll" tabIndex={0} role="region" aria-label={title}>
          <table><thead><tr><th>Produto</th><th>{cost ? 'Categoria' : 'Motivo'}</th>
            <th>{cost ? 'Valor' : 'Unidades'}</th><th>{cost ? 'Competência' : 'Prazo'}</th>
            <th>Situação</th><th>Observações</th>{writable && <th>Ações</th>}</tr></thead>
            <tbody>{tickets.map(t => {
              const overdue = !cost && t.state === 'open' && t.due && t.due < today;
              return <tr key={t.id}>
                <td>{names.get(t.item) || t.item}<small>{t.item}</small></td>
                <td>{t.category}{t.ref && <small>{t.ref}</small>}</td>
                <td>{cost ? money.format((t.value ?? 0)/100) : t.qty}</td>
                <td>{dateLabel(t.due) || '—'}{overdue && <small className="fr-overdue">Prazo vencido</small>}</td>
                <td>{t.state === 'cancelled' ? 'Cancelado' : t.state === 'closed' ? (withdrawal ? 'Concluída' : 'Resolvida')
                  : cost ? 'Válido' : 'Em aberto'}</td>
                <td className="fr-notes">{t.notes || '—'}</td>
                {writable && <td>{t.state === 'open' && <button className="secondary" onClick={() => open(t)}
                  aria-label={'Editar ' + t.category + ' · ' + t.item}>Editar</button>}</td>}
              </tr>;
            })}</tbody>
          </table>
        </div>}
    </Surface>
    {editor && <Dialog open title={editor.existing ? 'Atualizar registro' : add} onClose={close}>
      <Editor initial={editor.record} items={data.items} existing={editor.existing} error={error} busy={busy} close={close} save={save}/>
    </Dialog>}
  </div>;
}

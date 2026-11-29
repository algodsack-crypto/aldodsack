import { useState } from 'react';
import { readSpreadsheet } from '../../lib/spreadsheet';
import { supabase } from '../../lib/supabase';

type Preview = { key: string; affected: number; errors: { line: number; message: string }[]; rows: Record<string,string>[] };

export default function CatalogImport({ org, onApply }: { org: string; onApply?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [message, setMessage] = useState('');
  async function choose(file?: File) {
    setPreview(undefined);
    setMessage('');
    if (!file || !supabase) return;
    setBusy(true);
    try {
      const spreadsheet = await readSpreadsheet(file);
      const {rows}=spreadsheet;
      if(spreadsheet.errors.length){
        setPreview({key:'',rows,affected:0,errors:spreadsheet.errors});
        return;
      }
      if (!rows.length || rows.length > 5000) throw new Error('Envie de 1 a 5.000 linhas.');
      const key = crypto.randomUUID();
      const { data, error } = await supabase.rpc('preview_catalog_import', { org_id: org, rows, idempotency_key: key });
      if (error) throw error;
      setPreview({ key, rows, affected: data.affected, errors: data.errors });
    } catch { setMessage('Falha na prévia. Confira o formato, o cabeçalho e o limite de 5.000 linhas.'); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (!preview || preview.errors.length || !supabase || busy) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('apply_catalog_import', { org_id: org, idempotency_key: preview.key });
      if (error) throw error;
      setMessage(`Importação confirmada. ${data.affected} linha(s) aplicada(s).`);
      setPreview(undefined);
      onApply?.();
    } catch { setMessage('Falha ao confirmar. Tente novamente ou carregue uma nova prévia se o catálogo mudou.'); }
    finally { setBusy(false); }
  }
  return <section><h2>Importar ou editar em lote</h2>
    <p>Use produto e sku. Informe grupo para reunir várias variações no mesmo produto. Sem grupo, cada linha cria um produto distinto. Limite de 5.000 linhas.</p>
    <label>Planilha do catálogo<input type="file" accept=".csv,.xlsx" disabled={busy}
      onChange={e => { void choose(e.target.files?.[0]); e.target.value = ''; }} /></label>
    {preview && <><p>{preview.affected} linha(s) afetada(s).</p>
      <details><summary>Conferir linhas</summary><ol>{preview.rows.map((r,i) => <li key={i}>{r.sku} · {r.produto}</li>)}</ol></details>
      {preview.errors.map(e => <p key={e.line}>Linha {e.line} — {e.message}</p>)}</>}
    <button disabled={busy || !preview || !!preview.errors.length} onClick={() => void apply()}>Confirmar importação</button>
    {message && <p role="status">{message}</p>}
  </section>;
}

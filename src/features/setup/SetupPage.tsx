import { useState, type FormEvent } from 'react';
import { downloadCsv, parseCsv } from '../../lib/csv';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';

function CatalogImport({organizationId}:{organizationId:string}) {
  const [rows,setRows]=useState<Record<string,string>[]>([]);const [message,setMessage]=useState('');const [saving,setSaving]=useState(false);
  const [results,setResults]=useState<{line:number;sku:string;status:string;reason:string|null}[]>([]);
  async function choose(file?:File){if(!file)return;try{const parsed=parseCsv(await file.text());
    if(!parsed.length||parsed.length>5000||parsed.some(row=>!row.produto||!row.sku))throw new Error();setRows(parsed);setMessage(`${parsed.length} linha(s) pronta(s) para importar.`);
  }catch{setRows([]);setMessage('CSV inválido. Use as colunas Produto e SKU.');}}
  async function submit(){if(!supabase||!rows.length||saving)return;setSaving(true);setMessage('Importando catálogo…');
    try{const{data,error}=await supabase.rpc('import_catalog_rows',{org_id:organizationId,rows});if(error)throw error;
      const report=(data??[]) as {line:number;sku:string;status:string;reason:string|null}[];const created=report.filter(row=>row.status==='created').length;
      setResults(report);setMessage(`${created} SKU(s) criado(s); ${report.length-created} linha(s) ignorada(s).`);setRows([]);}
    catch{setMessage('Não foi possível importar. Verifique SKUs duplicados e suas permissões.');}finally{setSaving(false);}}
  return <section><h2>Importar catálogo CSV</h2><p>Limite de 5.000 linhas por arquivo.</p>
    <button onClick={()=>downloadCsv('modelo-catalogo.csv',['produto','sku'],[{produto:'Caneca azul',sku:'CAN-AZ-01'}])}>Baixar modelo</button>
    <label>Arquivo CSV<input type="file" accept=".csv,text/csv" disabled={saving} onChange={event=>void choose(event.target.files?.[0])}/></label>
    <button disabled={!rows.length||saving} onClick={()=>void submit()}>Importar catálogo</button>{message&&<p role="status">{message}</p>}
    {results.length>0&&<div className="table-scroll"><table><thead><tr><th>Linha</th><th>SKU</th><th>Resultado</th><th>Motivo</th></tr></thead>
      <tbody>{results.map(result=><tr key={`${result.line}:${result.sku}`}><td>{result.line}</td><td>{result.sku}</td>
        <td>{result.status==='created'?'Criado':'Ignorado'}</td><td>{result.reason==='existing_sku'?'SKU já existente':result.reason==='concurrent_sku'?'SKU criado em outra operação':'—'}</td></tr>)}</tbody></table></div>}</section>;
}

export default function SetupPage(){const[name,setName]=useState('');const[message,setMessage]=useState('');const[revision,setRevision]=useState(0);const[saving,setSaving]=useState(false);
  async function create(event:FormEvent){event.preventDefault();if(!supabase||!name.trim()||saving)return;setSaving(true);
    try{const{error}=await supabase.rpc('bootstrap_organization',{org_name:name.trim()});if(error)throw error;setMessage('Loja e depósito principal criados.');setName('');setRevision(current=>current+1);}
    catch{setMessage('Não foi possível criar a loja. Uma conta só pode usar este assistente na primeira configuração.');}finally{setSaving(false);}}
  return <section><h1>Configuração e importação</h1><form onSubmit={create}><h2>Primeira loja</h2><label>Nome da loja<input value={name} disabled={saving} onChange={event=>setName(event.target.value)}/></label>
    <button disabled={!name.trim()||saving}>Criar loja</button></form>{message&&<p role="status">{message}</p>}
    <OrganizationScope key={revision}>{organizationId=><CatalogImport key={organizationId} organizationId={organizationId}/>}</OrganizationScope></section>;
}

import { useState, type FormEvent } from 'react';
import CatalogImport from '../catalog/CatalogImport';
import { useOrganizationRole } from '../../lib/useOrganizationRole';
import { canPerform } from '../../lib/permissions';
import { downloadCsv } from '../../lib/csv';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';

function SetupImport({ org }: { org: string }) {
  const role = useOrganizationRole(org);
  return canPerform(role,'catalog','bulk_write') && <>
    <button onClick={() => downloadCsv('modelo-catalogo.csv',['produto','sku'],[{produto:'Caneca azul',sku:'CAN-AZ-01'}])}>Baixar modelo</button>
    <CatalogImport org={org} />
  </>;
}

export default function SetupPage(){const[name,setName]=useState('');const[message,setMessage]=useState('');const[revision,setRevision]=useState(0);const[saving,setSaving]=useState(false);
  async function create(event:FormEvent){event.preventDefault();if(!supabase||!name.trim()||saving)return;setSaving(true);
    try{const{error}=await supabase.rpc('bootstrap_organization',{org_name:name.trim()});if(error)throw error;setMessage('Loja e depósito principal criados.');setName('');setRevision(current=>current+1);}
    catch{setMessage('Não foi possível criar a loja. Uma conta só pode usar este assistente na primeira configuração.');}finally{setSaving(false);}}
  return <section><h1>Configuração e importação</h1><form onSubmit={create}><h2>Primeira loja</h2><label>Nome da loja<input value={name} disabled={saving} onChange={event=>setName(event.target.value)}/></label>
    <button disabled={!name.trim()||saving}>Criar loja</button></form>{message&&<p role="status">{message}</p>}
    <OrganizationScope key={revision}>{organizationId=><SetupImport key={organizationId} org={organizationId}/>}</OrganizationScope></section>;
}

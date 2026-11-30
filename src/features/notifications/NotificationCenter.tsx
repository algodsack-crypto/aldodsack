import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

export type Notification={id:string;severity:'info'|'warning'|'critical';title:string;message:string;action_url?:string|null;read_at?:string|null};
export function NotificationList({items,onChange}:{items:Notification[];onChange:(id:string,state:'read'|'unread'|'dismissed')=>void}){
  const severityLabel={info:'Informação',warning:'Atenção',critical:'Crítica'} as const;
  return <ul className="alert-list">{items.map(item=><li key={item.id} data-severity={item.severity} data-read={Boolean(item.read_at)}>
    <div className="notification-heading"><strong>{item.title}</strong><span className={`status-badge ${item.severity}`}>{severityLabel[item.severity]}</span><span className="status-badge neutral">{item.read_at?'Lida':'Não lida'}</span></div>
    <p>{item.message}</p><div className="notification-actions">
    {item.action_url&&<a className="button-link" href={item.action_url}>Abrir ação</a>}
    <button className="secondary" onClick={()=>onChange(item.id,item.read_at?'unread':'read')}>{item.read_at?'Marcar como não lida':'Marcar como lida'}</button>
    <button className="secondary" onClick={()=>onChange(item.id,'dismissed')}>Dispensar</button></div></li>)}</ul>;
}
export default function NotificationCenter({organizationId}:{organizationId:string}){
  const [items,setItems]=useState<Notification[]>([]); const [message,setMessage]=useState('Carregando notificações…'); const [revision,setRevision]=useState(0);
  useEffect(()=>{let active=true;void(async()=>{const {data,error}=await supabase!.rpc('list_notifications',{org_id:organizationId,page_limit:50,page_offset:0});
    if(!active)return;if(error)setMessage('Não foi possível carregar as notificações.');else{setItems((data??[]) as Notification[]);setMessage(data?.length?'':'Nenhuma notificação.')}})();return()=>{active=false}},[organizationId,revision]);
  async function change(id:string,state:'read'|'unread'|'dismissed'){const {error}=await supabase!.rpc('set_notification_state',{org_id:organizationId,notification:id,state});
    if(error)setMessage('Não foi possível atualizar a notificação.');else setRevision(value=>value+1)}
  return <section className="notification-center" aria-label="Central de notificações"><h2>Notificações</h2>{message&&<p role="status">{message}</p>}
    <NotificationList items={items} onChange={(id,state)=>void change(id,state)}/></section>;
}

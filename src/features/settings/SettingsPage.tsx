import { useEffect, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import ChatGptAccountSettings from '../ai/ChatGptAccountSettings';
import OrganizationScope from '../organizations/OrganizationScope';
import { canPerform, roleLabels, type BusinessRole } from '../../lib/permissions';
import { supabase } from '../../lib/supabase';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

export type Member = { userId: string; name: string; role: BusinessRole };
type PanelProps = {
  role: BusinessRole;
  currentUserId?: string;
  profileName: string;
  organizationName: string;
  members: Member[];
  onSaveProfile: (name: string) => void | Promise<void>;
  onSaveOrganization: (name: string) => void | Promise<void>;
  onInvite: (email: string, role: BusinessRole) => void | Promise<void>;
  onChangeRole: (userId: string, role: BusinessRole) => void | Promise<void>;
  onRemove: (userId: string) => void | Promise<void>;
};

const roles = Object.keys(roleLabels) as BusinessRole[];

export function SettingsPanel(props: PanelProps) {
  const [profileName, setProfileName] = useState(props.profileName);
  const [organizationName, setOrganizationName] = useState(props.organizationName);
  const managesAll = props.role === 'administrator';
  const managesOperators = canPerform(props.role, 'users', 'manage_operator');

  function submitProfile(event: FormEvent) {
    event.preventDefault();
    void props.onSaveProfile(profileName.trim());
  }
  function submitOrganization(event: FormEvent) {
    event.preventDefault();
    void props.onSaveOrganization(organizationName.trim());
  }
  function submitInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void props.onInvite(String(form.get('invite-email') ?? '').trim().toLowerCase(), String(form.get('invite-role')) as BusinessRole);
  }

  return <>
    <Surface title="Perfil" description="Dados usados para identificar você no sistema."><form onSubmit={submitProfile}>
      <label htmlFor="profile-name">Nome de exibição</label>
      <input id="profile-name" value={profileName} onChange={event => setProfileName(event.target.value)} required />
      <button type="submit">Salvar perfil</button>
    </form></Surface>
    <Surface title="Empresa" description="Informações gerais da organização."><form onSubmit={submitOrganization}>
      <label htmlFor="organization-name">Nome da empresa</label>
      <input id="organization-name" value={organizationName} onChange={event => setOrganizationName(event.target.value)} required />
      <button type="submit" disabled={!canPerform(props.role, 'settings', 'write')}>Salvar empresa</button>
    </form></Surface>
    <Surface title="Equipe" description="Convites, papéis e permissões de acesso."><form onSubmit={submitInvite}>
      <label htmlFor="invite-email">E-mail do convite</label>
      <input id="invite-email" name="invite-email" type="email" required />
      <label htmlFor="invite-role">Papel do convite</label>
      <select id="invite-role" name="invite-role" disabled={!managesAll && !managesOperators}>
        {roles.filter(role => managesAll || role === 'operator' || role === 'viewer').map(role => <option key={role} value={role}>{roleLabels[role]}</option>)}
      </select>
      <button type="submit" disabled={!managesAll && !managesOperators}>Convidar usuário</button>
    </form>
    <div className="table-scroll" tabIndex={0} aria-label="Equipe da organização"><table><caption>Usuários e permissões</caption><thead><tr><th scope="col">Usuário</th><th scope="col">Papel</th><th scope="col">Ações</th></tr></thead><tbody>
      {props.members.map(member => {
        const targetAllowed = managesAll || (managesOperators && (member.role === 'operator' || member.role === 'viewer'));
        const disabled = !targetAllowed || member.userId === props.currentUserId;
        return <tr key={member.userId}><td>{member.name}</td><td>
          <label className="sr-only" htmlFor={`role-${member.userId}`}>Papel de {member.name}</label>
          <select id={`role-${member.userId}`} aria-label={`Papel de ${member.name}`} value={member.role} disabled={disabled}
            onChange={event => void props.onChangeRole(member.userId, event.target.value as BusinessRole)}>
            {roles.filter(role => managesAll || role === 'operator' || role === 'viewer').map(role => <option key={role} value={role}>{roleLabels[role]}</option>)}
          </select>
        </td><td><button className="danger" type="button" disabled={disabled} onClick={() => void props.onRemove(member.userId)}>Remover {member.name}</button></td></tr>;
      })}
    </tbody></table></div></Surface>
  </>;
}

function OrganizationSettings({ organizationId, userId, client }: { organizationId: string; userId: string; client: SupabaseClient }) {
  const [data, setData] = useState<{ role: BusinessRole; profile: string; organization: string; members: Member[] } | null>(null);
  const [message, setMessage] = useState('Carregando configurações…');

  async function load() {
    setMessage('Carregando configurações…');
    try {
      const [profileResult, organizationResult, roleResult, membersResult] = await Promise.all([
        client.from('profiles').select('display_name').eq('id', userId).single(),
        client.from('organizations').select('name').eq('id', organizationId).single(),
        client.rpc('get_my_business_role', { org_id: organizationId }),
        client.rpc('list_organization_members', { org_id: organizationId }),
      ]);
      const error = profileResult.error ?? organizationResult.error ?? roleResult.error ?? membersResult.error;
      if (error) throw error;
      setData({
        role: roleResult.data as BusinessRole,
        profile: String(profileResult.data?.display_name ?? ''),
        organization: String(organizationResult.data?.name ?? ''),
        members: ((membersResult.data ?? []) as { user_id: string; display_name: string; role: BusinessRole }[]).map(row => ({ userId: row.user_id, name: row.display_name, role: row.role })),
      });
      setMessage('');
    } catch { setMessage('Não foi possível carregar as configurações.'); }
  }

  useEffect(() => { void load(); }, [organizationId]);
  if (!data) return <p role="status">{message}</p>;

  async function execute(operation: () => PromiseLike<{ error: unknown }>, success: string) {
    setMessage('Salvando…');
    try {
      const { error } = await operation();
      if (error) throw error;
      setMessage(success);
      await load();
    } catch { setMessage('Não foi possível salvar a alteração.'); }
  }

  return <><SettingsPanel role={data.role} profileName={data.profile} organizationName={data.organization} members={data.members} currentUserId={userId}
    onSaveProfile={name => execute(() => client.from('profiles').update({ display_name: name }).eq('id', userId), 'Perfil atualizado.')}
    onSaveOrganization={name => execute(() => client.rpc('update_organization_settings', { org_id: organizationId, new_name: name }), 'Empresa atualizada.')}
    onInvite={(email, role) => execute(() => client.rpc('invite_organization_member', { org_id: organizationId, invite_email: email, invite_role: role }), 'Convite registrado.')}
    onChangeRole={(targetId, role) => execute(() => client.rpc('update_organization_member_role', { org_id: organizationId, target_id: targetId, new_role: role }), 'Papel atualizado.')}
    onRemove={targetId => execute(() => client.rpc('remove_organization_member', { org_id: organizationId, target_id: targetId }), 'Usuário removido.')}
  />{message && <p role="status">{message}</p>}</>;
}

export default function SettingsPage({ userId, role, client = supabase }: { userId: string; role: BusinessRole; client?: SupabaseClient | null }) {
  if (!client) return <p role="alert">Supabase não configurado.</p>;
  return <div className="operational-page"><PageHeader eyebrow="Administração" title="Configurações"
    description="Gerencie seu perfil, a empresa, a equipe e os recursos conectados."/><OrganizationScope>{organizationId => <>
    <ChatGptAccountSettings key={`${userId}:${organizationId}:${role}`} organizationId={organizationId} userId={userId} role={role} client={client} />
    <OrganizationSettings organizationId={organizationId} userId={userId} client={client} />
  </>}</OrganizationScope></div>;
}

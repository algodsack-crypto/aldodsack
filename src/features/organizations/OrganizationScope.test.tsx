import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import AppShell from '../../components/AppShell';
import OrganizationScope, { OrganizationProvider, OrganizationSelector, useOrganization } from './OrganizationScope';

afterEach(cleanup);

function SharedShell() {
  const { role } = useOrganization();
  return <AppShell route="home" role={role} onNavigate={vi.fn()} onSignOut={vi.fn()} organizationControl={<OrganizationSelector />}>
    <OrganizationScope>{organizationId => <output aria-label="Organização ativa">{organizationId}</output>}</OrganizationScope>
  </AppShell>;
}

it('troca organização, conteúdo e permissões usando a mesma seleção', async () => {
  render(<OrganizationProvider userId="user" loadAccess={async () => [
    { id: 'org-viewer', name: 'Loja A', role: 'viewer' },
    { id: 'org-admin', name: 'Loja B', role: 'administrator' },
  ]}><SharedShell /></OrganizationProvider>);

  expect((await screen.findByLabelText('Organização') as HTMLSelectElement).value).toBe('org-viewer');
  expect(screen.getByLabelText('Organização ativa').textContent).toBe('org-viewer');
  expect(screen.getByRole('button', { name: 'Integrações' }).hasAttribute('disabled')).toBe(true);

  await userEvent.selectOptions(screen.getByLabelText('Organização'), 'org-admin');
  await waitFor(() => expect(screen.getByLabelText('Organização ativa').textContent).toBe('org-admin'));
  expect(screen.getByRole('button', { name: 'Integrações' }).hasAttribute('disabled')).toBe(false);
});

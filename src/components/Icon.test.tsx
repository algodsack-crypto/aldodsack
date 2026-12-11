import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import Icon from './Icon';

afterEach(cleanup);

it('renderiza ícones locais decorativos sem poluir a árvore acessível', () => {
  const { container } = render(<Icon name="inventory" />);
  const icon = container.querySelector('svg');
  expect(icon?.getAttribute('aria-hidden')).toBe('true');
  expect(icon?.classList.contains('ui-icon')).toBe(true);
});

it('oferece nome acessível quando o ícone comunica uma ação', () => {
  render(<Icon name="search" label="Pesquisar" />);
  expect(screen.getByRole('img', { name: 'Pesquisar' })).toBeTruthy();
});

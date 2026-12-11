import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import BrandLogo from './BrandLogo';

afterEach(cleanup);

it('renderiza a marca AlgoD com o arquivo local', () => {
  render(<BrandLogo />);
  const logo = screen.getByRole('img', { name: 'AlgoD' });
  expect(logo.getAttribute('src')).toBe('/brand/algod-logo.png');
  expect(logo.classList.contains('brand-logo')).toBe(true);
  expect(logo.classList.contains('brand-logo--shell')).toBe(true);
});

it('oferece proporções próprias para cabeçalho e autenticação', () => {
  const { rerender } = render(<BrandLogo context="auth" />);
  expect(screen.getByRole('img', { name: 'AlgoD' }).classList.contains('brand-logo--auth')).toBe(true);
  rerender(<BrandLogo context="shell" />);
  expect(screen.getByRole('img', { name: 'AlgoD' }).classList.contains('brand-logo--shell')).toBe(true);
});

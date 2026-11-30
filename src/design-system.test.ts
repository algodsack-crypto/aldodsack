// @vitest-environment node
// @ts-ignore frontend config intentionally omits Node types.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
const styles = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');

it('defines the complete moss-green visual token contract', () => {
  for (const token of [
    '--color-brand-500',
    '--color-brand-700',
    '--color-canvas',
    '--color-surface',
    '--color-text',
    '--color-text-muted',
    '--color-border',
    '--color-success',
    '--color-warning',
    '--color-danger',
    '--control-height-sm',
    '--control-height-md',
    '--sidebar-width',
    '--content-max',
    '--radius-sm',
    '--radius-md',
    '--shadow-sm',
  ]) expect(styles).toContain(token);
  expect(styles).toContain(':root[data-theme="dark"]');
});

it('keeps controls compact and prohibits decorative motion', () => {
  expect(styles).toMatch(/--control-height-sm:\s*2rem/);
  expect(styles).toMatch(/--control-height-md:\s*2\.5rem/);
  expect(styles).toMatch(/button[^}]*min-height:\s*var\(--control-height-md\)/s);
  expect(styles).not.toMatch(/\banimation\s*:/);
  expect(styles).not.toMatch(/\btransition\s*:(?!\s*none)/);
});

it('covers shared operational surfaces and narrow desktop layouts', () => {
  for (const selector of [
    '.app-shell',
    '.topbar',
    '.sidebar',
    '.page-intro',
    '.data-table',
    '.table-scroll',
    '.dashboard-cards',
    '.dialog',
    '.toast',
    '.empty-state',
  ]) expect(styles).toContain(selector);
  expect(styles).toContain('@media (max-width: 1180px)');
  expect(styles).toContain('@media (max-height: 760px)');
});

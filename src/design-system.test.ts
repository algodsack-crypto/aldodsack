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
  expect(styles).toMatch(/:root\s*{[^}]*color-scheme:\s*dark/s);
  expect(styles).toMatch(/--color-canvas:\s*#10150f/);
  expect(styles).toMatch(/--color-surface:\s*#182118/);
  expect(styles).toMatch(/--color-surface-raised:\s*#202b1f/);
  expect(styles).not.toContain(':root[data-theme="dark"]');
});

it('keeps controls compact and prohibits decorative motion', () => {
  expect(styles).toMatch(/--control-height-sm:\s*2rem/);
  expect(styles).toMatch(/--control-height-md:\s*2\.5rem/);
  expect(styles).toMatch(/button[^}]*min-height:\s*var\(--control-height-md\)/s);
  expect(styles).toMatch(/button\s*{[^}]*color:\s*var\(--color-text-inverse\)/s);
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
    '.page-header',
    '.surface',
    '.surface-header',
    '.toolbar',
    '.table-frame',
    '.ui-icon',
    '.form-section',
    '.form-actions',
    '.dashboard-panels',
    '.workspace-stack',
    '.operational-page',
  ]) expect(styles).toContain(selector);
  expect(styles).toContain('@media (max-width: 1180px)');
  expect(styles).toContain('@media (max-width: 1024px)');
  expect(styles).toContain('@media (max-width: 620px)');
  expect(styles).toContain('@media (max-height: 760px)');
  expect(styles).toMatch(/\.table-scroll\s*{[^}]*overflow:\s*auto[^}]*overscroll-behavior-inline:\s*contain/s);
  expect(styles).toMatch(/th, td\s*{[^}]*font-variant-numeric:\s*tabular-nums/s);
  expect(styles).toMatch(/\.listings-table th, \.listings-table td\s*{[^}]*overflow-wrap:\s*anywhere/s);
  expect(styles).toMatch(/\.mapping-table th, \.mapping-table td\s*{[^}]*overflow-wrap:\s*anywhere/s);
  expect(styles).toMatch(/@media \(max-width: 620px\)[\s\S]*?\.filters\s*{[^}]*align-items:\s*stretch/s);
  expect(styles).not.toMatch(/\.channel-picker\s*{[^}]*display:\s*none/s);
});

it('stacks workspace structure without hiding actions on narrow screens', () => {
  expect(styles).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.page-header, \.surface-header\s*{[^}]*flex-direction:\s*column/s);
  expect(styles).toMatch(/@media \(max-width: 620px\)[\s\S]*?\.quick-action-grid\s*{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s);
  expect(styles).toMatch(/@media \(max-width: 620px\)[\s\S]*?\.form-section\s*{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s);
  expect(styles).toMatch(/@media \(max-width: 620px\)[\s\S]*?\.form-actions\s*{[^}]*align-items:\s*stretch/s);
  expect(styles).toMatch(/\.table-scroll thead th\s*{[^}]*position:\s*sticky/s);
});

it('defines expanded, collapsed and drawer navigation states', () => {
  expect(styles).toContain('.sidebar-collapsed');
  expect(styles).toContain('.sidebar-collapse');
  expect(styles).toContain('.topbar-context');
  expect(styles).toMatch(/\.sidebar-collapsed\s*{[^}]*--sidebar-width:/s);
  expect(styles).toMatch(/@media \(max-width: 1024px\)[\s\S]*?\.sidebar\.sidebar-open\s*{[^}]*display:\s*flex/s);
});

# Sidebar Update Notice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Exibir atualizações opcionais imediatamente acima de “Sair”, com versão e progresso, preservando o bloqueio obrigatório.

**Architecture:** `AppShell` recebe um `sidebarFooter` reutilizável e o posiciona após o botão de saída. `AuthenticatedApp` move a única instância de `UpdateBanner` para esse slot; o diálogo obrigatório continua `position: fixed` e independente da posição no DOM.

**Tech Stack:** React 19, TypeScript, CSS, Vitest, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-11-30-sidebar-update-notice-design.md`

## Global Constraints

- Não duplicar a verificação ou o download da atualização.
- Manter assinatura, adiamento, instalação e bloqueio obrigatório intactos.
- Mostrar progresso numérico e funcionar em janelas estreitas.
- Publicar como versão `0.1.8` pelo fluxo automático existente.

## Review Focus

- Atualização opcional deve ficar imediatamente antes de “Sair”, não acima do aplicativo.
- Progresso parcial deve mostrar porcentagem antes de concluir.
- Atualização obrigatória deve continuar como diálogo modal.
- Ausência de atualização não deve deixar espaço vazio.
- Barra lateral estreita não deve cortar ações ou texto.

---

### Task 1: Slot e aviso compacto

**Files:**
- Modify: `src/components/AppShell.tsx`
- Modify: `src/App.tsx`
- Modify: `src/features/update/UpdateBanner.tsx`
- Modify: `src/styles.css`
- Test: `src/components/AppShell.test.tsx`
- Test: `src/features/update/UpdateBanner.test.tsx`

**Interfaces:**
- Produces: `sidebarFooter?: ReactNode` em `AppShell`.

- [ ] Escrever testes para ordem do rodapé e porcentagem parcial.
- [ ] Executar testes e confirmar falha pelo recurso ausente.
- [ ] Implementar o slot, mover o atualizador e aplicar estilo compacto.
- [ ] Executar testes focados e suíte completa.

### Task 2: Publicação 0.1.8

**Files:**
- Modify: `package.json`, `package-lock.json`
- Modify: `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json`

- [ ] Atualizar todas as versões para `0.1.8`.
- [ ] Executar build, lint, testes e verificações Rust.
- [ ] Publicar no GitHub e verificar CI, instalador assinado e ativação no Supabase.

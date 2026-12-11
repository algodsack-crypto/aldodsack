# AlgoD Operational Interface Redesign

## Objective

Replace the current palette-led refresh with a structural redesign of the AlgoD ERP. The new interface must feel modern, clear and operationally efficient while preserving every route, permission, integration, form field, business rule and essential action.

## Product Direction

The approved direction is an **operational modern interface**: more guided and legible than a dense legacy ERP, but compact enough to manage large catalogs, orders, stock records and marketplace listings without wasting screen space.

The redesign is not a reskin. It changes information architecture, component composition, visual hierarchy and responsive behavior. The permanent dark AlgoD identity remains, using the supplied logo, deep forest surfaces, olive accents and warm neutral text.

## Application Shell

- Keep the left navigation model, but make it collapsible on desktop and a drawer on narrow screens.
- Give every navigation item a consistent icon, label, active state and permission-disabled state.
- Keep the four existing groups: Visão geral, Operação, Canais and Administração.
- Add a compact top bar with current-page context, organization control, update channel and utility actions without removing any existing control.
- Keep the AlgoD logo visible without consuming excessive vertical space.
- Preserve skip links, route focus management and keyboard navigation.

## Page Anatomy

Every operational route follows the same structure:

1. A page header with eyebrow/category, title, short explanation and primary action area.
2. Optional KPI or status cards for the most important facts.
3. A filter toolbar with search first and secondary filters grouped consistently.
4. Main content inside a clearly bounded surface.
5. Empty, loading, success and error states with plain-language guidance.

Page headers must not duplicate existing actions or invent unavailable workflows. Existing buttons move into the new hierarchy but keep their handlers and authorization rules.

## Home and Dashboard

- Replace the current instructional home placeholder with an operations overview.
- Reuse existing dashboard data and routes rather than inventing sample metrics.
- Present key metrics in compact cards with labels, values and semantic status.
- Add quick links to Pedidos, Estoque, Vínculos and Sincronização.
- Separate alerts, recent activity, top products and channel summaries into recognizable panels.
- Keep date, channel, currency and minimum-stock controls intact.

## Forms and Workflows

- Divide long forms into named sections with supporting text where needed.
- Use a responsive field grid instead of one undifferentiated fieldset.
- Keep labels visible above controls and preserve all validation, values and submission behavior.
- Place primary actions first and destructive/secondary actions separately.
- Catalog product editing, inventory movement, warehouse configuration and integration setup receive explicit workflow sections.
- Searchable SKU/product controls and all previously added lookup behavior remain available.

## Tables and High-Density Data

- Use a shared table frame with title/summary area, filters, sticky header and contained horizontal scrolling.
- Improve column hierarchy with primary and secondary text, tabular numerals and restrained row separators.
- Keep row actions reachable without forcing the entire page wider than the viewport.
- Preserve sorting, filtering, pagination, captions and accessible table semantics.
- Mapping, listing, pricing, order, inventory, report and synchronization tables retain every current column and action.
- Long titles, SKUs and external IDs wrap or truncate with an accessible full value where appropriate.

## Status and Feedback

- Use consistent badges for connected, active, paused, pending, warning, failed and expired states.
- Put synchronization health and outstanding work near the top of relevant pages.
- Use inline banners for actionable problems and toasts for completed actions.
- Do not rely on color alone; every state keeps a readable text label.
- Destructive actions remain visually distinct and keep confirmation behavior.

## Responsive Behavior

- Desktop widths prioritize efficient tables and side-by-side operational panels.
- Below 1180 px, reduce columns and spacing before hiding or stacking content.
- Below 1024 px, navigation becomes a drawer and main content uses the full width.
- Below 760 px, page headers, filters and action groups stack in logical order.
- Tables scroll inside their own frame; the application shell must not cause page-level horizontal overflow.
- All controls remain reachable at 1280x720, 1024x768 and 620 px wide.

## Visual System

- Permanent dark mode only.
- Deep forest canvas and surfaces, with olive reserved for brand emphasis and primary actions.
- Warm-white primary text, muted neutral secondary text and semantic colors for success, warning, danger and information.
- Use subtle elevation, borders and spacing to separate hierarchy; no glow, glassmorphism or decorative animation.
- Controls remain compact, with a 40 px default target and visible keyboard focus.
- Use local, lightweight line icons implemented as reusable React/SVG components; do not add a UI framework.

## Accessibility and Compatibility

- Preserve semantic headings, landmarks, labels, captions, live regions and dialog behavior.
- Meet WCAG AA contrast for text and interactive controls.
- Preserve reduced-motion behavior and avoid decorative motion.
- Preserve Tauri desktop behavior, Supabase calls, marketplace synchronization and authorization logic.
- No database, Edge Function, OAuth, release or updater behavior changes are part of this redesign.

## Acceptance Criteria

- The result visibly changes layout, navigation, page composition, forms, data presentation and responsive behavior—not only colors.
- Home, dashboard, catalog, inventory, orders, mappings, pricing/listings, synchronization, integrations, reports, settings and setup share one coherent interface language.
- Every existing route, field, filter, button, handler and role restriction still works.
- The shell and representative operational pages fit the supported viewport sizes without clipped essential actions.
- Existing automated behavior tests pass, and new tests cover shell structure, page primitives and responsive design contracts.

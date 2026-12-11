# AlgoD Brand UI Refresh Design

## Intent

Modernize the complete ERP frontend around the AlgoD visual identity so daily operational work feels clearer, more polished and recognizably branded, without removing, renaming or hiding any essential function, field, status, route or button.

The product is a dense operational desktop application. Visual refinement must improve scanning and confidence while preserving information density, fast access and the existing permission model.

## Goals

- Apply the supplied AlgoD cotton-flower logo and its olive-green, white and natural palette.
- Create a modern operational shell with stronger hierarchy, cleaner surfaces and consistent spacing.
- Improve tables, filters, forms, cards, statuses, dialogs and empty/loading/error states across every route.
- Make the AlgoD dark theme permanent and consistent for every user and operating system.
- Keep the application usable from narrow resizable desktop windows through 1920×1080.
- Preserve keyboard navigation, focus visibility, semantic markup and readable contrast.

## Non-goals

- No changes to business rules, Supabase contracts, marketplace integrations, synchronization, authorization or permissions.
- No route or workflow redesign.
- No removal or consolidation of actions merely for visual simplicity.
- No database migrations, new UI framework or icon dependency.
- No release/version bump as part of the visual implementation unless requested separately.

## Anti-goals

- The result must not look like a storefront, landing page or decorative lifestyle site.
- Branding must not consume table space or make operational screens less dense.
- No glassmorphism, glow, excessive gradients, oversized controls or decorative animation.
- Olive must not be used for every semantic state; success, warning, danger and information remain distinguishable.
- The supplied logo must not be redrawn, stretched, cropped awkwardly or placed on a low-contrast surface.

## Constraints and Existing Architecture

- React 19, TypeScript and a single CSS design system in `src/styles.css`.
- Shared shell and primitives live in `src/components`; feature screens live in `src/features`.
- The current UI already has responsive layout, light/dark themes and moss-green tokens. This is a refinement and brand alignment, not a parallel rewrite.
- Existing component tests and `src/design-system.test.ts` protect behavior and shared visual contracts.
- The user-supplied logo should be stored as a bundled static asset, never fetched remotely at runtime.
- All current controls and actions remain available under the same labels and permissions.

## Approaches Considered

### 1. Operational modern

A warm off-white canvas, white work surfaces, a deep olive navigation rail, restrained shadows and compact tables. This would protect operational density, but the user subsequently chose an always-dark experience.

### 2. Organic premium

More cream, rounded cards, generous spacing and stronger editorial brand presence. It would feel warmer and more luxurious, but it would reduce usable density and make long operational tables feel secondary.

### 3. Operational dark — selected

A forest-green dark shell with olive accents, light text and compact operational density. The user selected this direction and explicitly requested that the application always open in dark mode, independent of the operating system or prior preferences.

## Selected Visual Direction

### Brand palette

The logo image is the visual source of truth. A transparent-background derivative may be created without changing the artwork. Implementation will define accessible UI roles around approximately:

- AlgoD olive: `#7f913f` for brand accents and selected controls.
- Deep olive/forest: `#263521` for sidebar and strong brand surfaces.
- Deep canvas: `#10150f` for the application background.
- Forest surface: `#182118` for primary work surfaces.
- Raised forest: `#202b1f` for cards, filters and dialogs.
- Soft olive: `#303d26` for selected rows and hover states.
- Warm white: `#f3f5ed` for primary text.
- Sage gray: `#aeb8a5` for secondary text.

Exact values may be adjusted by the builder to meet WCAG contrast while staying visibly faithful to the supplied logo.

### Application shell

- Replace the temporary `EC` mark with the supplied AlgoD logo in a compact square/circular brand frame.
- Use “AlgoD” as the brand name and “Gerenciador E-commerce” as the product descriptor.
- Keep organization and update-channel controls in the top bar.
- Remove the theme picker because the application is intentionally always dark.
- Refine the sidebar with clear group labels, a slim active indicator and compact navigation rows.
- On narrow windows, retain the existing drawer behavior and keep the logo visible.

### Content hierarchy

- Use a deep forest canvas around slightly lighter work surfaces rather than a heavy framed container.
- Standardize page headings, optional supporting copy and action placement.
- Use consistent section cards only where grouping improves comprehension; avoid card-wrapping every element.
- Keep operational content close to the top and maximize horizontal room for tables.

### Controls and actions

- Preserve every existing button and input.
- Primary actions use solid olive; secondary actions use restrained forest surfaces; destructive actions remain red.
- Compact control heights remain 32–40 px.
- Improve hover, pressed, disabled and focus states without motion.
- Search, filters and action groups wrap cleanly at narrow widths.

### Tables and dense data

- Keep horizontal scrolling within table regions.
- Use clearer sticky headers, subtle row separators and a restrained hover/selected treatment.
- Preserve existing columns and row actions.
- Use tabular numerals where quantities, prices and counts benefit from alignment.
- Avoid oversized row height so listings, orders and synchronization history remain efficient.

### Cards, statuses and feedback

- Dashboard summaries use low-profile cards with a small olive accent and stronger numeric hierarchy.
- Status badges remain semantic and readable on the permanent dark theme.
- Dialogs, toasts, alerts, empty states and loading states share the same radius, border and elevation vocabulary.
- Errors and warnings never rely on olive or color alone.

### Authentication

- The login/recovery surface uses the supplied logo prominently but compactly.
- Use a deep neutral backdrop and a focused raised-forest authentication panel.
- Authentication behavior and copy remain unchanged.

### Permanent dark theme

- Use a true dark operational theme with deep forest surfaces, not pure black.
- Force this theme at application startup; do not read the operating-system theme or a saved light preference.
- Remove the visual theme selector because alternate themes are no longer available.
- Use the approved transparent logo derivative when it is legible; otherwise place the original logo on a compact light brand tile.
- Use a lighter olive accent where contrast requires it.

## Responsive Behavior

- At wide desktop sizes, maintain the persistent sidebar and full top-bar controls.
- Below the existing shell breakpoint, switch to the navigation drawer without changing routes.
- On narrow windows, hide only redundant labels—not controls—and allow filters/actions to stack.
- Tables scroll internally; the whole page must not be widened by long listings or identifiers.
- Validate at 1920×1080, 1440×900, 1366×768, 1280×720, 1024×768 and a narrow 620 px window.

## Accessibility

- Preserve semantic navigation, headings, labels, table headers, dialog semantics and live regions.
- Maintain visible keyboard focus and a working skip link.
- Meet WCAG AA contrast for normal text and interactive states.
- Keep reduced-motion behavior and introduce no decorative animation.
- Disabled controls remain identifiable beyond reduced opacity alone where practical.

## Implementation Boundary

The builder may decide exact token values, subtle border/shadow strengths and whether a small number of semantic wrapper classes are needed. The builder must not change data loading, event handlers, route names, permissions, API calls or business behavior.

Expected implementation areas:

- `public/brand/` for the bundled supplied logo.
- `src/styles.css` for tokens and shared surface refinement.
- `src/components/AppShell.tsx` for the branded lockup and shell semantics.
- Authentication components only where a logo wrapper is needed.
- Targeted feature markup only when a shared selector cannot safely express the intended hierarchy.
- Tests for logo presence, preserved controls, token contracts and responsive/shared primitives.

## Verification

- Existing frontend and component tests remain green.
- Add a failing-first test for the AlgoD brand asset/lockup and updated token contract.
- Run TypeScript, lint, production build and the frontend test suite.
- Inspect representative routes: login, dashboard, catalog, inventory, orders, mappings, listings/pricing, synchronization and integrations.
- Check the permanent dark theme at all defined viewport sizes.
- Compare action and field inventories before and after; no essential control may disappear.

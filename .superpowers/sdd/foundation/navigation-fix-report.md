# Inventory navigation regression

The RPC handler records completion in memory for the originating user, organization, and submitted command. A mounted page displays the confirmation, clears the submitted fields, refreshes balances, and consumes that completion. Returning while a request is pending keeps the form locked. Retrying an unchanged command after an uncertain response reuses its idempotency key.

## RED

```sh
npx vitest run --environment jsdom src/features/mappings/MappingPage.test.tsx -t 'acknowledges a successful adjustment'
```

Exit 1. Both cases failed before the fix. Returning before the RPC response left the form enabled. Returning after the RPC response omitted “Ajuste registrado.” even though the displayed balance reflected the movement.

## GREEN

```sh
npx vitest run --environment jsdom src/features/mappings/MappingPage.test.tsx -t 'acknowledges a successful adjustment'
npm test
npm run typecheck
git diff --check
```

- Targeted regression passed both cases, with eight other tests filtered out. The tests verify account isolation, confirmation after navigation, the updated balance, a cleared form, a single adjustment RPC, and consumption of the completion after it is displayed.
- The default suite passed two Node tests and 21 Vitest tests. Vitest skipped the database-backed foundation scenario because no disposable database socket was configured.
- Type checking and the diff whitespace check passed.
- The separate PostgreSQL suite requires PostgreSQL 17 and pgTAP. PostgreSQL is absent from this workspace. Verification used no live database.

# Final inventory foundation fix wave

Reviewed locally on `feat/inventory-foundation` from `8ac8f32`, using the foundation design spec, prior task reports and the five findings supplied in chat. All database runs used fresh PostgreSQL 17 clusters on private Unix sockets with TCP disabled.

## Manual adjustment retry

`src/features/inventory/InventoryPage.tsx` retains the submitted command and its UUID in memory under the authenticated user and organization. Remounting restores the form. An identical retry reuses the key. A changed submission gets a fresh key. A late success clears the shared entry only when it still belongs to that submission. The recovery window is the running app session.

`tests/foundation/scenario.test.jsx` sends the real SQL RPC through the test adapter, allows it to commit, navigates home before rejecting its response, returns to inventory and retries. It checks two RPC submissions and one stored movement, then verifies downstream listing availability and order handling.

## Reservation authorization

`supabase/migrations/20261129000000_authorize_inventory_guard.sql` replaces the public wrapper while preserving its signature, privileges and restricted search path. It verifies the actor and locks a qualifying membership before looking up an order reservation. Authorized order-owned reservations still have their existing protection. The private inventory implementation retains its authorization check.

`supabase/tests/order_lifecycle.sql` obtains a real order reservation as a member, switches the JWT subject to a nonmember, and checks the exact permission message and SQLSTATE 42501 for that ID and an unknown ID.

## UI polish

- `src/features/orders/OrdersPage.tsx` and `src/features/orders/OrdersPage.test.tsx` use the organization selector and scope every page of results to the selection. The test switches organizations after reading capped results.
- `src/App.tsx` exposes local-device sign-out from Início and reports failure in Portuguese.
- `src/features/auth/Login.tsx` uses native constraint validation, focuses the first invalid field and suppresses browser-language popups in favor of Portuguese feedback. `src/features/auth/Login.test.tsx` covers invalid input, popup suppression and sign-out through the auth listener.

## RED

For database commands below, the local tool setup was:

```bash
export PATH=/tmp/ald-pg/package/native/bin:/tmp/ald-pg/client/usr/lib/postgresql/17/bin:$PATH
```

| Command | Observed failing output |
| --- | --- |
| `bash tests/foundation/database.sh` with the navigation regression and original UI | The restored form could not submit. A second run against a scratch export of baseline HEAD with the final scenario re-entering cleared fields reproduced the duplicate directly, `AssertionError: expected '2' to be '1'`. |
| `bash tests/foundation/database.sh` with the SQL regression before the new migration | `Unexpected nonmember denial: Reserva vinculada a pedido` |
| `npx vitest run --environment jsdom src/features/{auth/Login,orders/OrdersPage}.test.tsx` before UI changes | 5 failed, 4 passed. Missing Organização and Sair, and three login cases found native validation disabled. |
| `npx vitest run --environment jsdom src/features/auth/Login.test.tsx` before suppressing native popups | 3 failed, 5 passed. The invalid events still had their default browser action. |

## GREEN and local review

| Command | Observed output |
| --- | --- |
| `npm test` | 2 Node tests passed. Vitest reported 19 passed, 1 skipped. The skipped case requires the disposable database and passed below. |
| `bash tests/foundation/database.sh` | All five SQL suites passed, including 21 inventory and 52 tenant pgTAP assertions. The database-backed UI scenario passed. Concurrent sale and authorized legacy retry passed. |
| `bash tests/foundation/discovery.sh` | 1 Node discovery probe and 2 Vitest discovery probes passed. |
| `bash tests/foundation/tap-regression.sh` | Runner rejected empty and commented suites and detected the incomplete plan. Exit 0. |
| `npm run build` | TypeScript check passed and Vite built 81 modules. |
| `git diff --cached --check` | No whitespace errors. |

Local review covered the navigation race, command identity, tenant filtering, SQL caller identity, migration grants and assertion output. This wave exercised the React interface and SQL boundary locally. Windows desktop packaging and a live Supabase HTTP stack were outside this verification run.

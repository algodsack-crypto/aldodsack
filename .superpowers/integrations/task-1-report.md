# Integration foundation — Task 1

Implemented locally on feat/marketplace-integrations. The migration extends existing marketplace accounts with a default disconnected state. Existing account membership RLS continues to protect the status projection. The UI selects only public account fields for the selected organization.

## Files

- supabase/migrations/20261129001000_integration_foundation.sql — account state, opaque encrypted-secret references, scoped one-time OAuth state digests, durable inbox, jobs, attempts, audit and restricted RPCs.
- supabase/functions/_shared/integrations/helpers.ts and helpers.test.mjs — verified identity and organization permission callbacks, allowlisted diagnostics, provider error classification and JSON responses.
- src/features/integrations/IntegrationsPage.tsx and IntegrationsPage.test.tsx — organization selection, account loading and five Brazilian Portuguese states.
- src/App.tsx — signed-in navigation.
- supabase/tests/integration_foundation.sql — 13 pgTAP assertions covering tenant visibility, RPC and reference denial, state scope, expiry and replay, duplicate delivery, claims and retry scheduling.
- supabase/tests/integration-race.sh and tests/foundation/database.sh — two independent PostgreSQL sessions contend for one job before the first transaction commits.

## RED

Tests were written before the migration, helper and page. A local disk-space failure interrupted the initial test file setup. The npm cache was moved to /dev/shm to recover space. A fixture type error in set_config was corrected before accepting SQL RED. Verification used the local PostgreSQL 17 binaries and pgTAP with a disposable socket-only database.

#### npm run test:db
~~~text

> aldodsack@0.1.0 test:db
> bash tests/foundation/database.sh

PASS supabase/tests/adjustment_reason.sql
psql:supabase/tests/integration_foundation.sql:11: ERROR:  column "status" does not exist
LINE 1: ...((select count(*) from marketplace_accounts where status='di...
                                                             ^
~~~
#### bash /dev/shm/i-race-run (disposable bootstrap and pre-change migrations, followed by bash supabase/tests/integration-race.sh)
~~~text
ERROR:  function record_integration_event(uuid, unknown, uuid, unknown) does not exist
LINE 1: select record_integration_event(md5('race')::uuid,'ML',md5('...
               ^
HINT:  No function matches the given name and argument types. You might need to add explicit type casts.
~~~
#### npx --no-install vitest run --environment jsdom src/features/integrations
~~~text

 RUN  v4.1.12 /workspace/aldodsack

 ❯ src/features/integrations/IntegrationsPage.test.tsx (0 test)

⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/features/integrations/IntegrationsPage.test.tsx [ src/features/integrations/IntegrationsPage.test.tsx ]
Error: Failed to resolve import "./IntegrationsPage" from "src/features/integrations/IntegrationsPage.test.tsx". Does the file exist?
  Plugin: vite:import-analysis
  File: /workspace/aldodsack/src/features/integrations/IntegrationsPage.test.tsx:3:28
  2  |  import { render, screen } from "@testing-library/react";
  3  |  import { expect, test } from "vitest";
  4  |  import { AccountList } from "./IntegrationsPage";
     |                               ^
  5  |  test("apresenta os cinco estados sem expor campos internos", () => {
  6  |    const accounts = ["disconnected", "pending", "connected", "expired", "error"].map((status) => ({
 ❯ TransformPluginContext._formatLog node_modules/vite/dist/node/chunks/config.js:29250:43
 ❯ TransformPluginContext.error node_modules/vite/dist/node/chunks/config.js:29247:14
 ❯ normalizeUrl node_modules/vite/dist/node/chunks/config.js:27370:18
 ❯ node_modules/vite/dist/node/chunks/config.js:27428:32
 ❯ TransformPluginContext.transform node_modules/vite/dist/node/chunks/config.js:27396:4
 ❯ EnvironmentPluginContainer.transform node_modules/vite/dist/node/chunks/config.js:29048:14
 ❯ loadAndTransform node_modules/vite/dist/node/chunks/config.js:22914:26

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  no tests
   Start at  21:44:37
   Duration  1.18s (transform 0ms, setup 0ms, import 0ms, tests 0ms, environment 841ms)

~~~
#### node --test supabase/functions/_shared/integrations/helpers.test.mjs
~~~text
node:internal/modules/esm/resolve:272
    throw new ERR_MODULE_NOT_FOUND(
          ^

Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/workspace/aldodsack/supabase/functions/_shared/integrations/helpers.ts' imported from /workspace/aldodsack/supabase/functions/_shared/integrations/helpers.test.mjs
    at finalizeResolution (node:internal/modules/esm/resolve:272:11)
    at moduleResolve (node:internal/modules/esm/resolve:879:10)
    at defaultResolve (node:internal/modules/esm/resolve:1006:11)
    at #cachedDefaultResolve (node:internal/modules/esm/loader:705:20)
    at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:725:38)
    at ModuleLoader.resolveSync (node:internal/modules/esm/loader:763:56)
    at #resolve (node:internal/modules/esm/loader:687:17)
    at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:607:35)
    at ModuleJob.syncLink (node:internal/modules/esm/module_job:276:33)
    at ModuleJob.link (node:internal/modules/esm/module_job:381:17) {
  code: 'ERR_MODULE_NOT_FOUND',
  url: 'file:///workspace/aldodsack/supabase/functions/_shared/integrations/helpers.ts'
}

Node.js v24.22.3
✖ supabase/functions/_shared/integrations/helpers.test.mjs (49.723734ms)
ℹ tests 1
ℹ suites 0
ℹ pass 0
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 59.017716

✖ failing tests:

test at supabase/functions/_shared/integrations/helpers.test.mjs:1:1
✖ supabase/functions/_shared/integrations/helpers.test.mjs (49.723734ms)
  'test failed'
~~~

## GREEN

Local database environment used for these commands:

~~~bash
export PATH=/tmp/ald-pg/package/native/bin:/tmp/ald-pg/client/usr/lib/postgresql/17/bin:$PATH
export LD_LIBRARY_PATH=/tmp/ald-pg/package/native/lib
export TMPDIR=/dev/shm
~~~
#### npm run test:db
~~~text

> aldodsack@0.1.0 test:db
> bash tests/foundation/database.sh

PASS supabase/tests/adjustment_reason.sql
/dev/shm/tmp.OiAYIIAqeb/results .. ok
All tests successful.
Files=1, Tests=13,  0 wallclock secs ( 0.02 usr +  0.01 sys =  0.03 CPU)
Result: PASS
PASS supabase/tests/integration_foundation.sql
/dev/shm/tmp.OiAYIIAqeb/results .. ok
All tests successful.
Files=1, Tests=21,  0 wallclock secs ( 0.02 usr +  0.01 sys =  0.03 CPU)
Result: PASS
PASS supabase/tests/inventory.sql
PASS supabase/tests/listing_mapping.sql
PASS supabase/tests/order_lifecycle.sql
/dev/shm/tmp.OiAYIIAqeb/results .. ok
All tests successful.
Files=1, Tests=52,  0 wallclock secs ( 0.02 usr +  0.00 sys =  0.02 CPU)
Result: PASS
PASS supabase/tests/tenant_rls.sql

 RUN  v4.1.12 /workspace/aldodsack


 Test Files  1 passed (1)
      Tests  1 passed (1)
   Start at  21:45:56
   Duration  5.57s (transform 491ms, setup 0ms, import 913ms, tests 3.43s, environment 912ms)

t
PASS concurrent claim: one owner
1
ERROR:  Saldo insuficiente
PASS: one committed sale, zero available
              set_config
--------------------------------------
 3062e2a5-2b92-d891-c151-d49ae47bea17
(1 row)

             movement_id              | new_available
--------------------------------------+---------------
 39ac7814-e4b6-4b39-a7f7-8b8341d914c9 |             5
(1 row)

          apply_order_event
--------------------------------------
 5b8dc1e7-8b1a-4c1d-876d-750e36e1efc4
(1 row)

              set_config
--------------------------------------
 3062e2a5-2b92-d891-c151-d49ae47bea17
(1 row)

PASS: authorized legacy retry returned original order with one sale
~~~
#### npm test
~~~text

> aldodsack@0.1.0 test
> node --test "supabase/functions/**/*.test.mjs" && vitest run --environment jsdom

✔ autorização exige identidade verificada e permissão na organização (36.330555ms)
✔ diagnóstico usa somente metadados seguros (4.142053ms)
✔ recusa pedido sem credencial (41.841165ms)
✔ usa identidade verificada e encaminha JWT para RLS (3.686795ms)
ℹ tests 4
ℹ suites 0
ℹ pass 4
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 360.850826

 RUN  v4.1.12 /workspace/aldodsack


 Test Files  5 passed | 1 skipped (6)
      Tests  22 passed | 1 skipped (23)
   Start at  21:46:04
   Duration  19.62s (transform 435ms, setup 0ms, import 1.66s, tests 13.17s, environment 3.53s)

~~~
#### npm run build
~~~text

> aldodsack@0.1.0 build
> tsc --noEmit && vite build

vite v7.3.8 building client environment for production...
transforming...
✓ 82 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.41 kB │ gzip:   0.28 kB
dist/assets/index-CGovqgcg.css    1.34 kB │ gzip:   0.63 kB
dist/assets/index-DEwY60l5.js   437.55 kB │ gzip: 125.46 kB
✓ built in 1.87s
~~~

## Decisions and concerns

- An authenticated client can only read the existing tenant-scoped account metadata. The backend binds a state digest to the organization, channel and account. Future callers must generate high-entropy state and verify the initiating identity and organization permission.
- Inbox deduplication and job creation share a transaction. Each queued event represents one sync trigger. Future connectors must supply a stable event key and use the account from the stored event.
- A five-minute lease permits recovery of abandoned work. The attempt generation fences completion. External calls still need provider-side idempotency or reconciliation if a worker loses its lease after making a call. Explicit retry uses capped exponential backoff.
- The generic verification helper receives trusted server-side identity and permission checks from its caller. Opaque secret references require an encrypted backend when a connector is activated. This task performed no provider calls or live Supabase changes.
- The database-backed UI scenario skips in standalone Vitest and passes when run inside the disposable database suite.

## Review follow-up — lease fencing, tenant identity and function grants

Changed only the integration_foundation.sql test suite and this report. The tenant check compares the entire visible account projection against the expected organization UUID and default status. Eight effective privilege checks cover both client roles and all four exact RPC signatures, including privileges inherited through PUBLIC.

The lease test expires the first claim by advancing its deadline into the past inside the fixture transaction. Both claims use the same worker ID. Assertions check job identity, generation increment, stale completion and retry rejection, current generation completion, final job state and the expired/done attempt history.

### RED — disposable database mutations

The focused runner used the bootstrap and migrations from tests/foundation/database.sh, then applied the indicated temporary SQL before running the suite with psql and prove. The first mutation inverted the membership predicate, granted both roles EXECUTE on all four functions and removed the generation check on completion. The second independently bypassed generation checking for retry, so the earlier stale completion could not mask a retry regression.

~~~text
MUTATION=/dev/shm/review-fence.HT1x/mutant.sql bash /dev/shm/review-fence.HT1x/run
not ok 1 - only the member organization account is visible with its default status
not ok 3 - worker RPC denied
not ok 4 - anon cannot execute public.claim_sync_jobs(text,integer)
not ok 5 - anon cannot execute public.consume_oauth_state(uuid,text,uuid,text)
not ok 6 - anon cannot execute public.finish_sync_job(uuid,integer,text,text)
not ok 7 - anon cannot execute public.record_integration_event(uuid,text,uuid,text)
not ok 8 - authenticated cannot execute public.claim_sync_jobs(text,integer)
not ok 9 - authenticated cannot execute public.consume_oauth_state(uuid,text,uuid,text)
not ok 10 - authenticated cannot execute public.finish_sync_job(uuid,integer,text,text)
not ok 11 - authenticated cannot execute public.record_integration_event(uuid,text,uuid,text)
not ok 23 - stale completion denied
not ok 25 - reclaimed lease still running
not ok 26 - new generation completes
not ok 28 - attempt history preserves expiry and successful completion
Result: FAIL
MUTATION=/dev/shm/review-fence.HT1x/retry.sql bash /dev/shm/review-fence.HT1x/run
not ok 24 - stale retry denied
not ok 25 - reclaimed lease still running
not ok 26 - new generation completes
not ok 27 - job completed
not ok 28 - attempt history preserves expiry and successful completion
Result: FAIL
~~~

### GREEN — original migrations in fresh local databases

~~~text
bash /dev/shm/review-fence.HT1x/run
All tests successful.
Files=1, Tests=28,  0 wallclock secs ( 0.02 usr +  0.01 sys =  0.03 CPU)
Result: PASS
npm run test:db
PASS supabase/tests/adjustment_reason.sql
PASS supabase/tests/integration_foundation.sql
PASS supabase/tests/inventory.sql
PASS supabase/tests/listing_mapping.sql
PASS supabase/tests/order_lifecycle.sql
PASS supabase/tests/tenant_rls.sql
      Tests  1 passed (1)
PASS concurrent claim: one owner
PASS: one committed sale, zero available
PASS: authorized legacy retry returned original order with one sale
~~~

No production bug surfaced. All deliberate mutations were confined to disposable local clusters.

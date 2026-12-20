# Ghostfolio NG upstream divergences

## Integration policy

Ghostfolio NG follows upstream releases while retaining its own
implementations where they provide broader functionality or stronger
consistency with the NG architecture.

Upstream changes are evaluated individually. An upstream implementation
may be adapted or intentionally excluded when NG already provides a
more complete solution.

Security fixes must be evaluated separately and must preserve at least
equivalent protection.

Whenever practical, official upstream Git ancestry is preserved.
Intentional implementation differences are recorded here to prevent
accidental reintroduction during subsequent upgrades.

## NG-DIV-001

### Same-day BUY and SELL activity ordering

- Upstream release: 3.107.0
- Upstream pull request: [#8521](https://github.com/ghostfolio/ghostfolio/pull/8521)
- Upstream commit: `f33b7f1b8da4e77215645e6919389584a72fbe75`
- NG reference baseline: `5c48354de95b89e07654f00b3457a63d4687f4ba`
- Decision: retain the NG implementation.
- Qualification status: financial and accounting regression gates passed for the qualified scenarios.
- Known exception: FIN-001 remains documented and deferred with maintainer approval.
- See [known financial limitations](known-financial-limitations.md#fin-001---residual-investment-accounting-for-short-positions).

### Rationale

NG maintains its own financial accounting architecture, including
daily holdings projection, explicit long and short position transitions,
financial accounting dates, cash management, pending settlements,
daily and cumulative profit and loss, and patrimonial money-weighted
returns.

The upstream implementation introduces an activity reordering heuristic
for selected same-day BUY and SELL sequences. Such reordering can affect
the allocation between realized and unrealized profit and loss and the
remaining acquisition cost.

NG therefore does not adopt this heuristic.

### Integration treatment

The official upstream release ancestry is retained, but the
`sortActivitiesOfSameDay` implementation and its invocation are excluded
from the resulting NG source tree.

The three regression test files introduced exclusively by the excluded
commit are not included unchanged. Their financial scenarios remain
eligible for independent NG regression tests.

The NG portfolio calculator is preserved against the reference baseline.

### Qualification requirements

- Preserve chronological accounting semantics.
- Verify long and short position transitions.
- Verify realized and unrealized profit and loss.
- Verify cash balances and pending settlements.
- Verify portfolio valuation and return calculations.
- Verify accounting-date and timezone consistency.

### Future upstream upgrades

Do not reintroduce the excluded reordering heuristic automatically.
Review subsequent upstream changes against the NG financial architecture
and its qualified accounting behavior.

## NG-DIV-002

### Temporary API test nullability compatibility

- Introduced during the NG 3.107.0 integration.
- Decision: approved by the NG maintainer.
- Scope: `apps/api/tsconfig.spec.json` only.
- Status: active temporary compatibility exception.

### Rationale

Upstream enabled `strictNullChecks` globally. The NG 3.105.0
baseline passed API test typechecking under the previous
configuration, while the initial NG 3.107.0 candidate produced
946 API test diagnostics under the stricter configuration.

Both environments used TypeScript 6.0.3.

After correcting the relocated AdminController constructor
in the NG lifecycle regression test, API test typechecking
completed successfully with the previous nullability rules.

The full migration of existing NG financial and integration
test fixtures is intentionally separated from this release
upgrade to avoid unnecessary changes to qualified test data.

### Integration treatment

Global and production `strictNullChecks` remain enabled.

Only the API test TypeScript configuration explicitly sets
`strictNullChecks` to `false`.

Jest diagnostics remain enabled. No test cases, financial
assertions or runtime validation requirements are removed
by this exception.

### Qualification requirements

- Production typechecking must pass with strict null checks.
- API test typechecking must pass under the compatibility
  configuration.
- Existing financial, security and persistence regression
  suites must remain executable.
- Runtime failures must be investigated independently of
  this TypeScript compatibility exception.

### Removal criteria

Migrate API test fixtures and mocks incrementally by
subsystem, preserving intentional null and undefined inputs.

Remove the override when the complete API test project
passes strict nullability typechecking and the associated
regression suites pass.

Future upstream upgrades must not extend this exception
to production or unrelated projects.

### ESLint compatibility

The API test compatibility configuration is not used as
the source of TypeScript type information for ESLint.

The API ESLint configuration explicitly selects:

- `apps/api/tsconfig.app.json` for production sources.
- `apps/api/tsconfig.eslint.json` for test sources.

The dedicated ESLint TypeScript configuration extends the
API test configuration but enables `strictNullChecks`.

This preserves the type information required by
`@typescript-eslint/prefer-nullish-coalescing` without
disabling lint rules or extending the test compatibility
exception to production.

Remove the dedicated ESLint configuration when NG-DIV-002
is retired, provided the normal strict API test configuration
can be used directly by ESLint.

## NG-DIV-003

### Scratchpad session and write authorization isolation

- Upstream release: 3.107.0.
- Decision: approved by the NG maintainer.
- Scope: client-side Scratchpad session and authorization lifecycle.
- Status: implemented and qualified within the tested scenarios.

### Rationale

Prevent obsolete HTTP responses, errors and queued writes from
crossing authenticated identity or write authorization boundaries.

### Integration treatment

Content loading is bound to the authenticated identity. Identity
changes cancel obsolete subscriptions and clear displayed content
before activating the next session.

The save queue is bound to current write authorization. Revocation
cancels queued writes, discards unconfirmed local edits and refreshes
authoritative persisted content.

Permission restoration does not replay discarded edits.

Ordinary autosave, read-only access, visibility refresh, online
refresh and keepalive behavior are preserved within the qualified
scenarios.

During impersonation the personal Scratchpad remains associated
with the authenticated identity.

No backend production source, REST contract, database schema,
dependency or financial calculation changes are introduced.

### Qualified files

- `apps/api/src/app/endpoints/scratchpad/scratchpad-security.integration.spec.ts`
- `apps/client/src/app/components/user-account-scratchpad/user-account-scratchpad.component.spec.ts`
- `apps/client/src/app/components/user-account-scratchpad/user-account-scratchpad.component.ts`
- `apps/client/src/app/services/scratchpad.service.spec.ts`
- `apps/client/src/app/services/scratchpad.service.ts`

### Qualification

- Client service: 20 passed tests.
- Angular component: 12 passed tests.
- HTTP security and PostgreSQL persistence: 22 passed tests.
- Total: 54 passed tests.
- Client production and test typechecks passed.
- API test typecheck passed.
- Focused lint and formatting passed.
- PostgreSQL fixtures removed after execution.
- Migration histories and protected upgrade data preserved.

The HTTP harness uses the real JWT strategy, permission guards,
Scratchpad controller, service, Prisma persistence and production
validation options.

UserService profile retrieval is mocked. Dynamic permission
assignment in the complete application is not independently
qualified by this HTTP suite.

Client-side cancellation cannot recall a write already received
by the server. Server-side authorization remains authoritative.

### Future upstream upgrades

Review subsequent upstream Scratchpad changes before removing
this divergence.

A future upstream contribution must be prepared independently
from the official baseline without unrelated NG changes.

## Deferred qualification findings

- [FIN-001 - Residual investment accounting for short positions](known-financial-limitations.md)
- [ETF-001 - Invesco live allocation qualification](etf-001-invesco-live-qualification.md)

Both findings are documented and deferred with maintainer approval.
Neither is represented as a completely passing qualification.

## NG-DIV-004

### Scratchpad availability without experimental features

- Upstream release: 3.107.0
- Upstream pull request: #8643
- Upstream commit: abdde4c7f
- Decision: preserve the NG experimental feature policy.
- Source qualification: passed.
- Runtime qualification of the corrected image: pending.

### Rationale

Ghostfolio NG does not expose experimental features as a
separate opt-in category.

The upstream Scratchpad implementation removes its read
and update permissions when the legacy user setting
`isExperimentalFeatures` is not enabled.

This makes Scratchpad unavailable to ordinary NG users,
including administrators, despite their role permissions.

The initial NG 3.107.0 runtime qualification reproduced
this behavior through the actual HTTP service.

### Integration treatment

Remove only the experimental-feature permission gate
for Scratchpad in UserService.

Retain the legacy user setting in the existing settings
contracts for backward compatibility.

Do not bypass authentication, authorization guards,
role restrictions, subscription restrictions or
read-only mode.

### Qualification evidence

- UserService: 17 passing tests, including 16 new
  permission regressions.
- Scratchpad backend security: 22 passing HTTP tests.
- Scratchpad client: 32 previously qualified tests;
  client sources unchanged by this correction.
- Production and test TypeScript checks passed.
- Differential lint: zero new warnings and zero errors.
- Nine existing UserService lint warnings preserved.

The corrected production image must complete runtime
authentication, Scratchpad isolation and restart
persistence qualification before release.

### Future upstream upgrades

Do not reintroduce operational dependencies on
`isExperimentalFeatures` into Ghostfolio NG.

Review new upstream experimental features individually,
preserving their actual security and authorization
requirements while applying the NG availability policy.

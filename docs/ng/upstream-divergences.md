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

## NG-DIV-005

### Explicit consent for MCP scratchpad access

- Upstream release: 3.108.0.
- Upstream pull request: #8652.
- Upstream commit: b92bf59ca.
- Decision: adapt the upstream implementation.
- Status: implementation pending full qualification.

### Rationale

The scratchpad may contain personal notes, investment
strategies and other sensitive information.

Permission to read financial values does not automatically
constitute consent to disclose personal notes.

NG preserves the upstream scratchpad MCP functionality
while requiring a separate explicit authorization.

### Integration treatment

- Generic access levels do not grant scratchpad access.
- Scratchpad access requires full monetary read access.
- OAuth and static MCP grants require explicit consent.
- Restricted, public and private delegated accesses
  cannot acquire the scratchpad scope.
- The MCP tool declares both required scopes.
- Existing NG scratchpad session isolation is preserved.
- Existing NG experimental feature policy is preserved.
- Upstream subscription restrictions remain applicable.

### Migration compatibility

The original upstream migration is preserved unchanged.

The NG corrective migration removes scratchpad:read
from existing MCP accesses without removing other scopes,
credentials or personal notes.

This also affects databases previously upgraded to
upstream 3.108.0. Existing scratchpad grants cannot
reliably be distinguished from automatically added grants.

Affected users must explicitly authorize scratchpad
access again.

All application instances must remain stopped during
the migration sequence.

### Qualification requirements

- Legacy MCP credentials retain their previous permissions.
- No implicit scratchpad grant is possible.
- Explicit consent is enforced by the backend.
- Restricted access cannot read scratchpad content.
- Existing scratchpad security regressions pass.
- Fresh installation and database upgrades are qualified.
- The migration history remains compatible with upstream.

## NG-DIV-006

### MCP OAuth scope and authorization hardening

- Introduced during NG 3.108.0 integration.
- Decision: independent NG security hardening.
- Status: implementation pending full qualification.

### Integration treatment

Effective OAuth permissions are restricted to the
intersection of token scopes and current access scopes.

Existing OAuth authorizations may be reduced but cannot
be expanded through access management endpoints.

Additional permissions require a new OAuth authorization.

Static MCP accesses retain explicit permission management.

Access updates use an optimistic compare-and-swap
predicate including the record identifier, owner,
previous scopes and update timestamp.

Concurrent changes are rejected with HTTP 409.

The frontend restricts incompatible permission choices
and reports concurrent updates.

### Qualification requirements

- Existing OAuth tokens cannot acquire additional scopes.
- Revoked permissions are not restored by token refresh.
- Reauthorization does not expand old access records.
- Both access management endpoints enforce the policy.
- Concurrent stale updates cannot restore revoked scopes.
- Actual PostgreSQL concurrency behavior is qualified.
- Existing OAuth and static MCP regression suites pass.
- Permission revocation is verified in active MCP sessions.

### Known qualification limitations

The compare-and-swap predicate is not a monotonic
authorization revision counter.

Mock-based tests do not independently establish
PostgreSQL concurrency guarantees.

Token renewal, active transport sessions and permission
revocation require integration-level qualification.

Future upstream upgrades must preserve these security
properties or provide an equivalent implementation.

## Financial reconciliation with upstream 3.108.0

Status: implementation prepared; functional qualification pending.

Upstream references:

- #8657: missing exchange rates and account balance updates.
- #8642: missing exchange rates in holding details.

### NG-FIN-3108-01 - Preserve transactional accounting

Decision: preserve the NG accounting architecture instead of
adopting the upstream account transfer implementation.

Rationale:

- Cash Management already coordinates account transfers.
- Both sides of a transfer must remain atomic.
- Managed, legacy and mixed account transfers must retain
  their existing accounting semantics.
- Activity taxes, fees and broker provenance must be preserved.
- Account locking and transaction retry behavior must remain intact.

Adaptation:

- Reject missing and non-finite legacy balance conversions.
- Pass the active Prisma transaction to dated FX conversions.
- Capture a single transfer reference date.
- Reject non-positive converted destination amounts.

Qualification:

- Verify rollback when a required conversion fails.
- Verify managed, legacy and mixed account transfers.
- Verify tax and fee treatment.
- Review the residual controller fallback without Cash Management.

### NG-FIN-3108-02 - Required financial exchange rates

Decision: introduce strict financial conversion methods for NG.

Rationale:

A missing cross-currency exchange rate is not equivalent to
a unit exchange rate or a zero monetary amount.

Adaptation:

- Validate positive finite FX rates.
- Validate both legs of currency triangulation.
- Preserve legitimate same-currency identity conversions.
- Allow genuinely zero amounts without requiring FX.
- Protect activity prices, fees, taxes and monetary aggregates.
- Retain the legacy conversion API for standard-mode callers.

Qualification:

- Verify explicit NG configuration in production and test fixtures.
- Verify NestJS dependency injection.
- Verify valid, missing, zero, negative and non-finite rates.
- Verify error propagation outside guarded portfolio responses.
- Verify that standard-mode behavior remains compatible.

### NG-FIN-3108-03 - Financial calculation certification

Decision: extend existing NG financial certification rather
than introducing a parallel certification architecture.

Adaptation:

- Protect terminal holding valuations.
- Introduce a shared required-rate resolver.
- Protect shared holding calculations and activity totals.
- Protect legacy MWR cash flows and TWR adjustments.
- Preserve the existing financial calculation formulas.
- Preserve patrimonial MWR, Daily NAV and XIRR implementations.

Qualification:

- Verify numerical equivalence when all FX data is available.
- Verify ROI, ROAI, MWR and TWR independently.
- Verify closed positions and realized performance.
- Verify synthetic dates without financial exposure.
- Verify fees, taxes, dividends and interest.
- Verify daily and cumulative PnL.
- Verify that missing FX cannot produce certified aggregates.

Deferred:

- Review the existing historical FX backfill policy separately.
- Review tax treatment in specialized legacy MWR and TWR flows
  without changing their methodology during this integration.

### NG-FIN-3108-04 - Snapshot and cache isolation

Decision: preserve durable revision tracking and Redis generation
coordination while rotating the NG financial cache identity.

Adaptation:

- Strengthen cached FX context validation.
- Introduce the ng-fx-certification-v1 cache identity.
- Preserve existing snapshot publication coordination.
- Mark guarded responses invalid after required FX failures.

Qualification:

- Verify that previous NG snapshots are not reused.
- Verify that obsolete jobs cannot publish incompatible results.
- Verify cache identity consistency across requests and workers.
- Verify caught FX errors cannot result in certified responses.
- Verify unrelated Redis caches remain unaffected.

No indiscriminate Redis flush is required by this design.

### NG-FIN-3108-05 - Holding response compatibility

Decision: adapt upstream missing-FX response semantics while
preserving NG-specific financial response fields.

Adaptation:

- Preserve returnTimeBasis.
- Preserve taxInBaseCurrency.
- Introduce optional hasMissingExchangeRate.
- Represent unavailable converted values without fabricating zero.

Qualification:

- Verify REST serialization and response types.
- Verify Angular handling of unavailable financial values.
- Verify Spookyfolio compatibility.
- Verify closed holding behavior.
- Verify the distinction between unavailable and zero amounts.

### Financial regression policy

Existing NG regression tests take precedence over tests tied
to upstream implementation details that NG intentionally replaces.

Upstream regression objectives must nevertheless be covered
through equivalent NG accounting and valuation paths.

Required qualification includes:

- Existing NG financial regression suites.
- Adapted upstream missing-FX regressions.
- Transactional Cash Ledger integration tests.
- Portfolio response certification tests.
- Durable revision and Redis snapshot tests.
- Broker import and portfolio restore regression tests.
- Standard-mode compatibility.
- Spookyfolio REST compatibility.

Syntax validation alone does not establish financial correctness.

No financial qualification is claimed until the corresponding
tests have been executed successfully.

## Ghostfolio NG 3.108.0 integration checkpoint

The upstream 3.108.0 integration is consolidated as a local
qualification checkpoint, not a production release.

The causal FX policy, explicit Scratchpad MCP consent correction,
fixture teardown corrections and NestJS FX bootstrap lifecycle
changes are retained.

The qualification record and unresolved release conditions are
documented in
[3.108.0 integration qualification](3.108.0-integration-qualification.md).

Existing divergence retirement criteria remain applicable.

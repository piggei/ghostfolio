# Patrimonial money-weighted returns in Ghostfolio NG

## Scope and status

This document describes the consolidated NG implementation based on upstream 3.105.0, committed locally on 20 December 2026 as `400c31e34a13b061e31bbc0079fc55afed40c32c`. It covers financial calculations, consistency infrastructure and presentation. Desktop acceptance is GO; publication and deployment are separate decisions.

## Financial model

Patrimonial MWR measures the return on a certified portfolio perimeter including securities and managed cash, accounting for external capital contributions and withdrawals. Internal movements are not external capital. Legacy investment-return semantics remain available where the existing perimeter classification selects them; NG and MWR settings alone do not certify a perimeter. Unsupported or incomplete observations must not be silently represented as zero.

XIRR solves the discounted sum of dated signed cash flows, including opening and terminal valuations, for a zero net present value. The annual root and the corresponding elapsed-period return are distinct. The actual and certified currency-neutral annual roots are retained internally rather than reconstructed from rounded period percentages. Existing legacy annualization and other calculation methods remain unchanged.

The C07 fallback is opt-in for patrimonial calculations: after the existing iterative solver cannot bracket a root, exactly two nonzero normalized dated flows of opposite sign can use a closed-form positive annual rate in log space. The second date must be later, the rate finite and above the exhausted bracket, and the normalized XNPV residual below 1e-14. This does not change legacy root selection or solve arbitrary extreme multi-flow cases. For example, NAV 1250 to 1600 over three days with no external flows gives a 28% period return despite an annual rate of approximately 1.1063e13.

## Daily valuation and opening certification

Daily NAV combines historical securities valuations, cash and pending settlement evidence. Historical close and FX lookup and indexed holdings/settlement selection avoid unnecessary repeated work. Missing historical data remains unavailable; neither future FX quotes nor parity are invented. Nullable order currency may inherit SymbolProfile.currency, subject to the existing settlement evidence checks.

C06 certifies a zero start-of-day boundary only when all selected accounts are managed, included, explicitly zero-opened in their own currency on the same day, with no contradictory earlier records or unresolved assignments. Acquisition occurs in the existing RepeatableRead transaction. The orchestrator also requires complete classification and coverage, no reconciliation, independently empty securities and pending settlements, and the precise preceding no_opening_balance condition. The preceding public historical NAV remains unavailable. Opening-day monetary PnL can be zero while percentage return is indeterminate. The boundary can open a Calendar period but cannot close an earlier one. Certification concerns persisted evidence, not history never imported or deleted.

Actual and constant-currency returns are separate. The deterministic FX scenario verifies missing historical coverage, inverse/direct quotes, revaluation, external flows and internal cross-currency transfer. After the transfer the actual return remains unchanged while constant-currency MWR is unavailable under the existing policy. This is not a certification of external provider availability.

## Consistency and asynchronous operations

Durable PostgreSQL revisions and split/market-series generations protect snapshot and market-data acquisition and publication. MANUAL quote dependencies capture their revision before cache/provider access; late publications retain the captured namespace rather than being rebased to a newer revision. Incomplete revision evidence fails closed. A scope namespace marker separates snapshots that could have consumed the old quote namespace; old keys expire normally. The response revision interceptor guards overlapping portfolio reads. These mechanisms do not imply that every possible concurrent interleaving was tested.

Administrative requests await enqueueing, not completion of jobs. Scheduled operations await their service calls. Secondary Redis, gathering and benchmark refresh operations are best-effort, with synchronous exceptions and rejected promises handled and contextual logging. No new durable outbox, retry guarantee or atomic multi-job enqueue is claimed. Import, broker import and restore paths participate in the consistency changes while retaining existing contracts.

Five migrations accompany the implementation:

- `20261217000000_portfolio_snapshot_durable_revision`
- `20261217010000_portfolio_snapshot_market_revision`
- `20261217020000_portfolio_split_adjustment_generation`
- `20261217030000_portfolio_split_write_fencing`
- `20261218000000_portfolio_market_series_generation`

For deployment, back up the target database, review the migrations and apply them using the normal release procedure before starting the matching application. Source rollback is not database rollback. No production migration or deployment is claimed here.

## REST compatibility

Portfolio Performance v2 optionally exposes `performance.calculationMode` (`PATRIMONIAL`, `LEGACY`, `UNAVAILABLE`) and `performance.returnTimeBasis` (`PERIOD`, `ANNUALIZED`, `UNAVAILABLE`). These describe the actual backend calculation path, not a guarantee of every observation's availability. Individual holdings may expose `returnTimeBasis`; individual MWR remains annualized. Cash rows without metadata are not labelled annualized. Older responses receive neutral descriptions.

Daily performance (`POST /api/v2/portfolio/performance/daily`) optionally exposes `certifiedOpeningDate` from the existing certified opening boundary, only inside the current request. The client never borrows a certificate from another range or context. Calendar percentages are already percentages; Performance/Details/chart returns are ratios. Monetary Daily decimal strings, zero, null and absent properties retain their distinct meanings. No new account-filter contract is introduced for Daily or Calendar.

## Presentation and packaging

F02 restores the cash-only patrimonial dashboard, uses server-provided wealth and explains scope, method, currency and time basis without recalculating returns. Presenter/Zen restrictions remain. C08 starts cumulative PnL at a valid certified opening while preserving unavailable prefixes and invalidating accumulation on subsequent gaps. F03 separates unavailable full-month returns from independently requested available partial periods, and distinguishes loading, errors, zero and unavailable observations. Benchmark gaps remain gaps.

F03.1 retains every original Chart.js observation. When density exceeds one observation per four CSS pixels, a decorative layer selects the largest positive and smallest negative original observation per approximately six CSS pixels, choosing the first on ties. Both signs remain visible; no summation, averaging or cancellation occurs. A 2 CSS pixel stem and 5 CSS pixel point use original coordinates and tooltip indices. Resize recomputes the plan; short ranges retain native rendering. Planning is O(n + width), extra memory and hit testing O(width); the original Chart.js rendering cost remains O(n).

Production localization covers 14 locales with missing translations treated as errors. F03 maintains 1536 catalog identifiers and 1528 extracted identifiers, with eight documented exceptions. F03.1 changes no catalog. The packaging procedure preserves shared and localized assets, fonts and service worker integrity.

## Qualification and limitations

| Phase                                   | Recorded result                                             |
| --------------------------------------- | ----------------------------------------------------------- |
| Initial consolidated backend checkpoint | 1466/1466 tests, 127/127 suite executions                   |
| F02                                     | 43 Angular, 3 packaging and 5 installer tests passed        |
| F03                                     | 205 tests passed                                            |
| G01-G06                                 | 521 PASS, 0 FAIL, 1 not applicable                          |
| Spookyfolio parser compatibility        | 32 Flutter tests passed                                     |
| F03.1                                   | 113 tests passed                                            |
| Desktop D06-15                          | 10/10 accepted by operator                                  |
| Production client                       | 4864 files, 4130 service worker hashes, 14 locales verified |
| Final commit hooks                      | Four lint targets and format check passed                   |

Counters refer to different, sometimes overlapping phases and must not be added. The original final gate was NO-GO because browser readability of isolated positive events over five and twenty years had not been demonstrated. F03.1 automated geometry and interaction tests used the installed Chart.js 4.6.2 with non-rasterizing canvas; the subsequent manual Chrome acceptance of C/G/H, original tooltips and resize closed D06-15. G and H contain 1828 and 7307 observations respectively, each with final cumulative PnL USD 100. The official backend production artifact was preserved during F03.1 activation.

The differential F03 lint audit recorded 99 API and 50 client warnings (zero errors), including seven new warnings: five member-ordering and two unsafe member access warnings in test mocks. F03.1 targeted lint introduced none. Final quiet lint does not establish a new warning count. Physical mobile acceptance was not performed; parser compatibility is not mobile UI acceptance. No REST latency SLA, browser FPS improvement, external Yahoo availability, exhaustive concurrency proof or production rollout is claimed. Benchmark cold/warm snapshot timings are not a controlled before/after REST speed-up comparison.

## Traceability

- Parent: `5c371ab9a28bdf0a510de74a232b1b0d8617f256`
- Original qualified tree: `8b79ad0e3310521b3dac3e34ae4772d5eaaf56ef`
- Final formatted tree: `0bfc176de4c1a62f1971d5b52569236a8fe8e123`
- Functional commit: `400c31e34a13b061e31bbc0079fc55afed40c32c`
- Scope: 237 files, 99 test files, five migrations, 14 catalogs; 35543 insertions and 1903 deletions.

The first commit attempt was blocked by Nx formatting on 12 files. Prettier 3.10.1 corrections were reviewed, the other 225 file hashes remained identical, and the exact tree transition was archived. Final hooks passed (two lint tasks reused cache; API and client reran). The full financial suite was not rerun after these formatting changes. The private evidence dossier and commit manifests are retained separately; raw authenticated responses and credentials are not repository documentation.

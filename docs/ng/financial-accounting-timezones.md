# Financial accounting dates and timezone consistency

## Status

Qualified and locally integrated on 2026-12-16.

- Ghostfolio baseline: 3.105.0
- Previous integration commit: `444a00dde`
- Qualified implementation: `bd28bad13`
- Development branch: `fix/financial-calculator-timezones`
- Modified and added files: 31
- Insertions: 829
- Deletions: 99

## Objectives

Ensure consistent financial accounting dates across supported
instance timezones while preserving existing financial formulas,
REST contracts and historical data compatibility.

## Implemented corrections

### Market data

- Normalize persisted market observations to UTC accounting dates.
- Use half-open historical acquisition intervals.
- Include the final requested accounting day.
- Align current quote selection with accounting date boundaries.
- Preserve the existing legacy market data replacement contract.

### Exchange rates

- Normalize historical FX acquisition intervals.
- Preserve UTC accounting dates when indexing historical rates.
- Align point-in-time currency conversions with accounting dates.
- Preserve direct and triangulated currency conversion behavior.

### Activities and stock splits

- Introduce a shared activity accounting date normalization helper.
- Preserve the civil day of canonical UTC-midnight activities.
- Retain local-day compatibility for noncanonical timed activities.
- Align stock split adjustment with activity accounting dates.
- Preserve existing split ratios and financial arithmetic.

### Cash management and Daily NAV

- Align activity classification with accounting dates.
- Correct historical balance and reconciliation dates.
- Preserve the ordering of backdated cash movements.
- Align legacy balance adoption and linked activity matching.
- Preserve existing cash ledger arithmetic and classifications.

### Portfolio snapshot cache

- Preserve nullable financial values during deserialization.
- Introduce version v2 of portfolio snapshot cache keys.
- Prevent reuse of snapshots created under previous date semantics.
- Preserve calculation method, filter and cash-view isolation.
- Correct invalidation for users with shared identifier prefixes.
- Preserve unrelated quote caches.
- Add opt-in integration tests using real Redis.

## Qualification evidence

| Qualification                            | Result    |
| ---------------------------------------- | --------- |
| API regression, UTC                      | 1121/1121 |
| API regression, Europe/Rome              | 1121/1121 |
| API regression, America/New_York         | 1121/1121 |
| Common library regression                | 342/342   |
| Total general regression                 | 3705/3705 |
| General regression suites                | 331/331   |
| PostgreSQL integration, UTC              | 192/192   |
| PostgreSQL integration, Europe/Rome      | 192/192   |
| PostgreSQL integration, America/New_York | 192/192   |
| Total PostgreSQL integration             | 576/576   |
| Redis integration and cache regression   | 45/45     |
| PostgreSQL migrations                    | 143/143   |
| Legacy cash classification migration     | Passed    |
| API production build                     | Passed    |
| API, common, UI and client lint          | Passed    |
| Formatting                               | Passed    |
| Manual GUI acceptance                    | 14/14     |

Test counts represent executions, including repeated execution
of the same tests under different timezones.

PostgreSQL and Redis integration tests used isolated disposable
containers and synthetic data.

## GUI acceptance

All fourteen checks passed using a known portfolio dataset:

1. Dashboard values and performance.
2. Daily and cumulative monetary PnL charts.
3. ROAI calendar performance.
4. ROI calendar performance.
5. TWR calendar performance.
6. MWR calendar performance.
7. Latest available accounting day.
8. Analysis period selection.
9. Privacy mode.
10. Multi-currency portfolio.
11. Cash and historical account balances.
12. Account filters and hidden cash.
13. Calculation method changes and snapshot refresh.
14. Page reload and settings persistence.

## Known limitations

- Historical activities with noncanonical timestamps retain
  local-day compatibility and may remain timezone dependent.
- No retrospective correction of previously misdated records
  is performed.
- Legacy market data replacement retains its existing
  instance-timezone behavior.
- Cache invalidation assumes the existing user identifier
  contract. Arbitrary identifiers containing separators
  are not universally covered.
- Nonblocking ESLint warnings remain outside the scope.
- A Jest reporter timeout handle was observed during Redis
  qualification. Jest exited successfully without forceExit.
- Manual MWR acceptance confirms application functionality,
  not independent mathematical validation of all cash flows.

## Follow-up projects

### A. MWR and XIRR financial cash flows

Priority: high.

- Audit the existing MWR calculation and annualization.
- Identify genuine external portfolio cash flows.
- Distinguish internal transfers and asset transactions.
- Verify treatment of fees, taxes and dividends.
- Investigate extreme returns during short initial periods.
- Qualify results against independent numerical examples.

### B. Unified historical valuation

Priority: high.

- Align monetary and percentage PnL valuation sources.
- Establish consistent historical closing prices and FX rates.
- Define missing and stale observation policies.
- Preserve canonical cash ledger calculations.
- Review transactional acquisition consistency.

Experimental implementation preserved at:

`experiment/pnl-historical-valuation` (`f0a8a5d95`).

The experimental implementation is not part of the qualified
integration.

### C. Market data gathering reliability

Priority: medium.

A Prisma interactive transaction timeout was observed during
manual portfolio import and historical market data gathering.

The configured timeout was 5000 ms, while the reported
transaction elapsed time was 12831 ms.

The cause and relationship to this implementation have not
been established.

Investigate transaction size, concurrency, retry behavior,
partial acquisition and portfolio snapshot invalidation.

Do not increase transaction timeouts without investigating
the underlying cause.

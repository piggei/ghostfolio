# IBKR Activity Flex Phase 1.5 — qualification report

Date: 29 November 2026. Baseline: `eecac611c`, branch `integration/ghostfolio-all-pr`, initially clean. Work is limited to profile/parser, read-only preview, fixtures, localization and documentation. No push, publication, upstream PR modification, importer persistence, schema/migration or Directa accounting changes.

## Audit outcome and reproducible profile

The [Profile v1 inventory](ng-ibkr-flex-profile-v1.md) records the official labels and code table separately from observed CSV spellings and synthetic assumptions. The [configuration guide](ng-ibkr-flex-import.md) gives Client Portal navigation, exact required/optional selections, formatting, period/download/upload and warning interpretation. Official links are attached per section, including Account Information, Trades, Financial Instrument Information, Cash Transactions, Statement of Funds, Cash Report, Corporate Actions and option lifecycle awareness.

The earlier profile conflated mandatory trade data with optional costs, settlement, metadata and cash coverage. It also omitted documented Trade ID and treated changed repeated schemas as malformed. This phase scopes requirements by capability, accepts Trade ID or the separately observed native TransactionID, preserves absent cost/tax as unknown, and handles reordered/repeated headers per row. Execution venue is no longer a listing fallback.

Important evidence gaps remain explicit: STFU is observed, not certified by the consulted code table; financial-instrument and option section codes are unverified. The metadata detector uses a distinguishing schema, with synthetic META only in fixtures. ClientAccountID and IBOrderID are observed only in the separate Trades CSV, so their Activity Flex serialization is not certified; the legacy account alias is retained and tested separately from AccountID. The current official Trades table does not list the Flex-observed TransactionID or combined DateTime column; the latter is not advertised as a verified portal selection. Account base currency is called Currency, not an invented BaseCurrency field. Trade Confirmation aliases are not copied into Activity Flex.

## Capability acceptance results

| Capability          | Synthetic extended profile                                                                   | Trade-only fixture                                   | Public Flex                                                   |
| ------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------- |
| TRADES              | Available                                                                                    | Available                                            | Invalid: no account identity, unsupported BookTrade lifecycle |
| INSTRUMENT_IDENTITY | Available source evidence; API verification separately tested with provider/catalog evidence | Available source ISIN/listing; API must still verify | Unavailable: no ordinary supported instrument                 |
| CASH_TRANSACTIONS   | Available source data                                                                        | Unavailable                                          | Unavailable                                                   |
| CASH_RECONCILIATION | Available arithmetic and explicit relationships                                              | Unavailable                                          | Partial: no explicit balances or proven trade counterparts    |
| CORPORATE_ACTIONS   | Available detection; accounting unsupported                                                  | Unavailable                                          | Available detection; accounting unsupported                   |

All remain accountingCoverage=UNVERIFIED. The extended fixture's corporate action remains an unsupported financial activity, so the overall preview is Partial even when all capability checks are Available. Header-only sections are Partial, never evidence of zero activity. Structural corruption invalidates capabilities; missing unrelated sections never invalidates the useful trade-only preview.

## Normalization and reconciliation evidence

Financial activity, cash effect, reconciliation evidence and informational records are separate. CTRN/STFU/CRTT are not extra financial operations. Unique account-scoped Trade ID links are tested; amounts/dates/native TransactionID coincidences never establish identity. Multiple fills/candidates and duplicate ledger IDs remain ambiguous. CTRN and STFU are compared, not added. Cash with no proven ledger counterpart keeps readiness Partial.

Cash arithmetic uses explicit same-account/currency FromDate/ToDate, starting and ending controls, and STFU amounts only. No inferred opening zero, base-currency conversion, duplicate row deletion or unverified intraday rolling balance. Tests cover missing/ambiguous counterparts, currency conflicts, settlement differences, cash discrepancies, malformed values and metadata conflicts. Separate trade/instrument/account/commission/tax/cash/balance currencies are retained. Source net values are observations; mixed-currency costs never generate a converted net.

Identity prefers exact Conid/ISIN within-file joins followed by source ISIN/listing + accessible catalog + provider listing quote, before published discovery. Tests prove that shortcut does not call search/published providers, and that incompatible markets never verify. Lookup groups are capped at 25, sequentially. Remaining operations stay visible. Existing Directa resolution behavior is preserved. Persistent Conid aliases remain a documented Phase 2 design, without a database implementation.

## Executed checks

| Check                                                                 | Result                                                                                                                          |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Relevant API, parser, preview, controller and Directa/resolver suites | 7 API suites, 106 passed; 17 PostgreSQL tests passed separately (123 total across 8 suites)                                     |
| Angular preview and Directa dialog                                    | 2 suites, 19 tests passed, including paged cash-evidence inspection                                                             |
| Disposable PostgreSQL integration                                     | 17 passed, zero skipped; IBKR full-profile preview/rejected execution purity and existing Directa regression                    |
| TypeScript API/client                                                 | Both application projects passed; API repeated after final parser review                                                        |
| Localized catalogs                                                    | 14 valid catalogs; 64 IBKR IDs, including 19 additions translated in all 13 target languages                                    |
| English/Italian builds                                                | English and Italian development builds passed, one worker                                                                       |
| Lint                                                                  | Initial run found one optional-chain style error; corrected; affected api/client/common/ui passed, final commit checks enforced |
| Formatting/diff/hooks                                                 | Formatting and diff passed; normal pre-commit hooks required on all three commits                                               |

Tests run sequentially with Node 22.23.5, 3 GB Node heap and one Angular build worker. PostgreSQL 16 uses only the task-owned `ng-ibkr-phase15-pg` container, loopback 55449, database `cash_test_ibkr_phase15`. Existing development PostgreSQL/Redis and application databases are untouched. Schema push applies the unchanged repository schema only to this empty scratch database. The integration test snapshots activities, cash, balances, account/settings/state, profiles and provenance, including the extended profile. No new financial rows appear after preview or blocked execution. The task-owned database/container is removed after qualification. Vendor Nx/Jest and Sass deprecations remain baseline warnings; the Italian build also reports the pre-existing missing translation for Unsupported Ghostfolio backup format. No failing or skipped selected tests remain. Full repository CI is outside this targeted qualification.

Commands from the historical record below remain applicable; replace the scratch database name with `cash_test_ibkr_phase15`. Unit and integration suites use `--runInBand`, affected lint uses `--parallel=1`, builds use `NG_BUILD_MAX_WORKERS=1`. Hooks run normally and are never bypassed.

## Actual public-export regression

External CC0 checkout `wrench7/broker-export-formats` at `39660291dd9677c8638a13b728281995489e84c5`, read from `/tmp/ng-broker-export-formats-analysis`. No CSV or personal history is copied into this repository.

| File       | SHA-256                                                          | Current result                                                                                                                      |
| ---------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| flex.csv   | 1256be47aae2a50a1f0767a6d01ee3757ff2ea750874ad111a95ec66ae5c4ebc | Recognized, Incompatible; 3 financial rows: 0 supported, 1 unsupported corporate event, 2 invalid trades; STFU is separate evidence |
| trades.csv | 8211f3fc3f1acc6b9cc329aff5164eb13bd00048a1ec8943cfe6abcdf9f21283 | Not Activity Flex; Incompatible; no normalized financial rows                                                                       |

The tool `scripts/qualify-ibkr-preview.ts` now asserts the pinned hashes, recognition, incompatibility, zero supported trades and separate STFU evidence. It prints capabilities/cash links as well. These exports do not qualify a positive full profile. The positive configured fixture, typed/observed aliases, multi-instrument/currency cases and invalid variants are synthetic and privacy-safe.

## Limitations, evidence still needed and Phase 2 verdict

**NOT READY for financial persistence.** Preview behavior and its safety boundary are qualified by automated tests. Exact full-profile CSV serialization and real-world reconciliation are not qualified by a complete configured portal export. This distinction is deliberate; synthetic passing tests are not a substitute for actual evidence.

Need anonymized exports with complete query settings/period: documented TradeID, actual security-section code/columns, account/base and multiple source currencies, split executions and order grouping, cash/ledger TradeID relationships, per-currency total vs security/commodity controls, dividends/withholding/interest, FX pairs, transfers, cancellations/corrections and overlapping reexports. Need a positive ordinary buy/sell sample with source commissions/taxes/net and settlement; the current public BookTrade/options sample cannot supply that proof.

Phase 2 additionally needs explicit approval, a source-account/currency-subaccount policy, settlement vs trade-date accounting, FX-leg linking with historical source rates, coverage checkpoints and explainable cash reconciliation, durable ID namespaces and correction/reimport/restore semantics. Separate accounts per currency alone do not preserve source identity, neutral transfers, portfolio performance or deduplication. Do not remove the preview guards as a shortcut.

## Historical record

The following Phase 1 results describe its earlier implementation, counts and stricter profile. They are retained as history; the Phase 1.5 rules and results above take precedence.

# Historical Phase 1 validation (superseded profile rules)

Baseline: integration/ghostfolio-all-pr at 604d05a4c346e97c156cd9976961e3166a9410a0. Validation date: 2026-11-29. Local development only; no push, upstream PR change or release publication.

## Delivered scope

Experimental, read-only Activity Flex profile/parser, shared normalized report model, preliminary ISIN-based instrument verification and an IBKR branch of the existing source-selection dialog. No persistence, schema, migrations or Cash Management implementation changes. The preimplementation comparative analysis is retained and linked to the implemented Phase 1 guide.

IBKR execution is rejected at both controller and service boundaries. A Flex file disguised as Directa is also rejected before any financial dependency is accessed. The IBKR response has no executable digest or planned legacy write operations. The dialog offers file selection, preview refresh, paged inspection and cancellation; no account creation, destination selection, import confirmation or commit action.

## Passing checks

| Check                     | Result                             | Coverage                                                                                                                                                           |
| ------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Targeted API suites       | 6 suites, 78 tests passed          | Parser/profile/classification, preview identity/write isolation, controller access/execution guard, Directa parsing/costs and existing listing resolver            |
| Angular suites            | 2 suites, 17 tests passed          | Existing Directa dialog and IBKR preview, incompatible reports, UTF-8/size validation, no persistence UI/API requests, close-before-decode and escaped source text |
| PostgreSQL integration    | 1 suite, 17 tests passed, no skips | Existing Directa persistence/reimport/rollback/concurrency/restore, plus IBKR preview/rejected execution purity with the real temporary catalog and resolver       |
| API and client TypeScript | Both passed                        | tsc --noEmit on both application projects                                                                                                                          |
| Lint                      | api, client, common, ui passed     | Sequential affected lint, quiet mode; unchanged dependency results reused from cache                                                                               |
| Formatting and diff       | Passed                             | Changed/new supported file formatting, Nx format check and git diff --check                                                                                        |
| Catalogs                  | 14 valid catalogs, 45 new IDs each | English plus all 13 configured translations; unique IDs, source parity, nonempty translated targets and placeholders                                               |
| Localized builds          | Italian and English passed         | One worker, 3 GB Node heap, sequential execution                                                                                                                   |

The PostgreSQL test database was created in a separately named disposable container on loopback port 55449, database cash_test_ibkr_phase1. The existing development PostgreSQL and Redis containers and application databases were not used or altered. Schema push targeted only this empty disposable database; no schema/migration files were changed. The test compares activities, cash, balances, account records/settings/state, profiles and broker provenance before and after preview and refused execution. It obtains verified synthetic listing evidence using the existing resolver without creating a profile.

Relevant commands:

```sh
NX_DAEMON=false NODE_OPTIONS=--max-old-space-size=3072 npx nx test api --runInBand --testPathPatterns='ibkr-flex|broker-import.controller|directa.adapter|cost-association|broker-instrument-resolver.service' --skip-nx-cache
NX_DAEMON=false NODE_OPTIONS=--max-old-space-size=3072 npx nx test client --runInBand --testPathPatterns='broker-import-dialog|ibkr-flex-preview' --skip-nx-cache
# Supply only a disposable cash_test_ URL to both variables:
CASH_TEST_DATABASE_URL="$TEST_URL" DATABASE_URL="$TEST_URL" NX_DAEMON=false npx nx test api --runInBand --testFile=broker-import.integration.spec.ts --skip-nx-cache
npx tsc --noEmit -p apps/api/tsconfig.app.json
npx tsc --noEmit -p apps/client/tsconfig.app.json
NX_DAEMON=false npx nx affected --target=lint --uncommitted --parallel=1 --quiet
npx nx format:check --uncommitted
python3 scripts/test-ibkr-preview-i18n.py
NG_BUILD_MAX_WORKERS=1 NODE_OPTIONS=--max-old-space-size=3072 NX_DAEMON=false npx nx build client --configuration=development-it --skip-nx-cache
NG_BUILD_MAX_WORKERS=1 NODE_OPTIONS=--max-old-space-size=3072 NX_DAEMON=false npx nx build client --configuration=development-en --skip-nx-cache
```

## Qualification against the actual public files

External checkout: wrench7/broker-export-formats, CC0, commit 39660291dd9677c8638a13b728281995489e84c5. Both CSV contents were read; neither was copied into the application or treated as a positive ordinary-trade fixture.

| File                                                                                 | Recognition and outcome                                                                                                                   | Counts                                                                                             |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| flex.csv, SHA-256 1256be47aae2a50a1f0767a6d01ee3757ff2ea750874ad111a95ec66ae5c4ebc   | Activity Flex recognized; INCOMPATIBLE because mandatory account identity is absent, alongside missing fields/coverage and lifecycle rows | 4 data operations: 0 supported, 2 unsupported, 2 invalid; STFU 1, TRNT 2, CORP 1; ACCT/CRTT absent |
| trades.csv, SHA-256 8211f3fc3f1acc6b9cc329aff5164eb13bd00048a1ec8943cfe6abcdf9f21283 | Not Activity Flex; INCOMPATIBLE; no section markers or reliable configured profile                                                        | 0 normalized operations; no fabricated currency or inferred import                                 |

The positive ordinary Equity/ETF paths are tested with explicitly synthetic data. A complete real-world positive IBKR export has not been supplied or qualified. Public negative examples are not made compatible by filling missing values.

Identity results exercised: one verified listing with real read-only catalog queries/synthetic independent evidence; multiple verified alternatives without selection; Conid/ticker-only insufficient evidence; invalid identifiers; provider failure; market/currency conflicts; unsupported instruments excluded from discovery. No claim is made that every IBKR instrument can be resolved.

## Limits and warnings

The preview does not certify complete positions, account history, balances or cash reconciliation. Gross/net source-versus-derived origin is explicit; missing values remain null, not zero. Five currency roles are separate; EUR/USD are retained without conversion and different-currency costs are blocked. BookTrade, options/lifecycles, short/buy-to-cover, transfers, cash and corporate actions remain outside accounting scope.

Directa parser, cost-association rules, financial writer body, Cash Management implementation, Prisma schema/migrations and release workflows are unchanged. Only the broker entry dispatch/DTO/report types and read-only resolver hint signature were extended.

Baseline warnings remain: Nx executor deprecation, ts-jest metadata configuration, Sass deprecations and the existing Italian missing translation for Unsupported Ghostfolio backup format. No new IBKR translation warnings were emitted. No full backend suite, production deployment or manual browser acceptance is claimed. UI structure/behavior is covered by Angular DOM tests; the guide describes the preview rather than presenting personal-data screenshots.

Phase 2 requires explicit approval, complete positive Flex samples, native-ID/alias qualification across formats and query configurations, a per-currency destination strategy, historical date/cash policy, restore/dedup design and financial reconciliation. Removing the preview guard alone is not sufficient.

## File inventory

- `apps/api/src/app/endpoints/import/broker-import.controller.spec.ts`
- `apps/api/src/app/endpoints/import/broker-import.controller.ts`
- `apps/api/src/services/import/broker/broker-adapter.ts`
- `apps/api/src/services/import/broker/broker-import.dto.ts`
- `apps/api/src/services/import/broker/broker-import.integration.spec.ts`
- `apps/api/src/services/import/broker/broker-import.service.ts`
- `apps/api/src/services/import/broker/broker-instrument-resolver.service.ts`
- `apps/api/src/services/import/import.module.ts`
- `apps/client/src/app/components/broker-import-dialog/broker-import-dialog.component.spec.ts`
- `apps/client/src/app/components/broker-import-dialog/broker-import-dialog.component.ts`
- `apps/client/src/app/components/broker-import-dialog/broker-import-dialog.html`
- `apps/client/src/app/components/user-account-settings/user-account-settings.component.ts`
- `apps/client/src/app/components/user-account-settings/user-account-settings.html`
- `apps/client/src/locales/messages.ca.xlf`
- `apps/client/src/locales/messages.de.xlf`
- `apps/client/src/locales/messages.es.xlf`
- `apps/client/src/locales/messages.fr.xlf`
- `apps/client/src/locales/messages.it.xlf`
- `apps/client/src/locales/messages.ja.xlf`
- `apps/client/src/locales/messages.ko.xlf`
- `apps/client/src/locales/messages.nl.xlf`
- `apps/client/src/locales/messages.pl.xlf`
- `apps/client/src/locales/messages.pt.xlf`
- `apps/client/src/locales/messages.tr.xlf`
- `apps/client/src/locales/messages.uk.xlf`
- `apps/client/src/locales/messages.xlf`
- `apps/client/src/locales/messages.zh.xlf`
- `libs/common/src/lib/interfaces/broker-import.interface.ts`
- `apps/api/src/services/import/broker/__fixtures__/ibkr-flex.synthetic.ts`
- `apps/api/src/services/import/broker/ibkr-flex-preview.service.spec.ts`
- `apps/api/src/services/import/broker/ibkr-flex-preview.service.ts`
- `apps/api/src/services/import/broker/ibkr-flex.adapter.spec.ts`
- `apps/api/src/services/import/broker/ibkr-flex.adapter.ts`
- `apps/client/src/app/components/broker-import-dialog/ibkr-flex-preview.component.spec.ts`
- `apps/client/src/app/components/broker-import-dialog/ibkr-flex-preview.component.ts`
- `apps/client/src/app/components/broker-import-dialog/ibkr-flex-preview.html`
- `apps/client/src/app/components/broker-import-dialog/ibkr-flex-preview.messages.ts`
- `docs/ng-broker-import-ibkr-tastytrade-analysis.md`
- `docs/ng-ibkr-flex-import.md`
- `libs/common/src/lib/interfaces/broker-report.interface.ts`
- `scripts/qualify-ibkr-preview.ts`
- `scripts/test-ibkr-preview-i18n.py`
- `docs/ng-ibkr-flex-validation.md`

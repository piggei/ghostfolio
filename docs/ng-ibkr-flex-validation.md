# IBKR Activity Flex Phase 1 — Validation report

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

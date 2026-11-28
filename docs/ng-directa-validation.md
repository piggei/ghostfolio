# Directa import validation

Validated locally on the NG integration branch with Node 22.23.5 and an isolated PostgreSQL 15 database. The database used the required disposable `cash_test_` prefix. Production/development portfolio databases were not migrated or imported into. Git hooks remain enabled. No push or publication was performed.

## Passing checks

| Check                                                                         | Result                                                |
| ----------------------------------------------------------------------------- | ----------------------------------------------------- |
| Directa parser, authorization and PostgreSQL import/export/restore tests, UTC | 3 suites, 34 tests passed, none skipped               |
| Same Directa checks, Europe/Rome                                              | 3 suites, 34 tests passed, none skipped               |
| Relevant API regression run, Europe/Rome                                      | 10 suites, 125 tests passed; security snapshot passed |
| Settings, Directa dialog and existing JSON restore UI                         | 3 suites, 25 tests passed                             |
| Existing PostgreSQL cash gate, UTC                                            | 5 suites, 143 tests passed, none skipped              |
| Existing PostgreSQL cash gate, Europe/Rome                                    | 5 suites, 143 tests passed, none skipped              |
| Production API build                                                          | Passed                                                |
| Production client build, English and Italian                                  | Passed                                                |
| Affected-project lint, quiet/errors gate                                      | Passed                                                |
| Formatting and whitespace                                                     | Verified by the enabled commit hooks                  |

The security snapshot adds only the two new broker routes. Both require authentication, activity-creation permission, account-update permission and portfolio-read scopes. Restricted/impersonated profiles and the standard distribution are rejected by the broker controller.

## Private input verification

The private CSV was read locally by the adapter without any financial database writes: 356 rows, no unknown operation types and 356 distinct source identities. Of those identities, 172 use the order reference because Directa omits the trade/component protocol. There are 229 operation/settlement date differences, requiring the explicit date-policy choice. All twelve columns and all 356 records match the XLSX after normalizing Excel dates and numeric cells. XLSX provides no additional data for this sample. No source account identifier, bank description, real financial amount or original file was added to the repository or fixtures.

## Financial and persistence coverage

Synthetic fixtures cover signed EUR amounts, Italian decimals/BOM, order-based and protocol-based identity, commissions, dividends/withholding, ETF-sale tax, standalone Tobin tax, stamp duty, deposits and complete cash reconciliation. Tests prove that preview leaves existing state and balance values unchanged; linked costs are written once; repeated/overlapping files are idempotent; distinct executions remain distinct; corrected records and identity-format changes are blocked; edited financial outputs are detected; unconfirmed overdrafts roll back; competing commits cannot double book; and account ownership/managed-history boundaries are protected.

The round-trip test uses the actual NG export service, serializes the result as JSON, validates it through the restore endpoint DTO, restores into another user's new account and re-previews the original statement. Activity IDs are remapped and all rows remain duplicates. New unverified listings do not create profiles during preview. Existing manual cash with uncertain source identity is not silently duplicated.

## Known limits and checks not run

This is the EUR, operation-date adapter described in [the implementation guide](ng-directa-import.md). Missing FX legs, unidentified instruments, ambiguous/multiple executions without unique identity, positive cost corrections, costs on a different operation date and late costs on an already imported activity remain blocked. New stocks without an established ISIN listing require prior instrument setup; new ETF listings require successful external listing verification. Dividend quantities are not invented: one income unit represents the gross dividend amount. Standalone fiscal cash expenses are retained as such, not converted into fees or invented security orders.

No full repository CI run, browser/manual functional acceptance, multi-architecture Docker publication or live broker/network end-to-end qualification was performed. External listing verification is mocked in automated tests; the private file check covers parsing and structural completeness, not a live import into a user's account. Production builds can emit translation-fallback warnings for detailed dialog diagnostics outside Italian. Both source-menu entries have explicit translations in all thirteen supported non-English locales, verified by tests. The additive provenance-table migration was applied only to the disposable test database and must be deployed with the application through the normal release process.

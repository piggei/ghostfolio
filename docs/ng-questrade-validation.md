# Questrade Q07-D1 Qualification

> **Historical qualification report:** this document describes the
> initial read-only preview checkpoint. Subsequent Ghostfolio-NG
> versions include transactional execution for supported operations.
> See the [current Questrade import guide](ng-questrade-import.md).

## Qualified checkpoint

- Branch: `feat/questrade-import-ng`
- Baseline: `473fd3560104aa6d4f66800c90b463db10ec1c99`
- Ghostfolio-NG version: 3.105.0
- Node.js: 22.24.0
- Qualification date: 2026-12-20

## Scope

This checkpoint covers Q01 through Q07-D1, including the
preparatory execution and backup provenance components.

It does not qualify financial persistence or final import execution.

## Automated qualification

| Gate                                  |  Result |
| ------------------------------------- | ------: |
| QT-01–03 backend UTC                  | 290/290 |
| QT-01–03 backend Europe/Rome          | 290/290 |
| QT-01–03 client                       |   62/62 |
| QT-01–03 actual PostgreSQL            |     5/5 |
| Subsequent resolver regressions       | 142/142 |
| QT-04–08 backend UTC                  | 102/102 |
| QT-04–08 backend Europe/Rome          | 102/102 |
| QT-04–08 client                       |   63/63 |
| QT-06.1 client                        |   64/64 |
| QT-06.1 final component tests         |   24/24 |
| Final actual PostgreSQL qualification |     5/5 |

These gates were executed against successive source revisions.
Test cases overlap and must not be interpreted as distinct tests.

## Static validation

- Formatting checks passed.
- Typed ESLint checks passed for the qualified scope.
- API application and API test typechecks passed.
- Client application typecheck passed.
- Localization audit passed.
- Source integrity and Git diff checks passed.

Non-blocking lint warnings remain.

The global client test typecheck had 102 pre-existing diagnostics
in the earlier Q07-D1 baseline comparison. No additional diagnostics
were identified in that comparison.

## Production builds

The API production build passed.

All 14 final localized Angular builds passed:

    en it ca de es fr ja ko nl pl pt tr uk zh

The final client-only locale correction preserved the qualified
API artifact.

## Actual Yahoo Finance provider

| Symbol | Currency | Exchange | Asset subclass |
| ------ | -------- | -------- | -------------- |
| XIC.TO | CAD      | TOR      | ETF            |
| MSFT   | USD      | NMS      | STOCK          |

Search and listing quote retrieval succeeded using the actual
Ghostfolio Yahoo Finance service and public ticker queries.

The provider diagnostic used an empty property lookup fixture
and did not access a database.

## Browser financial qualification

A synthetic five-row Questrade report was evaluated through the
running application and actual REST preview endpoint.

| Metric              |     CAD |     USD |
| ------------------- | ------: | ------: |
| Source operations   |       4 |       1 |
| Gross amount        | -437.00 | -820.00 |
| Commission cost     |    0.00 |    4.95 |
| Observed net        | -437.00 | -824.95 |
| Candidate net       | -437.00 | -824.95 |
| Net to import       | -437.00 | -824.95 |
| Unreconciled amount |    0.00 |    0.00 |
| Conflicting amount  |    0.00 |    0.00 |

Desktop acceptance confirmed the account selection workflow,
financial reconciliation, incompatible-account diagnostics,
compact presentation, selected file name and Italian decimal format.

The final import action remained disabled.

## PostgreSQL and financial integrity

Final REST qualification passed all five actual PostgreSQL tests.

The isolated runtime database was fingerprinted before and after
the final browser acceptance.

- Public tables checked: 25.
- Public tables unchanged: 25.
- Activities: 0.
- Cash events: 0.
- Broker import records: 0.
- CAD opening balance: 0.
- USD opening balance: 0.
- CAD cash ledger revision: 1.
- USD cash ledger revision: 1.

The database fingerprints establish that persisted table contents
remained unchanged during the observed acceptance interval.

The separate read-only REST qualification provides additional
evidence of the database access restrictions.

## Corrective increments

- QT-01: progressive preview evidence lifetime.
- QT-02: temporary lookup versus candidate limits.
- QT-03: isolated audit database validation.
- QT-04: incompatible-account diagnostics.
- QT-05: compact responsive reconciliation.
- QT-06: exact localized monetary display.
- QT-06.1: user number-format preference.
- QT-07: financial terminology.
- QT-08: selected CSV file name.

## Limitations

Manual mobile and dark-theme acceptance were not separately
documented. Automated component tests cover light and dark hosts.

The actual provider qualification covers the two reference listings
and does not establish universal Yahoo Finance availability.

Financial persistence, balance projection, atomic execution,
actual backup restoration and final import execution remain
outside the qualified scope.

No upstream pull request or public release is implied by this
checkpoint.

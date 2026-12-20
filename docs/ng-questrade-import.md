# Questrade Account Activity Import

## Status

Q07-D1 provides a read-only preview of Questrade account activity
CSV reports in Ghostfolio-NG.

The preview is implemented and qualified. Financial execution,
transactional persistence and balance projection are not enabled.

## Supported workflow

1. Select the Questrade account activity CSV report.
2. Review the parsed source accounts and currencies.
3. Select a source account and currency group.
4. Select a compatible destination account.
5. Accept trade-date cash accounting.
6. Resolve and confirm instrument listings.
7. Review financial reconciliation and original row diagnostics.

The import action remains disabled.

## Account compatibility

The qualified preview supports CAD and USD source groups.

Destination accounts must have the same currency as the selected
source group and an initialized cash ledger in that currency.

Incompatible accounts are displayed with an explicit reason and
cannot be selected.

## Architecture

The implementation separates:

- CSV parsing and normalization.
- Row identity and duplicate detection.
- Instrument listing resolution.
- Preview coordination.
- Financial planning.
- Reconciliation against existing records.
- Execution coordination contracts.
- Backup provenance validation.
- REST validation and public response projection.
- Angular presentation and HTTP transport.

The execution coordinator and provenance validator are preparatory
components. Their presence does not enable financial persistence.

## Row identity

Questrade reports do not provide a stable transaction identifier
suitable for the supported import workflow.

The implementation uses deterministic row-derived identity rather
than the file name, complete file hash or physical row position
as the transaction identity.

Changes to previously exported transaction contents are not
automatically interpreted as amendments to existing transactions.

## Instrument resolution

The preview uses the existing Yahoo Finance provider and requires
listing confirmation where appropriate.

Resolution is progressive and bounded. Continuation state is
associated with the authenticated user and the selected report,
source group and destination account.

Temporary lookup limits are distinguished from excessive
candidate counts.

Preview evidence is not sufficient authorization for a future
financial execution. Execution-time validation remains required.

## Financial semantics

Source gross amounts, commissions and net amounts are preserved
and reconciled using exact decimal arithmetic.

The original trade and settlement dates remain available.
Trade-date cash accounting requires explicit acceptance.

The UI localizes monetary amounts according to user preferences
without converting exact decimal strings to binary floating-point
numbers for display.

## REST and security

The dedicated preview endpoint is:

    POST /api/v1/import/broker/questrade/preview

The endpoint uses authenticated user context, authorization checks,
bounded input validation and explicit public response projection.

Account ownership is enforced on the server.

Database reconciliation uses read-only PostgreSQL transactions.

The preview does not create activities, cash events, broker import
records or persisted instrument profiles.

## Localization

The preview is localized in all 14 supported application languages.

The UI includes incompatible-account diagnostics, compact financial
reconciliation, original row diagnostics and the selected file name.

## Remaining implementation

- Integration with the current Ghostfolio-NG baseline.
- Atomic financial writer.
- Transactional instrument profile and provenance persistence.
- Execution-time revalidation and concurrency protection.
- Actual backup and restore integration.
- Final import action and execution response.
- Financial end-to-end qualification.

See `ng-questrade-validation.md` for qualification evidence and
known limitations.

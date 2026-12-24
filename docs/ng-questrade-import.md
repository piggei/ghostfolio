# Questrade Account Activity Import

## Status

Ghostfolio-NG supports transactional CSV imports from supported
Questrade Account Activity reports.

The import workflow includes preview, instrument verification,
financial reconciliation, cash balance projection, explicit
confirmation and atomic persistence.

The supported execution scope is limited to qualified buy and sell
operations. Other source activity types must not be interpreted
as supported financial transactions.

## Supported workflow

1. Export an Account Activity CSV report from Questrade.
2. Open Settings and the three-dot menu next to Import Data.
3. Select Import from Questrade and upload the CSV report.
4. Review the parsed source accounts and currency groups.
5. Select a CAD or USD source account and currency group.
6. Select a compatible destination account.
7. Explicitly accept trade-date cash accounting.
8. Resolve and confirm instrument listings where required.
9. Review original rows, financial reconciliation, duplicate
   diagnostics, blocking conditions and cash balance projection.
10. Explicitly confirm a negative balance when required.
11. Confirm the import when execution is available.

Previewing a report does not save financial transactions.

## Account compatibility

The supported execution currencies are CAD and USD.

The destination account must have the same currency as the selected
source group and an initialized cash ledger in that currency.

Importing a currency group does not perform currency conversion.
Incompatible accounts are displayed with an explicit reason and
cannot be selected.

Cash Management must already be configured on the destination
account. Review the opening cash position independently.

## Supported operations and limitations

The financial planner supports validated BUY and SELL operations.

Source gross amounts, commissions and net amounts must reconcile
with the supported transaction model. Unsupported activity types,
unresolved instruments and conflicting records require review.

Do not assume that dividends, transfers, currency conversions,
corporate actions or other statement entries can be imported
automatically.

A successful reconciliation of the supported rows does not establish
that the report represents the complete account history.

## Instrument resolution

The importer uses the existing Yahoo Finance provider and requires
listing confirmation where appropriate.

Resolution is progressive and bounded. Continuation state is
associated with the authenticated user and the selected report,
source group and destination account.

Temporary lookup limits are distinguished from excessive candidate
counts. Unverified instruments are not silently accepted.

Execution revalidates the financial plan and relevant instrument
evidence. Preview evidence alone does not authorize persistence.

## Financial semantics

Source gross amounts, commissions and net amounts are preserved
and reconciled using exact decimal arithmetic.

The original trade and settlement dates remain available.
Trade-date cash accounting requires explicit acceptance.

The preview shows the projected cash balance and minimum balance.
A negative balance requiring confirmation must be explicitly
accepted for the current execution plan.

The UI localizes monetary amounts according to user preferences
without converting exact decimal strings to binary floating-point
numbers for display.

## Duplicate detection and provenance

Questrade reports do not provide a stable transaction identifier
suitable for the supported import workflow.

The implementation uses deterministic row-derived identity rather
than the file name, complete file hash or physical row position
as the transaction identity.

Persistent provenance supports duplicate detection and replay
protection across repeated imports.

Changes to previously exported transaction contents are not
automatically interpreted as amendments to existing transactions.

## Transactional execution

Only explicitly confirmed and validated operations are eligible
for execution.

Financial activities, linked cash movements and broker import
provenance are persisted within the transactional execution
boundary. A persistence failure rolls back the financial batch.

Execution is tied to the validated plan digest. If relevant
conditions change, review a new preview before confirming again.

NG portfolio JSON backup and restoration preserve the associated
broker import provenance.

## REST and security

The dedicated endpoints are:

- `POST /api/v1/import/broker/questrade/preview`
- `POST /api/v1/import/broker/questrade/execute`

The endpoints use authenticated user context, authorization checks,
bounded input validation and explicit public response projection.

Account ownership is enforced on the server.

Preview database reconciliation uses read-only PostgreSQL
transactions. Execution requires explicit confirmation and
server-side revalidation.

## Qualification and provenance

The initial read-only preview qualification is documented in
[ng-questrade-validation.md](ng-questrade-validation.md).
That historical report does not describe the current execution scope.

Subsequent implementation milestones:

- [Integration with NG 3.107.0](https://github.com/piggei/ghostfolio/commit/f3131a550fff989c9391d6c4acc7c4a6337d64a5).
- [Transactional CSV execution](https://github.com/piggei/ghostfolio/commit/5118bda80c9ac7f43b775a90510cc695e3baa5cf).
- [CI contract reconciliation](https://github.com/piggei/ghostfolio/commit/959a644a46d5108ab6d3dc6c4ac1b3933fcd83eb).
- [Production translations](https://github.com/piggei/ghostfolio/commit/c82659932d357d8bb8111d5779ffe76145f2c377).

See the [Ghostfolio-NG feature overview](../README-NG.md)
for the current broker support inventory.

## Broker Import

### Directa — Full support

Ghostfolio-NG now supports importing transaction history from the supported Directa Movimenti CSV export. The extensible broker-import framework provides verified instrument matching, automatic fee and withholding-tax association when unambiguous, Cash Management integration, a guided preview with cash reconciliation and persistent duplicate protection. Imports require explicit confirmation and are saved atomically.

This first adapter requires an EUR source and account with Cash Management already enabled. Booking cash on the operation date requires consent; settlement dates are retained in provenance. Unverifiable instruments and unresolved associations remain blocked. Excel uploads and arbitrary historical export layouts are not supported.

Read **About → Ghostfolio-NG → Broker Import** in the application or the [Directa guide](https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-directa-import.md).

**[Proposed upstream in PR #8491](https://github.com/ghostfolio/ghostfolio/pull/8491)**: an upstream-compatible version has a reduced accounting scope and does not include NG's advanced Cash Management and tax integration. The proposal does not imply official support or acceptance by Ghostfolio.

### Questrade — Full CSV Import

Ghostfolio-NG now supports importing transaction history from Questrade Account Activity CSV exports.

The integration provides multi-currency support, instrument and listing verification, guided operation preview, financial reconciliation against Cash Management, explicit confirmation of negative cash balances, and transactional persistence of orders and cash movements.

Imports are protected by persistent provenance records, duplicate detection and replay protection. Financial operations, cash movements and import provenance are committed atomically, with rollback on failure. Portfolio backup and restoration preserve the associated broker-import provenance.

The preview identifies unresolved instruments, conflicting records and ambiguous financial conditions before execution. Only explicitly confirmed and fully validated operations are imported.

See the [Questrade import guide](https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-questrade-import.md) for supported CSV formats, configuration requirements and operational details.

### Interactive Brokers — Experimental Preview

Ghostfolio-NG introduces a read-only preview for Interactive Brokers Activity Flex CSV reports. It includes multi-section parsing, instrument and listing verification, multi-currency recognition, capability validation and cash reconciliation analysis.

**Preview only:** financial transactions cannot yet be imported or persisted. Real-world report qualification is still pending.

See the [IBKR Flex configuration guide](https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-ibkr-flex-import.md) and the [broker import discussion](https://github.com/ghostfolio/ghostfolio/discussions/6004) for configuration instructions, feedback and sample contributions.

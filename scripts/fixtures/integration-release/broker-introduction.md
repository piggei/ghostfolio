## Broker Import — Directa Support

Ghostfolio-NG now supports importing transaction history from the supported Directa Movimenti CSV export. The extensible broker-import framework provides verified instrument matching, automatic fee and withholding-tax association when unambiguous, Cash Management integration, a guided preview with cash reconciliation and persistent duplicate protection. Imports require explicit confirmation and are saved atomically.

This first adapter requires an EUR source and account with Cash Management already enabled. Booking cash on the operation date requires consent; settlement dates are retained in provenance. Unverifiable instruments and unresolved associations remain blocked. Excel uploads and arbitrary historical export layouts are not supported.

Read **About → Ghostfolio-NG → Broker Import** in the application or the [Directa guide](https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-directa-import.md).

**[Proposed upstream in PR #8491](https://github.com/ghostfolio/ghostfolio/pull/8491)**: an upstream-compatible version has a reduced accounting scope and does not include NG's advanced Cash Management and tax integration. The proposal does not imply official support or acceptance by Ghostfolio.

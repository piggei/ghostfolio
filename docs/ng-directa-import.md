# Broker import in Ghostfolio-NG: Directa

## Scope and user workflow

In Settings, the main **Import Data** button continues to open the existing Ghostfolio JSON restore. In NG, the adjacent vertical-ellipsis button offers **Import from Ghostfolio** and **Import from Directa**. Export and replacement keep their existing workflows. Both menu entries are translated in every supported locale; the new detailed dialog is translated into Italian and otherwise uses English where a translation is unavailable.

Directa accepts the UTF-8 movement CSV, including its source-account metadata and the twelve validated columns. The supplied CSV and XLSX have matching columns and record counts; XLSX is not accepted by this first adapter. The private source files are never copied into the repository or test fixtures. Only instrument identities are sent to external verification providers; account metadata and protocols are not sent.

Choose an existing account whose Cash Management has already been configured. This importer does not activate it or change opening balances, inclusion or automatic-update preferences. Review every preview, listing choice, cost association, source row and cash total. Confirm the operation-date policy and the final import explicitly. A new preview is required after any change. Negative balances need a separate explicit choice and another preview.

## Architecture and persistence

`BrokerAdapter` separates recognition and parsing from persistence. `DirectaAdapter` produces signed decimal source rows. `BrokerImportService` owns account association, instrument resolution, grouping, reconciliation, preview digests and provenance. Its registry can accept future broker adapters without replacing the accounting services.

One serializable transaction, with the canonical Cash Management account lock, writes orders, the corresponding cash movements, the existing cash projection and `BrokerImportRecord`. This additive table is an audit/deduplication index, not an accounting ledger. It preserves operation/settlement dates, currency, original monetary leg, source operation type, a broker-account/protocol identity hash, a normalized-content hash and a fingerprint of the resulting financial output. No raw bank export, beneficiary details or source-account name is stored. Existing orders and cash movements are never overwritten.

`CashManagementService.importBrokerBatch` reuses the existing normalizer, classification validation, cash calculator, overdraft confirmation, projection ownership checks and projection writer. A trade has one linked net cash movement; attached fees and taxes are not also written as manual charges. A deposit/withdrawal is external capital. Standalone tax and stamp-duty charges are classified as expenses in the cash ledger, retaining their original tax category in provenance and preview; they are not disguised as trading fees or invented financial orders.

Preview takes locks for consistency but performs no financial, profile, projection or audit writes. Network listing verification happens before financial locks. A digest binds the file, account state, existing orders, audit records, listings and choices. Concurrent writes or changed source data invalidate it. Failures roll back orders, cash, projection and audit together; the portfolio-change event is emitted only after commit.

## Financial rules and limits

- BUY/SELL gross amounts come from the signed cash consideration. Quantity is positive; price is derived from gross/quantity and must reproduce the statement at cent precision in the existing floating-point activity model.
- Directa dividend rows report zero share quantity. They become one income unit at the gross dividend amount, with a warning; historical holdings are not invented.
- Commission and ETF-sale tax attachment requires a unique compatible order reference, or an explicit compatible user association. Dividend withholding without an order reference requires an explicit association. Date coincidence alone never establishes identity. Attached costs must share the activity operation date and currency.
- Tobin tax and capital-gains withholding without an attributable order remain standalone cash tax expenses. Stamp duty is a standalone cash charge. Unknown operations, positive cost corrections, invalid signs or missing identifiers block the whole import.
- The current adapter supports EUR accounts and EUR statements with no foreign monetary leg. Other currencies are diagnosed and blocked; no FX rate is inferred. Precision and size are bounded (2 MB, 5,000 source rows).
- Existing non-manual listings are matched by a validated exact ISIN; multiple listings require an explicit Yahoo symbol choice. For a new ETF listing, the existing ISIN resolver and justETF listing verifier must establish the exact listing, and the quote must confirm its currency. New stocks without an already known ISIN listing, unavailable verification and ambiguous identities remain blocked. No ticker suffix is guessed, and no instrument whitelist is used.
- The cash ledger currently ties activity cash to the activity date. The user must explicitly accept **operation-date** booking. Settlement dates remain in provenance and are shown per source row, but are not settlement-based NAV accounting. Costs on different operation dates remain blocked.
- Reconciliation covers every source row per currency, separating planned, duplicate and unresolved cash. A zero difference does not override row errors. Unsupported zero-value rows also block import.
- Source identity uses broker + source-account identifier + protocol, scoped to the chosen destination account. For trade components where Directa omits the protocol, it uses the order reference and component role; an order with indistinguishable multiple executions is blocked instead of guessed. An export that changes an already imported execution from order-based identity to a new protocol (or vice versa) is blocked for manual reconciliation, rather than booked twice. The content hash excludes physical row position. Identical files, repeated rows and overlapping subsets are idempotent. Corrected protocols, edited/deleted outputs, orphan costs and ambiguous preexisting legacy activities are blocked. Distinct protocols remain distinct even with otherwise identical amounts. A newly arriving commission for an already imported activity requires manual reconciliation; the importer does not modify that old activity.
- These limits favor a blocked preview over an inferred financial transaction. An entire file must have a valid preview before any row is imported.

## Ghostfolio and NG backup compatibility

NG exports carry an additive `meta.distribution = GHOSTFOLIO_NG` and `formatVersion = 1`. Standard Ghostfolio backups remain accepted. Legacy NG recognition requires a structurally complete versioned cash ledger, not a single optional tax field. Unknown NG format versions are rejected. A legacy backup warning explains that unavailable provenance is not reconstructed.

Full NG account exports include broker provenance. Full restore validates its references and remaps order IDs inside the same transaction as activities and cash. Reimporting a Directa statement after restore remains idempotent. Filtered activity exports do not claim to carry a complete cash ledger/provenance. The generic activity-import endpoint rejects broker provenance and directs callers to full JSON restore instead of silently dropping it.

## Verification

Use anonymous fixtures under `services/import/broker/__fixtures__`. The opt-in broker PostgreSQL suite requires a disposable `CASH_TEST_DATABASE_URL` with a `cash_test_` database name. It covers preview purity, fees/taxes/net cash, overlapping imports, distinct similar trades, stale plans, output edits, unresolved identities, ownership, managed-account requirements, concurrent commits, overdraft rollback and export/restore provenance. Run it in UTC and Europe/Rome, followed by the existing cash gate and Ghostfolio import/restore regressions. UI tests cover mandatory preview, invalidation, UTF-8 rejection and post-commit refresh failure. No release workflow changes are needed.

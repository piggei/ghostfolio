# IBKR Activity Flex CSV — Experimental read-only preview

## Scope and safety boundary

Phase 1 lets an NG user open Settings → Import Data → the three-dot source menu → **Import from Interactive Brokers**, upload a CSV and inspect it. The main Ghostfolio import action and Directa workflow are preserved.

**Nothing is imported.** The IBKR dialog has no confirmation checkbox or import button. Both the controller and BrokerImportService reject IBKR execution requests independently. No destination account is required or created, Cash Management is not opened, and no activities, symbol profiles, balances, cash events, provenance or aliases are written. No schema or migration changes are included.

The feature is experimental. A structurally compatible profile is not proof of complete account history, supported positions, verified instrument identity, cash reconciliation or readiness for persistence. Every report has accountingCoverage=UNVERIFIED and mode=PREVIEW_ONLY; the legacy commit digest is empty.

## NG_IBKR_ACTIVITY_FLEX_V1 profile

Use an **Activity Flex Query**, CSV output, column headers and section codes/line descriptors. Select only execution-level trades, not order summaries, symbol summaries, closed lots or wash sales. Export one source account. Use period and date settings appropriate to the report, with yyyyMMdd dates and yyyyMMdd;HHmmss timestamps. Date-only yyyy-MM-dd is also accepted. Timestamp timezone is not inferred or converted.

Disable optional head/trailer records for this profile. CSV records may prefix fields as HEADER,TRNT / DATA,TRNT, or TRNT,HEADER / TRNT,DATA. Column order is mapped by names, not positions. Quoting, embedded commas/newlines and UTF-8 BOM are supported. Input must be UTF-8, below 2 MB, with at most 5,100 nonempty structural/data records, 256 columns per row and 1,000 characters per cell. Values remain strings; numeric fields accept signed decimal notation with a decimal point, no exponent or thousands separator, up to 12 decimal places and absolute value below 1e20.

A generic Trades CSV without section markers is incompatible, including the public trades.csv sample. No conversion or guessed currency is applied to make it acceptable.

### Sections and fields

| Section | Required profile fields                                                                                                                                                                                                                      | Treatment                                                                   |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| TRNT    | AssetClass, Symbol, TransactionID, CurrencyPrimary or Currency, TradeDate, TransactionType, Quantity, TradePrice, IBCommission, IBCommissionCurrency, Buy/Sell, Open/CloseIndicator, Notes/Codes, LevelOfDetail, Multiplier, Proceeds, Taxes | Execution normalization; at least one trade row required                    |
| ACCT    | AccountID or ClientAccountID, Currency                                                                                                                                                                                                       | Source identity/base-account currency; controls, never financial movements  |
| STFU    | Currency, Date, ActivityCode, Amount, TransactionID                                                                                                                                                                                          | Cash evidence remains unsupported for accounting; never added to trade cash |
| CRTT    | Currency, StartingCash, EndingCash                                                                                                                                                                                                           | Profile/control presence only; no balance certification or opening entry    |

Each trade must have an account ID, directly or unambiguously supplied by ACCT, and at least one instrument identifier, Conid or ISIN. Multiple source accounts are incompatible. Source account is not an NG destination account. Normalized spelling removes spaces, punctuation and case for matching fields; ClientAccountID aliases AccountID and CurrencyPrimary aliases Currency. Providing both aliases in one header is ambiguous and rejected, not silently prioritized.

Additional useful fields: ISIN, Conid, CUSIP, Description, ListingExchange or Exchange, IBOrderID, SubCategory, DateTime, SettleDate and/or SettleDateTarget, NetCash. An actual settlement date is distinguished from a target date. Missing dates remain null; operation date is never substituted for settlement date. NetCash can be preserved from source or derived only from known compatible components.

ACCT, STFU and CRTT are expected for the compatible profile; a TRNT-only report can remain inspectable but partial if its identity is sufficient. Missing fields and unknown sections are listed with source rows. ACCT/CRTT records are controls, not operations; CORP, CTRN, TRFR and unknown data sections remain visible as unsupported operations. STFU is a code observed in the public sample, associated with Statement of Funds by its fields; it is not assumed universal across every IBKR export configuration.

### Compatibility classifications

- **Compatible:** profile sections/fields and mandatory identity are present, with no detected structural, value or out-of-scope issues. Even a header-only cash section does not prove no cash movements occurred; coverage stays unverified.
- **Partial:** reliably parsed, but missing coverage sections/fields, containing unsupported operations, or requiring correction of value/currency/date fields. It remains inspectable.
- **Incompatible:** malformed quoting, data without a header, ambiguous/duplicate headers, changed schema within a section, unsupported structural records, missing TRNT, missing mandatory identity, multiple accounts, or repeated transaction IDs. Parsed reliable rows may still be inspected, but are never executable.

A missing column is not a zero. Repeated diagnostics are grouped by code, severity, section and fields, with physical source line numbers. Malformed quoted CSV is not normalized into apparently reliable activities. Unknown sections are not silently dropped.

## Normalized operations and financial limits

The generic report model is in libs/common/src/lib/interfaces/broker-report.interface.ts. It preserves broker/format/profile, source section/line, account, transaction/order IDs, instrument identifiers/type, symbol/exchange, source values, dates, signed and absolute quantity, price, commission/tax, five distinct currency roles, validation/identity status and diagnostic codes. Gross and net each carry SOURCE, DERIVED or UNKNOWN origin. No persistent alias mapping is created; preview line numbers are not durable economic IDs.

Recognized ordinary shapes:

- Equity/ETF with AssetClass STK or ETF, multiplier 1, TransactionType ExchTrade and LevelOfDetail EXECUTION.
- BUY with Open/CloseIndicator O and positive source quantity: long opening.
- SELL with indicator C and negative source quantity: long closing. This source classification does not independently establish opening holdings or complete position history.
- Optional SubCategory must be ETF, COMMON, STOCK or COMMONSTOCK. Other subcategories remain unsupported.
- Notes may be empty or P/O/C/FP. Lifecycle/correction flags and unknown notes are not treated as ordinary execution flags.

IBCommission and Taxes are preserved as signed source components, expected debit-or-zero for this subset. Gross can be derived as -signedQuantity × price only for multiplier 1. Known same-currency components can derive net = gross + commission + tax. Source gross and net are checked against these equations; inconsistent amounts or refunds require review. No fee is deducted twice. A derived amount remains visibly marked; it is not rewritten as a source amount.

Unsupported: options, BookTrade, exercises, assignments, expirations, short openings, buy-to-cover, crossing C;O, corporate actions, security transfers, FX, cash movements and unrecognized activity. They never become ordinary BUY/SELL merely due to quantity sign. Unsupported source values remain available for inspection. No cash totals across sections are summed, since TRNT and STFU can describe the same economic event.

## Currency behavior

Account/base currency comes only from account information. Trade and commission currencies come from their own fields. Cash currency is retained for cash records. Instrument/listing currency remains unknown unless a verified listing is selected. None of these is automatically substituted for another.

EUR and USD are both parsed; other three-letter currency codes are preserved without asserting accounting support. No current/historical FX requests are made by the IBKR preview and no conversion is performed. Different commission currency is retained and flagged; no mixed-currency net amount is derived. Source NetCash, if present, remains a source observation needing review, not proof of a cross-currency settlement.

Phase 2 should begin with explicitly chosen, already existing NG accounts per currency. That architecture, historical cash booking and multi-account FX require separate approval and are not implemented here.

## Preliminary instrument verification

IbkrFlexPreviewService calls the existing BrokerInstrumentResolver only for structurally supported operations with an ISIN. That resolver reads the existing catalog and public listing evidence; it does not write profiles or enqueue gathering. Its input was narrowed to generic ISIN/ticker/currency hints without changing Directa resolution behavior.

- **Verified:** a unique independently verified listing, automatically resolved by the existing resolver, matches the source ISIN, trade currency and source market when supplied. General market-code equivalents are normalized; no portfolio-specific mapping exists.
- **Multiple verified listings:** independent candidates exist, but no automatic choice is made.
- **Insufficient evidence:** Conid/ticker alone, missing/invalid ISIN, conflicting market/currency, missing evidence or provider failure. Conid is not converted into ISIN.
- **Unsupported instrument:** operation is outside the ordinary subset; no identity discovery is attempted for it.

Candidates are shown with market, currency and evidence sources. There is no persistent manual mapping or alias selection in Phase 1. Later Conid associations should be namespace/account/source-version aware, backed by verified security/listing evidence and audited aliases; never persist a ticker-only assertion as identity. Do not infer transaction-ID equivalence across Trades and Flex without overlapping reports.

## User interface

The dialog displays a permanent preview-only/incomplete-history notice, IBKR/Activity Flex identification, source accounts, profile compatibility, present/missing sections, operation counts and grouped diagnostics. Operations show kind, validation status, identity status, gross/net and amount origins. Expand a row to inspect source fields, signed quantities, cost components, identifiers and the separately reported currencies. Large previews show 100 operations per page.

All new text uses stable Angular i18n IDs with English sources and translations in all 13 configured non-English languages. Column names, broker/provider names, identifiers and verbatim source values remain source data, not untranslated diagnostic prose. No server English error strings are rendered as IBKR diagnostics.

## Fixtures, tests and public sample qualification

apps/api/src/services/import/broker/**fixtures**/ibkr-flex.synthetic.ts contains synthetic trades/account/transaction/order IDs. The HEADER/DATA layout follows the CC0 public example; no account/history from the sample is copied. API/parser tests cover positive Equity/ETF cases, partial/incompatible files, column reordering, quoted newlines, missing fields/identity/currency, duplicate execution IDs, preserved currencies, unsupported lifecycles, instrument discovery and persistence rejection. UI tests cover preview-only controls, direct API payloads, inspectable incompatible reports and escaped source text.

The PostgreSQL test in broker-import.integration.spec.ts uses a disposable cash_test_ database to compare activities, cash events, balances, account settings/state, profiles and provenance before/after IBKR preview and rejected execution. The real resolver reads the temporary catalog with synthetic independent public evidence. Existing Directa integration tests also run on that isolated database, not on production/development data.

The structural qualification tool reads an external checkout, never copies CSV into the repository:

```sh
TS_NODE_PROJECT=tsconfig.base.json TS_NODE_COMPILER_OPTIONS='{"module":"Node16","moduleResolution":"Node16"}' node -r ts-node/register/transpile-only scripts/qualify-ibkr-preview.ts /tmp/ng-broker-export-formats-analysis
```

Public reference: wrench7/broker-export-formats at 39660291dd9677c8638a13b728281995489e84c5. The supplied Flex has STFU/TRNT/CORP and no account: it is recognized but incompatible, with zero supported ordinary trades. The supplied Trades is not recognized as Activity Flex and remains incompatible. These are structural/negative qualification samples, not positive accounting acceptance fixtures.

## Known gaps and Phase 2 gate

No financial persistence, dedup store, manual alias mapping, account creation, balance reconciliation, history completeness certification, options, short/margin or corporate-action accounting. Header presence alone never verifies an account balance. DateTime timezone is preserved only as supplied text; this profile does not reconstruct missing timezone or intraday account cash order. Exports containing BOF/EOF or other trailer records need a later profile extension or reconfiguration; diagnostics explain the restriction.

Need additional anonymized complete Flex exports: ordinary buy/sell with currency/commission currency, structured security identity and market, account information, source IDs, exact cash/net, actual/target settlement and balances. Need paired overlapping Trades/Flex reports, multiple fills, cancellations/corrections and query variants before claiming durable dedup. Dividends/withholding, interest, transfers and both FX legs require separate accounting design and samples.

Phase 2 requires explicit approval after reviewing this preview, plus native-ID namespace/alias and restore strategy, a per-currency account model, historical settlement policy, cash reconciliation and tests on complete exports. Do not enable persistence by merely removing the preview-only guards.

## Official sources and audit

The supported profile is deliberately narrower than IBKR's configurable reporting capabilities. Consulted 29 November 2026:

- [IBKR Trades Flex fields and detail levels](https://www.ibkrguides.com/reportingreference/reportguide/tradesfq.htm).
- [IBKR CSV, section codes and delivery/general configuration](https://www.ibkrguides.com/reportingreference/reportguide/delivery%20configuration%20and%20general%20configuration.htm).
- [IBKR instrument information and identifiers](https://www.ibkrguides.com/reportingreference/reportguide/financialinstrumentinformationfq.htm).
- [Public CC0 structural samples](https://github.com/wrench7/broker-export-formats/tree/39660291dd9677c8638a13b728281995489e84c5).
- [NG comparative analysis](ng-broker-import-ibkr-tastytrade-analysis.md), retained as the preimplementation accounting audit.

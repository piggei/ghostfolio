# IBKR Activity Flex — Ghostfolio-NG Profile v1

Phase 1.5, verified 29 November 2026. **Preview only: nothing is saved.** The controller and service independently reject execution. No destination account, cash management, symbol-profile creation, aliases or historical FX conversion is enabled. `accountingCoverage=UNVERIFIED` remains true even when all five capabilities are available.

## Create and download the query

1. Open Client Portal → **Performance & Reports → Flex Queries**. The documented alternative navigation is **Reporting → Flex Queries**. Use **+** in Activity Flex Query, rather than Trade Confirmation Flex Query.
2. Name the saved query, for example `Ghostfolio NG Activity Flex v1`. Select one source account, with no consolidation of multiple accounts.
3. Open **Trades**, select execution detail, and select the ten required trade columns in the inventory below, Account ID, Trade ID, and the recommended identity/cost columns. Avoid order/symbol summaries, closed lots and wash-sale rows. Some accounts expose Transaction ID; it is supported separately, not treated as an alias for Trade ID.
4. For the extended profile, add **Account Information**, **Financial Instrument Information**, **Cash Transactions**, **Statement of Funds**, **Cash Report** and **Corporate Actions** with the fields below. Select per-currency detail; a converted base-currency summary cannot replace source-currency cash. Empty or absent sections do not establish absence of activity.
5. Select **CSV**, **Include Column Headers** and **Include Section Code and Line Descriptor**. Disable **Include Head and Trailer Records** for this NG profile. Choose dates `yyyyMMdd`, time `HHmmss`, separator `;`. NG also accepts hyphenated dates and colon times, preserving supplied timezone text without converting dates.
6. Choose a date range that covers the executions and their cash settlement. Record the query settings and period alongside the downloaded file. Use identical periods for cash controls; include From Date and To Date in Cash Report.
7. Continue/Create, save/OK, then use the saved query's run arrow, select the period and run it. Download the CSV. Do not use a generic Trades CSV or an Excel conversion. IBKR labels/menu placement may vary; the documented alternatives above are navigation alternatives, not inferred field aliases.
8. In NG open **Settings → Import Data → source menu → Import from Interactive Brokers**. Upload the UTF-8 CSV under 2 MB. Review each capability, source row, currency and warning. Refresh reruns the preview. There is no import action.

Creation procedure: [Client Portal Activity Flex](https://www.ibkrguides.com/clientportal/performanceandstatements/activityflex.htm), [official CSV download FAQ](https://www.interactivebrokers.com/support/faq/content/58445893), [run a saved query](https://www.ibkrguides.com/complianceportal/runaflexquery.htm).

## Evidence levels and exact inventory

The [field inventory](ng-ibkr-flex-profile-v1.md) lists UI labels, CSV spellings, evidence level, section codes, types, meaning, requirement, normalized targets, rules and primary sources. **D** means the UI field/code is documented; **O** means a spelling/code is observed in the pinned public CSV; **P** means the expected normalized spelling is supported and tested synthetically but still needs a complete Client Portal export to confirm serialization. D does not imply an actual CSV spelling was observed.

`CurrencyPrimary → Currency` is observed in the public Activity Flex. `ClientAccountID → AccountID` is a retained Phase 1 compatibility alias observed only in the separate public Trades CSV; its Activity Flex serialization is not yet verified. Other field matching removes punctuation/spaces and case. Duplicate canonical columns, including both members of an alias pair, are rejected. No `Price → TradePrice`, `Commission → IBCommission`, or `OrderID → IBOrderID` aliases are imported from the different Trade Confirmation report family.

Verified code table: ACCT (account), TRNT (trade-date transactions), CTRN (cash transactions), CRTT (trade-date cash report), CORP (corporate actions). TRNS and CRTS are settlement-date variants, outside this profile; they are never silently treated as TRNT/CRTT. STFU is observed in the public sample, but absent from the consulted official code table. Instrument metadata has no verified code in that table: NG recognizes its distinguishing field signature rather than inventing FINI/FINS. The synthetic META code is a test device, not an official code. Options section identifiers likewise remain unverified; unknown sections remain inspectable.

## Capability matrix

| Capability          | Available                                                                                                                                      | Partial / unavailable / invalid                                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TRADES              | Ordinary execution fields, account and native Trade ID or Transaction ID; supported numeric/date/currency values                               | Missing section unavailable; empty or incomplete section partial; unsafe supported row invalid; options/short/lifecycle rows partial                                   |
| INSTRUMENT_IDENTITY | Source ISIN with valid checksum and listing, optionally joined through exact Conid/ISIN metadata; API additionally requires a verified listing | Missing listing/ISIN partial; conflicting identifiers invalid; no ordinary trades unavailable                                                                          |
| CASH_TRANSACTIONS   | CTRN date/time, currency, amount and source Type                                                                                               | Missing section unavailable; empty/missing fields partial; malformed amount/date/currency invalid; source Type is retained, not certified as an NG accounting category |
| CASH_RECONCILIATION | Unique explicit Trade ID links, currency-compatible amounts, explicit same-period opening/closing balances, per-currency ledger arithmetic     | No ledger unavailable; missing IDs/controls/counterparts partial; duplicate/ambiguous counterparts, differing currencies or unexplained amounts invalid                |
| CORPORATE_ACTIONS   | CORP Type, Conid, Date/Time and Quantity detection fields                                                                                      | Missing section unavailable; missing fields or empty section partial; malformed structure invalid; availability does not mean accounting support                       |

Overall **Partial** remains useful. Missing cash or metadata never invalidates an otherwise useful trade-only preview. **Incompatible** means unreliable structure/configuration or ambiguous source account identity. Invalid individual capabilities remain visible. Available means the stated evidence check passed, not complete history or persistence readiness. Even with all capabilities available, unsupported financial activities keep the report partial.

## Parsing and financial boundaries

Papa Parse handles CSV quoting, commas/newlines and BOM, while NG checks HEADER/DATA relationships and physical line references. Both marker orders are accepted. Repeated headers may reorder fields or change optional columns; each DATA row uses its immediately preceding schema. Limits: 5,100 nonempty records, 256 columns and 1,000 characters per cell. Numeric strings use decimal points, no grouping or exponent, at most 12 decimal places, absolute value below 1e20. Invalid rows generate grouped diagnostics; source values are preserved.

Ordinary scope: STK/ETF, ExchTrade, EXECUTION, BUY/O with positive quantity, SELL/C with negative quantity. Optional multiplier, when supplied, must be one; quantity × price derives ordinary equity/ETF principal. Optional SubCategory must be ordinary stock/ETF. Lifecycle flags, BookTrade, corrections, shorts, options, FX, transfers and corporate actions never become ordinary trades through sign alone.

Commission, tax and settlement fields are optional for limited trade preview. Missing is unknown, never zero. Gross/net retain SOURCE/DERIVED/UNKNOWN origin. Net is derived only from all known compatible signed components. Different or missing commission currency is retained and warned; no mixed-currency net is derived. Source NetCash remains an observation. Taxes use the transaction currency documented for the trade cash components; their currency remains unknown if the tax value is missing. Execution exchange and listing exchange remain distinct.

## Identity evidence and bounded discovery

Financial-instrument rows are recognized by AssetClass, Symbol, Conid, ListingExchange and at least one of ISIN/SecurityID/FIGI/CUSIP, excluding trade/activity schemas. Join only by exact Conid or existing ISIN, never ticker. Validate ISIN and reject inconsistent ISIN, listing, asset class, FIGI or CUSIP. The originating section and physical line remain attached to the trade. Conid is a within-file join key, not a Ghostfolio listing proof; FIGI/CUSIP are preserved, not silently converted.

Before external discovery, the preview tries source ISIN/listing + an accessible catalog profile with matching ticker/currency + provider quote confirming symbol/market/currency. That route makes no published-listing search. Otherwise the established read-only resolver supplies independent evidence. At most 25 distinct ISIN/listing/symbol/currency groups are looked up sequentially; further rows remain visible with a lookup-limit warning. Existing provider calls use bounded candidate counts and eight-second request timeouts. No profiles or aliases are created. Multiple valid listings stay separate and unselected. Missing evidence and provider failures leave identity insufficient.

Future persistent aliases need a broker namespace, Conid, evidence/version, asset identity, provider symbol, listing MIC and currency, owner/access policy, validity dates, audit trail and conflict/revocation process. Account scope and instrument scope must be distinguished. This phase creates none.

## Read-only cash analysis

TRNT is financial activity. CTRN is a cash-effect representation, STFU ledger evidence, CRTT balance control; account/security rows are informational. Cash/control rows are not extra BUY/SELL operations. They remain expandable in the preview.

Only a unique account-scoped **Trade ID** can link TRNT/CTRN/STFU. Native Transaction IDs belong to their own section namespace. Equal dates/amounts, order IDs or identically named native IDs do not prove event identity. Duplicate ledger IDs and multiple linked fills stay ambiguous; no records are silently deleted. Cash records without explicit provable ledger links keep reconciliation partial. Dividends, withholding, interest and transfers are source types/evidence, not independently booked transactions.

Per-currency arithmetic compares CRTT starting + STFU amounts = ending over explicit From/To dates. Never add CTRN, TRNT and STFU representations together. Missing opening cash is not zero. Multiple balance rows/segments for one currency are ambiguous; base-currency summaries are not source-currency proof. STFU Balance is retained as source evidence, not certified as a rolling intraday balance because ordering is unverified. Differences, missing counterparts, currency conflicts and operation/settlement dates are diagnosed. Arithmetic agreement does not prove ledger completeness or historical coverage.

Account, listing, trade, commission, tax, cash and balance currencies stay separate. No historical or current FX conversion is performed. Separate NG accounts per currency may be a Phase 2 UI option, but cannot solve FX-leg pairing, internal-transfer classification, source-account continuity, performance neutrality, settlement cutoffs or durable deduplication. Phase 2 requires a source-account-to-currency-subaccount model, explicit linked FX legs and historical source rates, balance coverage checkpoints, namespace-aware native IDs, corrections/reimports/restore rules and financial acceptance tests.

## Qualification and next gate

See [validation report](ng-ibkr-flex-validation.md), synthetic fixtures and the external-sample qualification command there. Synthetic positive tests establish software behavior for the declared profile; they do not establish that every current portal configuration emits those exact CSV names/codes. The pinned public Flex is incomplete and stays incompatible. Need anonymized full configured exports, complete cash/metadata sections, multiple currencies and instruments, dividends/withholding, FX pairs, overlapping periods, cancellations and split fills.

**Phase 2 financial persistence is not ready and needs explicit approval.** No database/schema/workflow/Directa accounting changes are part of this phase.

# Activity Flex Profile v1 — official field audit

Audited 29 November 2026 against the [official Activity Flex index](https://www.ibkrguides.com/reportingreference/reportguide/activity%20flex%20query%20reference.htm) and linked field tables. This is the exact **NG-relevant selection**, not a reproduction of every vendor reporting field.

D = official UI label/code; O = literal CSV column/code observed in the pinned CC0 Flex; O-T = observed only in the separate public Trades CSV, not certified Activity Flex; P = supported expected spelling, tested synthetically, actual portal export still needed. A row's UI label is D unless explicitly marked otherwise; P is not a claim of observed serialization. R = necessary for the named capability; O in the requirement column = optional. IDs are opaque strings; decimals are signed source strings; dates/timestamps preserve source calendar context. All original fields remain in sourceValues. No column name is invented as a mandatory official field merely because the normalized model needs it.

Section codes come from [delivery/general configuration](https://www.ibkrguides.com/reportingreference/reportguide/delivery%20configuration%20and%20general%20configuration.htm). Section schemas and code availability are separate evidence. Reconciliation requirements are conservative NG checks, not claims that IBKR always exports the fields or links every cash event.

## Account Information

Section: **ACCT D**. [Official fields](https://www.ibkrguides.com/reportingreference/reportguide/account%20information%20activity%20flex.htm).

| Official label | CSV spelling / evidence                | Type     | Meaning                   | Requirement / applicable scope       | Normalized target                 | NG rule                                            |
| -------------- | -------------------------------------- | -------- | ------------------------- | ------------------------------------ | --------------------------------- | -------------------------------------------------- |
| Account ID     | AccountID P / ClientAccountID P legacy | ID       | source account            | R identity, may be on Trades instead | sourceAccounts/sourceAccount      | exactly one source account                         |
| Currency       | Currency P                             | currency | account base denomination | O trade preview; R base coverage     | accountCurrencies/accountCurrency | three letters; never substitute for trade currency |

## Trades

Section: **TRNT D**. [Official fields](https://www.ibkrguides.com/reportingreference/reportguide/tradesfq.htm).

| Official label                                        | CSV spelling / evidence                       | Type      | Meaning                         | Requirement / applicable scope                                | Normalized target       | NG rule                                                     |
| ----------------------------------------------------- | --------------------------------------------- | --------- | ------------------------------- | ------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------- |
| Account ID                                            | AccountID P / ClientAccountID O-T, P for Flex | ID        | account scope                   | R directly or ACCT                                            | sourceAccount           | single unambiguous account                                  |
| Asset Class                                           | AssetClass O                                  | enum      | instrument family               | R TRADES                                                      | instrumentType          | STK/ETF ordinary subset                                     |
| Symbol                                                | Symbol O                                      | text      | source symbol hint              | R TRADES                                                      | symbol                  | never identity proof alone                                  |
| Description                                           | Description O                                 | text      | source description              | O all                                                         | sourceValues            | verbatim, escaped UI                                        |
| Conid                                                 | Conid O                                       | ID        | IBKR instrument key             | O identity join                                               | conid                   | numeric if supplied, no listing proof                       |
| ISIN                                                  | ISIN P                                        | ID        | security identity               | R for current listing verification, may come from metadata    | isin                    | checksum, consistency                                       |
| FIGI                                                  | FIGI P                                        | ID        | additional identity evidence    | O identity                                                    | figi                    | preserve and compare; no automatic conversion               |
| CUSIP                                                 | CUSIP P                                       | ID        | additional identity evidence    | O identity                                                    | cusip                   | preserve; availability depends on subscription              |
| Security ID                                           | SecurityID P                                  | ID        | typed identifier                | O identity                                                    | isin/sourceValues       | ISIN only with explicit ISIN type                           |
| Security ID Type                                      | SecurityIDType P                              | enum      | identifier namespace            | R if using typed SecurityID                                   | sourceValues            | no inference from shape alone                               |
| ListingExchange                                       | ListingExchange P                             | market    | listing location                | R listing verification, may come from metadata                | exchange                | separate from execution exchange                            |
| Exchange                                              | Exchange P                                    | market    | execution location              | O trade                                                       | executionExchange       | never replace ListingExchange                               |
| Currency                                              | Currency P / CurrencyPrimary O                | currency  | trade denomination              | R TRADES                                                      | tradeCurrency           | three uppercase letters                                     |
| Trade ID                                              | TradeID P                                     | ID        | explicit cross-section link key | R for proven reconciliation; alternative native ID for TRADES | tradeId                 | account-scoped; not TransactionID alias                     |
| Transaction ID (not listed in consulted Trades table) | TransactionID O                               | ID        | observed native trade key       | alternative native ID for TRADES                              | transactionId           | separate namespace; no ledger identity inference            |
| IB Order ID                                           | IBOrderID O-T, P for Flex                     | ID        | order grouping                  | O trade                                                       | orderId                 | not execution dedup proof                                   |
| IB Execution ID                                       | IBExecutionID P                               | ID        | execution evidence              | O trade                                                       | sourceValues            | preserve; not substituted for native ID                     |
| Trade Date                                            | TradeDate O                                   | date      | execution day                   | R TRADES                                                      | operationDate           | valid calendar day                                          |
| Date/Time (not listed in consulted Trades table)      | DateTime O                                    | timestamp | execution local timestamp       | O trade                                                       | sourceValues            | validate clock/day; no timezone conversion                  |
| Settle Date Target                                    | SettleDateTarget P                            | date      | expected settlement             | O trade                                                       | settlementDate/TARGET   | not actual settlement                                       |
| Settle Date (not listed in consulted Trades table)    | SettleDate P unverified extension             | date      | source actual-settlement claim  | O trade                                                       | settlementDate/ACTUAL   | preserve separately; export verification needed             |
| Transaction Type                                      | TransactionType O                             | enum      | trade classification            | R TRADES                                                      | sourceValues/kind       | ExchTrade ordinary; BookTrade unsupported                   |
| Quantity                                              | Quantity O                                    | decimal   | signed units                    | R TRADES                                                      | signedQuantity/quantity | buy positive, sell negative                                 |
| Trade Price                                           | TradePrice O                                  | decimal   | unit execution price            | R TRADES                                                      | price                   | positive                                                    |
| Multiplier                                            | Multiplier O                                  | decimal   | contract multiplier             | O ordinary stocks/ETF                                         | sourceValues            | must equal one when supplied                                |
| Proceeds                                              | Proceeds P                                    | decimal   | signed principal                | O trade                                                       | gross SOURCE            | compare quantity/price; derive ordinary principal if absent |
| IB Commission                                         | IBCommission O                                | decimal   | signed trading cost             | O limited preview; R known net components                     | commission              | debit or zero for supported subset                          |
| IB Commission Currency                                | IBCommissionCurrency P                        | currency  | cost denomination               | R if comparing/deriving known commission                      | commissionCurrency      | no mixed-currency arithmetic                                |
| Taxes                                                 | Taxes P                                       | decimal   | signed transaction tax          | O limited preview; R known net components                     | tax/taxCurrency         | debit or zero; transaction currency                         |
| Net Cash                                              | NetCash P                                     | decimal   | signed observed net             | O trade                                                       | net SOURCE              | compare only with known compatible components               |
| Buy/Sell                                              | Buy/Sell O / BuySell P                        | enum      | execution side                  | R TRADES                                                      | kind                    | BUY/O or SELL/C only                                        |
| Open/Close Indicator                                  | OpenCloseIndicator O                          | enum      | position lifecycle              | R TRADES                                                      | sourceValues            | O long buy, C long sell; C;O unsupported                    |
| Notes/Codes                                           | Notes/Codes O                                 | text      | special-event flags             | O trade                                                       | sourceValues            | unknown/lifecycle codes unsupported                         |
| Level of Detail                                       | LevelOfDetail O                               | enum      | execution vs aggregation        | R TRADES                                                      | sourceValues            | EXECUTION only                                              |

## Financial Instrument Information

Section: **code unverified; schema recognition**. [Official fields](https://www.ibkrguides.com/reportingreference/reportguide/financialinstrumentinformationfq.htm).

| Official label   | CSV spelling / evidence | Type    | Meaning              | Requirement / applicable scope          | Normalized target          | NG rule                             |
| ---------------- | ----------------------- | ------- | -------------------- | --------------------------------------- | -------------------------- | ----------------------------------- |
| Asset Class      | AssetClass P            | enum    | instrument family    | R schema detection                      | instrumentType consistency | must agree with trade               |
| Symbol           | Symbol P                | text    | source symbol        | R schema detection                      | sourceValues               | never join on ticker alone          |
| Conid            | Conid P                 | ID      | within-file join     | R schema detection                      | instrumentEvidence         | exact Conid or existing ISIN join   |
| Listing Exchange | ListingExchange P       | market  | listing location     | R schema detection/current identity     | exchange                   | market consistency                  |
| ISIN             | ISIN P                  | ID      | security identity    | R current identity if absent from trade | isin                       | checksum and consistency            |
| Security ID      | SecurityID P            | ID      | typed identifier     | alternative schema identifier           | isin/sourceValues          | ISIN only if explicitly typed       |
| Security ID Type | SecurityIDType P        | enum    | identifier namespace | R typed-ID use                          | sourceValues               | preserve                            |
| FIGI             | FIGI P                  | ID      | additional evidence  | alternative schema identifier           | figi                       | consistency, no automatic mapping   |
| CUSIP            | CUSIP P                 | ID      | additional evidence  | alternative schema identifier           | cusip                      | subscription-dependent; consistency |
| Multiplier       | Multiplier P            | decimal | contract evidence    | O detection                             | sourceValues               | not a trade substitution            |
| Description      | Description P           | text    | human description    | O identity                              | sourceValues               | verbatim                            |
| Expiry           | Expiry P                | date    | derivative awareness | O unsupported products                  | sourceValues               | not ordinary-trade accounting       |
| Strike           | Strike P                | decimal | derivative awareness | O unsupported products                  | sourceValues               | preserve only                       |
| Type             | Type P                  | enum    | option put/call      | O unsupported products                  | sourceValues               | preserve only                       |

## Cash Transactions

Section: **CTRN D**. [Official fields](https://www.ibkrguides.com/reportingreference/reportguide/cash%20transactionsfq.htm).

| Official label | CSV spelling / evidence | Type      | Meaning                    | Requirement / applicable scope      | Normalized target          | NG rule                                     |
| -------------- | ----------------------- | --------- | -------------------------- | ----------------------------------- | -------------------------- | ------------------------------------------- |
| Account ID     | AccountID P             | ID        | cash account scope         | R explicit or single report account | evidence.sourceAccount     | no cross-account link                       |
| Currency       | Currency P              | currency  | cash denomination          | R CASH_TRANSACTIONS                 | evidence.currency          | three uppercase letters                     |
| Date/Time      | DateTime P              | timestamp | cash date                  | R CASH_TRANSACTIONS                 | evidence.date/sourceValues | valid day and clock                         |
| Amount         | Amount P                | decimal   | signed cash observation    | R CASH_TRANSACTIONS                 | evidence.amount            | no implicit zero                            |
| Type           | Type P                  | text      | source cash classification | R CASH_TRANSACTIONS                 | evidence.activityCode      | retain raw type; no invented universal enum |
| Trade ID       | TradeID P               | ID        | explicit relationship      | R proven ledger comparison          | evidence.tradeId           | unique account-scoped link only             |
| Code           | Code P                  | text      | source flags               | O cash                              | sourceValues               | no accounting inference                     |
| Conid          | Conid P                 | ID        | cash instrument reference  | O identity                          | sourceValues               | not trade creation                          |
| ISIN           | ISIN P                  | ID        | cash security reference    | O identity                          | sourceValues               | not automatic conversion                    |
| FIGI           | FIGI P                  | ID        | cash identity evidence     | O identity                          | sourceValues               | preserve                                    |
| CUSIP          | CUSIP P                 | ID        | cash identity evidence     | O identity                          | sourceValues               | preserve                                    |

## Statement of Funds

Section: **STFU O; official code unverified**. [Official fields](https://www.ibkrguides.com/reportingreference/reportguide/statement%20of%20fundsfq.htm).

| Official label       | CSV spelling / evidence        | Type     | Meaning                         | Requirement / applicable scope      | Normalized target       | NG rule                                                |
| -------------------- | ------------------------------ | -------- | ------------------------------- | ----------------------------------- | ----------------------- | ------------------------------------------------------ |
| Account ID           | AccountID P                    | ID       | ledger account scope            | R explicit or single report account | evidence.sourceAccount  | no cross-account link                                  |
| Currency             | CurrencyPrimary O / Currency P | currency | ledger denomination             | R CASH_RECONCILIATION               | evidence.currency       | three letters, compare separately                      |
| Date                 | Date O                         | date     | ledger day                      | R CASH_RECONCILIATION               | evidence.date           | valid in explicit cash period                          |
| Report Date          | ReportDate P                   | date     | report context                  | O ledger                            | sourceValues            | never substituted for event date                       |
| Settle Date          | SettleDate P                   | date     | source settlement               | O ledger                            | evidence.settlementDate | preserve date difference                               |
| Activity Code        | ActivityCode O                 | text     | ledger type                     | O evidence                          | evidence.activityCode   | BUY/SELL/DIV/FRTAX/DEP/WITH etc remain source evidence |
| Activity Description | ActivityDescription O          | text     | source explanation              | O evidence                          | sourceValues            | not a classifier based on prose                        |
| Amount               | Amount O                       | decimal  | signed ledger observation       | R CASH_RECONCILIATION               | evidence.amount         | STFU only in balance sum                               |
| Balance              | Balance P                      | decimal  | reported after-row control      | O ledger                            | evidence.balance        | preserved; no unproven intraday-order certification    |
| Trade ID             | TradeID P                      | ID       | explicit execution relationship | R proven trade counterpart          | evidence.tradeId        | unique account-scoped link                             |
| Transaction ID       | TransactionID P                | ID       | native ledger identity          | recommended duplicate detection     | evidence.transactionId  | ledger namespace, not trade TransactionID              |
| Debit                | Debit P                        | decimal  | component evidence              | O ledger                            | sourceValues            | do not add again to Amount                             |
| Credit               | Credit P                       | decimal  | component evidence              | O ledger                            | sourceValues            | do not add again to Amount                             |
| Trade Commission     | TradeCommission P              | decimal  | component evidence              | O ledger                            | sourceValues            | not an additional cash event                           |
| Trade Tax            | TradeTax P                     | decimal  | component evidence              | O ledger                            | sourceValues            | not an additional cash event                           |
| Conid                | Conid O                        | ID       | instrument reference            | O ledger                            | sourceValues            | not linking proof alone                                |

## Cash Report

Section: **CRTT D (trade date); CRTS D outside profile**. [Official fields](https://www.ibkrguides.com/reportingreference/reportguide/cash%20reportfq.htm).

| Official label      | CSV spelling / evidence | Type     | Meaning                      | Requirement / applicable scope      | Normalized target          | NG rule                                       |
| ------------------- | ----------------------- | -------- | ---------------------------- | ----------------------------------- | -------------------------- | --------------------------------------------- |
| Account ID          | AccountID P             | ID       | balance scope                | R explicit or single report account | cashBalances.sourceAccount | same source account                           |
| Currency            | Currency P              | currency | balance denomination         | R CASH_RECONCILIATION               | cashBalances.currency      | source currency detail, not converted summary |
| From Date           | FromDate P              | date     | period start                 | R arithmetic qualification          | cashBalances.fromDate      | valid and <= ToDate                           |
| To Date             | ToDate P                | date     | period end                   | R arithmetic qualification          | cashBalances.toDate        | matching source period                        |
| Starting Cash       | StartingCash P          | decimal  | explicit opening control     | R arithmetic qualification          | cashBalances.startingCash  | never infer zero                              |
| Ending Cash         | EndingCash P            | decimal  | explicit closing control     | R arithmetic qualification          | cashBalances.endingCash    | compare opening plus ledger                   |
| Ending Settled Cash | EndingSettledCash P     | decimal  | different settlement control | O evidence                          | sourceValues               | not an EndingCash alias                       |
| Report Date         | ReportDate P            | date     | report context               | O evidence                          | sourceValues               | not a period-bound substitute                 |

## Corporate Actions

Section: **CORP D**. [Official fields](https://www.ibkrguides.com/reportingreference/reportguide/corporate%20actionsfq.htm).

| Official label                            | CSV spelling / evidence      | Type      | Meaning                  | Requirement / applicable scope      | Normalized target          | NG rule                                             |
| ----------------------------------------- | ---------------------------- | --------- | ------------------------ | ----------------------------------- | -------------------------- | --------------------------------------------------- |
| Account ID                                | AccountID P                  | ID        | event scope              | R explicit or single report account | sourceAccount              | single account                                      |
| Type                                      | Type O                       | enum      | corporate event type     | R awareness                         | sourceValues               | FS/RS and other types remain unsupported accounting |
| Conid                                     | Conid O                      | ID        | affected instrument      | R awareness                         | conid                      | preserve                                            |
| Date/Time                                 | Date/Time O / DateTime P     | timestamp | event time               | R awareness                         | operationDate/sourceValues | not ReportDate                                      |
| Quantity                                  | Quantity O                   | decimal   | event units              | R awareness                         | signedQuantity             | not ordinary BUY/SELL                               |
| Transaction ID                            | TransactionID P              | ID        | native event identity    | O awareness                         | transactionId              | corporate namespace                                 |
| Report Date                               | Report Date O / ReportDate P | date      | report context           | O awareness                         | sourceValues               | not event date                                      |
| Proceeds                                  | Proceeds P                   | decimal   | event cash evidence      | O awareness                         | sourceValues               | no accounting record                                |
| Action ID (not listed in consulted table) | ActionID O                   | ID        | observed event reference | O awareness                         | sourceValues               | retain; never equate to trade identity              |

## Options, Exercises, Assignments and Expirations

Section: **code unverified; awareness only**. [Official fields](https://www.ibkrguides.com/reportingreference/reportguide/options_exercises_expirations_fq.htm).

| Official label   | CSV spelling / evidence | Type     | Meaning                    | Requirement / applicable scope | Normalized target | NG rule                          |
| ---------------- | ----------------------- | -------- | -------------------------- | ------------------------------ | ----------------- | -------------------------------- |
| Account ID       | AccountID P             | ID       | event account              | O awareness                    | sourceValues      | unknown sections preserved       |
| Trade ID         | TradeID P               | ID       | event reference            | O awareness                    | sourceValues      | no ordinary trade inference      |
| Transaction Type | TransactionType P       | enum     | exercise/assignment/expiry | O awareness                    | sourceValues      | unsupported lifecycle            |
| Date             | Date P                  | date     | source event day           | O awareness                    | sourceValues      | preserve; verify export spelling |
| Currency         | Currency P              | currency | event denomination         | O awareness                    | sourceValues      | no FX conversion                 |
| Quantity         | Quantity P              | decimal  | event units                | O awareness                    | sourceValues      | not ordinary trade accounting    |
| Trade Price      | TradePrice P            | decimal  | event price                | O awareness                    | sourceValues      | not ordinary trade accounting    |

## Discrepancies and deliberately unverified fields

- Account Information calls its base denomination **Currency**, not Base Currency. No BaseCurrency alias is invented.
- Official Trades documents Trade ID. The public CSV provides TransactionID; the current Trades field table does not document that row. Both are retained independently. The observed sample does not establish cross-report deduplication.
- Cash Transactions documents Trade ID; TransactionID and SettleDate are not in its consulted table. If supplied, they remain optional source evidence, never mandatory or presumed equivalent to ledger IDs.
- ListingExchange is listing evidence; Exchange is execution venue. Currency is not listed in the consulted Financial Instrument Information table: listing currency needs provider evidence, not an invented metadata requirement.
- The official option index includes assignments; the linked page heading shortens the name to Options, Exercises and Expirations. No section code is claimed from that heading. Its actual CSV spelling/shape still needs a sample.
- Cash Report has currency detail and base summaries, total/security/commodity segments, and distinct trade/settlement bases. Multiple rows for one currency remain ambiguous; the preview does not guess which segment is the total.
- Public Flex confirms HEADER-first records, CurrencyPrimary, DateTime, STFU/TRNT/CORP and selected fields. ClientAccountID and IBOrderID are observed only in the separate public Trades CSV; their Activity Flex serialization still needs a full export. It does not qualify the proposed full profile. Official generalized labels are not evidence of exact CSV casing or serialization in every portal version.
- Date configuration and trailers are configurable officially. This profile restricts them; unsupported BOF/EOF/BOS/EOS/BOA/EOA records are diagnosed rather than guessed. Repeated HEADER/DATA records use the latest schema.

The [Trade Confirmation configuration](https://www.ibkrguides.com/reportingreference/reportguide/trade%20confirmation%20configuration.htm) belongs to a different report family. Price, Commission and OrderID from that family are not silently aliased to Activity Flex fields. The retained compatibility aliases are narrowly scoped and their evidence family is stated above; broader aliases require actual export evidence and regression tests.

Trades additionally documents **Trade Time** (`TradeTime`, P): optional time evidence retained in sourceValues. It is not required for day-level normalization. The combined DateTime column is observed in the public Flex and validated if supplied, but is not presented as a selectable field confirmed by the consulted Trades table.

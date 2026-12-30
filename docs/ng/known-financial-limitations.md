# Known financial limitations in Ghostfolio NG

## FIN-001 - Residual investment accounting for short positions

Status: confirmed pre-existing defect; correction deferred.

Priority: high.

Discovered during the qualification of Ghostfolio NG 3.107.0.

Baseline NG commit:

`5c48354de95b89e07654f00b3457a63d4687f4ba`

### Affected component

`apps/api/src/services/portfolio/calculator/portfolio-calculator.ts`

Method: `getHoldingValuation()`.

The calculator handles purchases as positive transaction investments
and reduces investment proportionally for sales from long positions.
It does not consistently distinguish short openings, short covers,
and transitions between long and short positions.

The Daily Holdings Projector already implements explicit long/short
position transitions and correctly clears the residual cost basis
when a position is closed.

### Independent regression evidence

All monetary amounts below are in the instrument currency, which
is also the portfolio base currency in these scenarios.

| Scenario                      | Expected residual cost | Observed calculator investment |
| ----------------------------- | ---------------------: | -----------------------------: |
| BALN long to short to flat    |                  0 CHF |                     -12.60 CHF |
| BALN short to flat            |                  0 CHF |                     285.80 CHF |
| BTCUSD partial short coverage |          -45647.95 USD |                      46000 USD |

Quantity, market value, and gross and net monetary performance
were correct in the tested scenarios.

The BTCUSD public average price was also correct.

These results do not establish correctness for all short-position
scenarios or for percentage returns.

### Potential impact

- ROI invested capital and percentage returns.
- ROAI time-weighted average investment and percentage returns.
- Historical investment series.
- Portfolio-level aggregation of investment values.
- Currency-effect calculations.

The impact on TWR, patrimonial MWR, NAV and managed cash requires
separate verification. No regression in these components is claimed
by this finding.

### Regression coverage

`apps/api/src/services/portfolio/ng-same-day-holdings.spec.ts`

`apps/api/src/services/portfolio/calculator/ng-same-day-calculator.spec.ts`

The ordinary calculator regressions preserve the independently
derived monetary-performance oracles.

Four explicitly marked expected-failure regressions preserve the
correct zero residual-investment oracle for the two closed-position
scenarios under ROI and ROAI.

The incorrect observed investment values are not accepted as
financially correct test expectations.

The partial BTC short residual-cost discrepancy is documented
separately and must receive a dedicated regression during remediation.

### Release decision

The defect predates the 3.107.0 upstream integration.

The existing financial implementation is preserved during this
upgrade. NG-DIV-001 remains in effect.

This limitation is explicitly accepted for the current upgrade,
without declaring the affected short-position accounting correct.

### Future remediation

1. Define separate contracts for signed residual cost basis,
   capital employed, realized performance and monetary flows.
2. Share long/short position transition arithmetic where appropriate.
3. Preserve the existing long-position and intraday ROI semantics.
4. Qualify short openings, partial covers, closures and reversals.
5. Verify fees, taxes, FX and historical series.
6. Verify ROI, ROAI, TWR, MWR, NAV and PnL consistency.
7. Define the capital denominator for short exposure explicitly.
8. Convert the FIN-001 expected-failure tests to ordinary passing
   regressions after the defect is corrected.

## Availability of current valuations

A required current FX conversion during the first load or its recovery can
return HTTP 503 with reason `FX_NOT_READY`. Requests with zero amounts or
amounts already in the target currency can still complete. A missing currency
pair after the first successful load follows the endpoint's usual missing-rate
behavior.

- In portfolio details, account and platform `valueInBaseCurrency` carries
  the known portion and is omitted when no part can be valued. The existing
  `hasMissingExchangeRate` indicator now also applies to platforms. Account
  `balance` remains in the account's own currency. A `null` account
  `cashValueInBaseCurrency` marks an unavailable cash projection, distinct
  from an omitted projection in older server responses.
- The accounts collection reports `hasMissingExchangeRate` on affected rows
  and at response level. Converted totals contain the known portion and can be
  omitted when entirely unknown. Account allocation percentages are omitted
  while the valuation is incomplete.
- Public portfolios set `hasIncompleteAllocations` if an open position has no
  valuation. The allocation percentages and market allocation breakdown are
  omitted in that case. The holdings list and performance retain their
  existing contracts.
- Emergency-fund coverage is omitted when its available cash or tagged holdings
  cannot establish a full value. Fully valued inputs still produce the same
  coverage result.
- A flow-matched benchmark with no usable symbol data returns
  `{"marketData":[]}`. This is the same empty series as the standard benchmark.

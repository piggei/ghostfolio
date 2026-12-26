# Ghostfolio-NG

**An independently maintained distribution of [Ghostfolio](https://github.com/ghostfolio/ghostfolio), with additional portfolio-management features, financial calculations, and usability improvements.**

Ghostfolio-NG builds on the original open-source project. It is **not an official Ghostfolio release**, and is not maintained or endorsed by the upstream Ghostfolio team. The original project and its contributors remain the foundation of this distribution.

This document describes the integrated Ghostfolio-NG feature set, rather than changes in a particular release. For the original application, see the [Ghostfolio README](README.md).

## Ghostfolio-NG Features

### Cash Management

![Cash Management journal and balances](apps/client/src/assets/images/ghostfolio-ng/cash-management.webp)

Track deposits, withdrawals, reconciliations, and cash transfers alongside investment activities. Account-level preferences control cash balance updates and whether cash is included in portfolio analyses. These preferences can be configured directly when creating or editing accounts. Cash transactions support a dedicated CSV preview, import, and export workflow. Portfolio JSON restoration is also supported.

Cash movements and investment performance are distinct: moving money into an account does not itself create an investment gain. The patrimonial MWR includes eligible managed cash in its valuation perimeter. Contributions and withdrawals crossing that perimeter are external flows; movements entirely within it are not. Cash visibility and inclusion in financial calculations are separate concepts. See [upstream PR #8305](https://github.com/ghostfolio/ghostfolio/pull/8305).

### Tax Management

![Tax amount in the activity editor](apps/client/src/assets/images/ghostfolio-ng/tax-management.webp)

Record tax amounts separately from fees on buy, sell, dividend, and interest activities. Taxes are retained in supported activity import/export workflows and included in monetary net investment performance. When linked cash updating is enabled, applicable taxes are reflected in the cash movement.

This is tax _recording_, not an automatic tax-rate or filing system. ROI and ROAI use net investment performance, including recorded taxes. TWR and legacy MWR do not explicitly adjust their percentage calculations for the Tax field. In patrimonial MWR, internal tax payments that reduce eligible portfolio wealth can reduce the measured return. This depends on complete accounting and valuation evidence and is not a universal after-tax return guarantee. See [upstream PR #8252](https://github.com/ghostfolio/ghostfolio/pull/8252) and the [cash/tax integration notes](docs/ng-cash-activity-tax-integration.md).

### Broker Import

Ghostfolio-NG provides an extensible broker CSV import framework.
Support depends on the selected broker, report format and financial
operations.

| Broker              | Supported report                   | Status                                   |
| ------------------- | ---------------------------------- | ---------------------------------------- |
| Directa             | Movimenti CSV (EUR)                | Full support for supported operations    |
| Questrade           | Account Activity CSV (CAD and USD) | Full CSV import for supported operations |
| Interactive Brokers | Activity Flex CSV                  | Experimental read-only preview           |

Open Settings and use the three-dot menu next to **Import Data**
to select the broker. The main button continues to import Ghostfolio
and NG backups.

#### Directa — Full support

The Directa adapter supports the documented Movimenti CSV export. In Settings, open the three-dot menu next to **Import Data** and select **Import from Directa**; the main button continues to import Ghostfolio and NG backups.

Upload the supported Directa Movimenti UTF-8, semicolon-separated, twelve-column CSV for an EUR account. A guided preview resolves unique verified instrument listings automatically and asks you to select among valid alternatives. Unverifiable instruments and ambiguous operations remain blocked. Review purchases, sales, dividends, fees, withholding taxes, supported standalone charges, cash movements, duplicates and reconciliation before explicitly confirming an atomic import.

**Cash Management must already be enabled.** NG does not create an opening balance or change account preferences. Booking cash on the operation date requires explicit acceptance; settlement dates remain in provenance. Persistent source references detect identical and overlapping reimports. Modified records and later costs for previously imported operations require manual reconciliation. Excel uploads, other currencies and arbitrary historical export layouts are not supported.

Read **About → Ghostfolio-NG → Broker Import** in the application, or the [Directa import guide and limitations](docs/ng-directa-import.md) and [qualification report](docs/ng-directa-phase2-validation.md). **[Proposed upstream in PR #8491](https://github.com/ghostfolio/ghostfolio/pull/8491)** with a reduced accounting scope: NG additionally integrates Cash Management, detailed provenance and cash reconciliation. The proposal does not imply acceptance or official upstream support.

#### Questrade — Full CSV Import

Import supported buy and sell transactions from Questrade Account
Activity CSV reports. Select a CAD or USD source group and a destination
account with a matching currency and initialized Cash Management.

The guided preview provides instrument verification, financial
reconciliation, duplicate detection and cash balance projection.
Trade-date cash accounting and any required negative balance
confirmation must be explicitly accepted.

Confirmed operations, cash movements and import provenance are saved
atomically. NG portfolio backups preserve broker import provenance.
Unsupported or unresolved records must be reviewed before execution.

See the [Questrade import guide](docs/ng-questrade-import.md).

#### Interactive Brokers — Experimental Preview

Inspect supported Activity Flex CSV reports through a read-only
preview. The adapter provides multi-section parsing, instrument
identity checks, currency recognition, capability validation and
cash reconciliation analysis.

**Preview only:** financial transactions cannot be imported or
persisted. Complete real-world report qualification remains pending.

See the [IBKR Flex configuration guide](docs/ng-ibkr-flex-import.md).

### PnL calendar and charts

![Profit and Loss Calendar](apps/client/src/assets/images/ghostfolio-ng/profit-loss-calendar.webp)

Open **Home → PnL** to explore portfolio profit and loss in daily, weekly, monthly, or rolling 30-day views. Switch between monetary amounts and percentage values when permitted by the selected view and performance method.

The calendar distinguishes financial performance from external capital movements. Patrimonial PnL measures changes in eligible wealth after accounting for external flows; legacy PnL follows changes in cumulative net investment performance. Percentage returns are calculated separately for the selected period and performance method (ROI, ROAI, TWR or MWR), subject to the required financial evidence. An unavailable return must not be interpreted as zero. See [upstream PR #8158](https://github.com/ghostfolio/ghostfolio/pull/8158).

![Daily and cumulative PnL charts with a shared period selector](apps/client/src/assets/images/ghostfolio-ng/profit-loss-charts.webp)

Daily PnL shows the net change for each day, and Cumulative PnL shows how the result builds up over the selected period. Both charts share a period selector. Use Calendar to follow the calendar period, choose a preset, or enter custom dates. Monetary charts are hidden when the active privacy settings restrict monetary details. Missing observations are not replaced with zero; gaps can also make subsequent cumulative values unavailable. Adaptive rendering highlights original daily extrema in dense charts without summing, averaging or replacing financial data.

### Portfolio Targets

![Portfolio Targets overview](apps/client/src/assets/images/portfolio-targets-overview.webp)

Define your preferred asset allocation and compare it with your current portfolio under **Portfolio → Targets**. Choose from five editable allocation presets or create a custom strategy.

The overview shows the portfolio value, actual versus target allocation, total allocation drift and maximum deviation. A portfolio-wide view and individual account selection are available.

**Configure your allocation**

![Portfolio Targets configuration](apps/client/src/assets/images/portfolio-targets-configuration.webp)

Adjust the asset-class percentages and allowed deviation, then save your configuration. Targets are saved globally: selecting an individual account changes the comparison without modifying the saved allocation strategy.

**Analyze allocation deviations**

![Portfolio Targets deviation details](apps/client/src/assets/images/portfolio-targets-deviation-details.webp)

Review each asset class to see its actual allocation, target percentage, deviation and tolerance status. The comparison helps identify where the portfolio differs from the desired allocation.

**Ghostfolio-NG compatibility**

Portfolio Targets respects excluded accounts and NG's **Include cash in portfolio** preference. Eligible account cash is reconciled separately from securities to avoid double-counting.

Missing or inconsistent financial data and unsupported exposures may make the allocation analysis unavailable. The feature is informational: it does not execute trades, provide investment recommendations or perform automatic rebalancing.

For additional instructions, see **About → Ghostfolio-NG → Portfolio Targets**. Technical details are documented in the [NG integration notes](docs/ng-portfolio-targets-integration.md). See also [upstream PR #8458](https://github.com/ghostfolio/ghostfolio/pull/8458).

### ETF Composition

Ghostfolio-NG enriches ETF country and sector allocations using composition data published by supported ETF issuers.

The current implementation supports selected ETFs from **iShares (BlackRock)**, **Vanguard**, **Xtrackers (DWS)**, **WisdomTree**, **Invesco**, and **Amundi**.

Country and sector exposures are normalized to Ghostfolio's existing classifications and integrated into the portfolio allocation views. Incomplete allocations are preserved without artificially scaling them to 100%, and unclassified country exposure remains visible.

Data availability depends on each issuer's published information. Not every ETF is necessarily supported, and issuer data may be delayed or temporarily unavailable.

The shared normalization foundation is proposed in [upstream PR #8469](https://github.com/ghostfolio/ghostfolio/pull/8469). Issuer-specific enhancers are currently maintained in Ghostfolio-NG.

For implementation details, data-quality safeguards and limitations, see the [ETF Composition integration notes](docs/ng-etf-composition-integration.md).

### Financial Performance and Returns

![Performance calculation selector](apps/client/src/assets/images/ghostfolio-ng/performance-calculation.webp)

Choose between four return calculations in **Settings → Experimental Features → Performance Calculation**:

| Method   | Interpretation                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **ROI**  | Net investment performance relative to invested capital.                                                                       |
| **ROAI** | Net investment performance relative to average invested capital, weighted by accounting days.                                  |
| **TWR**  | Time-weighted return, linking subperiod returns to reduce the influence of contribution timing.                                |
| **MWR**  | Money-weighted return using dated flows, with patrimonial period returns and annualized legacy or position-level calculations. |

The methods are not interchangeable. TWR is cumulative. Patrimonial MWR reports the return for the measured period, while legacy MWR and individual-position MWR retain their annualized interpretation. Patrimonial returns require reliable valuations and external-flow classification; unavailable results are distinct from measured zero returns.

Benchmark comparisons include traditional price-based performance and activity-matched ROI, ROAI, TWR and MWR simulations. Activity-matched benchmarks do not necessarily reproduce the external flows of the patrimonial portfolio. Compare results only after considering their valuation perimeter, time basis, currency, fees and taxes.

For implementation details and limitations, see the [patrimonial MWR technical documentation](docs/ng/ng-patrimonial-mwr.md). See [upstream PRs #8211, #8220, #8221, #8233, and #8288](#upstream-contributions).

### Portfolio Backup, Restore and Replacement

Use Export Data to create a private JSON portfolio backup.
Import Data restores accepted records without deleting the
existing portfolio. Complete NG backups can preserve supported
cash ledgers and broker import provenance.

Replace Data is a separate operation that permanently replaces
the existing financial portfolio with the selected backup.
Review the deletion and restoration preview and explicitly
confirm replacement. Export the current portfolio first.

Deletion and reconstruction take place within one database
transaction. A failure rolls back the operation. Personal
settings, login credentials, watchlists, configured benchmarks
and historical manual asset profiles and prices are preserved.

See the [portfolio replacement guide](docs/ng-portfolio-data-replacement.md) and Resources → Guides
in the application.

### Fear & Greed Index

![Fear and Greed Index gauge and annual historical chart](apps/client/src/assets/images/ghostfolio-ng/fear-and-greed-index.webp)

The gauge preserves decimal precision and respects the user's numeric locale. The index includes source attribution, the last update timestamp and resilient handling of temporary provider failures.

The Markets page displays CNN's stock-market sentiment index (0–100), sourced by default from [FearGreedFlow's free JSON feed](https://feargreedflow.com/data), as a compact gauge alongside its historical chart for the last year. It is enabled by default in Ghostfolio-NG. Users can hide it in their account settings; Zen mode always hides it without changing their saved preference.

Administrators can disable the feature globally with `ENABLE_FEATURE_FEAR_AND_GREED_INDEX=false`. The standard distribution retains its opt-in default. The internal `FEAR_AND_GREED_MODE` selector in ConfigurationService supports `OFF`, `LEGACY` (original stock and cryptocurrency view) and `CNN` (default when enabled). The existing environment flag overrides the selector to OFF when disabled. The internal `FEAR_AND_GREED_SOURCE` selector chooses `FEAR_GREED_FLOW` (default) or `CNN` (original direct adapter). The `CNN` mode identifies the index, independently of its source. The original API remains available for compatibility. No additional environment variable, database migration or API key is required.

The server retrieves the selected external feed on demand and caches validated results under a source-specific cache key. The interface attributes the source actually returned by the server. No automatic fallback to the direct CNN feed is performed. If the feed is unavailable, the interface may display previously cached data marked as stale, or an unavailable state if no usable data remains. The index is informational and is not part of portfolio performance calculations. The external feed can change or become unavailable independently of Ghostfolio-NG.

See **About → Ghostfolio-NG → Fear & Greed Index** for the user guide and [upstream PR #8693](https://github.com/ghostfolio/ghostfolio/pull/8693) for the independently proposed implementation.

## Additional Improvements

Ghostfolio-NG also integrates improvements to realized performance after partial sales, same-day ROI invested-capital handling, editable fee descriptions, and resilience against background portfolio-snapshot refresh failures. Local integration patches preserve exchange-rate context in cached portfolio snapshots and align activity-tax handling with the Unified Cash Ledger.

For the complete inventory and technical provenance, see [integrated-prs.json](docker/integrated-prs.json) and the [technical guide traceability](docs/ghostfolio-ng-guide-traceability.md).

### Reliability and security

Ghostfolio-NG serializes concurrent user settings updates to prevent
unrelated preferences from being silently overwritten. Its implementation
coordinates with Portfolio Restore and other NG operations that acquire
the same owner row lock. An independent implementation for standard
Ghostfolio is proposed in [PR #8694](https://github.com/ghostfolio/ghostfolio/pull/8694).

Targeted dependency vulnerability mitigations are maintained in NG,
including the changes proposed in
[PR #8679](https://github.com/ghostfolio/ghostfolio/pull/8679) and
[PR #8680](https://github.com/ghostfolio/ghostfolio/pull/8680).
These mitigations do not constitute a guarantee that all dependencies
are free of vulnerabilities.

About chapter navigation reserves screenshot dimensions before images
are loaded, preventing layout shifts during the initial navigation.

## Upstream Contributions

These pull requests are included in Ghostfolio-NG's integration inventory. **Inclusion here does not mean that a contribution has been merged into upstream Ghostfolio.** Follow the links for the current upstream status.

| PR                                                          | Contribution                                                |
| ----------------------------------------------------------- | ----------------------------------------------------------- |
| [#8211](https://github.com/ghostfolio/ghostfolio/pull/8211) | Use remaining cost basis for realized performance           |
| [#8220](https://github.com/ghostfolio/ghostfolio/pull/8220) | Fix ROI invested capital for same-day transactions          |
| [#8221](https://github.com/ghostfolio/ghostfolio/pull/8221) | Implement time-weighted return calculation                  |
| [#8233](https://github.com/ghostfolio/ghostfolio/pull/8233) | Implement money-weighted return calculation                 |
| [#8288](https://github.com/ghostfolio/ghostfolio/pull/8288) | Use calendar days for ROAI weighting                        |
| [#8158](https://github.com/ghostfolio/ghostfolio/pull/8158) | Add PnL calendar to home overview                           |
| [#8252](https://github.com/ghostfolio/ghostfolio/pull/8252) | Add taxes to activities                                     |
| [#8305](https://github.com/ghostfolio/ghostfolio/pull/8305) | Introduce unified account cash ledger and portfolio restore |
| [#8315](https://github.com/ghostfolio/ghostfolio/pull/8315) | Allow renaming fee activities                               |
| [#8366](https://github.com/ghostfolio/ghostfolio/pull/8366) | Handle background snapshot refresh rejection                |
| [#8458](https://github.com/ghostfolio/ghostfolio/pull/8458) | Add portfolio allocation targets and drift analysis         |
| [#8469](https://github.com/ghostfolio/ghostfolio/pull/8469) | Add reusable ETF composition normalizer                     |
| [#8491](https://github.com/ghostfolio/ghostfolio/pull/8491) | Add extensible broker CSV import with Directa support       |
| [#8693](https://github.com/ghostfolio/ghostfolio/pull/8693) | Enhance Fear & Greed Index with historical market sentiment |
| [#8679](https://github.com/ghostfolio/ghostfolio/pull/8679) | fix(deps): mitigate inherited dependency vulnerabilities    |
| [#8680](https://github.com/ghostfolio/ghostfolio/pull/8680) | fix(deps): mitigate effect and underscore vulnerabilities   |
| [#8694](https://github.com/ghostfolio/ghostfolio/pull/8694) | Fix lost concurrent user settings updates                   |
| [#8703](https://github.com/ghostfolio/ghostfolio/pull/8703) | Fix missing 200-day benchmark trend                         |

Local integration corrections are tracked separately in [docker/integrated-prs.json](docker/integrated-prs.json); they are not represented as upstream PRs.

## Installation & Updates

Ghostfolio-NG publishes integration Docker releases through the [fork's GitHub Releases](https://github.com/piggei/ghostfolio/releases). The release workflow builds and qualifies Linux **AMD64** and **ARM64** images before publication. PostgreSQL integration tests in UTC and Europe/Rome are mandatory prerequisites for the image builds.

For a reproducible installation, download the `docker-compose.yml` and `ghostfolio.env.example` files from the **same Ghostfolio-NG release**, configure the required secrets and database credentials, and follow the [Docker installation and update instructions](docker/INTEGRATION.md). The application is exposed on port `3333` in the documented Compose setup.

The container registry is `ghcr.io/piggei/ghostfolio-ng`. Prefer a versioned integration release tag for reproducibility; the `integration` tag follows the most recently successfully published integration build. **Back up your database before upgrading**: application startup can apply database migrations. Publishing a new image does not automatically update an existing deployment.

Do not confuse these images with the official `ghostfolio/ghostfolio` images, which do not necessarily include NG features.

## Home Assistant Add-on

Ghostfolio-NG is also available as a native **Home Assistant Add-on** for Linux AMD64 and ARM64.

The add-on provides:

- Native Home Assistant Ingress integration.
- Integrated Redis with persistent storage.
- Persistent application secrets.
- Independent add-on versioning.
- Automated builds, architecture qualification and release publication.

A separate PostgreSQL server is required.

The Home Assistant add-on is maintained in the [`feat/home-assistant-addon`](https://github.com/piggei/ghostfolio/tree/feat/home-assistant-addon) branch.

For installation, configuration, updates and backup instructions, see the [Home Assistant Add-on documentation](https://github.com/piggei/ghostfolio/blob/feat/home-assistant-addon/home-assistant-addon/DOCS.md) and the [add-on repository README](https://github.com/piggei/ghostfolio/blob/feat/home-assistant-addon/home-assistant-addon/README.md).

Ghostfolio-NG integration releases and Home Assistant add-on releases have independent version numbers. The automated publication workflow connects the two distributions while preserving their individual release identities.

## Spookyfolio — Mobile Companion

[Spookyfolio](https://github.com/piggei/spookyfolio) is a
separately maintained mobile application for compatible
Ghostfolio and Ghostfolio-NG servers.

It connects to the configured server rather than embedding
the web application. Available features depend on the server
edition, version and supported API capabilities.

Android releases and experimental iOS packages are maintained
in the Spookyfolio repository. See its documentation and
[releases](https://github.com/piggei/spookyfolio/releases)
for installation instructions, compatibility and platform
qualification status.

Spookyfolio and Ghostfolio-NG have independent release
versions and distribution procedures.

## Documentation

- **In-app user guide:** open **About → Ghostfolio-NG** in a Ghostfolio-NG build for step-by-step instructions, worked examples, and current feature limitations.
- **[Technical guide and traceability](docs/ghostfolio-ng-guide-traceability.md):** implementation details, behavior boundaries, regression references, and links to the relevant upstream contributions.
- **[Directa import guide](docs/ng-directa-import.md):** supported CSV format, financial import and limitations.
- **[Questrade import guide](docs/ng-questrade-import.md):** supported Account Activity CSV imports, reconciliation and execution requirements.
- **[IBKR Flex configuration guide](docs/ng-ibkr-flex-import.md):** experimental read-only preview and report configuration.
- **[Cash/tax integration notes](docs/ng-cash-activity-tax-integration.md):** details of the interaction between recorded taxes and linked cash movements.
- **[Market sentiment integration](docs/ng-market-sentiment.md):** configuration, numerical presentation, provider resilience and limitations.
- **[Docker integration guide](docker/INTEGRATION.md):** installation, release artifacts, image tags, and update guidance.
- **[Original Ghostfolio README](README.md):** upstream application information and general project documentation.

## Credits & Acknowledgements

Ghostfolio-NG is maintained by [PJ](https://github.com/piggei) as an independent distribution based on [Ghostfolio](https://github.com/ghostfolio/ghostfolio). Thanks to the original Ghostfolio maintainers and contributors for the open-source foundation.

Development also uses AI-assisted analysis, coding, testing, and documentation with Codex and ChatGPT. These are AI assistants, not human project contributors.

Ghostfolio-NG does not claim affiliation with or endorsement by the upstream Ghostfolio project.

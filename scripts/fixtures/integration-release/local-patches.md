### Portfolio calculations

- **Preserve FX context in cached portfolio snapshots** (local patch: `fx-cache-context`) — source: `fix/portfolio-cached-fx-context`; [provenance](https://github.com/piggei/ghostfolio/blob/c9bd747985fcedbbf7a0ac01110510ac9a973746/docker/patches/fx-cache-context.json)

### Cash Management

- **Integrate activity taxes into Unified Cash Ledger movements** (local patch: `cash-activity-tax-integration`) — Correctly accounts for taxes and fees exactly once, handles tax-only edits, and preserves tax data during JSON portfolio restoration. Applies to the Ghostfolio-NG integration of upstream PRs [#8252](https://github.com/ghostfolio/ghostfolio/pull/8252) and [#8305](https://github.com/ghostfolio/ghostfolio/pull/8305). [Integration commit](https://github.com/piggei/ghostfolio/commit/0cfcd69fb0c7a3251ab71aa4dcac9ff322314cd1); [Documentation](https://github.com/piggei/ghostfolio/blob/0cfcd69fb0c7a3251ab71aa4dcac9ff322314cd1/docs/ng-cash-activity-tax-integration.md)

### Portfolio features

- **Replace existing portfolio data from a JSON backup** (local patch: `portfolio-data-replacement`) — Adds transactional portfolio replacement with deletion preview, explicit confirmation, rollback on failure, preservation of personal settings and historical manual asset data, and a user guide localized in 13 languages. Developed independently in Ghostfolio-NG [PR #10](https://github.com/piggei/ghostfolio/pull/10). [Integration commit](https://github.com/piggei/ghostfolio/commit/758a28bfba4b811ad1a0589ad0705b2fbe1b9338); [Documentation](https://github.com/piggei/ghostfolio/blob/f25fa72828c90a6dcd58f41ef981d6fdcf308d01/docs/ng-portfolio-data-replacement.md)
- **Enhance ETF country and sector composition from issuer data** (local patch: `etf-composition-data-enhancers`) — Adds issuer-specific ETF composition enhancers for selected iShares, Vanguard, and Xtrackers funds, with country and sector normalization, coverage validation, and preservation of unclassified exposures. The shared normalizer is proposed separately in upstream PR #8469. [Integration commit](https://github.com/piggei/ghostfolio/commit/b6ebe398b164fdb4a34743e9129c966dd7fdd23a); [Documentation](https://github.com/piggei/ghostfolio/blob/0fa814791d7f4619fa4a69325850ba380e4dd937/docs/ng-etf-composition-integration.md)

### Broker Import

- **Questrade — Full CSV Import** (local patch: `questrade-csv-import`) — Adds transactional multi-currency CSV imports, Cash Management reconciliation and persistent duplicate protection. [Integration commit](https://github.com/piggei/ghostfolio/commit/5118bda80c9ac7f43b775a90510cc695e3baa5cf); [Documentation](https://github.com/piggei/ghostfolio/blob/f3131a550fff989c9391d6c4acc7c4a6337d64a5/docs/ng-questrade-import.md)
- **Interactive Brokers — Experimental Preview** (local patch: `ibkr-flex-preview`) — Adds a read-only Activity Flex CSV preview with instrument verification and cash reconciliation. Financial import execution is not supported. [Integration commit](https://github.com/piggei/ghostfolio/commit/ab5cab0ad2df5278570974af20455999d60bee67); [Documentation](https://github.com/piggei/ghostfolio/blob/40e2798ef1ba6835256b7f6e5ecde4ffec95933a/docs/ng-ibkr-flex-import.md)

### Usability

- **Prevent layout shifts in About chapter navigation** (local patch: `about-chapter-navigation`) — Reserves intrinsic screenshot dimensions before lazy loading to stabilize chapter navigation while preserving responsive layout. [Integration commit](https://github.com/piggei/ghostfolio/commit/4924af8c3ae881a0911a65f4cbb19cda2c45e083); [Documentation](https://github.com/piggei/ghostfolio/blob/5eac6a5d93945dee9dc1ff879b1a0cb66936eb8f/docs/ghostfolio-ng-guide-traceability.md)

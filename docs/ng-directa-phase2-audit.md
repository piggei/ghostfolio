# Directa phase 2: preliminary technical audit

## Baseline

The phase-1 commits are retained. The broker adapter, canonical Cash Management batch writer, account lock, serializable transaction, source identities, output fingerprints and `BrokerImportRecord` remain the implementation foundation. No new accounting engine or migration is planned.

## Why discovery stopped

1. The preflight iterates only over `input.symbols`. An empty symbol form never invokes market-data discovery, even though every source instrument already has an ISIN and broker ticker hint.
2. The existing-profile query matches ISIN but does not expose listing evidence, exchange or a distinct verification outcome. `IsinResolverService.resolveExisting` validates the ISIN checksum; it explicitly does not prove a listing.
3. A proposed new ticker is checked through `JustEtfProvider.verifyListing` only. That provider verifies ETF listings and currently supports the Italian exchange; it is not an equity or ETC/ETN resolver.
4. The existing Yahoo data-provider search and quote/profile services are not connected to the broker workflow. Their search results provide discovery hints, not by themselves an authoritative ISIN/ticker/market correspondence.
5. The NG ETF discovery code already has strict issuer/listing verification and bounded fetch patterns that can be reused. No portfolio-specific mapping is needed or acceptable.
6. The preview has no distinct outcomes for unavailable providers, unsupported instruments, a missing correspondence and multiple valid listings. It repeats one generic English error instead.

## Why dividend withholding stopped

Costs can be attached only by an order reference or an explicit selection. The adapter correctly identifies dividend withholding, but the planner does not evaluate a compound dividend relationship from ISIN, operation date, settlement date, currency, positive gross amount and the withholding amount. Source ordering alone must not establish an association. The complete private source has 24 withholding rows with one compatible dividend each; this must be checked by the new accounting matcher and real-file qualification, not by changing amounts.

## Preserved prerequisites

Cash Management must already be configured by the user. The import must not modify its opening balance or preferences. Booking cash on the operation date remains an explicit choice. Both source dates remain in provenance. Preview must not write profiles, financial records, cash projections or audit rows.

## Qualification approach

The private 356-row file will be read only from its supplied local location and exercised through the same preview/commit services against a disposable database. Reports will separate automatic resolution, resolution after selecting a verified alternative, and blocked cases lacking reliable evidence. A fresh account and a catalog without portfolio-specific seeded mappings will expose discovery gaps. An existing-catalog scenario may be reported separately but must not inflate automatic discovery results. Synthetic fixtures remain mandatory for reproducible regressions and negative cases. No private account identifiers, names or original transaction references will be committed.

Provider capability probes and implementation choices are documented separately once observed; a failed lookup will not be reported as proof that the source instrument is unsupported.

## Observed Phase-2 choice

The full-export probe found reliable official equity, ETF and ETC/ETN identity evidence. We extended the existing broker preflight with a generic resolver rather than expanding the ETF-only verifier into an equity parser. Existing Yahoo quote metadata confirms market and currency; Borsa Italiana labeled fields or canonical-ISIN ETF listing tables establish identity. OpenFIGI ISIN/MIC/currency mapping is a generic fallback for other verified markets. The preliminary and final runs distinguish seven automatic selections from four genuinely ambiguous listing choices; details and limitations are in [the qualification report](ng-directa-phase2-validation.md).

The old source fingerprints remain unchanged: source-order metadata is returned separately by the adapter, not added to normalized rows. Monetary grouping still feeds the same atomic Cash Management writer. The original discrepancy was 24 unattached dividend tax legs totaling EUR 200.02, not an amount needing a balancing adjustment.

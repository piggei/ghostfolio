# ETF-001 - Invesco live allocation qualification

## Status

Deferred with maintainer approval during the Ghostfolio NG 3.107.0
upgrade.

The live qualification is partially successful and must not be
represented as a complete pass.

## Observed results

- Four live ETF suites executed.
- Three suites fully qualified.
- Twenty-two of twenty-four tests passed.
- Two failures were confined to Invesco.

Failed scenarios:

- class InvescoDataEnhancerService extends IssuerApiDataEnhancerService { constructor(configurationService, fetchService) { super(configurationService, fetchService); } getName() { return 'INVESCO'; } getTestSymbol() { return 'SPXS.MI'; } } Invesco ETF IE0032077012
- class InvescoDataEnhancerService extends IssuerApiDataEnhancerService { constructor(configurationService, fetchService) { super(configurationService, fetchService); } getName() { return 'INVESCO'; } getTestSymbol() { return 'SPXS.MI'; } } resolves SPXS.MI

HTTP acquisition succeeded during the investigated session.
Some returned allocation dimensions were rejected by existing
quality validation.

The affected cases include invalid or excessive allocation weights
and missing qualified geographical composition.

## Financial integrity

The upgrade must not normalize invalid allocations merely to satisfy
live tests.

Existing checks on weights, identifiers and composition quality
remain authoritative.

A partially available composition must not be represented as a
fully qualified geographical and sector allocation.

## Baseline comparison

NG baseline: `5c48354de95b89e07654f00b3457a63d4687f4ba`

Candidate before Scratchpad consolidation:
`b8ef855983e15a1d0565520620a5b5bb320c5845`

ETF composition subtree change inventory:

    M	apps/api/src/services/data-provider/data-enhancer/etf-composition/ishares/ishares.service.ts
    M	apps/api/src/services/data-provider/data-enhancer/etf-composition/issuer-api/issuer-api.service.ts
    M	apps/api/src/services/data-provider/data-enhancer/etf-composition/vanguard/vanguard.aggregator.ts
    M	apps/api/src/services/data-provider/data-enhancer/etf-composition/vanguard/vanguard.parser.ts
    M	apps/api/src/services/data-provider/data-enhancer/etf-composition/vanguard/vanguard.service.ts
    M	apps/api/src/services/data-provider/data-enhancer/etf-composition/wisdomtree/wisdomtree.service.ts
    M	apps/api/src/services/data-provider/data-enhancer/etf-composition/xtrackers/xtrackers.service.ts

The shared issuer API change identified during the investigation
was a semantically equivalent truthiness expression rewrite.

No upgrade regression has been demonstrated in the Invesco
allocation parser.

The complete subtree comparison is retained in the local
qualification evidence.

This is a static comparison, not a controlled live replay of
the baseline against identical provider responses.

The precise cause of the provider allocation anomaly and full
functional equivalence with the baseline remain unproven.

## Follow-up

Investigate the original issuer payloads independently of the
3.107.0 upgrade.

Determine whether rejected dimensions reflect rounding, negative
exposure, duplicate identifiers, cash allocation or a provider
format change.

Use deterministic fixtures before modifying parsing or financial
quality rules.

Preserve the existing rejection behavior until a financially
valid interpretation has been established.

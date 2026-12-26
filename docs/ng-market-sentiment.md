# Ghostfolio-NG Market Sentiment

## Overview

The Markets page includes a Fear & Greed Index gauge and
a historical chart covering the last year.

The index is informational and does not participate in
portfolio valuations, PnL or return calculations.

## Configuration

The feature is enabled by default in Ghostfolio-NG.
Users can hide it through their account settings.
Zen mode suppresses the indicator without changing
the saved preference.

Administrators can disable it globally using
`ENABLE_FEATURE_FEAR_AND_GREED_INDEX=false`.

The internal provider and source selectors preserve
the existing Legacy implementation and direct CNN adapter.

FearGreedFlow is the default source:

https://feargreedflow.com/data

No automatic fallback to the direct CNN source is performed.

## Numerical presentation

The gauge displays up to one decimal place using the
numeric locale selected in the user's settings.

Formatting does not modify the underlying observation,
its sentiment classification or the needle position.

## Data acquisition and resilience

The provider response is validated before use.
Cached observations are isolated by source.

- Refresh interval: 30 minutes.
- Failure retry interval: 5 minutes.
- Redis operation timeout: 1 second.
- Maximum decoded HTTP response size: 1 MiB.
- Strict UTF-8 decoding.
- Retention of the last valid observation: up to 7 days.
- Protection against replacing newer observations with older data.

The interface displays the actual source and update timestamp.
Previously validated observations may be marked as stale.
Unavailable data must not be interpreted as zero.

## Integration provenance

- Initial NG implementation: `e5117319e`.
- NG integration: `5b53ac28e`.
- NG layout and visibility refinements: `0dda08208`.
- Independently proposed upstream implementation: `a4f011dec`.
- [Upstream PR #8693](https://github.com/ghostfolio/ghostfolio/pull/8693).

NG retains its own visibility controls and endpoint architecture.
Selected numerical formatting and resilience improvements
have been transferred from the upstream contribution.

The upstream qualification does not replace qualification
of the integrated NG implementation.

## Limitations

The external feed may change or become unavailable.
The index is not a trading signal or investment recommendation.
No additional API key or database migration is required.

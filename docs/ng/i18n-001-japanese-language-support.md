# I18N-001 - Japanese language support

## Status

Known upstream limitation, also present in the
Ghostfolio NG 3.105.0 baseline.

Deferred by the NG maintainer during the 3.107.0 upgrade.

## Findings

Japanese is included in the Angular localization
configuration and its XLIFF catalog is present.

The shared SUPPORTED_LANGUAGE_CODES configuration
excludes Japanese through a commented entry.

The exclusion originates from the upstream Japanese
localization contribution:

- Commit: cea20fa5f
- Pull request: #7132

## Runtime evidence

All 14 localized frontend builds are distributed
successfully through HTTP.

Japanese JavaScript, CSS and service worker manifest
checksums match the packaged artifacts.

However, Japanese is not enabled in the shared backend
language configuration.

The Japanese HTML response retains 16 unresolved
template placeholders. Root language negotiation with
a Japanese Accept-Language header falls back to English.

The other 13 localized HTML responses have no remaining
template placeholders.

## Release treatment

Preserve the existing upstream language configuration
and all Japanese translation units.

Do not describe the 14 compiled localizations as 14
fully qualified and enabled backend languages.

No Japanese activation change is included in this
release upgrade.

## Future resolution

Qualify Japanese activation independently, including:

- Language selection and user preferences.
- Language negotiation and redirects.
- HTML metadata interpolation.
- Sitemap generation.
- Localized OAuth security-header handling.
- Subscription-related language handling.
- Browser-level functional acceptance.

The original upstream reason for keeping Japanese
disabled has not been established.

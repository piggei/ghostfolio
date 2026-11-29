# Directa phase 2 — complete-export qualification

Date: 2026-11-29. Branch: `integration/ghostfolio-all-pr`. This report qualifies the implementation locally; final acceptance in the development GUI remains with the user. No production database, release workflow, push or publication is involved.

## Decisive test: the complete private export

The supplied CSV was read locally, without copying it into the repository. Its 356 movements were exercised through the actual `DirectaAdapter`, `BrokerInstrumentResolver`, `BrokerImportService`, Yahoo listing provider, Prisma persistence and canonical `CashManagementService`. Borsa Italiana and justETF responses were fetched live; no market responses or portfolio-specific ISIN mappings were seeded or mocked. The qualification runner uses direct HTTP transport; identity verification in the application explicitly disables optional AI web-fetch substitution.

The database was disposable PostgreSQL at a separate local port, named `cash_test_directa2`, with current migrations applied. The relevant instrument catalog was initially empty. A disposable account was explicitly opened at zero on the day before the first source movement. That is a test setup, **not an assertion about the user's correct opening balance**. Preview write checks begin after this setup and include profiles, activities, cash events, broker provenance, persisted cash projection and account settings. The runner removes its own user, cash and newly created profiles afterward.

The CSV and XLSX contain equivalent movement information; Phase 2 continues using CSV. Original files, personal names, account identifiers and transaction references are absent from versioned fixtures and this report.

## Instrument outcomes

| Outcome                    | Distinct instruments | Meaning in this run                                                                                                                                                                                                                                                                                                     |
| -------------------------- | -------------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatically resolved     |                **7** | No instrument choice supplied; exact published identity and quote metadata yield one listing consistent with the broker ticker and source currency.                                                                                                                                                                     |
| Resolved with confirmation |                **4** | Initially blocked because multiple valid listings share the broker ticker and EUR currency. The qualification explicitly selects verified Borsa Italiana alternatives, simulating a test user's confirmation. These four are **not automatic resolutions** and have not yet been confirmed by the real user in the GUI. |
| Unresolvable               |                **0** | No instrument in this file lacked sufficient reliable evidence. Unsupported identities and provider failures remain blocked in negative tests; zero here does not establish universal broker coverage.                                                                                                                  |

All eleven distinct instruments were investigated from a fresh catalog, including the ten previously unresolved in Phase 1. First preview: 242 importable operation groups and 56 blocked groups. After the four verified choices: all 298 operation groups importable, none blocked or excluded. Live discovery took approximately 11.2 seconds in the recorded final run; this is an observation, not a latency guarantee.

To avoid publishing the portfolio's instrument mapping, cases below use report-local labels in source encounter order:

| Case | Operations | Initial outcome       | Verified alternatives |
| ---- | ---------: | --------------------- | --------------------: |
| I01  |          6 | Automatic             |                     1 |
| I02  |         18 | Automatic             |                     1 |
| I03  |          9 | Automatic             |                     1 |
| I04  |         19 | Confirmation required |                     3 |
| I05  |         27 | Confirmation required |                     5 |
| I06  |         19 | Automatic             |                     1 |
| I07  |          7 | Confirmation required |                     3 |
| I08  |          5 | Automatic             |                     2 |
| I09  |         22 | Automatic             |                     3 |
| I10  |         27 | Automatic             |                     3 |
| I11  |          3 | Confirmation required |                     3 |

An automatic case can have other verified listings whose ticker or currency differs: only one matches all available broker attributes. The four pending cases have multiple matching EUR alternatives across real markets, not artificial missing-ticker restrictions. Their alternatives include Xetra, Amsterdam or Paris as well as Borsa Italiana. The private qualification JSON retains the public listing proofs for local inspection; it is not committed.

## Withholding and cash reconciliation

- **356/356** source movements recognized; no unsupported movements and no exclusions in the decisive import.
- **24/24** dividend withholding relationships attach automatically, using the unique compatible income identity, family, two dates, currency and amount bounds. No manual tax links are supplied.
- The 24 amounts total **−€200.02**. They reduce the corresponding gross dividends once; the former discrepancy disappears without changing a source amount, inventing income or adding a balancing entry.
- Source net cash **€515.43**; planned net cash **€515.43**; duplicate, excluded and unresolved amounts **€0** at first import.
- Persisted result: **162 activities, 298 cash movements, 356 provenance records**. Attached trading/dividend costs do not become duplicate manual cash charges.
- Final persisted balance **€515.43**, equal to the source net plus the explicitly declared zero test opening.
- Reimport recognizes **356 duplicates** and adds no activities, cash movements or provenance. No financial records are overwritten.
- Preview creates no profiles, activities, cash events or provenance. An attempted commit without negative-balance consent rolls back all these tables, including newly attempted profile creation. A separate explicitly confirmed commit then succeeds.

### Dates and balance limitation

229 source rows have different operation and settlement dates. Both remain in provenance; cash booking uses the explicitly accepted operation-date policy. The supplied report is descending, so the planner replays it chronologically and reverses source encounter order within the same date. No intraday execution timestamps are present. With the declared zero opening, the recorded minimum is **−€2.37**, although daily closes do not fall below zero. This value is not clamped and no opening balance or financial adjustment is inferred. The test commit explicitly permits that negative minimum; the real user must review the account opening, chronology and consent in the GUI.

## Automated verification

Synthetic tests complement the complete-file result; they do not replace it. They cover independently proven listings and markets, generic non-Italian mapping, invalid identities, catalog conflicts, provider failures/retries, repeated ISIN caching, withholding ambiguity, settlement/reference incompatibility, combined taxes above gross, corrections, duplicate withholding, operation exclusions, late withholding against an existing dividend, atomic rollback, stale digests, concurrency, ownership and backup/restore idempotency.

Recorded passing checks:

| Check                                                                                         | Result                                   |
| --------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Broker, provider transport and authorization regression run                                   | 6 suites, 101 tests passed               |
| Final independent identity/cost recheck, including the new anonymous multi-instrument fixture | 2 suites, 11 tests passed                |
| Import/export/restore, module and security regression run in Europe/Rome                      | 9 suites, 64 tests and 1 snapshot passed |
| Dialog, choices, consent, diagnostics and all-locale message coverage                         | 9 tests passed                           |
| API and client TypeScript                                                                     | Passed, no diagnostics                   |
| Affected quiet lint                                                                           | All 4 projects passed in the commit hook |
| Formatting and whitespace                                                                     | Passed, hooks retained                   |
| Final Italian application build                                                               | Passed                                   |

These suites overlap; the counts must not be added as unique coverage. No skipped database test is counted as passing. The core PostgreSQL cash gate ran all five suites and **143 tests without skips in UTC**, then **143 without skips in Europe/Rome**. The redesigned dialog checks all **76 new messages in each of 13 locales**, filters and grouped cost outcomes, invalidation and localized API failures. TypeScript, quiet lint, formatting and the final Italian build passed before completion. Existing Sass deprecations and a pre-existing unrelated missing Ghostfolio-backup translation may be emitted by the build; no Phase-2 message translation is missing.

No manual desktop-browser acceptance is claimed. The final functional validation remains the user's original-file import on the development instance.

## Reproduce the full-file check locally

Provision a disposable migrated PostgreSQL database, with a `cash_test_` name at `127.0.0.1`, and set `CASH_TEST_DATABASE_URL`. Never point this command at a production database. Set `DIRECTA_CSV_PATH` to the private CSV and `DIRECTA_REPORT_PATH` to a private output path outside the repository. A fresh relevant catalog is required by default.

```sh
npx esbuild scripts/qualify-directa-import.ts --bundle --platform=node \
  --packages=external --format=cjs --tsconfig=apps/api/tsconfig.app.json \
  --outfile=/tmp/directa-qualification.cjs
NODE_PATH="$PWD/node_modules" node /tmp/directa-qualification.cjs
```

By default this performs preview only. `DIRECTA_CONFIRM_MARKET='Borsa Italiana'` explicitly simulates choosing the sole verified EUR candidate on that market for pending instruments; it is never counted as automatic discovery. `DIRECTA_COMMIT=true` additionally exercises persistence, negative-consent rejection/rollback and reimport. The actual-file commit scenario also needs `DIRECTA_CONFIRM_NEGATIVE=true` because of the observed negative test minimum. These flags authorize only this disposable test scenario. Existing catalogs can be qualified separately with `DIRECTA_ALLOW_CATALOG=true`, without attributing their seeded discoveries to the fresh-catalog result.

## Remaining practical limits

The adapter still supports EUR statements/accounts with no foreign monetary leg. Known market registries bound listing verification; unavailable providers and unsupported markets stay blocked. An already imported dividend receiving new withholding later requires manual reconciliation, since changing its financial output would violate the no-overwrite rule. No Phase-2 migration, automated account opening or preference change is introduced. Live evidence can change or become unavailable, so a changed listing set invalidates the preview digest instead of silently proceeding.

# Ghostfolio-NG Home Assistant Add-on Changelog

## 3.112.0

### Official Ghostfolio updates

#### [Ghostfolio 3.112.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.112.0)

##### Added

- Set up the language localization for Russian (`ru`)

##### Changed

- Upgraded `@nestjs/throttler` from version `6.5.0` to `6.8.0`

##### Fixed

- Fixed the error message in the _Live Demo_ if the language of the URL differs from the language in the user settings
- Fixed the missing reset of the user on logout (e.g. after an expired session or the creation of an account from the _Live Demo_)
- Fixed the missing reset of the impersonation mode on logout (e.g. after an expired session)
- Fixed the localization of the month in the tooltip of the dividend and investment timeline
- Fixed the validation of the start date in the endpoint to get the market data of a benchmark
- Fixed the redaction of the values in the dividend timeline in a restricted view
- Fixed the redaction of the values in the investment timeline in a restricted view
- Fixed the date shift of the splits in the asset profile dialog of the admin control panel for users in a time zone behind UTC (experimental)
- Fixed the missing validation of dates in the future in the endpoint to add a split of an asset profile (experimental)

##### Special Thanks

- @resenorlando

### Integration-specific changes

- fix(ng): finalize Ghostfolio 3.112.0 qualification (77d5c4129)
- chore(ng): prepare 3.112.0 release candidate metadata (I09) (f5378c484)
- fix(ng): preserve stock split calendar dates in market data responses (I08b) (5dd1d1cf9)
- fix(ng): normalize restricted investment and dividend series by absolute maximum (I08a) (bd4a7f5b3)
- test(ng): cover real session reset, Scratchpad isolation and language permissions (I07b) (97d0c1009)
- fix(ng): integrate upstream session reset and permission-aware language navigation (I07a) (aa3387406)
- ci(ng): gate candidate qualification on localized catalogs and Docker artifacts (I06f.4) (5fec2ac7e)
- fix(ng): protect inactive locale consent routes and test language selection (I06f.3) (72c4c7a20)
- fix(i18n): require explicit authorization for new Russian baseline catalog (I06f.2) (5be9a6374)
- test(ng): cover Russian catalog, bundle and disabled locale behavior (I06f.1) (01e0824e4)
- feat(i18n): complete Russian catalog with reviewed stable routes and terms (I06e.9) (f03f941ec)
- feat(i18n): translate Russian dynamic messages and ICU plurals (I06e.8) (438b8d372)
- feat(i18n): reconcile Russian catalog and complete plain NG translations (I06e.7c) (6d9e1d20a)
- feat(i18n): translate Russian advanced financial guides (I06e.7b) (4ad08c58d)
- feat(i18n): translate Russian benchmark and remaining interface labels (I06e.7a) (13ff89270)
- feat(i18n): translate Russian documentation and financial resources (I06e.6) (4f54f453a)
- feat(i18n): translate Russian navigation and authentication messages (I06e.5) (fdf55e257)
- feat(i18n): translate Russian broker import and restore messages (I06e.4) (4026398bb)
- feat(i18n): translate Russian portfolio and cash management labels (I06e.3) (21b642530)
- feat(i18n): translate Russian operational and administrative labels (I06e.2) (655a24155)
- feat(i18n): translate Russian financial terminology (I06e.1) (ff69c3657)
- build(ng): import upstream Russian catalog and extend locale audits (I06d) (91ffb70ca)
- fix(ng): localize chart tooltips and cover Russian formatting (I06c) (313213052)
- refactor(ng): reconcile upstream language selection and public pages (I06b) (6bd3a8933)
- refactor(ng): reconcile upstream language configuration and API consumers (I06a) (78c5bcf6b)
- build(ng): integrate upstream throttler 6.8.0 (I05) (1561581e3)
- fix(ng): integrate upstream stock split date validation (I04) (2e247d970)
- fix(ng): correct Jest transformer pattern insertion (I03) (01cbc6dbe)
- test(ng): reconcile upstream Jest ESM transformer (I03) (6ae8888a2)
- refactor(ng): integrate upstream watchlist service relocation (I02) (764dfa865)
- chore(ng): integrate upstream 3.112.0 standalone changes (I01) (8e6df3d38)

## 3.111.0

### Official Ghostfolio updates

#### [Ghostfolio 3.111.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.111.0)

##### Added

- Added a warning indicator to the net worth in the portfolio summary if the exchange rate is missing
- Set up the language localization for Hungarian (`hu`)
- Added support for _Docker Secrets_ via the `_FILE` suffix of the secret environment variables in the _Docker_ image

##### Changed

- Harmonized the style of various buttons
- Deprecated the `api/v1/portfolio/holding` endpoints in favor of the `api/v1/portfolio/holdings` endpoints
- Upgraded `countries-and-timezones` from version `3.11.0` to `3.13.0`
- Upgraded `ngx-skeleton-loader` from version `14.0.0` to `14.1.0`
- Upgraded `stripe` from version `23.3.0` to `23.4.0`

##### Fixed

- Fixed the unrequested switch to an experimental language for logged-in users
- Fixed the missing 200-Day trend in the benchmarks of the markets overview and in the watchlist
- Fixed the warning indicator in the overview if the exchange rate is missing

##### Special Thanks

- @robot2006

### Integration-specific changes

- fix(ci): distinguish Docker Secrets scripts from GitHub secret references (94ca70a62)
- merge(ng): integrate qualified Ghostfolio 3.111.0 candidate (1e4104868)
- feat(ui): colorize holdings performance values (eca656f67)

## 3.110.1

### Official Ghostfolio updates

#### [Ghostfolio 3.110.1](https://github.com/ghostfolio/ghostfolio/releases/tag/3.110.1)

##### Added

- Added a confirmation dialog to the close holding button of the holding detail dialog

##### Changed

- Improved the style of the action buttons in the benchmark detail dialog on mobile
- Improved the style of the action buttons in the holding detail dialog on mobile
- Improved the get quotes functionality of the _Financial Modeling Prep_ service by setting the market state based on the timestamp of the quote
- Upgraded `papaparse` from version `5.7.0` to `5.7.2`

##### Fixed

- Fixed the visibility of the close holding button in the holding detail dialog
- Fixed the parsing of text columns and dates with a time zone in the import of activities from CSV files
- Fixed the value of the accounts if the exchange rate is missing
- Fixed the buying power in the portfolio summary if the exchange rate is missing
- Fixed the allocations on the public page if the exchange rate is missing
- Fixed the status of the Ghostfolio data provider if the subscription has expired

##### Special Thanks

- @divitperiwal

### Integration-specific changes

- docs: align Home Assistant promotion instructions (30995bcf7)
- fix(benchmark): return an empty series when market data is unavailable (5057e8837)
- fix(portfolio): preserve valuation availability through FX bootstrap (c76f934df)
- Merge Ghostfolio 3.110.1 into Ghostfolio NG (f9622030f)
- fix(prisma): use default error formatting (00e999001)
- fix(i18n): shorten benchmark market column labels (3825f0846)
- fix(dev): start Docker automatically when unavailable (d51de3c0a)

## 3.109.1

### Integration-specific changes

- test(ng): derive expected build locales from Angular configuration (5389bc2e0)
- merge(ng): reconcile qualified market data fixes and release infrastructure (2aca5f285)
- perf(ng): batch historical market data upserts with split write fences (e7a094ddc)
- fix: use minimal Prisma error formatting (#8705) (d4889a892)
- fix: clear pending Redis health check timeout (#8704) (f2f3584e1)
- fix(ng): make benchmark trends resilient to missing daily observations (2c52b3cef)
- fix(ng): restore the 200-day benchmark trend (#8703) (a705726f5)

## 3.109.0

### Official Ghostfolio updates

#### [Ghostfolio 3.109.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.109.0)

##### Changed

- Harmonized the default expiration date to one month in the create or update access dialog
- Harmonized the default expiration date to one month on the authorization consent screen of OAuth 2.1 for the server of the Model Context Protocol (MCP) (experimental)
- Extended the user detail dialog in the users section of the admin control panel to include the date of the first activity and the number of holdings
- Extended the _Storybook_ stories of the portfolio proportion chart component
- Improved the performance of the portfolio snapshot calculation by loading the historical market data per asset profile
- Improved the language localization for Swedish (`sv`)
- Upgraded `prettier` from version `3.10.1` to `3.10.3`

##### Fixed

- Fixed the portfolio totals and currency conversions if the exchange rate is missing
- Fixed the values in base currency of the activities and the fees if the exchange rate is missing
- Fixed the empty state of the portfolio proportion chart component (with 2 levels) if a value is zero

##### Special Thanks

- @MeHalogen
- @RamiNoodle733

### Integration-specific changes

- docs(ng): simplify About improvements section (af38acad6)
- ci(ng): require PostgreSQL qualification for Docker candidates (0a10b1c53)
- chore(ng): finalize 3.109.0 release qualification (421d20f29)
- fix(ng): refine user deletion and complete migration regression coverage (ab3039d8d)
- docs(ng): complete localized guide and release documentation (5eac6a5d9)
- merge(ng): integrate Ghostfolio 3.109.0 (73b04ac86)
- fix(ng): prevent layout shifts in About chapter navigation (4924af8c3)
- feat(ng): refine market sentiment and complete localized documentation (466db8838)
- fix(ng): refine market sentiment layout and visibility controls (0dda08208)
- merge(ng): integrate FearGreedFlow market sentiment (5b53ac28e)
- ci(ng): retain settings concurrency checks in PostgreSQL regression gate (2508e8b58)
- fix(ng): preserve legacy defaults and qualify notification contract (5962249b8)
- ci(ng): qualify atomic settings changes across API and workspace (15d83dfd1)
- test(ng): qualify settings lock isolation, timeout and request burst (e87fc0b7f)
- test(ng): qualify settings initialization, rollback and restore contention (822b17f7b)
- fix(ng): serialize user settings updates with owner row lock (5ab1907b0)
- test(ng): fix portfolio targets JSON fixture and postgres health check (3d151561e)
- test(ng): reproduce lost concurrent user settings updates (6344bb4e9)

## 3.108.1

### Integration-specific changes

- fix(ng): separate mobile navigation preferences from web settings (58655fca6)
- docs(ng): consolidate feature guides and localization (e027af51b)
- docs(release): consolidate broker import release notes (8a92ebae0)

## 3.108.0

### Official Ghostfolio updates

#### [Ghostfolio 3.108.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.108.0)

##### Added

- Set up the language localization for Swedish (`sv`)
- Added a confirmation message to the authorization consent screen of OAuth 2.1 for the server of the Model Context Protocol (MCP) (experimental)
- Added a tool to get the scratchpad to the server of the Model Context Protocol (MCP) (experimental)

##### Changed

- Improved the usability of the splits table in the asset profile dialog of the admin control panel by adding an actions menu and a confirmation dialog for the deletion (experimental)
- Skipped the _EOD Historical Data_ and _Financial Modeling Prep_ services without an API key in the get quotes and get historical functionality of the data provider service
- Upgraded `@rekog/mcp-nest` from version `2.0.9` to `2.3.0`
- Upgraded `Nx` from version `23.3.1` to `24.1.1`

##### Fixed

- Fixed the values in base currency in the holding detail dialog if the exchange rate is missing
- Fixed the missing localization of the portfolio proportion charts in the asset profile details dialog of the admin control panel
- Fixed the cash balance update in the transfer between accounts and in the creation of an activity if the exchange rate is missing

##### Special Thanks

- @0xNorin

### Integration-specific changes

- fix(test): gate causal FX PostgreSQL integration on explicit configuration (f5a1eebae)
- fix(deps): mitigate effect and underscore vulnerabilities (a11e37d22)
- fix(deps): mitigate inherited dependency vulnerabilities (f72646244)
- refactor(ui): simplify portfolio performance labels (10746f112)
- fix(data-gathering): validate historical job dates (98bd192c8)
- merge: integrate Ghostfolio upstream 3.108.0 into NG (6e93f609b)
- fix(subscription): adopt upstream active subscription guard (11314246a)
- fix(subscription): adopt upstream active subscription guard (06e86028d)
- fix(data-provider): adopt upstream API key guard (e2db944e2)
- fix(data-provider): adopt upstream API key guard (117ad8064)

## 3.107.1

### Integration-specific changes

- style: format Spookyfolio preference changes (dabf720a4)
- test: cover Angular Spookyfolio preference controls (91969683a)
- test: cover Spookyfolio settings persistence and authorization (ade0f1890)
- feat(i18n): localize Spookyfolio preferences (27a749fbd)
- feat: add Spookyfolio settings controls (21d941de9)
- feat: add Spookyfolio user preferences (eb2920650)

## 3.107.0

### Official Ghostfolio updates

#### [Ghostfolio 3.107.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.107.0)

##### Added

- Added the note to the overview tab of the account detail dialog
- Added a scratchpad to the user account page (experimental)

##### Changed

- Localized the number formatting of the proportion of net worth and the markets on the allocations page
- Localized the number formatting of the safe withdrawal rate selector on the _FIRE_ page (experimental)
- Localized the number formatting of the y-axis labels in the benchmark comparator
- Localized the number formatting of the percentage in the tooltip of the portfolio proportion chart component
- Localized the number formatting in the tooltip of the world map chart component
- Improved the usability of the dialogs by setting the initial focus to the dialog instead of the close button
- Extended the _Storybook_ stories of the line chart component
- Improved the language localization for Portuguese (`pt`)
- Improved the language localization for Ukrainian (`uk`)
- Upgraded `@internationalized/number` from version `3.6.9` to `3.6.10`
- Upgraded `chart.js` from version `4.6.2` to `4.6.3`

##### Fixed

- Fixed the gradient of the line chart component for negative values
- Fixed the deletion of the market data of a currency in the historical market data table of the admin control panel
- Fixed the investment of a holding which is bought and sold on the same day in the portfolio calculation

##### Special Thanks

- @EuJotaj
- @isihussain
- @ohad6k

#### [Ghostfolio 3.106.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.106.0)

##### Changed

- Localized the number formatting of the y-axis labels in the investment chart component
- Localized the number formatting of the y-axis labels in the _FIRE_ calculator
- Skipped the data providers that cannot handle a symbol in the get quotes functionality of the data provider service
- Removed the deprecated `api/v1/admin/user`, `api/v1/user/:id` and `api/v1/user/:id/access-token` endpoints in favor of the `api/v1/users` endpoints
- Improved the language localization for Japanese (`ja`)
- Upgraded `stripe` from version `23.1.0` to `23.3.0`
- Upgraded `undici` from version `8.12.4` to `8.14.1`

##### Fixed

- Fixed an issue with the empty holdings section of a portfolio without holdings in the _Copy AI prompt to clipboard_ actions on the analysis page and in the tool to get the portfolio of the server of the Model Context Protocol (MCP) (experimental)
- Fixed an issue with the algebraic sign of a percentage rounded to zero in the _Copy AI prompt to clipboard_ actions on the analysis page and in the tools of the server of the Model Context Protocol (MCP) (experimental)
- Fixed the status code of the endpoint to add an asset profile if the asset profile already exists

##### Special Thanks

- @davidcelekli
- @jellyfishing2346
- @yuk1-kondo

### Integration-specific changes

- fix(i18n): complete Questrade production translations (c82659932)
- test(import): reconcile Questrade CI contracts (959a644a4)
- feat(import): add transactional Questrade CSV execution (5118bda80)
- feat(import): integrate Questrade preview with NG 3.107.0 (f3131a550)
- Merge upstream Ghostfolio 3.107.0 into Ghostfolio NG (9ba1d5183)
- merge: integrate Ghostfolio upstream 3.106.0 into NG (122752275)

## 3.105.2

### Integration-specific changes

- test(ng): reconcile settlement and route security contracts (5c48354de)
- docs(ng): document patrimonial MWR architecture and qualification (d31e6b313)
- fix(portfolio): consolidate patrimonial MWR and financial consistency (400c31e34)
- docs(ng): document financial timezone qualification (5c371ab9a)
- fix(portfolio): normalize financial accounting dates across timezones (bd28bad13)
- fix(pnl): support all portfolio performance calculation methods (444a00dde)
- fix(i18n): refine Italian portfolio analysis labels (d8692f5a7)
- docs(ng): document daily and cumulative PnL charts (4429000fa)
- fix(activities): align cash and import actions (a0d283fde)
- fix(accounts): align account action buttons (80f304564)

## 3.105.1

### Integration-specific changes

- style(portfolio): format PnL chart range label (473fd3560)
- fix(portfolio): keep PnL chart section stable during range changes (2dec28441)
- fix(portfolio): resolve PnL lint and formatting diagnostics (5d368fbfc)
- ci(portfolio): extend PnL formatting diagnostics and focused tests (62e24ef3e)
- test(portfolio): cover PnL range boundaries and independent requests (ec0ac3c2c)
- fix(i18n): localize PnL chart range controls in all catalogs (c4236a1c9)
- fix(portfolio): guard empty PnL requests and cover range switching (c6af34eb5)
- feat(portfolio): add independent PnL chart date ranges (b24caf4f1)
- style: apply CI-generated Prettier formatting patch (9257c4daa)
- ci: add isolated PnL qualification diagnostics (29dd085f5)
- fix(portfolio): satisfy optional chaining lint checks (339c5ce20)
- feat(i18n): localize the PnL dashboard across all supported languages (0e5e0d828)
- test(portfolio): cover dedicated PnL page and shared chart requests (53648d47d)
- fix(portfolio): refine PnL availability, theme and settings presentation (ff1ff0ea5)
- fix(portfolio): require complete NAV observations from portfolio inception (71382a640)
- fix(portfolio): keep monetary charts independent of calendar display unit (44a83847c)
- feat(portfolio): add shared-range daily and cumulative PnL charts (a339ecd53)
- feat(portfolio): move PnL calendar to dedicated home navigation page (473c62a84)

## 3.105.0

### Official Ghostfolio updates

#### [Ghostfolio 3.105.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.105.0)

##### Added

- Added the authorization consent screen of OAuth 2.1 for the server of the Model Context Protocol (MCP) (experimental)

##### Changed

- Improved the style of the loading indicators in the tables
- Moved the tags in the overview tab of the account detail dialog from experimental to general availability
- Migrated _Storybook_ from `@storybook/angular` to `@storybook/angular-vite` and removed `@angular-devkit/build-angular`
- Deprecated the `api/v1/admin/profile-data` endpoints in favor of the `api/v1/asset-profiles` endpoints
- Extended the endpoint to update the asset profile data (`PATCH api/v1/asset-profiles/:dataSource/:symbol`) in the _Public API_ to support all the fields of the asset profile (experimental)
- Hardened the validation of the countries and the sectors in the endpoint to update the asset profile data
- Hardened the validation of the request body in the endpoint to test the scraper configuration
- Upgraded `@trivago/prettier-plugin-sort-imports` from version `6.0.2` to `6.0.3`
- Upgraded `chartjs-chart-treemap` from version `4.2.2` to `5.0.2`

##### Fixed

- Fixed the rendering of the country flags in _Chromium_-based browsers on _Windows_
- Fixed an internal server error in the endpoints with an invalid data source parameter

##### Special Thanks

- @fchatterji

### Integration-specific changes

- fix(build): preserve localized production bundle integrity (c43bb147f)
- fix(i18n): reconcile and complete localized catalogs (67d3cf188)
- chore(integration): merge Ghostfolio 3.105.0 (112d6c25b)
- feat(ng): localize feature settings and update documentation (58d2336bd)
- feat(ng): make experimental features generally available (fc319b55b)
- feat(ng): add independent overview visibility settings (37b498faa)
- feat(ng): decouple features from experimental settings (05fd68783)
- fix(ng): show PnL percentages in presenter mode (36a50caf5)

## 3.104.0

### Official Ghostfolio updates

#### [Ghostfolio 3.104.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.104.0)

##### Added

- Added the authorization preview and consent endpoints of OAuth 2.1 to the server of the Model Context Protocol (MCP) (experimental)

##### Changed

- Extended the benchmark detail dialog to include the minimum and the maximum price (experimental)
- Extended the content of the pricing page
- Changed the serve executor of the client from `@nx/angular:dev-server` to `@angular/build:dev-server`
- Hardened the authentication with _Google_
- Hardened the authentication with _OpenID Connect_ (`OIDC`) (experimental)
- Hardened the validation of the request bodies in the authentication endpoints
- Hardened the validation of the request bodies in the subscription endpoints
- Improved the language localization for Korean (`ko`)
- Upgraded the `Node.js` engine from version `>=22.23.5` to `>=22.24.0` (`package.json`)
- Upgraded `ionicons` from version `8.1.0` to `8.1.1`

##### Fixed

- Fixed the validation of the holdings in the asset profile endpoints
- Fixed the allocation of the holdings in imported asset profiles
- Fixed the exposed `X-Powered-By` header in the responses of _Bull Board_

##### Special Thanks

- @CokeRoach
- @ofri-peretz

### Integration-specific changes

- fix(client): resolve Markdown imports in Vite worktrees (ab10ddd69)
- chore(integration): merge Ghostfolio 3.104.0 (3aa79c19d)

## 3.103.0

### Official Ghostfolio updates

#### [Ghostfolio 3.103.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.103.0)

- Added an empty state to the benchmark detail dialog
- Added `oauthRefreshTokenHash` to the `Access` database schema

##### Changed

- Moved the refresh tokens of OAuth 2.1 in the server of the Model Context Protocol (MCP) from _Redis_ to the database (experimental)
- Improved the language localization for French (`fr`)
- Upgraded the _Docker_ actions in the _Docker image CD_ _GitHub Action_
- Upgraded `bootstrap` from version `5.3.8` to `5.3.9`
- Upgraded `bull-board` from version `9.10.4` to `9.14.0`
- Upgraded `chart.js` from version `4.6.1` to `4.6.2`

##### Fixed

- Fixed the missing error state in the benchmark detail dialog
- Fixed the keyboard selection of the _Manage Benchmarks_ option in the benchmark comparator on the analysis page
- Fixed the swapped percentages in the static portfolio analysis rule: _Fees_ (Fee Ratio)
- Fixed the missing historical market data of watchlist items before the date of the first activity
- Fixed the missing mapping for Congo in the country weightings of the _Financial Modeling Prep_ service
- Fixed an internal server error in the authentication with _OpenID Connect_ (`OIDC`) if it is disabled (experimental)

##### Special Thanks

- @Catsuri33

### Integration-specific changes

- feat(distribution): add native NG deployment progress (076f63a4a)
- chore(distribution): update NG Docker actions (95f80a75c)
- fix(i18n): translate unsupported backup format message (6432879d1)
- fix(import): use type-only imports in broker DTO (e641edcb4)
- fix(tooling): use bundled dotenv CLI for npm scripts (af748ea92)
- chore(ng): merge upstream Ghostfolio 3.103.0 (734d08bbb)

## 3.102.0

### Official Ghostfolio updates

#### [Ghostfolio 3.102.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.102.0)

##### Added

- Added a _Manage Asset Profile_ button for administrators to the benchmark detail dialog
- Added a _Manage Currencies_ option for administrators to the base currency selector in the user settings of the user account page
- Added the token endpoint of OAuth 2.1 to the server of the Model Context Protocol (MCP) (experimental)

##### Changed

- Extended the coupon system to support the duration extension of the current subscription offer
- Pinned the _Node.js_ version in `.nvmrc` and reused it in the _Build code_ _GitHub Action_
- Upgraded `@ionic/angular` from version `8.8.12` to `8.8.19`
- Upgraded `ionicons` from version `8.0.13` to `8.1.0`

##### Fixed

- Fixed the date shift of the market data in the portfolio calculation in time zones behind UTC
- Fixed the date shift of the historical market data in the asset profile dialog and the holding detail dialog for users in a time zone behind UTC
- Fixed the dates of manually entered historical market data in time zones other than UTC
- Fixed the missing labels of the docker image

##### Special Thanks

- @CoderVJain
- @jfjauvin
- @Manavagg2003
- @piggei

### Integration-specific changes

- fix(distribution): make release tests dependency-free (3c3abed21)
- docs(ng): document account preferences and experimental IBKR preview (9b2c84152)
- feat(accounts): configure cash preferences in account dialogs (176f890c9)
- chore(ng): merge upstream Ghostfolio 3.102.0 (8ec59e092)
- test(import): qualify IBKR Flex profile and read-only reconciliation (40e2798ef)
- feat(import): expose IBKR capabilities and source identity evidence (08f7e5105)
- fix(import): align IBKR Flex profile with official specifications (5402b0562)
- test(import): qualify IBKR Flex preview and safety (eecac611c)
- feat(ng): add read-only IBKR import preview (ab5cab0ad)
- feat(import): add IBKR Flex profile validation and parser (7f17d1428)
- fix(distribution): include Directa upstream PR in release notes (604d05a4c)

## 3.101.0

### Official Ghostfolio updates

#### [Ghostfolio 3.101.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.101.0)

##### Changed

- Improved the language localization for Chinese (`zh`)
- Upgraded `dotenv` from version `18.0.9` to `18.0.10`
- Upgraded `ng-extract-i18n-merge` from version `3.4.0` to `3.5.0`
- Upgraded `prettier` from version `3.9.10` to `3.10.1`
- Upgraded `prisma` from version `7.10.0` to `7.10.1`
- Upgraded `yahoo-finance2` from version `4.0.5` to `4.0.6`

##### Fixed

- Fixed the duplicate data point of today in the chart of the holding detail dialog
- Fixed the case-insensitive sorting in the platform management of the admin control panel
- Fixed the case-insensitive sorting in the tag management of the admin control panel
- Fixed the missing localization of the range label in the paginator
- Fixed the requests of the twitter bot service with dummy credentials

### Integration-specific changes

- docs(distribution): announce Directa broker import in release notes (73d64a509)
- docs(ng): document Directa broker import in About and README (3b602ab12)
- test(ng): qualify Directa phase two with the complete export (d5ccf57f7)
- feat(ng): guide Directa review with localized verified choices (997974584)
- feat(ng): resolve Directa listings and reconcile dividend withholding (50e18bf06)
- feat(ng): add Directa import preview and source menu (898712676)
- feat(ng): add atomic Directa broker import (3766d6ed5)
- chore(ng): merge upstream Ghostfolio 3.101.0 (ce3699f40)

## 3.100.8

### Integration-specific changes

- fix(portfolio): preserve PnL history when adding empty accounts (f5130d8e5)
- docs(ng): document ETF enrichment in all supported languages (ec2a595f1)
- feat(data-provider): add Invesco and Amundi ETF compositions (62c1c5d6d)
- fix(data-provider): verify Vanguard listings when justETF is incomplete (c4339f51e)
- fix(data-gathering): preserve ETF identities and complete compositions (91bb320e8)
- feat(data-provider): discover ETF compositions by verified identity (ab9a5a7b8)
- fix(data-provider): verify unique justETF canonical identity (a365239e1)

## 3.100.7

### Integration-specific changes

- feat(data-provider): add WisdomTree ETF composition enhancer (f9516068c)
- feat(data-provider): improve Xtrackers ETF composition parsing (d966d747e)
- fix(data-provider): make justETF canonical parsing order-independent (74d6309da)
- feat(data-provider): add experimental ISIN resolver (8103072be)

## 3.100.6

### Integration-specific changes

- docs(ng): pin ETF integration documentation reference (a15864298)
- docs(ng): document ETF composition integration (0fa814791)
- feat(ng): integrate ETF composition data enhancers (b6ebe398b)

## 3.100.5

### Integration-specific changes

- fix(ng): preserve synthetic cash activity precision (0ace723fa)

## 3.100.4

### Integration-specific changes

- test(ng): update About guide assertions for portfolio targets (151ce040a)
- i18n(it): refine fixed income terminology (ec0be3726)
- docs(ng): document portfolio targets and update release references (c74aeabaf)
- feat(ng): integrate portfolio targets and drift analysis (ebde0bd0e)
- fix(dev): align Node.js version with engine requirement (84676134d)

## 3.100.3

### Integration-specific changes

- i18n(it): improve Italian localization in Ghostfolio NG (90a493835)

## 3.100.2

### Integration-specific changes

- fix(about): support chapter navigation in scroll container (b53f21f71)
- fix(portfolio): preserve complete weekly PnL across months (088491ae5)

## 3.100.1

### Integration-specific changes

- fix(i18n): localize portfolio replacement across supported languages (19b56ee7b)
- docs(distribution): register portfolio replacement in release notes (ff4922822)
- docs(portfolio): add NG replacement integration reference (f25fa7282)
- docs(portfolio): document replacement and localize user guide (676e86070)
- feat(portfolio): add transactional portfolio data replacement (758a28bfb)
- style: normalize Ghostfolio-NG integration baseline formatting (71ced2d2a)
- fix(ci): align cash PostgreSQL port mapping with test guards (06032d561)

## 3.100.0

### Official Ghostfolio updates

#### [Ghostfolio 3.100.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.100.0)

##### Changed

- Upgraded the `Node.js` engine from version `>=22.23.4` to `>=22.23.5` (`package.json`)
- Upgraded `dotenv` from version `18.0.3` to `18.0.9`
- Upgraded `stripe` from version `23.0.1` to `23.1.0`
- Upgraded `undici` from version `8.12.3` to `8.12.4`

##### Special Thanks

- @dtslvr
- @KenTandrian
- @ZainnQureshii

### Integration-specific changes

- fix(ci): align distribution workflows with Node.js 22.23.5 (a106bb1c2)
- chore(ng): merge upstream Ghostfolio 3.100.0 (28fae438c)

## 3.99.4

### Official Ghostfolio updates

No new official Ghostfolio release since the previous integration build (3.99.0).

#### Additional upstream changes

##### Changed

- Upgraded `@modelcontextprotocol/core` and `@modelcontextprotocol/server` from version `2.3.1` to `2.4.0`
- Upgraded `@modelcontextprotocol/node` from version `2.1.1` to `2.1.2`
- Upgraded `@rekog/mcp-nest` from version `2.0.8` to `2.0.9`

### Integration-specific changes

- fix(ng): isolate portfolio module provider registration test (a881f79d8)
- fix(ng): update API security snapshot and isolate ESM tests (79400b573)
- feat(ng): finalize integrated distribution and documentation (2957c0974)
- feat(ng): expose gated MWR and TWR benchmark comparison modes (219f72bf9)
- feat(benchmark): evaluate annualized activity-matched MWR series (32d0b8727)
- refactor(mwr): extract XIRR with strict legacy numerical parity (82d0bc7b4)
- feat(benchmark): add incremental daily TWR evaluator (afc67fa84)
- merge(ng): integrate activity-matched benchmark (6ca7cd8ac)
- docs(ng): fix README file permissions (f7e69bd18)
- docs(ng): add feature screenshots and distribution README (67d094447)

## 3.99.3

### Integration-specific changes

- ci: trigger Ghostfolio-NG integration release (f0c04418d)

## 3.99.2

### Integration-specific changes

- fix(distribution): improve Ghostfolio-NG release descriptions (376872bf1)

## 3.99.0

### Official Ghostfolio updates

#### [Ghostfolio 3.99.0](https://github.com/ghostfolio/ghostfolio/releases/tag/3.99.0)

##### Added

- Added `comment` to the `AccountBalance` database schema as a preparation for notes in the account balances
- Added the discovery endpoints of OAuth 2.1 to the server of the Model Context Protocol (MCP) (experimental)

##### Changed

- Improved the _Storybook_ stories of the accounts table component
- Improved the _Storybook_ stories of the activities table component
- Changed the build executor of the client from `@nx/angular:browser-esbuild` to `@nx/angular:application`
- Improved the language localization for German (`de`)
- Improved the language localization for Polish (`pl`)
- Improved the language localization for Spanish (`es`)
- Upgraded `ngx-skeleton-loader` from version `13.0.0` to `14.0.0`

##### Special Thanks

- [**@dtslvr**](https://github.com/dtslvr)
- [**@KenTandrian**](https://github.com/KenTandrian)
- [**@kodzonko**](https://github.com/kodzonko)
- [**@Lyndros**](https://github.com/Lyndros)

### Integration-specific changes

- test(roai): update cash ledger balance mocks ([c8613e2](https://github.com/piggei/ghostfolio/commit/c8613e2ebe2df70e26a3479ad39ca3a25860c431))
- ci: qualify Ghostfolio-NG 3.99 candidate ([f46d511](https://github.com/piggei/ghostfolio/commit/f46d511d6ff760bd6701f37e323bfef243710893))
- Merge Ghostfolio 3.99.0 into Ghostfolio-NG candidate ([796c996](https://github.com/piggei/ghostfolio/commit/796c9961a3365047f527641651e4f719a0e3d801))

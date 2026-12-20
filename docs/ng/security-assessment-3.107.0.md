# Ghostfolio NG 3.107.0 — Security assessment

## Status

- Assessment date: 2026-12-20
- Upstream release: 3.107.0
- Functional qualification: passed.
- Targeted dependency hardening: passed.
- Residual risk disposition: maintainer-approved deferral.
- Security gate: accepted with documented residual risk.
- Vulnerability-free certification: not provided.

## Qualified source and image identity

- Qualified application tree: `f0f4485878e3f99d740606d00e5b8499d7dd655e`
- Integration checkpoint: `122752275f9ca0de92f4606acad55b6934c97c75`
- Upstream merge parent: `d216a82e7ca7f8afb3227ea5316c37e04241598d`
- Local qualification image: `sha256:c5c20c9a3d4890e9664692533d13d45937c4e920274d1e8b6a0cc92df8c7ec81`
- Qualification architecture: Linux amd64.

The image above is the locally qualified application image,
not the subsequently published release image.

The documentation-only consolidation changes the Git tree
without changing the qualified application sources.

## Targeted dependency hardening

| Package                             | Previous | Qualified |
| ----------------------------------- | -------- | --------- |
| @nestjs/platform-express            | 11.2.6   | 11.2.9    |
| body-parser                         | 2.3.0    | 2.4.0     |
| multer                              | 2.4.0    | 2.5.0     |
| Undici under @ai-sdk/provider-utils | 7.30.0   | 7.30.1    |

The existing NG Undici 8.14.1 dependency is preserved.

The changes use narrowly scoped npm overrides and a
compatible NestJS platform adapter version.

No unrelated lockfile package entries were added or removed.

### Differential audit

| Severity | Before | After |
| -------- | -----: | ----: |
| Critical |      4 |     4 |
| High     |     14 |    10 |
| Moderate |     17 |    17 |
| Low      |      2 |     2 |
| Total    |     37 |    33 |

Full dependency graph findings decreased from 89 to 86.

Ten targeted advisories were resolved. No new advisory
or increased severity was reported by the comparative audit.

These totals count npm audit package findings, including
transitive effects, rather than independent vulnerabilities.

## Qualification evidence

- Reproducible dependency installation completed.
- Production and test TypeScript checks passed.
- Post-hardening functional regressions: 208/208.
- Docker production build passed.
- Effective packaged dependency versions verified.
- Runtime dependency file inventory: 44,648 entries.
- Unchanged dependency files: 44,604.
- Expected library file changes: 43.
- Expected internal npm lockfile change: 1.
- Unexpected dependency changes: none.
- Compiled API identical to the previously qualified image.
- All 14 localization catalogs preserved.
- All 149 migration checksums preserved.
- Runtime health and liveness passed.
- Existing runtime database contents preserved.
- PostgreSQL and Redis services preserved.
- Unrelated containers preserved.
- Final authenticated browser acceptance: 6/6.

## Residual dependency risk

The post-hardening npm audit reports 33 package findings.

Of these, 25 match package paths in the qualified image's
internal npm lockfile and eight are not listed in that
inventory.

Package presence alone does not establish exploitability.
Absence from the npm inventory does not exclude inclusion
in compiled application bundles.

### Critical findings

Angular Build, Piscina and Vite are primarily associated
with development and compilation.

They are not listed in the qualified runtime npm inventory.
Their build-time and supply-chain risks remain relevant.

The reported Cross-spawn advisories concern Windows-specific
behavior. The qualified application image runs on Linux.

These observations reduce the assessed runtime exposure
but do not constitute a complete exploitability analysis.

### Google Sheets dependency chain

Google Spreadsheet, Axios, Follow-redirects and Node-forge
remain subject to residual findings.

The reviewed Google Sheets implementation obtains its
document identifier and credentials from server configuration.

Modernization of this dependency chain is deferred to a
dedicated maintenance activity with compatibility tests.

Remote service responses and conditional library behavior
remain relevant to the residual risk.

### JSONPath and HTML selectors

The Manual data provider evaluates configured JSONPath
expressions and CSS selectors against remote content.

The direct scraper testing endpoint requires JWT
authentication and the accessAdminControl permission.

The reviewed Underscore advisory concerns denial of service
through unbounded recursion.

The authorization analysis does not establish that every
persistent scraper configuration path is administrator-only.

Existing SSRF controls do not independently eliminate
selector evaluation or parser-related risks.

These findings remain residual risks, not resolved findings.

### Other dependency groups

- Prisma and Effect: defer structural upgrades pending
  upstream compatibility and dedicated qualification.
- Bull, Bull Board and UUID: coordinated maintenance.
- Hono and related dependencies: conditional exposure
  remains subject to further analysis.
- Fast URI: retain as a residual validation-related risk.
- Cheerio and CSS selector dependencies: retain residual
  parsing and selector-related risks.
- Angular Router: no production SSR exposure identified
  in the reviewed application architecture.
- KaTeX and ngx-markdown: reviewed Markdown consumers
  use distributed static content.
- Semver and remaining build dependencies: deferred
  maintenance.

## Operational recommendations

- Restrict administrative access to trusted operators.
- Configure scraper sources and selectors conservatively.
- Restrict outbound connectivity where operationally feasible.
- Keep PostgreSQL and Redis inaccessible from public networks.
- Use HTTPS for externally accessible deployments.
- Enable optional integrations only when required.
- Protect CI credentials and dependency installation processes.
- Reassess the residual findings during subsequent upgrades.

## Limitations

This assessment is not a penetration test.

It does not demonstrate non-exploitability of every advisory,
every transitive execution path or every deployment
configuration.

No claim is made that the remaining critical or high
findings have been fixed.

The assessment concerns the qualified local Linux image.
Published image identity, architecture-specific artifacts
and Home Assistant deployment require their own release
verification.

I18N-001 remains deferred: 14 distributed frontend
localizations do not imply 14 fully enabled backend languages.

## Maintainer decision

The maintainer approved retaining the qualified application
and dependency versions and deferring structural dependency
changes.

The release may proceed through the remaining Git and
distribution gates with the residual risk documented here.

This decision does not authorize an automatic push,
publication or deployment.

## Residual package inventory

The following inventory preserves the package-level findings
from the qualified comparative npm audit.

| Package               | Severity | Runtime npm inventory | Affected range                                |
| --------------------- | -------- | --------------------- | --------------------------------------------- |
| `@angular/build`      | critical | Not listed            | <=22.3.0-rc.0                                 |
| `cross-spawn`         | critical | Matching path present | 7.0.0 - 7.1.0                                 |
| `piscina`             | critical | Not listed            | 5.0.0 - 5.3.1                                 |
| `vite`                | critical | Not listed            | 8.0.0 - 8.1.6                                 |
| `@angular/router`     | high     | Not listed            | 22.0.0 - 22.2.0                               |
| `@prisma/config`      | high     | Matching path present | >=6.13.0-dev.1                                |
| `axios`               | high     | Matching path present | <=0.32.0                                      |
| `effect`              | high     | Matching path present | <=3.22.0                                      |
| `follow-redirects`    | high     | Matching path present | 1.16.0 - 1.16.1                               |
| `google-spreadsheet`  | high     | Matching path present | 3.0.0 - 3.3.0                                 |
| `jsonpath`            | high     | Matching path present | *                                             |
| `node-forge`          | high     | Matching path present | <=1.4.3                                       |
| `prisma`              | high     | Matching path present | >=6.13.0-dev.1                                |
| `underscore`          | high     | Matching path present | <=1.13.7                                      |
| `@bull-board/api`     | moderate | Matching path present | 5.3.0 \|\| >=8.2.0                            |
| `@bull-board/express` | moderate | Matching path present | 5.3.0 \|\| >=8.2.0                            |
| `@bull-board/nestjs`  | moderate | Matching path present | >=8.2.0                                       |
| `@bull-board/ui`      | moderate | Matching path present | >=8.2.0                                       |
| `@hono/node-server`   | moderate | Matching path present | <=2.1.2                                       |
| `@nestjs/bull`        | moderate | Matching path present | *                                             |
| `beasties`            | moderate | Not listed            | 0.0.26 - 0.4.3                                |
| `bull`                | moderate | Matching path present | >=2.0.0                                       |
| `cheerio`             | moderate | Matching path present | >=1.0.0-rc.1                                  |
| `cheerio-select`      | moderate | Matching path present | >=1.0.0                                       |
| `css-select`          | moderate | Matching path present | 2.1.0 - 6.0.0                                 |
| `css-what`            | moderate | Matching path present | 2.0.0 - 8.0.0                                 |
| `fast-uri`            | moderate | Matching path present | 3.0.0 - 3.1.8                                 |
| `hono`                | moderate | Matching path present | <=4.13.15                                     |
| `semver`              | moderate | Matching path present | <=5.7.2 \|\| 6.0.0 - 6.3.1 \|\| 7.0.0 - 7.8.5 |
| `terser`              | moderate | Not listed            | 5.0.0 - 5.51.2                                |
| `uuid`                | moderate | Matching path present | <11.1.1                                       |
| `katex`               | low      | Not listed            | 0.11.0 - 0.18.1                               |
| `ngx-markdown`        | low      | Not listed            | 8.2.0 - 22.1.0                                |

## Advisory references

- **cross-spawn:** cross-spawn: Command injection on Windows when spawning batch files
  - Severity: critical
  - Affected range: `>=7.0.0 <7.1.0`
  - Reference: https://github.com/advisories/GHSA-ghv9-86vm-4v8m
- **cross-spawn:** cross-spawn: Argument injection on Windows via backslashes before a double quote
  - Severity: high
  - Affected range: `>=7.0.4 <7.1.0`
  - Reference: https://github.com/advisories/GHSA-m6qr-m48x-3xhh
- **cross-spawn:** cross-spawn: Command injection on Windows when the command is not a plain program name or path
  - Severity: high
  - Affected range: `>=7.0.0 <7.1.1`
  - Reference: https://github.com/advisories/GHSA-w3gc-668g-rf8f
- **piscina:** piscina: Prototype-pollution gadget in ThreadPool.options allows RCE via execArgv / loadBalancer / env
  - Severity: critical
  - Affected range: `>=5.0.0 <5.3.2`
  - Reference: https://github.com/advisories/GHSA-67c8-pqhq-4rmx
- **vite:** launch-editor: escapeCmdArgs() omits % escaping on Windows
  - Severity: moderate
  - Affected range: `>=8.0.0 <=8.1.5`
  - Reference: https://github.com/advisories/GHSA-698v-4r3x-3vcv
- **vite:** launch-editor: Editor CLI flag misinterpretation causing arbitrary command execution for some editors
  - Severity: moderate
  - Affected range: `>=8.0.0 <=8.1.5`
  - Reference: https://github.com/advisories/GHSA-r825-w8mm-5pxw
- **vite:** launch-editor: `fs.existsSync()` existence check can be bypassed on Windows
  - Severity: high
  - Affected range: `>=8.0.0 <=8.1.5`
  - Reference: https://github.com/advisories/GHSA-587h-7wmj-h5pm
- **vite:** Vite: Cross origin script execution through Vite custom middleware
  - Severity: low
  - Affected range: `>=8.0.0 <=8.1.5`
  - Reference: https://github.com/advisories/GHSA-9jrq-w75r-8gcw
- **vite:** Vite: Files outside `server.fs.allow` could be served when project paths match system paths on non-Windows machine
  - Severity: moderate
  - Affected range: `>=8.0.0 <=8.1.5`
  - Reference: https://github.com/advisories/GHSA-rq7h-c2jc-7f22
- **vite:** Vite: Network-exposed development server permits remote code execution
  - Severity: critical
  - Affected range: `>=8.0.0 <8.1.7`
  - Reference: https://github.com/advisories/GHSA-p4f5-76q4-ffq7
- **@angular/router:** Angular Server-Side Rendering (SSR): Denial of Service via Numeric URL Matrix Parameters
  - Severity: high
  - Affected range: `>=22.0.0 <22.2.0`
  - Reference: https://github.com/advisories/GHSA-ff3f-86qr-9cv3
- **@angular/router:** @angular/router: Denial of Service via Unmatched Empty-Path Outlet Route Matching in Server-Side Rendering (SSR)
  - Severity: high
  - Affected range: `>=22.0.0 <22.2.1`
  - Reference: https://github.com/advisories/GHSA-62vg-58rm-qff7
- **@angular/router:** @angular/router: Denial of Service via RouterLink Query Parameter Retention in Server-Side Rendering (SSR)
  - Severity: high
  - Affected range: `>=22.0.0 <22.2.1`
  - Reference: https://github.com/advisories/GHSA-57xq-rjx2-v5xh
- **axios:** Axios Cross-Site Request Forgery Vulnerability
  - Severity: moderate
  - Affected range: `>=0.8.1 <0.28.0`
  - Reference: https://github.com/advisories/GHSA-wf5p-g6vw-rhxx
- **axios:** axios Requests Vulnerable To Possible SSRF and Credential Leakage via Absolute URL
  - Severity: high
  - Affected range: `<0.30.0`
  - Reference: https://github.com/advisories/GHSA-jr5f-v2jv-69x6
- **axios:** Axios has a NO_PROXY Hostname Normalization Bypass that Leads to SSRF
  - Severity: moderate
  - Affected range: `<0.31.0`
  - Reference: https://github.com/advisories/GHSA-3p68-rc4w-qgx5
- **axios:** Axios: Authentication Bypass via Prototype Pollution Gadget in `validateStatus` Merge Strategy
  - Severity: moderate
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-w9j2-pvgh-6h63
- **axios:** Axios: Incomplete Fix for CVE-2025-62718 — NO_PROXY Protection Bypassed via RFC 1122 Loopback Subnet (127.0.0.0/8) in Axios 1.15.0
  - Severity: high
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-pmwg-cvhr-8vh7
- **axios:** Axios: Null Byte Injection via Reverse-Encoding in AxiosURLSearchParams
  - Severity: low
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-xhjh-pmcv-23jw
- **axios:** Axios: no_proxy bypass via IP alias allows SSRF
  - Severity: moderate
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-m7pr-hjqh-92cm
- **axios:** Axios' HTTP adapter-streamed uploads bypass maxBodyLength when maxRedirects: 0
  - Severity: moderate
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-5c9x-8gcm-mpgx
- **axios:** Axios: HTTP adapter streamed responses bypass maxContentLength
  - Severity: moderate
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-vf2m-468p-8v99
- **axios:** Axios: Prototype Pollution Gadgets - Response Tampering, Data Exfiltration, and Request Hijacking
  - Severity: high
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-pf86-5x62-jrwf
- **axios:** Axios: Header Injection via Prototype Pollution
  - Severity: high
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-6chq-wfr3-2hj9
- **axios:** Axios: XSRF Token Cross-Origin Leakage via Prototype Pollution Gadget in `withXSRFToken` Boolean Coercion
  - Severity: moderate
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-xx6v-rp6x-q39c
- **axios:** Axios is Vulnerable to Denial of Service via `__proto__` Key in mergeConfig
  - Severity: high
  - Affected range: `<=0.30.2`
  - Reference: https://github.com/advisories/GHSA-43fc-jf86-j433
- **axios:** Axios has Unrestricted Cloud Metadata Exfiltration via Header Injection Chain
  - Severity: moderate
  - Affected range: `<0.31.0`
  - Reference: https://github.com/advisories/GHSA-fvcv-3m26-pcqx
- **axios:** Axios: unbounded recursion in toFormData causes DoS via deeply nested request data
  - Severity: moderate
  - Affected range: `<=0.31.0`
  - Reference: https://github.com/advisories/GHSA-62hf-57xw-28j9
- **axios:** Axios: Regular Expression Denial of Service (ReDoS) via Cookie Name Injection
  - Severity: high
  - Affected range: `<=0.31.1`
  - Reference: https://github.com/advisories/GHSA-hfxv-24rg-xrqf
- **axios:** Axios: Proxy-Authorization Credential Leak to Origin Server Across HTTP-to-HTTPS Redirect in Axios Node.js HTTP Adapter
  - Severity: high
  - Affected range: `<=0.31.1`
  - Reference: https://github.com/advisories/GHSA-p92q-9vqr-4j8v
- **axios:** Axios: Proxy-Authorization header leaks to redirect target when proxy is re-evaluated to direct connection
  - Severity: high
  - Affected range: `<=0.31.1`
  - Reference: https://github.com/advisories/GHSA-j5f8-grm9-p9fc
- **axios:** axios Vulnerable to Credential Theft and Response Hijacking via Prototype Pollution Gadget in Config Merge
  - Severity: high
  - Affected range: `>=0.19.0 <0.31.1`
  - Reference: https://github.com/advisories/GHSA-3g43-6gmg-66jw
- **axios:** axios has DoS & Header Injection via Prototype Pollution Read-Side Gadgets in axios merge functions
  - Severity: moderate
  - Affected range: `<=0.31.1`
  - Reference: https://github.com/advisories/GHSA-898c-q2cr-xwhg
- **axios:** axios's shouldBypassProxy does not recognize IPv4-mapped IPv6 addresses, allowing NO_PROXY bypass (incomplete fix for CVE-2025-62718)
  - Severity: high
  - Affected range: `<=0.31.1`
  - Reference: https://github.com/advisories/GHSA-pjwm-pj3p-43mv
- **axios:** Axios: Prototype pollution gadgets can alter axios request construction
  - Severity: moderate
  - Affected range: `<0.33.0`
  - Reference: https://github.com/advisories/GHSA-mmx7-hfxf-jppx
- **axios:** Axios: Nested axios option objects can consume polluted prototype values
  - Severity: moderate
  - Affected range: `>=0.8.0 <0.33.0`
  - Reference: https://github.com/advisories/GHSA-7q8q-rj6j-mhjq
- **effect:** Effect: ReDoS in Schema.TemplateLiteral compiled regex
  - Severity: high
  - Affected range: `<=3.22.0`
  - Reference: https://github.com/advisories/GHSA-7589-6fvf-x4pw
- **follow-redirects:** follow-redirects array-form headers bypass cross-origin credential stripping
  - Severity: high
  - Affected range: `>=1.16.0 <1.16.1`
  - Reference: https://github.com/advisories/GHSA-q3jh-wrc6-jgq8
- **follow-redirects:** follow-redirects sensitiveHeaders regex escaping can expose credential headers
  - Severity: high
  - Affected range: `>=1.16.0 <1.16.1`
  - Reference: https://github.com/advisories/GHSA-8r9p-f939-6h3c
- **follow-redirects:** follow-redirects: Cross-realm sensitiveHeaders arrays are discarded and custom credentials can follow redirects
  - Severity: high
  - Affected range: `>=1.16.0 <=1.16.1`
  - Reference: https://github.com/advisories/GHSA-mrwp-f3q8-3g9p
- **node-forge:** Forge: ASN.1 OID first arc truncation in asn1.oidToDer
  - Severity: low
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-4642-5mcj-2rqw
- **node-forge:** Forge: Prototype Pollution in forge.http cookie handling via a malicious Set-Cookie
  - Severity: moderate
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-6wvx-3r32-xmcg
- **node-forge:** Forge: TLS client crash when the server sends no certificate
  - Severity: moderate
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-525v-9gp9-w22h
- **node-forge:** Forge: Regular expression denial of service in PEM decoding (pem.decode)
  - Severity: high
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-7wch-p9px-956x
- **node-forge:** Forge: Denial of Service via infinite loop in BigInteger.modInverse() with negative input (incomplete fix of CVE-2026-33891)
  - Severity: low
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-h6cr-wjv9-3cpp
- **node-forge:** Forge: verifyCertificateChain() removes trusted CA certificates with the same subject from the CA store
  - Severity: low
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-4487-j8r4-4g2f
- **node-forge:** Forge: AES-GCM authentication bypass via unvalidated tagLength option
  - Severity: moderate
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-5cwg-6vw7-rj6p
- **node-forge:** Forge: PKCS#12 MAC forgery and constant-key PBE via zero iteration count
  - Severity: high
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-jc66-7q78-782g
- **node-forge:** Forge: Denial of service in TLS record processing via a record interleaved with a fragmented handshake message
  - Severity: high
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-8hrf-8g6f-7xwp
- **node-forge:** Forge: Denial of service in TLS record processing via call stack exhaustion
  - Severity: high
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-hqq3-7jhf-c5jx
- **node-forge:** Forge: X.509 basicConstraints bypass in verifyCertificateChain() via deprecated extension OIDs 2.5.29.10 and 2.5.29.13
  - Severity: high
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-5x38-2vff-x55p
- **node-forge:** Forge: Certificate signature verified with the issuer's RSA signature scheme
  - Severity: low
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-9wg5-mj3p-v49q
- **node-forge:** Forge: Incomplete PKCS#7 padding validation in AES/DES CBC and ECB decryption
  - Severity: low
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-2vgq-wchc-25w7
- **node-forge:** Forge: X.509 pathLenConstraint not enforced by verifyCertificateChain() for CA certificates without keyUsage
  - Severity: moderate
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-h46v-rmh6-fq4f
- **node-forge:** Forge: RSA PKCS#1 v1.5 signature forgery via non-canonical DigestInfo encoding
  - Severity: high
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-6qrw-m8cv-hcxf
- **node-forge:** Forge: Ed25519 signature verification accepts small-order public keys
  - Severity: low
  - Affected range: `<=1.4.2`
  - Reference: https://github.com/advisories/GHSA-6889-vf6x-f3g5
- **node-forge:** Forge: TLS client crash on an unsupported ServerHello compression method
  - Severity: moderate
  - Affected range: `<=1.4.2`
  - Reference: https://github.com/advisories/GHSA-w4xr-hqv8-ch44
- **node-forge:** Forge: TLS client crash on a handshake record received without a session
  - Severity: moderate
  - Affected range: `<=1.4.2`
  - Reference: https://github.com/advisories/GHSA-j8rw-jp99-435v
- **node-forge:** Forge: ReDoS in forge.http response header and cookie trimming
  - Severity: moderate
  - Affected range: `>=0.1.2 <=1.4.2`
  - Reference: https://github.com/advisories/GHSA-6cv4-p8m7-4r25
- **node-forge:** node-forge: RSA PKCS#1 v1.5 signature forgery via extra elements in nested DigestAlgorithm
  - Severity: high
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-2g46-22mc-6gwp
- **node-forge:** Forge: RSA multi-prime private keys are read as two-prime keys, and signatures leak a factor of the modulus
  - Severity: low
  - Affected range: `<=1.4.3`
  - Reference: https://github.com/advisories/GHSA-w73w-hhm4-q25p
- **node-forge:** Forge: ASN.1 resource exhaustion via BIT STRING decoding in asn1.fromDer
  - Severity: high
  - Affected range: `<=1.4.0`
  - Reference: https://github.com/advisories/GHSA-rhr8-3pm8-cq29
- **underscore:** Underscore has unlimited recursion in _.flatten and _.isEqual, potential for DoS attack
  - Severity: high
  - Affected range: `<=1.13.7`
  - Reference: https://github.com/advisories/GHSA-qpx9-hpmf-5gmw
- **@hono/node-server:** @hono/node-server: `serveStatic` decodes the request path a second time, leading to bypass of middleware on static paths
  - Severity: moderate
  - Affected range: `>=1.19.10 <2.1.3`
  - Reference: https://github.com/advisories/GHSA-rmxm-3fg6-px4f
- **@hono/node-server:** @hono/node-server: Backslash in the request path is parsed as a path separator, bypassing path-based access control at a reverse proxy
  - Severity: moderate
  - Affected range: `<1.19.18`
  - Reference: https://github.com/advisories/GHSA-jpvv-r467-5p4w
- **css-what:** css-what accepts and re-emits raw CSS structural delimiters in selectors (scope-escape / CSS injection in consumers)
  - Severity: moderate
  - Affected range: `>=3.0.0 <8.1.0`
  - Reference: https://github.com/advisories/GHSA-4x64-245j-54h4
- **css-what:** css-what: Deeply nested selectors overflow the parser call stack
  - Severity: moderate
  - Affected range: `>=2.0.0 <8.1.0`
  - Reference: https://github.com/advisories/GHSA-2xp8-p559-r942
- **css-what:** css-what: Serializing deeply nested selector ASTs exhausts the call stack
  - Severity: moderate
  - Affected range: `>=3.0.0 <8.1.0`
  - Reference: https://github.com/advisories/GHSA-9j36-46c5-8qff
- **fast-uri:** fast-uri vulnerable to URI scheme spoofing via percent-encoded scheme decoding
  - Severity: moderate
  - Affected range: `>=3.0.0 <3.1.9`
  - Reference: https://github.com/advisories/GHSA-w74x-v6f9-j3xg
- **fast-uri:** fast-uri vulnerable to improper path equivalence in relative reference normalization
  - Severity: low
  - Affected range: `>=3.0.0 <3.1.9`
  - Reference: https://github.com/advisories/GHSA-xhq7-xmqj-769h
- **fast-uri:** fast-uri vulnerable to host confusion via unchecked WHATWG host canonicalization
  - Severity: moderate
  - Affected range: `>=3.1.3 <3.1.9`
  - Reference: https://github.com/advisories/GHSA-wjr9-j795-jxcr
- **fast-uri:** fast-uri vulnerable to scheme injection via an unescaped first-segment colon in suffix references
  - Severity: low
  - Affected range: `>=3.0.0 <3.1.9`
  - Reference: https://github.com/advisories/GHSA-333x-w4r6-6crp
- **hono:** Hono: `mount()` and `app.mount()` can forward a path that bypasses middleware scoped inside the mount prefix
  - Severity: moderate
  - Affected range: `<4.13.16`
  - Reference: https://github.com/advisories/GHSA-4m76-xfj5-7975
- **hono:** Hono: RegExpRouter skips wildcard middleware for some route sets and for paths with an encoded line terminator
  - Severity: moderate
  - Affected range: `>=4.1.4 <=4.13.15`
  - Reference: https://github.com/advisories/GHSA-h7mg-cq63-vhpq
- **hono:** Hono: `csrf()` does not check requests sent by hyperlink auditing (`text/ping`)
  - Severity: moderate
  - Affected range: `<4.13.16`
  - Reference: https://github.com/advisories/GHSA-46wx-v44x-9hh2
- **hono:** Hono: `validator('form')` skips validation for `multipart/form-data` requests with extra parameters
  - Severity: moderate
  - Affected range: `>=4.5.1 <=4.13.15`
  - Reference: https://github.com/advisories/GHSA-4h7h-rv7c-7m2v
- **hono:** Hono: `css` helper does not escape a closing tag split between the template and an interpolated value, allowing HTML injection
  - Severity: low
  - Affected range: `>=3.12.0 <=4.13.15`
  - Reference: https://github.com/advisories/GHSA-3gg2-335m-rxc6
- **semver:** node-semver has Regular Expression Denial of Service (ReDoS) in range parsing
  - Severity: moderate
  - Affected range: `>=7.0.0 <7.8.6`
  - Reference: https://github.com/advisories/GHSA-rfgr-cjwv-66j6
- **semver:** node-semver has Regular Expression Denial of Service (ReDoS) in range parsing
  - Severity: moderate
  - Affected range: `>=6.0.0 <6.3.2`
  - Reference: https://github.com/advisories/GHSA-rfgr-cjwv-66j6
- **semver:** node-semver has Regular Expression Denial of Service (ReDoS) in range parsing
  - Severity: moderate
  - Affected range: `<5.7.3`
  - Reference: https://github.com/advisories/GHSA-rfgr-cjwv-66j6
- **terser:** Terser: Input sourcemap sourcesContent leaks, revealing input source code
  - Severity: moderate
  - Affected range: `>=5.0.0 <5.51.3`
  - Reference: https://github.com/advisories/GHSA-6jpm-p5cq-9q44
- **uuid:** uuid: Missing buffer bounds check in v3/v5/v6 when buf is provided
  - Severity: moderate
  - Affected range: `<11.1.1`
  - Reference: https://github.com/advisories/GHSA-w5hq-g745-h8pq
- **katex:** KaTeX: Existing prototype pollution can bypass trust restrictions
  - Severity: low
  - Affected range: `>=0.11.0 <0.18.2`
  - Reference: https://github.com/advisories/GHSA-238p-pmpm-9mq7

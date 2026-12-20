# Kadam Cloud Web — Security Baseline

This document records how the web application is checked against OWASP guidance. It is a verification checklist, not a claim that the application is penetration-tested or fully secure.

## Reviewed security references

- [OWASP Cheat Sheet Series](https://cheatsheetseries.owasp.org/) — implementation guidance for authentication, sessions, access control, input validation, file uploads, secrets, and HTTP security headers.
- [OWASP Web Security Testing Guide](https://github.com/OWASP/wstg) — repeatable web and API testing methodology. The project is developing WSTG 5.0; use the versioned stable guide when recording formal test IDs.
- [OWASP Application Security Verification Standard 5.0.0](https://github.com/OWASP/ASVS/tree/v5.0.0) — verification requirements for application security controls.
- [OWASP ZAP](https://github.com/zaproxy/zaproxy) — passive baseline DAST scan of the deployed web application.
- [Semgrep](https://github.com/semgrep/semgrep) — static analysis for application code and secret patterns.
- [OWASP Juice Shop](https://github.com/juice-shop/juice-shop) — intentionally vulnerable training application only. It is not a library to embed in production; use it as a separate local lab for learning and scanner practice.

## Automated checks in this repository

| Check | Where it runs | Scope |
| --- | --- | --- |
| TypeScript validation, automated tests, production build | `.github/workflows/ci.yml` | Existing CI pipeline |
| Disposable PostgreSQL migration test | `.github/workflows/ci.yml` | Existing migration fixture; never targets production |
| Semgrep `p/security-audit` and `p/secrets` | `.github/workflows/security.yml` on PRs and pushes to main | Static code and secret-pattern scan |
| OWASP ZAP baseline | `.github/workflows/security.yml` weekly or manually | Passive baseline scan of `https://kadam-cloud.onrender.com`; no active attack scan |

Semgrep Community Edition is a useful first-pass scanner, but it is not a replacement for full interprocedural SAST/SCA/secrets coverage or human review. Review and triage findings instead of suppressing rules without evidence.

The ZAP job is deliberately not run on every pull request because the production deployment may not contain the proposed branch. It performs a limited baseline scan against the configured production URL. Baseline scans use spidering and passive checks; do not change this workflow to an active scan against production without a separately approved test plan.

## Existing controls observed during repository review

The current server implementation includes several useful controls that should be preserved and regression-tested:

- API responses set `Cache-Control: no-store` and apply a same-origin resource policy.
- The API uses an origin allowlist rather than wildcard CORS.
- Express JSON request bodies have explicit size limits and malformed/oversized JSON is handled without returning stack traces.
- Authenticated API routes validate Supabase sessions server-side with `auth.getUser(token)`.
- Sensitive endpoints have rate-limit middleware.
- Avatar upload validates image signatures and enforces a size limit.
- Server-side configuration does not return the Supabase service-role key from the public runtime-config endpoint.
- The repository contains share-token, pairing, account-deletion, rate-limit, and security-hardening tests plus PostgreSQL migration fixture checks.

These observations are based on source review only. They do not prove that every route, database policy, storage object, or production environment variable is configured correctly.

## Release verification checklist

### Identity, authentication, and sessions
- [ ] Verify sign-up, sign-in, password reset, email verification, and logout flows.
- [ ] Verify expired, revoked, malformed, and wrong-user access tokens are rejected server-side.
- [ ] Verify session tokens, refresh tokens, and share secrets never appear in logs, URLs, analytics, or client-visible errors.
- [ ] Verify cookie-based state-changing flows (if introduced) have appropriate SameSite, Secure, HttpOnly, and CSRF protections.

### Authorization and Supabase
- [ ] Test every table and RPC as anonymous, user A, and user B; confirm cross-user reads and writes are denied.
- [ ] Verify Storage RLS for upload, download, list, move, copy, and delete in the private `kadam-cloud-files` bucket.
- [ ] Verify share-link access is limited to the intended object, permission, expiry, and password/token rules.
- [ ] Confirm service-role credentials exist only in trusted server environments and are never shipped to Vite/client bundles.
- [ ] Run the PostgreSQL fixture and review migration diffs before applying any migration to the hosted Supabase project.

### Input, API, and browser security
- [ ] Test injection, reflected/stored/DOM XSS, path traversal, IDOR/BOLA, SSRF, open redirects, and mass assignment.
- [ ] Validate every user-controlled identifier, filename, MIME type, content length, and URL on the server.
- [ ] Verify rate limits are effective across multiple application instances and fail safely if the persistent limiter store is unavailable.
- [ ] Review Content Security Policy compatibility and add a CSP only after testing the app, preview, and required external integrations.
- [ ] Confirm CORS permits only intended origins and methods.

### File and media handling
- [ ] Verify file type by content signature where feasible; never trust the browser-supplied MIME type or extension alone.
- [ ] Test archive extraction for zip-slip/path traversal and decompression bombs.
- [ ] Verify previews sanitize untrusted HTML/SVG and isolate active content.
- [ ] Verify signed URLs are short-lived, scoped, and never logged or persisted in public places.
- [ ] Test upload size limits, quotas, duplicate names, and cleanup failures.

### Operations and release
- [ ] Review Semgrep findings and ZAP alerts; record accepted risks with rationale and owner.
- [ ] Review dependency and lockfile advisories before release.
- [ ] Confirm production security headers over HTTPS and inspect redirects, cache behavior, and error responses.
- [ ] Verify backups, account deletion, audit logging, and incident-response procedures.
- [ ] Do not claim a clean security audit solely because automated scanners report no findings.

## Safe testing boundaries

- Run exploit-style and authorization tests only against Kadam Cloud environments you own or have explicit permission to test.
- Use OWASP Juice Shop only as a separate disposable training target, never as part of the production app.
- The automated production ZAP job is passive baseline testing. Active scanning, authenticated destructive testing, and database mutation require a dedicated staging environment and an approved test window.

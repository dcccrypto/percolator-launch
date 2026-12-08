# Security Features

This document outlines the security hardening implemented in the Percolator Launch API.

## 🔒 Security Headers

The API automatically adds the following security headers to all responses:

- **X-Content-Type-Options: nosniff** — Prevents MIME type sniffing
- **X-Frame-Options: DENY** — Prevents clickjacking attacks
- **X-XSS-Protection: 1; mode=block** — Enables browser XSS protection
- **Referrer-Policy: strict-origin-when-cross-origin** — Controls referrer information
- **Strict-Transport-Security** — Enforces HTTPS (only when using HTTPS)

## 🌐 CORS Lockdown

CORS origins are strictly controlled:

- **Development**: Defaults to `http://localhost:3000,http://localhost:3001`
- **Production**: `CORS_ORIGINS` environment variable **must** be set explicitly
- Disallowed origins receive a 403 response
- Configure via `CORS_ORIGINS` environment variable (comma-separated)

Example:
```bash
CORS_ORIGINS=https://percolator-launch.vercel.app,https://app.percolatorlaunch.com
```

## 🔐 WebSocket Authentication

WebSocket connections support optional authentication:

### Configuration

- `WS_AUTH_REQUIRED` — Require authentication. **The default is environment-dependent, not `false`:**
  required when `NODE_ENV=production`, optional otherwise. Setting the variable to
  `true` or `false` overrides that in either direction.
  (Implemented in `percolator-api/src/routes/ws.ts:52-56`; this repo only documents it.)
  Startup fails closed: production without `WS_AUTH_SECRET` exits, and so does
  `WS_AUTH_REQUIRED=true` without a secret.
- `WS_AUTH_SECRET` — Secret key for HMAC tokens (change in production!)

### Authentication Methods

**Method 1: Query Parameter**
```javascript
const ws = new WebSocket('wss://api.percolatorlaunch.com?token=YOUR_TOKEN');
```

**Method 2: First Message**
```javascript
const ws = new WebSocket('wss://api.percolatorlaunch.com');
ws.send(JSON.stringify({ type: 'auth', token: 'YOUR_TOKEN' }));
```

### Token Format

Tokens are HMAC-based:
```
slabAddress:timestamp:signature
```

- **slabAddress**: The market slab address
- **timestamp**: Unix timestamp in milliseconds
- **signature**: HMAC-SHA256 signature

Tokens are valid for 5 minutes.

### Connection Limits

- **Global limit**: 500 concurrent connections (configurable via `MAX_WS_CONNECTIONS`)
- **Per-IP limit**: 5 concurrent connections
- **Subscriptions per client**: 50 markets max
- **Global subscriptions**: 1000 max across all clients
- **Auth timeout**: Connections must authenticate within 5 seconds (if auth required)

## 🧹 Input Sanitization

All user inputs are sanitized using utilities in `@percolator/shared`:

### Functions

**sanitizeString(input, maxLength?)**
- Removes null bytes and control characters
- Trims whitespace
- Limits length (default: 1000 chars)

**sanitizeSlabAddress(input)**
- Validates base58 format
- Checks length (32-44 characters)
- Returns sanitized address or null

**sanitizePagination(limit?, offset?)**
- Clamps limit: 1-500 (default: 50)
- Clamps offset: 0-100000
- Returns safe values

**sanitizeNumber(input, min?, max?)**
- Validates numeric input
- Enforces min/max bounds
- Returns number or null

### Applied To

- All route parameters (slab addresses, etc.)
- All query parameters (limit, offset, hours, etc.)
- WebSocket message payloads

## ✅ Input Validation (Zod)

All environment variables are validated at startup via Zod schemas in `@percolator/shared/validation.ts`. Services fail fast with a clear error if required variables are missing or malformed.

API route parameters and query strings are validated before processing. Invalid types or out-of-range values return 400 before hitting any database or RPC calls.

## 📊 Error Tracking (Sentry)

All three backend services (API, Keeper, Indexer) and the frontend initialize Sentry at startup. Unhandled exceptions and promise rejections are captured automatically. Service name is tagged on each event for filtering.

Configure via the `SENTRY_DSN` environment variable.

## 🚦 Rate Limiting

Rate limiting is applied per-IP with separate limits for read and write operations:

### Limits

- **Read endpoints** (GET, HEAD, OPTIONS): 100 requests/minute
- **Write endpoints** (POST, PUT, DELETE): 10 requests/minute

### Headers

All responses include rate limit headers:

- `X-RateLimit-Limit` — Maximum requests allowed
- `X-RateLimit-Remaining` — Requests remaining in window
- `X-RateLimit-Reset` — Unix timestamp when limit resets

### Violations

Rate limit violations are:
- Logged with IP, path, and method
- Responded with 429 status code

## 🛡️ Best Practices

### For Production

1. **Set CORS_ORIGINS explicitly**
   ```bash
   CORS_ORIGINS=https://your-app.com,https://www.your-app.com
   ```

2. **Enable WebSocket auth for sensitive data**
   ```bash
   WS_AUTH_REQUIRED=true
   WS_AUTH_SECRET=$(openssl rand -hex 32)
   ```

3. **Use HTTPS** to enable HSTS headers

4. **Monitor rate limit logs** for potential abuse

5. **Rotate WS_AUTH_SECRET periodically**

### For Development

1. **Use localhost origins**
   ```bash
   CORS_ORIGINS=http://localhost:3000,http://localhost:3001
   ```

2. **Auth is already off in development** — the default outside
   `NODE_ENV=production` is optional, so no setting is needed. Set it explicitly
   only to override:
   ```bash
   WS_AUTH_REQUIRED=false
   ```

## 📊 Security Monitoring

All security events are logged:

- CORS violations (rejected origins)
- Rate limit violations (IP, path, method)
- WebSocket auth failures
- WebSocket connection limits reached

Check logs with:
```bash
pnpm --filter=@percolator/api dev
```

---

## ⚠️ Known Risk Acceptances

### bigint-buffer (via @solana/spl-token)

- **Package**: `bigint-buffer` (transitive, via `@solana/spl-token`)
- **Issue**: No upstream security fix available as of 2026-03-19
- **Risk**: Theoretical integer overflow/type coercion in BigInt ↔ Buffer conversions
- **Mitigation**: bigint-buffer is used only for SPL token account deserialization (read path); it does not handle untrusted external input in our context
- **Action**: Monitor upstream. Will update as soon as a patched version is released.
- **Accepted by**: Security agent (GH#1421, 2026-03-19)

---

## Internal security review cadence

For a structured, recurring review (quarterly or before major releases), use the [internal security review checklist](docs/internal-security-review-checklist.md). It complements automated checks such as dependency auditing in CI; it does not replace external penetration testing where that is warranted.

## Recorded internal reviews

| Month | Record |
| ----- | ------ |
| 2026-03 | [Internal review (March 2026)](docs/internal-security-review-2026-03.md) |

---

## 🐛 Responsible Disclosure

We take security seriously and appreciate the work of security researchers who help keep Percolator Launch safe for everyone.

### Reporting Vulnerabilities

If you discover a security vulnerability, report it **privately** through GitHub's private vulnerability reporting:

**Report here**: https://github.com/dcccrypto/percolator-launch/security/advisories/new (the repo's **Security** tab, then **Report a vulnerability**)

**Do not open a public GitHub issue, PR or discussion for a security finding**, and do not post it on social media. This covers the app, the backend services and the on-chain programs: report program findings here too.

**What to include**:
- Description of the vulnerability
- Steps to reproduce the issue
- Potential impact and severity
- Any proof-of-concept code (if applicable)
- Your name/handle (if you'd like credit)

### Response Timeline

We commit to:
- **Initial response**: Within 48 hours of report
- **Status update**: Within 7 days with assessment and timeline
- **Resolution**: Security patches released as soon as possible (critical issues: <7 days, high: <14 days, medium: <30 days)
- **Disclosure**: Public disclosure coordinated with reporter (typically 90 days after patch)

### Bug Bounty Program

**Current status**: No bounty is live yet. A bounty for the v2.2 beta is planned; its terms, scope and payouts will be published in this file before it starts.

Until then we will:
- Publicly credit researchers in our security advisories (with permission)
- Provide recognition in our documentation

**Scope**:
- ✅ Percolator Launch web application (frontend)
- ✅ API service, Keeper service, Indexer service
- ✅ On-chain Percolator programs (Solana BPF)
- ❌ Third-party services (Supabase, Helius, Vercel, Railway)
- ❌ Social engineering attacks
- ❌ Physical attacks against infrastructure

### Safe Harbor

We will not pursue legal action against researchers who:
- Act in good faith to report vulnerabilities
- Avoid privacy violations, data destruction, or service disruption
- Do not publicly disclose vulnerabilities before we've had reasonable time to respond
- Follow responsible disclosure practices

### Hall of Fame

Security researchers who have helped improve Percolator Launch:

*(No reports yet — be the first!)*

---

Thank you for helping keep Percolator Launch secure! 🙏

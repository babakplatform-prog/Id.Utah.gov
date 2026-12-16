# Department of Workforce Services — Admin & Bulk Email Platform

Admin dashboard, claimant portal, and Resend bulk email compliance engine deployed on Cloudflare Pages (`id-utah-gov`) at `https://departmentofworkforceservices.com.ng`.

## Package Manager & Build

- **Lockfile / Dependency Install**: `bun` (`bun.lock` is the single lockfile in this repository — do not commit competing `package-lock.json`, `yarn.lock`, or `pnpm-lock.yaml` files).
- **Cloudflare Pages Build Command**: `npm run build` (runs `vite build`)
- **Output Directory**: `dist`

After changing `package.json`, run `bun install` and commit the updated `bun.lock` so Cloudflare Pages' `bun install --frozen-lockfile` step succeeds.

## Environment Secrets (Production & Preview)

Configure the following secrets in Cloudflare Pages (**Settings → Variables and Secrets**) for **both Production and Preview** environments. For local Wrangler / Pages Functions development, copy `.dev.vars.example` to `.dev.vars` (gitignored):

| Variable | Production | Preview | Purpose |
| --- | --- | --- | --- |
| `RESEND_API_KEY` | Required (Secret) | Required (Secret) | Resend API key authorized for `mail.departmentofworkforceservices.com.ng`. |
| `UNSUBSCRIBE_SECRET` | Required (Secret) | Required (Secret) | Server-side secret used to sign and verify HMAC-SHA256 tokens for `/unsubscribe?token=...`. Never expose client-side. |
| `RESEND_WEBHOOK_SECRET` | Required (Secret) | Required (Secret) | Resend webhook signing secret (`whsec_...`) used to verify `svix-id`, `svix-timestamp`, and `svix-signature` on delivery/bounce/complaint events. |
| `ADMIN_ACCESS_CODE` | Required (Secret) | Required (Secret) | Admin console access code verified server-side. Admin routes fail closed when no code is configured. |
| `ADMIN_SESSION_SECRET` | Optional (Secret) | Optional (Secret) | Optional dedicated HMAC key for admin Bearer session tokens (falls back to `UNSUBSCRIBE_SECRET` or D1-persisted signing key). |
| `ADMIN_ALERT_EMAIL` | Optional | Optional | Optional destination email for portal activity alerts. |

## Database Migration & Preview/Production Parity (Cloudflare D1)

This Cloudflare Pages project (`id-utah-gov`) binds `DB` to **two separate D1 databases**:

| Environment | Binding | Database Name | Database ID |
| --- | --- | --- | --- |
| **Production** | `DB` | `id-utah-portal-db` | `f56210ed-d136-44c0-9e5a-62c5a5dd1c71` |
| **Preview** | `DB` | *(separate preview DB — look up via `npx wrangler d1 list`)* | `6f9c4adf-8b61-4387-85ba-a0efcf46afc7` |

**Important Parity Rule**: Because Production and Preview use two distinct D1 databases, **every SQL migration must be applied to BOTH databases** so preview deployments do not fail on missing tables (such as `newsletter_send_logs` or `email_events`).

All statements in `migrations/0002_complete_d1_schema.sql` use `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`, making it safe to run on top of `0001_subscribers_compliance.sql` or on a fresh database:

```bash
# 1. Apply to Production (id-utah-portal-db / f56210ed-d136-44c0-9e5a-62c5a5dd1c71)
npx wrangler d1 execute id-utah-portal-db --remote --file=migrations/0002_complete_d1_schema.sql

# 2. List D1 databases to confirm the exact Preview database name for 6f9c4adf-8b61-4387-85ba-a0efcf46afc7
npx wrangler d1 list

# 3. Apply to Preview (replace <PREVIEW_DB_NAME> with the name matching 6f9c4adf-8b61-4387-85ba-a0efcf46afc7)
npx wrangler d1 execute <PREVIEW_DB_NAME> --remote --file=migrations/0002_complete_d1_schema.sql
```

*(Note: This repository does not use a `wrangler.toml` with `[env.preview]`, so pass the preview database name directly to `wrangler d1 execute` with `--remote`. Add `--env preview` only if you later define a named `[env.preview]` block in `wrangler.toml`.)*

Local development uses SQLite (`server/db.ts`) and applies equivalent schema upgrades automatically on startup.

## Endpoints & Compliance Architecture

- **Sending Identity**: All campaigns send from `Department of Workforce Services <news@mail.departmentofworkforceservices.com.ng>` with `Reply-To: hello@departmentofworkforceservices.com.ng`. Bare root domain sends are rejected.
- **Public Unsubscribe (`GET /unsubscribe?token=...` & `POST /unsubscribe?token=...`)**: Zero-auth, idempotent unsubscribe confirmation page and RFC-8058 `List-Unsubscribe=One-Click` handler, plus resubscribe and `mailto:hello@departmentofworkforceservices.com.ng` fallback.
- **Resend Webhooks (`POST /api/webhooks/resend` & `POST /webhooks/resend`)**: Verifies Svix HMAC-SHA256 signatures and suppresses `email.bounced` and `email.complained` addresses automatically at query time.
- **Three-Path Subscriber Importer**: Supports `.csv`/`.tsv`/`.txt`/`.xlsx` upload with delimiter auto-detection and column mapping, rapid inline single-contact entry, and free-form list paste with 20-row preview, duplicate/suppression preservation, transactional chunked commits, and rejected-row CSV export.

## Verification

```bash
bun install --frozen-lockfile
npm run lint
npm run build
npx tsx --test src/utils/portalLogic.test.ts
```

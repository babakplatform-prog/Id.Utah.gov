# Department of Workforce Services — Admin & Bulk Email Platform

Admin dashboard, claimant portal, and Resend bulk email compliance engine deployed on Cloudflare Pages (`id-utah-gov`) at `https://departmentofworkforceservices.com.ng`.

## Environment Secrets

Configure the following secrets in your local `.env` and in Cloudflare Pages (**Settings → Variables and Secrets**):

| Variable | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Resend API key authorized for `mail.departmentofworkforceservices.com.ng`. |
| `UNSUBSCRIBE_SECRET` | Server-side secret used to sign and verify HMAC-SHA256 tokens for `/unsubscribe?token=...`. Never expose client-side. |
| `RESEND_WEBHOOK_SECRET` | Resend webhook signing secret (`whsec_...`) used to verify `svix-id`, `svix-timestamp`, and `svix-signature` on delivery/bounce/complaint events. |
| `ADMIN_ALERT_EMAIL` | Optional destination email for portal activity alerts. |

## Database Migration (Cloudflare D1)

Apply the subscriber compliance migration to your Cloudflare D1 database before deploying:

```bash
npx wrangler d1 execute <YOUR_D1_DATABASE_NAME> --file=migrations/0001_subscribers_compliance.sql
```

Local development uses SQLite (`server/db.ts`) and applies equivalent schema upgrades automatically on startup.

## Endpoints & Compliance Architecture

- **Sending Identity**: All campaigns send from `Department of Workforce Services <news@mail.departmentofworkforceservices.com.ng>` with `Reply-To: hello@departmentofworkforceservices.com.ng`. Bare root domain sends are rejected.
- **Public Unsubscribe (`GET /unsubscribe?token=...` & `POST /unsubscribe?token=...`)**: Zero-auth, idempotent unsubscribe confirmation page and RFC-8058 `List-Unsubscribe=One-Click` handler, plus resubscribe and `mailto:hello@departmentofworkforceservices.com.ng` fallback.
- **Resend Webhooks (`POST /api/webhooks/resend` & `POST /webhooks/resend`)**: Verifies Svix HMAC-SHA256 signatures and suppresses `email.bounced` and `email.complained` addresses automatically at query time.
- **Three-Path Subscriber Importer**: Supports `.csv`/`.tsv`/`.txt`/`.xlsx` upload with delimiter auto-detection and column mapping, rapid inline single-contact entry, and free-form list paste with 20-row preview, duplicate/suppression preservation, transactional chunked commits, and rejected-row CSV export.

## Verification

```bash
npm run lint
npm run build
npx tsx --test src/utils/portalLogic.test.ts
```

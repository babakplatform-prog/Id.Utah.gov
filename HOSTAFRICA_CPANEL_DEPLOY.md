# Deploying to HostAfrica cPanel (Setup Node.js App)

Moving to HostAfrica cPanel Node.js removes **Cloudflare D1 daily write limits (100k/day)** and **Cloudflare Workers 50-subrequest limits** because your app runs on Node.js + local SQLite (`data/love-portal.db`) with unlimited reads/writes.

## 1. Export Your Contacts from Cloudflare First
Before pointing your domain to HostAfrica, open **Admin Tools → Contacts → Export CSV** so you have a full backup of your 10,100+ contacts ready to upload once on HostAfrica.

## 2. Build the cPanel Production Bundle
Run locally (or in cPanel Terminal after pulling from GitHub):
```bash
npm install
npm run build:cpanel
```
This creates:
- `dist/` — compiled frontend assets
- `server.cjs` — compiled Node.js backend
- `app.cjs` — cPanel Phusion Passenger startup file

## 3. Configure "Setup Node.js App" in HostAfrica cPanel
1. Open **HostAfrica cPanel → Software → Setup Node.js App → Create Application**.
2. Set:
   - **Node.js version:** `22.x` (required for built-in `node:sqlite`)
   - **Application mode:** `Production`
   - **Application root:** e.g. `abudant-app` (folder containing `package.json`, `app.cjs`, `server.cjs`, `dist/`)
   - **Application URL:** `departmentofworkforceservices.com.ng` (or your subdomain)
   - **Application startup file:** `app.cjs`
3. Click **Create**, then click **Run NPM Install**.
4. Add your **Environment Variables** in the cPanel Node.js App panel (same keys you had on Cloudflare):
   - `NODE_ENV=production`
   - `ADMIN_ACCESS_CODE=...`
   - `ADMIN_SESSION_SECRET=...`
   - `UNSUBSCRIBE_SECRET=...`
   - `RESEND_API_KEY=...`
   - `BREVO_API_KEY=...`
   - `ELASTICEMAIL_API_KEY=...`
   - `MAILTRAP_API_KEY=...`
   - *(Optional)* `ELASTICEMAIL_FROM_EMAIL=hello@departmentofworkforceservices.com.ng`
   - *(Optional)* `MAILGUN_API_KEY=...`, `MAILGUN_DOMAIN=mail.departmentofworkforceservices.com.ng`
   - *(Optional)* `DATA_DIR=/home/<your-cpanel-user>/abudant-data` (keeps your SQLite database outside the code folder across updates)
5. Click **Save** and **Restart**.

## 4. Point DNS (Keep All Your Email Records!)
In your DNS zone for `departmentofworkforceservices.com.ng`:
- Point the root `@` (and `www`) **A record** to your HostAfrica cPanel IP address.
- **Keep** all existing `TXT` / `CNAME` / `MX` records for Resend, Brevo, Elastic Email, and Mailtrap untouched so deliverability stays verified!
- Enable **AutoSSL / Let's Encrypt** in cPanel so HTTPS works on `https://departmentofworkforceservices.com.ng`.

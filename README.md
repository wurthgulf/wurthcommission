# Würth Commission — complete setup
**Turso (libSQL) + Cloudflare Workers + GitHub**  
Version: 23 December 2026

This package replaces the old Supabase connection with a Cloudflare Worker and a Turso database. It preserves the previous commission matrix editor, bonus calculator, simulator, dashboards, reports, user management, login activity, history, closure and exports, and introduces four primary imports. It is designed for a **fresh database**.

Do not run the new SQL on an existing commission database. The package does not migrate old data or accounts. Back up any existing environment and validate the new deployment in a separate test database before using it for payroll.

## 1. What is in this package?

| File or directory | Purpose |
|---|---|
| `public/index.html` | Updated Würth Commission web application; contains the original bundled Excel reader. |
| `src/index.mjs` | Cloudflare Worker: receives API requests and securely connects to Turso. |
| `src/api.mjs`, `src/security.mjs` | Access checks, import storage, login management, password hashing and session handling. |
| `Turso_Setup.sql` | New Turso database tables and existing 2026/2027 bonus rules, 56 per year. |
| `scripts/setup-db.mjs` | Initializes a new database from the SQL file. |
| `scripts/create-admin.mjs` | Creates the first administrator securely, without a password in source code. |
| `wrangler.toml` | Cloudflare Worker configuration and static site binding. |
| `package.json`, `package-lock.json` | Node dependencies and commands. |
| `.dev.vars.example` | Local secrets template. |
| `.gitignore` | Excludes credentials, local databases and installed dependencies. |
| `templates/` | Four upload-ready CSV templates. Excel is also accepted. |
| `tests/` | Local API, import and bonus engine regression tests. |

## 2. Architecture

GitHub (private source repository) → Cloudflare Workers Builds → Cloudflare Worker (HTML and authenticated API) → Turso (database).

The browser calls only the Worker on the same origin. It never receives the Turso authentication token. Cloudflare serves both the app and API from the same HTTPS URL; GitHub Pages is **not** needed. The Worker performs role checks server-side.

## 3. Install the prerequisites on your computer

The commands below are for Windows PowerShell. Install:
- Node.js **22 or newer**: https://nodejs.org/
- Git: https://git-scm.com/
- Create/sign in to accounts at https://github.com/, https://turso.tech/ and https://dash.cloudflare.com/.

Extract the ZIP. Open the extracted `Wurth_Commission_Turso` folder (the folder containing `package.json`) in File Explorer. Right-click an empty space → Open in Terminal, or open PowerShell and change to that folder.

```powershell
node -v
npm -v
git --version
npm ci
npm test
```

All three regression tests should pass. Node 22's SQLite module is used only by the test adapter.

## 4. Create a new Turso database

1. Sign in to the Turso dashboard.
2. Create a new database, e.g. `wurth-commission`. Choose the **libSQL** engine, not the newer Turso engine, for compatibility with the supplied SDK. Select a suitable region and confirm the company's data-location policy.
3. Open the database. Copy its database URL (typically `libsql://...`).
4. Generate a database-specific authentication token that permits reads and writes. Copy it to a safe location. Do not use the account-wide management token or publish this token.
5. In PowerShell, create a local file from the sample:

```powershell
Copy-Item .dev.vars.example .dev.vars
notepad .dev.vars
```

Replace the sample values with your **own** database URL and token:

```dotenv
TURSO_DATABASE_URL=libsql://YOUR_DATABASE-YOUR_ORG.turso.io
TURSO_AUTH_TOKEN=YOUR_DATABASE_AUTH_TOKEN
```

Keep this file on your trusted computer; do not email it, upload it to GitHub, or put these values in HTML.

### Initialize tables

From the project folder, execute:

```powershell
npm run db:setup
```

This applies the entire `Turso_Setup.sql` script. It only runs on a new database. You should see 56 commission rules for 2026 and 56 for 2027. If the script says tables already exist, stop and use a new database rather than forcing the installation.

The SQL file has no passwords and no real sales data.

### Create the first administrator

```powershell
npm run admin:create
```

Enter a username such as `admin`, the administrator's full name, and a strong private password (minimum 12 characters for the first administrator; maximum 72 UTF-8 bytes). The password is not echoed or stored in a file. The script saves a salted password verifier to Turso and will not allow bootstrap once any user exists. Keep the password private.

### Test locally

```powershell
npm run dev
```

Open the local URL displayed by Wrangler (usually http://localhost:8787). Sign in with the first admin. This connects to the Turso database you just created. Stop the dev server with Ctrl+C.

## 5. Create the private GitHub repository

1. At https://github.com/new, name the repository `wurth-commission` and choose **Private**.
2. Do not create a README, licence or .gitignore on GitHub; the package has its own files.
3. Copy the repository HTTPS URL shown by GitHub.
4. Execute the following from the project folder. Replace the example URL with the actual one.

```powershell
git init
git branch -M main
git status
git add .
git diff --cached --name-only
```

Make sure **.dev.vars**, any tokens, Excel reports containing real names, and **node_modules** are absent from the staged files. The package's `.gitignore` should already exclude credentials and dependencies. If anything sensitive appears, stop before committing.

```powershell
git commit -m "Initial Wurth Commission Turso setup"
git remote add origin https://github.com/YOUR-ACCOUNT/wurth-commission.git
git push -u origin main
```

If Git asks for your identity, configure your name and company email using Git's standard config command and retry. Authenticate directly in GitHub's sign-in flow.

## 6. Deploy Cloudflare Workers

From the same folder:

```powershell
npx wrangler login
npx wrangler deploy --secrets-file .dev.vars
```

Complete the Cloudflare authorization in the browser. Wrangler uses `wrangler.toml` and bundles `src/index.mjs` plus the `public` static assets. The secrets file is sent to Cloudflare's secure Worker bindings, not to GitHub or the browser.

In Cloudflare dashboard go to **Workers & Pages → wurth-commission → Settings → Variables and Secrets**. Verify that the names `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` exist as secrets (values should be hidden). If your Wrangler version cannot use the secrets-file flag, deploy normally then use `npx wrangler secret put TURSO_DATABASE_URL` and `npx wrangler secret put TURSO_AUTH_TOKEN` in the terminal, entering each secret at its private prompt.

The Worker URL printed by Wrangler is your live website. Open it and verify the login page. If you visit `/api/health` on the Worker URL, it should show the Worker service's health response; this confirms routing only. Logging in verifies the database connection. The first login might require more resources than the lowest Cloudflare limits permit; review Worker logs and your plan limits if requests time out.

### Connect Cloudflare to GitHub for automatic deployment

1. In the Cloudflare dashboard, open **Workers & Pages → wurth-commission → Settings → Builds → Connect**.
2. Authorize GitHub access and select your **private** repository.
3. Set production branch to `main`, root directory to repository root (where `wrangler.toml` lives), and deployment command to `npx wrangler deploy`. Build command can be left empty when the dashboard automatically installs dependencies; alternatively use `npm ci` if needed. The Worker name must match `wrangler.toml`.
4. Save and trigger a build by pushing a small documented change to `main`. Confirm the deployment succeeds and the existing runtime secrets are still configured.
5. Future changes: update source locally, run `npm test`, commit and push. Cloudflare automatically deploys the new version.

**Caution:** Using the same database for preview branches is not recommended. Never test unreviewed builds against live compensation records. Use a separate test Worker and separate database for pilot/testing.

## 7. The four primary uploads

Sign in as administrator → **Sales operations → Data uploads**. The file upload screen retains preview, column detection, sheet selection and validation. CSV or Excel is accepted. Each import should show a confirmation that it has saved to Turso.

### 1 — Yearly Bonus Calculation
**Unchanged.** Select the applicable year and optional plan group. Existing format:

| Module | Row From | Row Rule | Column From | Column Rule | Type | Value |
|---|---|---|---|---|---|---|

The 2026 and 2027 plans are preloaded identically to the supplied previous setup. Upload the complete annual template only when a plan needs changing. The commission engine, thresholds, fixed/percentage rates and month closure are retained. Closed months keep their frozen plan and figures.

### 2 — Sales Master
Upload when a new employee joins. Exact headers:

```csv
Name,Sales Unit,Area Manager,Division Manager
```

- Matching key: **Name + Sales Unit**, case-insensitive and whitespace-normalized. Same name in two units is considered two different records.
- An already-existing pair is skipped, even when the new file has different manager details. A repeated pair within a file also keeps the first valid record. New records are inserted only.
- Every new record receives an internal ID in the format `SM-...`. The ID remains the same across monthly and daily reports. The file does not need the ID.
- Master is deliberately not an authorization file. It creates no accounts and passwords, and never deletes existing rows. The Sales Master table can be exported with IDs for linking users. Without a real employee number, two people with exactly the same normalized name and unit cannot be distinguished; distinguish them in source data first.
- If someone changes unit or name, this key would represent a new record; do not use a new pair for the same person unless you intend a separate identity. Arrange a reviewed identity migration for transfers. Manager changes are not imported over existing data.

### 3 — Monthly Target
Upload at the start of every month. Choose the target month before choosing the file.

```csv
Name,Sales Unit,Monthly Sales Target,Collection,CB,MBC,Lines,Total Billing Days
```

`Sales Name` is accepted in place of `Name`. Every row must be linked to the Sales Master and contain the stated numerical values. Total billing days is a positive whole number (1–31). CB may be negative. A value of zero is explicit.

One row per employee per month. Uploading a corrected row updates that employee for the selected month; other employees and periods are retained. Unknown employees and duplicate keys block the import so they can be fixed before saving.

### 4 — Daily Sales Data
Upload each day. Choose the date the figures represent (normally the previous business day); the application can also derive the date from filenames such as `Daily_2026-12-10.xlsx`.

```csv
Name,Sales Unit,No. of Billing Day,Turnover MTD,Sales Target MTD,Collection Actual,Collection Target,MBC,CB,Avg. Lines per Day
```

`Sales Name` is accepted in place of Name. All fields are validated. Load the month's target before loading a daily file. The elapsed billing day is a whole number between 0 and that employee's total billing days.

- One row per employee per reporting date.
- Corrected same-date files update those employees instead of adding turnover twice.
- A file for a different date is a new historical snapshot. The latest snapshot per employee provides current figures; missing employees retain their last snapshot, marked provisional.
- Daily values are cumulative MTD; never add snapshots together.
- Existing data from another day is not removed. For same-date uploads, explicitly selecting the replace option removes employees missing from the new file.
- Closed months reject target and daily corrections until reopened by an administrator.

## 8. Calculation choices (to confirm before payroll)

| Metric | Calculation |
|---|---|
| Sales STF for earned commission | Turnover MTD ÷ **Monthly Sales Target** × 100 |
| Sales MTD pace | Turnover MTD ÷ **Sales Target MTD** × 100 |
| Collection TF for earned commission | Collection Actual ÷ **monthly Collection** × 100 |
| Collection MTD pace | Collection Actual ÷ **daily Collection Target** × 100 |
| Billing days remaining | Total Billing Days − No. of Billing Day (minimum zero) |

The old bonus tiers remain unchanged. The full-month denominator is used for actual earned bonus; the daily targets are stored and displayed as separate pace measures. This avoids treating a consultant who has reached the first day's pace as if they achieved their entire monthly sales target. The choice assumes the daily Collection Target is an MTD pacing target. Confirm your intended meaning of the daily targets before live use. If you want daily pace percentages to drive commission brackets, a calculation change is required.

There is no separate COD & Advance column in your new daily file, so the import records COD as zero and uses Collection Actual as standard collection. If this amount includes COD/advance transactions that should earn a distinct rate, provide a separate amount before calculating final commission.

Example, purely illustrative: a monthly sales target of AED 100,000, actual MTD AED 50,000, and a daily sales target MTD of AED 45,454 produce 50% commission STF and 110.0% MTD pace. With 10 of 22 billing days elapsed, 12 remain.

## 9. User accounts

After importing Sales Master, go to **Users** and choose **Add user**. Select Sales consultant, enter the consultant's name, choose their Sales Master Employee ID in the employee ID field, set a username and private password, then save. You can use their actual WN as the username if desired; the internal ID links the reports.

For many users, use the Users → Bulk upload users template, which is prefilled with master IDs that lack accounts. Passwords must be created securely and not committed to GitHub. Share credentials privately. Admin can reset passwords, deactivate/reactivate accounts, revoke sessions, view login activity/history, and download history exports. A sales login receives only its own employee data; master manager fields do not create area/division manager accounts or permissions. The original admin/sales role model is retained.

Ordinary sessions expire after one hour; Remember me lasts up to 30 days and can be revoked. Re-uploading Sales Master does not grant access or change existing account passwords.

## 10. Go-live acceptance checklist

Use a separate test environment with fictitious employees first.
- [ ] Correct login, wrong login, remember me, logout; test password reset and deactivation.
- [ ] Two employees with identical names in different sales units both exist.
- [ ] Re-upload the same master with one existing and one new employee; exactly one new record appears.
- [ ] Load monthly targets for two months; correct one row and confirm all other records remain intact.
- [ ] Upload daily figures for two dates; correct the second date; check the history and no double-counting.
- [ ] Check the imported billing-day counts and MTD pace versus the full monthly bonus calculations.
- [ ] Create a sales consultant login, confirm no other sales employee's reports can be seen.
- [ ] Compare each bonus module and final payroll against independently calculated examples from Finance. Close one test month only after its final billing day is complete.
- [ ] Test with the real expected number of employees and reporting history. Daily writes use changed-row patches; the interface still loads the administrator's reporting history, so review data size, Worker limits and latency. Archive/period pagination may be needed as history grows.
- [ ] Obtain IT approval and confirm database location, Cloudflare exposure, access controls, backups and data retention policy before uploading confidential data.

## Troubleshooting

| Issue | Action |
|---|---|
| Missing secret or database request error | Confirm Worker runtime secret names, libSQL URL, token scope and setup script output. Inspect Cloudflare logs without printing secrets. |
| Admin cannot log in | Verify first-admin script succeeded; allow 15 minutes after five failed attempts. Never put your password into source. |
| No figures for employee | Use exactly the Name/Sales Unit from Sales Master; check the selected month or date and that user account is linked to the internal ID. |
| Existing master row not updated | Expected: requested master behavior is append-only. |
| Duplicate daily rows or incomplete data | Correct the file and import again; the preview blocks duplicate identities and invalid fields. |
| Newer data exists | Refresh and retry the intended update. Revision checks prevent two administrators from clobbering each other's data. |
| Build fails | Check worker name, root directory, Node 22+, lockfile and Git integration configuration. Run `npm ci`, `npm test`, `npx wrangler deploy --dry-run`. |

## Validation performed on this package

- Seed SQL tested locally in SQLite and with the actual libSQL JavaScript SDK.
- Original 2026/2027 matrices loaded through the app's existing decoder; representative commission total verified.
- Real application parser tested for all new upload schemas, capitalization/whitespace duplicates, Name/Sales Name alias, unmatched staff, duplicate target rows, MTD and billing-day inputs.
- API tested for additive master records, historical daily records, changed-row patch, revision conflicts, account access, salesperson data isolation, login history and forced logout.
- Cloudflare Wrangler dry-run successfully bundled the Worker and static asset.
- Live Turso/Cloudflare account deployment, visual browser walkthrough and production-scale validation have **not** been performed. Follow the acceptance checklist before payroll use.

Official documentation (current):
- Turso with Workers: https://developers.cloudflare.com/workers/tutorials/connect-to-turso-using-workers/
- Cloudflare Worker assets: https://developers.cloudflare.com/workers/static-assets/
- Cloudflare secrets: https://developers.cloudflare.com/workers/configuration/secrets/
- Cloudflare Git integration: https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/

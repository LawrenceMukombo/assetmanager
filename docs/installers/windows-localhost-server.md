# Windows Localhost Server Installation Guide

This guide explains how to install, configure, and run **Asset Manager** directly on a **Windows 10 / 11** workstation or **Windows Server** as a self-hosted `http://localhost:5000` (or office LAN) server, customized for any organization.

---

## 1. Prerequisites

Install these three components once on the Windows host:

1. **Node.js 20+ LTS** — https://nodejs.org/
2. **pnpm** — run `npm install -g pnpm` (or `corepack enable`)
3. **PostgreSQL 15 or 16** — https://www.postgresql.org/download/windows/ or via winget:
   ```powershell
   winget install PostgreSQL.PostgreSQL.16
   ```

Create an empty database for your organization (using pgAdmin or `psql`):

```sql
CREATE DATABASE asset_manager;
```

---

## 2. One-Command Installation

Open **PowerShell** in the repository root (`C:\assemanager`) and run:

```powershell
.\scripts\windows\install-localhost.ps1 -StartNow
```

What this installer does safely:
1. Checks Node.js, pnpm, and PostgreSQL port connectivity (`localhost:5432`).
2. Creates a local `.env` file **only if one does not already exist** (never overwrites an existing `.env`) with:
   - An auto-generated 64+ character cryptographic `JWT_SECRET`
   - `SEED_MODE=minimal` (creates standard RBAC roles, generic categories, and your initial Super Admin account without loading PNG/ICSA demo data)
   - Local disk storage in `./data/objects`
3. Installs workspace dependencies (automatically handling Windows environments without POSIX `sh`).
4. Pushes the additive Drizzle database schema (`pnpm --filter @workspace/db run push`).
5. Builds the React web app and Express API server into a single production bundle (`artifacts/api-server/dist/`).
6. Starts the server and opens `http://localhost:5000` in your browser.

### Useful Installer Options

```powershell
# Custom port and database name
.\scripts\windows\install-localhost.ps1 -Port 8080 -DbName my_org_assets -AdminEmail admin@mycompany.com

# Load sample demo data instead of a clean organization starter
.\scripts\windows\install-localhost.ps1 -SeedMode demo

# Also register auto-start on Windows sign-in
.\scripts\windows\install-localhost.ps1 -RegisterStartupTask -StartNow
```

---

## 3. Starting, Stopping, and Auto-Start

| Action | Command |
|---|---|
| Start in background + open browser | `.\scripts\windows\start-localhost.ps1 -OpenBrowser` |
| Start in foreground (live console logs) | `.\scripts\windows\start-localhost.ps1 -Foreground` |
| Stop background server | `.\scripts\windows\stop-localhost.ps1` |
| Register auto-start on Windows login | `.\scripts\windows\register-windows-service.ps1` |
| Remove auto-start task | `.\scripts\windows\unregister-windows-service.ps1` |

Logs are written to `logs\server-stdout.log` and `logs\server-stderr.log`.
Health check endpoint: `http://localhost:5000/api/healthz`.

---

## 4. Customizing for Your Organization (First Login)

1. Open `http://localhost:5000` and sign in with the Super Admin credentials you set during installation (default `admin@organization.local`).
2. Navigate to **Settings → Organization Profile & System Settings**.
3. Configure:
   - **Organization Identity**: Name, Short Code, Organization Type, System Title, Tagline.
   - **Branding**: Upload your Organization Logo & Favicon, choose Primary & Accent brand colors.
   - **Contact & Support**: Primary Email, IT Support Email (shown on password recovery), Phone, Website, Registration/Tax ID, Address, Custom Footer.
   - **Currency & Regional**: Currency Symbol/ISO Code, Country Name/Code, Timezone, Date Format, Fiscal Year Start, Default GIS Map Latitude/Longitude/Zoom.
   - **Location Hierarchy**: Choose a preset (Corporate, Regional, Governmental) or define custom Level 1 / Level 2 / Level 3 singular & plural labels.
   - **Asset Policies & Enabled Modules**: Asset Tag Prefix, Default Depreciation Method, Warranty Alert Days, and toggle individual modules (Asset Register, Stock & Inventory, Maintenance, Audit Sessions, Purchase Requests, GIS Map, Reports, Public QR Portal).
4. Changes take effect immediately across the login page, sidebar, reports, QR labels, and public asset pages.

---

## 5. Sharing on an Office LAN (Optional)

By default, `.env` sets `HOST=127.0.0.1` (localhost only). To make the server accessible to other computers on your office network:

1. Edit `.env` and set:
   ```ini
   HOST=0.0.0.0
   APP_BASE_URL=http://<YOUR-WINDOWS-PC-IP>:5000
   ```
2. Allow TCP port `5000` in Windows Defender Firewall (Admin PowerShell):
   ```powershell
   New-NetFirewallRule -DisplayName "Asset Manager Server (Port 5000)" -Direction Inbound -Protocol TCP -LocalPort 5000 -Action Allow
   ```
3. Restart the server:
   ```powershell
   .\scripts\windows\stop-localhost.ps1
   .\scripts\windows\start-localhost.ps1
   ```

---

## 6. Backups & Data Safety

- **Database backup**: Run `pg_dump -U postgres -Fc asset_manager > backup_YYYYMMDD.dump` on a daily Windows Task Scheduler job.
- **Uploaded files**: Back up the `data\objects\` folder alongside your database dumps.
- **Configuration**: Keep `.env` out of Git and back it up in a secure password/secret manager.

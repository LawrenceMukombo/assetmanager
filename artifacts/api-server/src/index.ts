import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Load local .env file if present (non-destructive: never overwrites already-set env vars).
// This enables turnkey Windows localhost startup without requiring external shell exports.
function loadLocalEnv(): void {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(currentDir, "../../../.env"),
    path.resolve(currentDir, "../../.env"),
  ];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    try {
      const content = fs.readFileSync(envPath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eqIdx = line.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let val = line.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (process.env[key] === undefined) {
          process.env[key] = val;
        }
      }
      break;
    } catch {
      // Ignore unreadable .env and continue with process.env
    }
  }
}

loadLocalEnv();

const { default: app } = await import("./app");
const { logger } = await import("./lib/logger");
const { runWarrantyCheck } = await import("./routes/assets");
const { runPasswordResetTokenCleanup } = await import("./routes/auth");
const { autoSeedIfEmpty } = await import("./lib/autoSeed");

const PASSWORD_RESET_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // daily

function cleanupPasswordResetTokens() {
  runPasswordResetTokenCleanup()
    .then((count) => {
      if (count > 0) logger.info({ count }, "Password reset token cleanup: rows removed");
    })
    .catch((err) => logger.error({ err }, "Password reset token cleanup failed"));
}

const rawPort = process.env["PORT"] || "5000";
const host = process.env["HOST"] || "0.0.0.0";
const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, host, (err?: Error) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port, host, url: `http://localhost:${port}` }, "Server listening");

  autoSeedIfEmpty()
    .catch((err) => logger.error({ err }, "Auto-seed failed"));

  runWarrantyCheck()
    .then((count) => {
      if (count > 0) logger.info({ count }, "Warranty check: notifications created");
    })
    .catch((err) => logger.error({ err }, "Warranty check failed"));

  cleanupPasswordResetTokens();
  setInterval(cleanupPasswordResetTokens, PASSWORD_RESET_CLEANUP_INTERVAL_MS);
});

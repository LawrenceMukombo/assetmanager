import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import path from "path";
import { existsSync } from "fs";
import { fileURLToPath } from "url";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

app.disable("x-powered-by");

// Basic security headers for all responses
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean)
  : null;

app.use(
  cors(
    allowedOrigins && allowedOrigins.length > 0
      ? { origin: allowedOrigins, credentials: true }
      : undefined,
  ),
);
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

app.use("/api", router);

// Return JSON 404 for unknown API routes instead of falling through to SPA HTML
app.use("/api", (_req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    message: "API endpoint not found",
    code: "NOT_FOUND",
  });
});

// Serve frontend static files whenever the built assets are co-located with
// this bundle (i.e. in production). Checking file existence avoids any
// dependency on the NODE_ENV variable being set correctly.
const serverDir = path.dirname(fileURLToPath(import.meta.url));
const frontendDist = path.resolve(serverDir, "frontend");
const indexHtml = path.join(frontendDist, "index.html");

logger.info(
  { frontendDist, frontendExists: existsSync(frontendDist), indexHtmlExists: existsSync(indexHtml) },
  "Static files configuration"
);

if (existsSync(indexHtml)) {
  app.use(express.static(frontendDist));

  app.get(/.*/, (_req: Request, res: Response, next: NextFunction) => {
    res.sendFile(indexHtml, (err) => {
      if (err) {
        logger.error({ indexHtml, err: String(err) }, "sendFile failed");
        next(err);
      }
    });
  });
} else {
  logger.warn({ frontendDist, serverDir }, "Frontend dist/index.html not found — API-only mode");
}

// Centralized error handler — never expose raw stack traces to clients
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  req.log?.error({ err }, "Unhandled server error");
  if (res.headersSent) return;
  res.status(500).json({
    success: false,
    message: "An unexpected server error occurred.",
    code: "INTERNAL_SERVER_ERROR",
  });
});

export default app;

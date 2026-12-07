import path from "node:path";
import express from "express";
import cors from "cors";
import { createServer as createViteServer } from "vite";
import { requireAdminAuth } from "./server/auth.js";
import { settings } from "./server/config.js";
import { getPublicOrigin } from "./server/domains.js";
import {
  handleSiteRequest,
  initializeHostingEngine,
  shutdownAllProcesses,
} from "./server/engine.js";
import {
  getAllProjects,
  getDomainsByProject,
  getProjectByDomainHost,
  getProjectBySlug,
} from "./server/store.js";
import cloudRouter from "./server/routes/cloud.js";
import domainsRouter from "./server/routes/domains.js";
import projectsRouter from "./server/routes/projects.js";

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildAdminCorsMiddleware() {
  const allowedHosts = new Set<string>(["localhost:3000", "127.0.0.1:3000"]);
  for (const rawList of [process.env.NG_ALLOWED_HOSTS, settings.ROVAN_DASHBOARD_ORIGINS]) {
    if (!rawList) continue;
    for (const h of rawList.split(",")) {
      const clean = h.trim().toLowerCase();
      if (!clean) continue;
      if (clean.startsWith("http://") || clean.startsWith("https://")) {
        try {
          allowedHosts.add(new URL(clean).host.toLowerCase());
        } catch {
          // ignore invalid origin
        }
      } else {
        allowedHosts.add(clean);
      }
    }
  }
  for (const singleUrl of [settings.PUBLIC_APP_URL, process.env.APP_URL]) {
    if (!singleUrl) continue;
    try {
      allowedHosts.add(new URL(singleUrl).host.toLowerCase());
    } catch {
      // ignore invalid URL
    }
  }

  return cors({
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }
      try {
        const parsed = new URL(origin);
        if (
          allowedHosts.has(parsed.host.toLowerCase()) ||
          parsed.hostname.endsWith(".corp.google.com") ||
          parsed.hostname === "aistudio.google.com"
        ) {
          callback(null, true);
          return;
        }
      } catch {
        // reject malformed origin
      }
      callback(null, false);
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  });
}

async function startServer() {
  const app = express();
  app.set("trust proxy", true);

  // 1. Live hosted sites & apps reverse proxy (/sites/:slug and /sites/:slug/*) — PUBLIC
  app.use("/sites/:slug", cors({ origin: "*" }), (req, res) => {
    const rawSlug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
    const project = getProjectBySlug(rawSlug || "");
    if (!project) {
      res.status(404).send("Site not found");
      return;
    }

    if (
      (req.method === "GET" || req.method === "HEAD") &&
      req.originalUrl.split("?")[0] === `/sites/${rawSlug}`
    ) {
      const qs = req.originalUrl.includes("?")
        ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
        : "";
      res.redirect(302, `/sites/${rawSlug}/${qs}`);
      return;
    }

    handleSiteRequest(project, req, res, req.url || "/");
  });

  // 2. Host-header routing for custom domains + Referer-aware root-relative routing — PUBLIC
  app.use((req, res, next) => {
    if (
      req.path.startsWith("/api/") ||
      req.path.startsWith("/projects") ||
      req.path.startsWith("/sites") ||
      req.path === "/health" ||
      req.path === "/robots.txt" ||
      req.path === "/sitemap.xml"
    ) {
      next();
      return;
    }

    const rawHost =
      (Array.isArray(req.headers["x-forwarded-host"])
        ? req.headers["x-forwarded-host"][0]
        : req.headers["x-forwarded-host"]) || req.headers.host;

    if (rawHost) {
      const customProject = getProjectByDomainHost(rawHost);
      if (customProject) {
        handleSiteRequest(customProject, req, res, req.url || "/");
        return;
      }
    }

    const referer = req.headers.referer;
    if (
      referer &&
      !req.path.startsWith("/@vite") &&
      !req.path.startsWith("/@react-refresh") &&
      !req.path.startsWith("/@fs") &&
      !req.path.startsWith("/@id") &&
      !req.path.startsWith("/node_modules/.vite")
    ) {
      try {
        const refUrl = new URL(referer);
        const match = refUrl.pathname.match(/^\/sites\/([a-z0-9-]+)(?:\/|$)/);
        if (match) {
          const refProject = getProjectBySlug(match[1]);
          if (refProject && refProject.status === "running") {
            handleSiteRequest(refProject, req, res, req.originalUrl || "/");
            return;
          }
        }
      } catch {
        // ignore invalid referer URL
      }
    }

    next();
  });

  // 3. Search Engine Discovery: real robots.txt and dynamic sitemap.xml — PUBLIC
  app.get("/robots.txt", (req, res) => {
    const origin = getPublicOrigin(req);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.send(
      `User-agent: *\nAllow: /sites/\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`
    );
  });

  app.get("/sitemap.xml", (req, res) => {
    const origin = getPublicOrigin(req);
    const urls: Array<{ loc: string; lastmod: string }> = [];

    for (const p of getAllProjects()) {
      if (p.status !== "running" || p.publicIndexable === false) continue;
      urls.push({
        loc: `${origin}/sites/${p.slug}/`,
        lastmod: p.updatedAt,
      });
      for (const dom of getDomainsByProject(p.id)) {
        if (dom.verified) {
          urls.push({
            loc: `https://${dom.domain}/`,
            lastmod: p.updatedAt,
          });
        }
      }
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map(
        (u) =>
          `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${escapeXml(
            u.lastmod
          )}</lastmod>\n  </url>`
      )
      .join("\n")}\n</urlset>\n`;

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.send(xml);
  });

  // 4. Body parsers & Public Health Check
  app.use(express.json({ limit: "25mb" }));
  app.use(express.urlencoded({ extended: true }));

  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "rovan-hosting",
      auth_required: true,
    });
  });
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "rovan-hosting" });
  });

  // 5. Protected Administrative API Routes (single-admin Google ID Token / IAP only)
  const adminCors = buildAdminCorsMiddleware();
  app.use("/api/domains", adminCors, requireAdminAuth, domainsRouter);
  app.use("/api/projects", adminCors, requireAdminAuth, projectsRouter);
  app.use("/projects", adminCors, requireAdminAuth, projectsRouter);
  app.use("/api/cloud", adminCors, requireAdminAuth, cloudRouter);

  app.use(
    (
      err: Error & { status?: number; code?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err.code === "LIMIT_FILE_SIZE") {
        res.status(400).json({ detail: "File exceeds maximum 100 MB upload limit" });
        return;
      }
      res.status(err.status || 500).json({ detail: err.message || "Internal server error" });
    }
  );

  // 6. Frontend SPA serving (renders Sign-In Gate when unauthenticated)
  if (process.env.NODE_ENV === "production") {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  await initializeHostingEngine();

  const server = app.listen(settings.PORT, settings.HOST, () => {
    console.log(`Rovan Hosting running on http://${settings.HOST}:${settings.PORT}`);
  });

  const cleanup = () => {
    shutdownAllProcesses();
    server.close(() => process.exit(0));
  };

  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});

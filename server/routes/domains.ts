import { Router, Request, Response } from "express";
import {
  getPublicHostname,
  getPublicOrigin,
  lookupDomain,
} from "../domains.js";
import {
  getAllDomains,
  getAllProjects,
  getDomainsByProject,
  getOperationalSettings,
} from "../store.js";

const router = Router();

router.get("/host-info", (req: Request, res: Response) => {
  const origin = getPublicOrigin(req);
  const hostname = getPublicHostname(req);
  const opSettings = getOperationalSettings();
  res.json({
    origin,
    hostname,
    rovan_root_domain: opSettings.rovanRootDomain || "",
    wildcard_routing_ready: false,
    routing_note:
      "Using temporary preview URLs (/sites/<slug>/). Custom domain DNS verification is live, while multi-domain TLS routing requires Firebase Hosting custom domains, Cloudflare proxy, or a GCP Load Balancer.",
    sitemap_url: `${origin}/sitemap.xml`,
    robots_url: `${origin}/robots.txt`,
  });
});

router.get("/lookup", async (req: Request, res: Response) => {
  const domain = typeof req.query.domain === "string" ? req.query.domain : "";
  if (!domain.trim()) {
    res.status(400).json({ detail: "domain query parameter is required" });
    return;
  }
  const targetHost = getPublicHostname(req);
  const result = await lookupDomain(domain, targetHost);
  res.json(result);
});

router.get("/directory", (req: Request, res: Response) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
  const origin = getPublicOrigin(req);
  const allDomains = getAllDomains();

  const sites = getAllProjects()
    .filter((p) => p.status === "running" && p.publicIndexable !== false)
    .map((p) => {
      const domains = getDomainsByProject(p.id);
      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        runtime: p.runtime,
        description: p.seoDescription || "",
        public_url: `${origin}/sites/${p.slug}/`,
        domains: domains.map((d) => ({
          domain: d.domain,
          verified: d.verified,
        })),
        updated_at: p.updatedAt,
      };
    })
    .filter((item) => {
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.slug.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.public_url.toLowerCase().includes(q) ||
        item.domains.some((d) => d.domain.includes(q))
      );
    });

  res.json({
    origin,
    total_domains: allDomains.length,
    verified_domains: allDomains.filter((d) => d.verified).length,
    sites,
  });
});

export default router;

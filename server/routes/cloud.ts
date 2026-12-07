import { Router, Request, Response } from "express";
import {
  inspectCloudAdapters,
  invalidateCloudProbeCache,
  resolveCloudTargetConfig,
} from "../cloud/adapters.js";
import { settings } from "../config.js";
import {
  exportSiteFilesSnapshot,
  getHostSystemMetrics,
  restoreSiteFilesSnapshot,
} from "../engine.js";
import {
  exportMetadataSnapshot,
  getAllProjects,
  getOperationalSettings,
  restoreStateFromBackup,
  updateOperationalSettings,
} from "../store.js";
import { getActiveDeployCount } from "./projects.js";

const router = Router();

router.get("/status", async (req: Request, res: Response) => {
  const force = req.query.refresh === "1";
  const adapters = await inspectCloudAdapters(force);
  const opSettings = getOperationalSettings();
  const targetCfg = resolveCloudTargetConfig();

  res.json({
    project_id: targetCfg.projectId,
    firestore_database_id: settings.FIRESTORE_DATABASE_ID,
    storage_bucket: targetCfg.bucket,
    region: targetCfg.region,
    admin_email: settings.ADMIN_EMAIL,
    iap_configured: Boolean(settings.IAP_AUDIENCE),
    operational_settings: opSettings,
    active_deploys: getActiveDeployCount(),
    usage: getHostSystemMetrics(),
    adapters,
    billing_notice:
      "Google Cloud budget alerts are notification-only and are not guaranteed hard spending caps. Cloud Storage, Cloud Build, Cloud Run, and Firebase Hosting deployments require a user-owned billed Google Cloud project with least-privilege IAM.",
  });
});

router.put("/settings", (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown>;
  const updated = updateOperationalSettings({
    rovanRootDomain:
      typeof body?.rovanRootDomain === "string" ? body.rovanRootDomain : undefined,
    gcpProjectId: typeof body?.gcpProjectId === "string" ? body.gcpProjectId : undefined,
    gcsBucket: typeof body?.gcsBucket === "string" ? body.gcsBucket : undefined,
    gcpRegion: typeof body?.gcpRegion === "string" ? body.gcpRegion : undefined,
    customerRuntimeServiceAccount:
      typeof body?.customerRuntimeServiceAccount === "string"
        ? body.customerRuntimeServiceAccount
        : undefined,
    maxUploadMb: typeof body?.maxUploadMb === "number" ? body.maxUploadMb : undefined,
    maxConcurrentDeploys:
      typeof body?.maxConcurrentDeploys === "number" ? body.maxConcurrentDeploys : undefined,
    defaultMaxInstances:
      typeof body?.defaultMaxInstances === "number" ? body.defaultMaxInstances : undefined,
    defaultCpuLimit:
      typeof body?.defaultCpuLimit === "string" ? body.defaultCpuLimit : undefined,
    defaultMemoryLimit:
      typeof body?.defaultMemoryLimit === "string" ? body.defaultMemoryLimit : undefined,
    logRetentionDays:
      typeof body?.logRetentionDays === "number" ? body.logRetentionDays : undefined,
    storageLifecycleDays:
      typeof body?.storageLifecycleDays === "number" ? body.storageLifecycleDays : undefined,
  });

  invalidateCloudProbeCache();
  res.json({ operational_settings: updated });
});

router.get("/backup/export", (_req: Request, res: Response) => {
  const metadata = exportMetadataSnapshot();
  const siteFiles: Record<
    string,
    Array<{ path: string; encoding: "base64"; data: string }>
  > = {};

  for (const p of getAllProjects()) {
    const files = exportSiteFilesSnapshot(p.slug);
    if (files.length > 0) {
      siteFiles[p.slug] = files;
    }
  }

  const bundle = {
    schema_version: "rovan-backup-v1",
    exported_at: new Date().toISOString(),
    project_id: settings.FIREBASE_PROJECT_ID,
    note: "Includes metadata, domain mappings, deployment history, operational settings, and site source snapshots up to 5 MB per site.",
    metadata,
    siteFiles,
  };

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="rovan-hosting-backup-${new Date().toISOString().slice(0, 10)}.json"`
  );
  res.send(JSON.stringify(bundle, null, 2));
});

router.post("/backup/restore", (req: Request, res: Response) => {
  const body = req.body as {
    metadata?: Parameters<typeof restoreStateFromBackup>[0];
    siteFiles?: Record<string, Array<{ path: string; encoding: string; data: string }>>;
  };

  if (!body || typeof body !== "object" || !body.metadata) {
    res.status(400).json({ detail: "Invalid backup bundle: missing metadata object" });
    return;
  }

  const counts = restoreStateFromBackup(body.metadata);
  let filesRestored = 0;

  if (body.siteFiles && typeof body.siteFiles === "object") {
    for (const [slug, files] of Object.entries(body.siteFiles)) {
      if (Array.isArray(files)) {
        try {
          filesRestored += restoreSiteFilesSnapshot(slug, files);
        } catch {
          // skip invalid slug/file entries safely
        }
      }
    }
  }

  res.json({
    ok: true,
    ...counts,
    filesRestored,
  });
});

export default router;

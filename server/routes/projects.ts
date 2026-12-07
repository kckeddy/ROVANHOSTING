import fs from "node:fs";
import path from "node:path";
import { Router, Request, Response } from "express";
import multer from "multer";
import { buildCloudDeploymentPlan, inspectCloudAdapters } from "../cloud/adapters.js";
import { executeCloudDeployment } from "../cloud/deployer.js";
import {
  buildSiteZipArchive,
  deleteProjectFileItem,
  deployFolderFiles,
  deployGitRepo,
  deployTemplateFiles,
  deployZipArchive,
  getArchiveFilePath,
  getHostSystemMetrics,
  getProjectDir,
  hasLocalFilesForProject,
  hasPreservedArchive,
  listProjectFiles,
  prepareProjectRuntime,
  readProjectFileContent,
  removeProjectCompletely,
  restartProject,
  startProject,
  stopProject,
  writeProjectFileContent,
} from "../engine.js";
import {
  addDomainRecord,
  appendLog,
  clearProjectLogs,
  createProjectRecord,
  deleteProjectRecord,
  getAllDeployments,
  getAllProjects,
  getDeploymentsByProject,
  getDomainRecord,
  getDomainsByProject,
  getOperationalSettings,
  getProjectById,
  nowIso,
  ProjectRecord,
  readAllLogs,
  readProjectLogs,
  reassignDomainRecord,
  recordDeployment,
  removeDomainRecord,
  uniqueSlug,
  updateDomainRecord,
  updateProjectRecord,
} from "../store.js";
import {
  getPublicHostname,
  isValidDomain,
  normalizeDomain,
  verifyProjectDomain,
} from "../domains.js";

const router = Router();

let activeDeployCount = 0;
const inFlightCloudDeploys = new Set<number>();
const lastCloudDeployAttempt = new Map<number, number>();
const CLOUD_DEPLOY_COOLDOWN_MS = 15_000;

export function getActiveDeployCount(): number {
  return activeDeployCount;
}

const MAX_HARD_UPLOAD_SIZE = 100 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_HARD_UPLOAD_SIZE, files: 3000 },
});

const uploadHandler = upload.fields([
  { name: "file", maxCount: 1 },
  { name: "files", maxCount: 3000 },
]);

function extractFolderPayload(req: Request): Array<{ relativePath: string; buffer: Buffer }> {
  const fileMap = req.files as Record<string, Express.Multer.File[]> | undefined;
  const uploadedFiles = fileMap?.files ?? [];
  if (uploadedFiles.length === 0) return [];

  let relPaths: string[] = [];
  if (typeof req.body?.relative_paths === "string") {
    try {
      const parsed = JSON.parse(req.body.relative_paths);
      if (Array.isArray(parsed)) {
        relPaths = parsed.map((p) => String(p));
      }
    } catch {
      relPaths = [];
    }
  }

  return uploadedFiles.map((f, idx) => ({
    relativePath: relPaths[idx] || f.originalname,
    buffer: f.buffer,
  }));
}

function getSingleZip(req: Request): Express.Multer.File | null {
  const fileMap = req.files as Record<string, Express.Multer.File[]> | undefined;
  return fileMap?.file?.[0] ?? null;
}

function enforceConfiguredUploadLimit(req: Request): void {
  const opSettings = getOperationalSettings();
  const maxBytes = opSettings.maxUploadMb * 1024 * 1024;
  const zipFile = getSingleZip(req);
  if (zipFile && zipFile.buffer.length > maxBytes) {
    throw new Error(
      `Uploaded archive exceeds configured ${opSettings.maxUploadMb} MB cost-control limit`
    );
  }
  const folderFiles = extractFolderPayload(req);
  const folderTotal = folderFiles.reduce((acc, f) => acc + f.buffer.length, 0);
  if (folderTotal > maxBytes) {
    throw new Error(
      `Uploaded folder (${(folderTotal / 1024 / 1024).toFixed(1)} MB) exceeds configured ${opSettings.maxUploadMb} MB limit`
    );
  }
}

function parseId(raw: string | string[] | undefined): number | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val) return null;
  const pid = Number.parseInt(val, 10);
  if (!Number.isFinite(pid) || String(pid) !== val) return null;
  return pid;
}

function serializeProject(p: ProjectRecord) {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    source: p.source,
    source_url: p.sourceUrl,
    runtime: p.runtime,
    deployment_target: p.deploymentTarget ?? "local-sandbox",
    entry: p.entry,
    static_dir: p.staticDir,
    deploy_path: p.deployPath,
    storage_uri: p.storageUri ?? null,
    live_url: `/sites/${p.slug}/`,
    cloud_live_url: p.cloudLiveUrl ?? null,
    status: p.status,
    port: p.port,
    pid: p.pid,
    env_vars: p.envVars,
    auto_start: p.autoStart,
    public_indexable: p.publicIndexable !== false,
    seo_description: p.seoDescription || "",
    powered_by_rovan: p.poweredByRovan !== false,
    max_instances: p.maxInstances ?? 2,
    cpu_limit: p.cpuLimit || "0.5",
    memory_limit: p.memoryLimit || "256Mi",
    has_local_files: hasLocalFilesForProject(p.slug),
    has_preserved_archive: hasPreservedArchive(p.slug),
    storage_scope: "temporary-container",
    restart_count: p.restartCount,
    last_deployed_at: p.lastDeployedAt,
    last_error: p.lastError,
    created_at: p.createdAt,
    updated_at: p.updatedAt,
  };
}

router.get("/overview", (_req: Request, res: Response) => {
  const projects = getAllProjects();
  const running = projects.filter((p) => p.status === "running").length;
  const stopped = projects.filter((p) => p.status === "stopped").length;
  const errorCount = projects.filter((p) => p.status === "error").length;

  res.json({
    total_websites: projects.length,
    running,
    stopped,
    error: errorCount,
    metrics: getHostSystemMetrics(),
    deployments: getAllDeployments().slice(0, 20),
  });
});

router.get("/logs", (_req: Request, res: Response) => {
  res.json({ logs: readAllLogs() });
});

router.get("/", (_req: Request, res: Response) => {
  res.json(getAllProjects().map(serializeProject));
});

router.post("/", uploadHandler, async (req: Request, res: Response) => {
  const opSettings = getOperationalSettings();
  if (activeDeployCount >= opSettings.maxConcurrentDeploys) {
    res.status(429).json({
      detail: `Deployment concurrency limit reached (${activeDeployCount}/${opSettings.maxConcurrentDeploys}). Wait for active deployments to finish.`,
    });
    return;
  }

  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const requestedSlug = typeof req.body?.slug === "string" ? req.body.slug.trim() : "";
  const rawSource = req.body?.source;
  const source: "upload" | "git" | "template" | "folder" =
    rawSource === "git" || rawSource === "template" || rawSource === "folder"
      ? rawSource
      : "upload";
  const sourceUrl =
    typeof req.body?.source_url === "string" ? req.body.source_url.trim() || null : null;
  const templateType =
    req.body?.template === "node" || req.body?.template === "python"
      ? req.body.template
      : "static";
  const customHtml =
    typeof req.body?.custom_html === "string" ? req.body.custom_html : undefined;
  const autoStart = req.body?.auto_start !== "false" && req.body?.auto_start !== false;
  const poweredByRovan =
    req.body?.powered_by_rovan !== "false" && req.body?.powered_by_rovan !== false;

  if (!name) {
    res.status(400).json({ detail: "Project name is required" });
    return;
  }

  try {
    enforceConfiguredUploadLimit(req);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Upload limit exceeded" });
    return;
  }

  const slug = uniqueSlug(requestedSlug || name);
  const project = createProjectRecord({
    name,
    slug,
    source: source === "folder" ? "upload" : source,
    sourceUrl,
    runtime: "static",
    deploymentTarget: "local-sandbox",
    entry: null,
    staticDir: null,
    deployPath: `deployments/${slug}`,
    status: "deploying",
    port: null,
    pid: null,
    envVars: {},
    autoStart,
    poweredByRovan,
    restartCount: 0,
    lastDeployedAt: null,
    lastError: null,
  });

  activeDeployCount += 1;
  try {
    const folderFiles = extractFolderPayload(req);
    const zipFile = getSingleZip(req);

    if (source === "folder" || folderFiles.length > 0) {
      if (folderFiles.length === 0) {
        throw new Error("Please select or drop a project folder with files");
      }
      deployFolderFiles(slug, folderFiles);
      await buildSiteZipArchive(slug).catch(() => null);
    } else if (source === "upload") {
      if (!zipFile) {
        throw new Error("Please select a .zip archive to upload");
      }
      const ext = path.extname(path.basename(zipFile.originalname || "")).toLowerCase();
      if (ext !== ".zip") {
        throw new Error(`Only .zip files are accepted, got '${ext || "none"}'`);
      }
      if (
        zipFile.buffer.length < 2 ||
        zipFile.buffer[0] !== 0x50 ||
        zipFile.buffer[1] !== 0x4b
      ) {
        throw new Error("Uploaded file is not a valid ZIP archive");
      }
      await deployZipArchive(slug, zipFile.buffer);
    } else if (source === "git") {
      if (!sourceUrl) {
        throw new Error("Git repository URL is required");
      }
      await deployGitRepo(slug, sourceUrl);
      await buildSiteZipArchive(slug).catch(() => null);
    } else {
      deployTemplateFiles(slug, templateType, name, customHtml);
      await buildSiteZipArchive(slug).catch(() => null);
    }

    const detected = await prepareProjectRuntime(slug);
    updateProjectRecord(project.id, {
      runtime: detected.runtime,
      entry: detected.entry,
      staticDir: detected.staticDir,
      archivePath: hasPreservedArchive(slug) ? `data/archives/${slug}-latest.zip` : null,
      lastDeployedAt: nowIso(),
      lastError: null,
      status: "stopped",
    });

    const finalProject = autoStart
      ? await startProject(project.id)
      : getProjectById(project.id)!;

    recordDeployment({
      projectId: project.id,
      slug,
      source: source === "folder" ? "folder" : source,
      sourceUrl,
      status: "success",
      runtime: finalProject.runtime,
      entry: finalProject.entry,
      deployPath: finalProject.deployPath,
      port: finalProject.port,
      startedAt: nowIso(),
      errorMessage: null,
    });

    res.status(201).json(serializeProject(finalProject));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Deployment failed";
    appendLog(slug, `Deployment failed: ${msg}`);
    updateProjectRecord(project.id, {
      status: "error",
      lastError: msg,
    });
    recordDeployment({
      projectId: project.id,
      slug,
      source: source === "folder" ? "folder" : source,
      sourceUrl,
      status: "error",
      runtime: project.runtime,
      entry: project.entry,
      deployPath: project.deployPath,
      port: null,
      startedAt: nowIso(),
      errorMessage: msg,
    });
    res.status(400).json({ detail: msg, project: serializeProject(getProjectById(project.id)!) });
  } finally {
    activeDeployCount = Math.max(0, activeDeployCount - 1);
  }
});

router.get("/:pid/details", async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const adapters = await inspectCloudAdapters(false).catch(() => []);
  res.json({
    ...serializeProject(project),
    domains: getDomainsByProject(pid),
    deployments: getDeploymentsByProject(pid),
    files: listProjectFiles(project.slug),
    logs: readProjectLogs(project.slug, 200),
    cloud_plan: buildCloudDeploymentPlan(project, adapters),
  });
});

router.get("/:pid", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  res.json(serializeProject(project));
});

router.get("/:pid/archive", async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }

  try {
    let archivePath = getArchiveFilePath(project.slug);
    if (!fs.existsSync(archivePath)) {
      archivePath = await buildSiteZipArchive(project.slug);
    }
    res.download(archivePath, `${project.slug}-source.zip`);
  } catch (err) {
    res.status(404).json({
      detail: err instanceof Error ? err.message : "Source archive unavailable",
    });
  }
});

router.post("/:pid/cloud-deploy", async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }

  if (inFlightCloudDeploys.has(pid)) {
    res.status(409).json({
      detail: `A cloud deployment for ${project.slug} is already in progress.`,
    });
    return;
  }

  const lastAttempt = lastCloudDeployAttempt.get(pid) || 0;
  const elapsed = Date.now() - lastAttempt;
  if (lastAttempt > 0 && elapsed < CLOUD_DEPLOY_COOLDOWN_MS) {
    const waitSec = Math.ceil((CLOUD_DEPLOY_COOLDOWN_MS - elapsed) / 1000);
    res.status(429).json({
      detail: `Cloud deploy cooldown active for ${project.slug}. Wait ${waitSec}s before retrying.`,
    });
    return;
  }

  const opSettings = getOperationalSettings();
  if (activeDeployCount >= opSettings.maxConcurrentDeploys) {
    res.status(429).json({
      detail: `Deployment concurrency limit reached (${activeDeployCount}/${opSettings.maxConcurrentDeploys}).`,
    });
    return;
  }

  inFlightCloudDeploys.add(pid);
  activeDeployCount += 1;
  try {
    const result = await executeCloudDeployment(project, getProjectDir(project.slug));
    if (!result.ok) {
      res.status(402).json({
        status: result.status,
        detail: result.detail,
        plan: buildCloudDeploymentPlan(project, result.adapters),
        adapters: result.adapters,
      });
      return;
    }

    lastCloudDeployAttempt.set(pid, Date.now());
    const updated = updateProjectRecord(pid, {
      deploymentTarget: result.target,
      cloudLiveUrl: result.liveUrl,
      storageUri: result.storageUri ?? project.storageUri ?? null,
      lastDeployedAt: nowIso(),
      lastError: null,
    })!;

    recordDeployment({
      projectId: pid,
      slug: project.slug,
      source: project.source,
      sourceUrl: project.sourceUrl,
      status: "success",
      runtime: project.runtime,
      entry: project.entry,
      deployPath: project.deployPath,
      storageUri: result.storageUri,
      port: null,
      startedAt: nowIso(),
      errorMessage: null,
    });
    appendLog(project.slug, result.detail);

    res.json({
      ok: true,
      status: "CONFIGURED",
      project: serializeProject(updated),
      deployment: result,
    });
  } catch (err) {
    lastCloudDeployAttempt.set(pid, Date.now());
    const msg = err instanceof Error ? err.message : "Cloud deployment failed";
    appendLog(project.slug, `Cloud deploy error: ${msg}`);
    updateProjectRecord(pid, { lastError: msg });
    recordDeployment({
      projectId: pid,
      slug: project.slug,
      source: project.source,
      sourceUrl: project.sourceUrl,
      status: "error",
      runtime: project.runtime,
      entry: project.entry,
      deployPath: project.deployPath,
      storageUri: project.storageUri ?? null,
      port: null,
      startedAt: nowIso(),
      errorMessage: msg,
    });
    res.status(500).json({ detail: msg });
  } finally {
    inFlightCloudDeploys.delete(pid);
    activeDeployCount = Math.max(0, activeDeployCount - 1);
  }
});

router.post("/:pid/redeploy", uploadHandler, async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }

  const opSettings = getOperationalSettings();
  if (activeDeployCount >= opSettings.maxConcurrentDeploys) {
    res.status(429).json({
      detail: `Deployment concurrency limit reached (${activeDeployCount}/${opSettings.maxConcurrentDeploys}).`,
    });
    return;
  }

  try {
    enforceConfiguredUploadLimit(req);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Upload limit exceeded" });
    return;
  }

  const preservedBranding = project.poweredByRovan !== false;

  activeDeployCount += 1;
  try {
    if (project.status === "running") {
      await stopProject(pid);
    }
    updateProjectRecord(pid, { status: "deploying", lastError: null });

    const folderFiles = extractFolderPayload(req);
    const zipFile = getSingleZip(req);

    if (folderFiles.length > 0) {
      deployFolderFiles(project.slug, folderFiles);
      await buildSiteZipArchive(project.slug).catch(() => null);
    } else if (zipFile) {
      await deployZipArchive(project.slug, zipFile.buffer);
    } else if (typeof req.body?.source_url === "string" && req.body.source_url.trim()) {
      const nextUrl = req.body.source_url.trim();
      await deployGitRepo(project.slug, nextUrl);
      await buildSiteZipArchive(project.slug).catch(() => null);
      updateProjectRecord(pid, { source: "git", sourceUrl: nextUrl });
    } else if (project.source === "git" && project.sourceUrl) {
      await deployGitRepo(project.slug, project.sourceUrl);
      await buildSiteZipArchive(project.slug).catch(() => null);
    }

    const detected = await prepareProjectRuntime(project.slug);
    updateProjectRecord(pid, {
      runtime: detected.runtime,
      entry: detected.entry,
      staticDir: detected.staticDir,
      poweredByRovan: preservedBranding,
      archivePath: hasPreservedArchive(project.slug)
        ? `data/archives/${project.slug}-latest.zip`
        : project.archivePath ?? null,
      lastDeployedAt: nowIso(),
    });

    const restarted = await startProject(pid);
    recordDeployment({
      projectId: pid,
      slug: project.slug,
      source: folderFiles.length > 0 ? "folder" : restarted.source,
      sourceUrl: restarted.sourceUrl,
      status: "success",
      runtime: restarted.runtime,
      entry: restarted.entry,
      deployPath: restarted.deployPath,
      port: restarted.port,
      startedAt: nowIso(),
      errorMessage: null,
    });
    res.json(serializeProject(restarted));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Redeploy failed";
    updateProjectRecord(pid, { status: "error", lastError: msg });
    res.status(400).json({ detail: msg });
  } finally {
    activeDeployCount = Math.max(0, activeDeployCount - 1);
  }
});

router.post("/:pid/start", async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  try {
    const updated = await startProject(pid);
    res.json(serializeProject(updated));
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Failed to start" });
  }
});

router.post("/:pid/stop", async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  try {
    const updated = await stopProject(pid);
    res.json(serializeProject(updated));
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Failed to stop" });
  }
});

router.post("/:pid/restart", async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  try {
    const updated = await restartProject(pid);
    res.json(serializeProject(updated));
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Failed to restart" });
  }
});

router.delete("/:pid", async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  await removeProjectCompletely(pid);
  deleteProjectRecord(pid);
  res.json({ id: pid, status: "deleted" });
});

router.get("/:pid/files", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const relPath = typeof req.query.path === "string" ? req.query.path : undefined;
  if (relPath) {
    try {
      const content = readProjectFileContent(project.slug, relPath);
      res.json({ path: relPath, content });
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : "File not found" });
    }
    return;
  }
  res.json({ files: listProjectFiles(project.slug) });
});

router.put("/:pid/files", async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const relPath = typeof req.body?.path === "string" ? req.body.path.trim() : "";
  const content = typeof req.body?.content === "string" ? req.body.content : "";
  if (!relPath) {
    res.status(400).json({ detail: "File path is required" });
    return;
  }
  try {
    writeProjectFileContent(project.slug, relPath, content);
    const detected = await prepareProjectRuntime(project.slug);
    updateProjectRecord(pid, {
      runtime: detected.runtime,
      entry: detected.entry,
      staticDir: detected.staticDir,
    });
    res.json({ ok: true, path: relPath, files: listProjectFiles(project.slug) });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to save file" });
  }
});

router.delete("/:pid/files", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const relPath = typeof req.query.path === "string" ? req.query.path : "";
  if (!relPath) {
    res.status(400).json({ detail: "File path is required" });
    return;
  }
  try {
    deleteProjectFileItem(project.slug, relPath);
    res.json({ ok: true, files: listProjectFiles(project.slug) });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to delete file" });
  }
});

router.put("/:pid/env", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const rawVars = req.body?.env_vars;
  if (!rawVars || typeof rawVars !== "object" || Array.isArray(rawVars)) {
    res.status(400).json({ detail: "env_vars object is required" });
    return;
  }
  const RESERVED_ENV_KEYS = new Set([
    "PORT",
    "HOST",
    "ROVAN_POWERED_BY",
    "K_SERVICE",
    "K_REVISION",
    "K_CONFIGURATION",
  ]);
  const cleanVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawVars as Record<string, unknown>)) {
    const key = k.trim();
    if (!key) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      res.status(400).json({ detail: `Invalid environment variable name: ${key}` });
      return;
    }
    if (RESERVED_ENV_KEYS.has(key.toUpperCase())) {
      res.status(400).json({
        detail: `Environment variable '${key}' is reserved by Cloud Run / ROVAN Hosting.`,
      });
      return;
    }
    cleanVars[key] = String(v ?? "");
  }
  const updated = updateProjectRecord(pid, { envVars: cleanVars })!;
  appendLog(project.slug, `Updated ${Object.keys(cleanVars).length} environment variable(s)`);
  res.json(serializeProject(updated));
});

router.put("/:pid/branding", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  if (typeof req.body?.powered_by_rovan !== "boolean") {
    res.status(400).json({ detail: "powered_by_rovan boolean is required" });
    return;
  }
  const updated = updateProjectRecord(pid, {
    poweredByRovan: req.body.powered_by_rovan,
  })!;
  appendLog(
    project.slug,
    `Powered by ROVAN branding set to ${updated.poweredByRovan ? "ON" : "OFF"}`
  );
  res.json(serializeProject(updated));
});

router.put("/:pid/resources", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const maxInstances =
    typeof req.body?.max_instances === "number"
      ? Math.min(20, Math.max(1, Math.round(req.body.max_instances)))
      : project.maxInstances ?? 2;
  const cpuLimit =
    typeof req.body?.cpu_limit === "string" && req.body.cpu_limit.trim()
      ? req.body.cpu_limit.trim().slice(0, 20)
      : project.cpuLimit || "0.5";
  const memoryLimit =
    typeof req.body?.memory_limit === "string" && req.body.memory_limit.trim()
      ? req.body.memory_limit.trim().slice(0, 20)
      : project.memoryLimit || "256Mi";
  const autoStart =
    typeof req.body?.auto_start === "boolean" ? req.body.auto_start : project.autoStart;

  const updated = updateProjectRecord(pid, {
    maxInstances,
    cpuLimit,
    memoryLimit,
    autoStart,
  })!;
  res.json(serializeProject(updated));
});

router.get("/:pid/logs", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  res.json({ project_id: pid, lines: readProjectLogs(project.slug, 200) });
});

router.delete("/:pid/logs", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  clearProjectLogs(project.slug);
  res.json({ ok: true });
});

router.put("/:pid/seo", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const publicIndexable =
    typeof req.body?.public_indexable === "boolean"
      ? req.body.public_indexable
      : project.publicIndexable !== false;
  const seoDescription =
    typeof req.body?.seo_description === "string"
      ? req.body.seo_description.trim().slice(0, 300)
      : project.seoDescription || "";
  const updated = updateProjectRecord(pid, { publicIndexable, seoDescription })!;
  res.json(serializeProject(updated));
});

router.get("/:pid/domains", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  res.json({
    project_id: pid,
    target_host: getPublicHostname(req),
    rovan_root_domain: getOperationalSettings().rovanRootDomain || "",
    domains: getDomainsByProject(pid),
  });
});

router.post("/:pid/domains", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const rawDomain =
    (typeof req.body?.domain === "string" ? req.body.domain : undefined) ??
    (typeof req.query.domain === "string" ? req.query.domain : "");
  const domain = normalizeDomain(rawDomain);
  if (!isValidDomain(domain)) {
    res.status(400).json({ detail: "Invalid domain name (e.g. mysite.com or app.mysite.com)" });
    return;
  }
  const opSettings = getOperationalSettings();
  const isRovanSub =
    Boolean(opSettings.rovanRootDomain) && domain.endsWith(`.${opSettings.rovanRootDomain}`);

  try {
    const rec = addDomainRecord(
      pid,
      domain,
      isRovanSub ? "rovan-subdomain" : "custom",
      project.runtime === "static" ? "firebase-hosting" : "origin-host"
    );
    appendLog(project.slug, `Added domain mapping: ${domain}`);
    res.json({ project_id: pid, target_host: getPublicHostname(req), domain: rec });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to add domain" });
  }
});

router.post("/:pid/domains/rovan-subdomain", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const rootDomain = getOperationalSettings().rovanRootDomain;
  if (!rootDomain || !isValidDomain(rootDomain)) {
    res.status(400).json({
      detail:
        "ROVAN_ROOT_DOMAIN is currently unset. Configure a verified root domain you own under Operational Settings first.",
    });
    return;
  }
  const subdomain = `${project.slug}.${rootDomain}`;
  try {
    const rec = addDomainRecord(
      pid,
      subdomain,
      "rovan-subdomain",
      project.runtime === "static" ? "firebase-hosting" : "cloudflare-proxy"
    );
    appendLog(project.slug, `Generated ROVAN subdomain mapping: ${subdomain}`);
    res.json({ project_id: pid, target_host: getPublicHostname(req), domain: rec });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to add subdomain" });
  }
});

router.post("/:pid/domains/:domain/verify", async (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const rawDomain = Array.isArray(req.params.domain) ? req.params.domain[0] : req.params.domain;
  const domain = normalizeDomain(rawDomain || "");
  const record = getDomainRecord(pid, domain);
  if (!record) {
    res.status(404).json({ detail: "Domain mapping not found" });
    return;
  }

  const targetHost = getPublicHostname(req);
  const result = await verifyProjectDomain(record, targetHost);
  const updated = updateDomainRecord(pid, domain, {
    verified: result.verified,
    verifiedAt: result.verified ? nowIso() : record.verifiedAt,
    lastCheckMessage: result.message,
  });

  appendLog(project.slug, `DNS check for ${domain}: ${result.message}`);
  res.json({
    project_id: pid,
    domain: updated,
    verification: result,
  });
});

router.put("/:pid/domains/:domain/reassign", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const targetPid =
    typeof req.body?.target_project_id === "number" ? req.body.target_project_id : null;
  if (!targetPid) {
    res.status(400).json({ detail: "target_project_id is required" });
    return;
  }
  const rawDomain = Array.isArray(req.params.domain) ? req.params.domain[0] : req.params.domain;
  const domain = normalizeDomain(rawDomain || "");
  try {
    const reassigned = reassignDomainRecord(pid, domain, targetPid);
    if (!reassigned) {
      res.status(404).json({ detail: "Domain mapping not found" });
      return;
    }
    res.json({ ok: true, domain: reassigned });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to reassign" });
  }
});

router.delete("/:pid/domains/:domain", (req: Request, res: Response) => {
  const pid = parseId(req.params.pid);
  if (pid === null) {
    res.status(400).json({ detail: "Invalid project id" });
    return;
  }
  const project = getProjectById(pid);
  if (!project) {
    res.status(404).json({ detail: "Project not found" });
    return;
  }
  const rawDomain = Array.isArray(req.params.domain) ? req.params.domain[0] : req.params.domain;
  const domain = normalizeDomain(rawDomain || "");
  removeDomainRecord(pid, domain);
  appendLog(project.slug, `Removed domain mapping: ${domain}`);
  res.json({ project_id: pid, domain, status: "removed" });
});

export default router;

import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { injectPoweredByRovan } from "../branding.js";
import { buildSiteZipArchive, getArchiveFilePath, resolveStaticServeDir } from "../engine.js";
import { type ProjectRecord } from "../store.js";
import {
  getCloudAccessToken,
  inspectCloudAdapters,
  resolveCloudTargetConfig,
  type CloudAdapterStatus,
} from "./adapters.js";

export interface CloudDeployExecutionResult {
  ok: true;
  target: "firebase-hosting" | "cloud-run";
  liveUrl: string;
  storageUri: string | null;
  detail: string;
  buildId?: string;
  imageUri?: string;
  serviceName?: string;
  previousRevision?: string | null;
}

export interface CloudDeployBlockedResult {
  ok: false;
  status: "GCP BILLING / IAM REQUIRED";
  detail: string;
  adapters: CloudAdapterStatus[];
}

export interface StaticFileDigest {
  webPath: string;
  sha256: string;
  gzipped: Buffer;
}

const RESERVED_CLOUD_ENV_KEYS = new Set([
  "PORT",
  "HOST",
  "ROVAN_POWERED_BY",
  "K_SERVICE",
  "K_REVISION",
  "K_CONFIGURATION",
]);

function sanitizeSiteId(projectId: string, slug: string): string {
  const raw = `${projectId}-${slug}`
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (raw || `rovan-${slug}`).slice(0, 30).replace(/-+$/, "");
}

function sanitizeServiceName(slug: string): string {
  const raw = `rovan-app-${slug}`
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (raw || "rovan-app").slice(0, 48).replace(/-+$/, "");
}

export function validateCustomerRuntimeSa(customerRuntimeSa: string): string {
  const trimmed = customerRuntimeSa.trim();
  if (!trimmed) {
    throw new Error(
      "Isolated Customer Runtime Service Account (CUSTOMER_RUNTIME_SA) must be configured before deploying customer Cloud Run apps."
    );
  }
  if (trimmed.endsWith("-compute@developer.gserviceaccount.com")) {
    throw new Error(
      "Refusing to deploy customer workload with default Compute Engine service account (-compute@developer.gserviceaccount.com). Configure a dedicated unprivileged runtime SA."
    );
  }
  if (!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(trimmed)) {
    throw new Error(
      `Invalid customer runtime service account format: ${trimmed}`
    );
  }
  return trimmed;
}

export function sanitizeCloudRunEnvVars(
  envVars: Record<string, string> | undefined,
  poweredByRovan: boolean
): Array<{ name: string; value: string }> {
  const entries: Array<{ name: string; value: string }> = [];
  for (const [rawKey, rawVal] of Object.entries(envVars || {})) {
    const key = rawKey.trim();
    if (!key || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (RESERVED_CLOUD_ENV_KEYS.has(key.toUpperCase())) continue;
    entries.push({ name: key, value: String(rawVal ?? "") });
  }
  entries.push({
    name: "ROVAN_POWERED_BY",
    value: poweredByRovan ? "true" : "false",
  });
  return entries;
}

function safeDockerfileCmd(project: ProjectRecord, siteDir: string): string[] {
  const entry = (project.entry || "").trim();
  if (project.runtime === "node") {
    if (entry === "npm start") return ["npm", "start"];
    const nodeMatch = entry.match(/^node\s+([a-zA-Z0-9._\/-]+)$/);
    if (nodeMatch) return ["node", nodeMatch[1]];
    if (fs.existsSync(path.join(siteDir, "package.json"))) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(siteDir, "package.json"), "utf-8")) as {
          scripts?: Record<string, string>;
          main?: string;
        };
        if (pkg.scripts?.start) return ["npm", "start"];
        if (pkg.main && /^[a-zA-Z0-9._\/-]+$/.test(pkg.main)) return ["node", pkg.main];
      } catch {
        // fallback below
      }
    }
    return ["node", "server.js"];
  }

  // Python runtime
  const pyMatch = entry.match(/^python3?\s+([a-zA-Z0-9._\/-]+)$/);
  if (pyMatch) return ["python3", pyMatch[1]];
  if (entry.includes("uvicorn")) {
    const tailMatch = entry.match(/([a-zA-Z_][a-zA-Z0-9_.]*:[a-zA-Z_][a-zA-Z0-9_]*)\s*$/);
    const mod = tailMatch ? tailMatch[1] : "main:app";
    return [
      "python3",
      "-c",
      `import os,uvicorn; uvicorn.run(${JSON.stringify(mod)}, host="0.0.0.0", port=int(os.environ.get("PORT", "8080")))`,
    ];
  }
  return ["python3", "app.py"];
}

export function generateRuntimeDockerfile(project: ProjectRecord, siteDir: string): string {
  const cmd = safeDockerfileCmd(project, siteDir);
  const cmdJson = JSON.stringify(cmd);

  if (project.runtime === "python") {
    const hasReqs = fs.existsSync(path.join(siteDir, "requirements.txt"));
    return [
      "FROM python:3.12-slim",
      "WORKDIR /app",
      "ENV PYTHONUNBUFFERED=1 PORT=8080 HOST=0.0.0.0",
      hasReqs
        ? "COPY requirements.txt ./\nRUN pip install --no-cache-dir -r requirements.txt"
        : "# No requirements.txt detected",
      "COPY . .",
      "EXPOSE 8080",
      `CMD ${cmdJson}`,
      "",
    ].join("\n");
  }

  const hasPkg = fs.existsSync(path.join(siteDir, "package.json"));
  return [
    "FROM node:22-slim",
    "WORKDIR /app",
    "ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0",
    hasPkg
      ? "COPY package*.json ./\nRUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund"
      : "# No package.json detected",
    "COPY . .",
    "EXPOSE 8080",
    `CMD ${cmdJson}`,
    "",
  ].join("\n");
}

export function collectStaticHostingManifest(
  publicDir: string,
  poweredByRovan: boolean
): StaticFileDigest[] {
  const results: StaticFileDigest[] = [];
  const skipNames = new Set([".git", "node_modules", "__pycache__", ".venv", "venv"]);

  function walk(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (skipNames.has(entry.name) || entry.name.startsWith(".env")) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const rel = path.relative(publicDir, fullPath).split(path.sep).join("/");
        let raw = fs.readFileSync(fullPath);
        if (poweredByRovan && /\.(html?)$/i.test(entry.name)) {
          raw = Buffer.from(injectPoweredByRovan(raw.toString("utf-8")), "utf-8");
        }
        const gzipped = zlib.gzipSync(raw);
        const sha256 = crypto.createHash("sha256").update(gzipped).digest("hex");
        results.push({
          webPath: `/${rel}`,
          sha256,
          gzipped,
        });
      }
    }
  }

  walk(publicDir);
  return results;
}

async function googleApiJson<T>(
  url: string,
  token: string,
  init: RequestInit = {},
  quotaProject?: string
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (quotaProject && quotaProject !== "unconfigured") {
    headers.set("X-Goog-User-Project", quotaProject);
  }
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!res.ok) {
    const errMsg =
      (data as { error?: { message?: string } })?.error?.message ||
      `Google API error ${res.status}: ${text.slice(0, 300)}`;
    throw new Error(errMsg);
  }
  return data as T;
}

export async function uploadObjectToGcs(
  bucket: string,
  objectName: string,
  body: Buffer,
  contentType: string,
  token: string,
  quotaProject?: string
): Promise<string> {
  const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(
    bucket
  )}/o?uploadType=media&name=${encodeURIComponent(objectName)}`;
  await googleApiJson(
    url,
    token,
    {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: new Uint8Array(body),
    },
    quotaProject
  );
  return `gs://${bucket}/${objectName}`;
}

export interface GcsLifecycleRule {
  action?: { type?: string };
  condition?: { age?: number; matchesPrefix?: string[] };
}

export function mergeGcsLifecycleRules(
  existingRules: GcsLifecycleRule[] | undefined,
  days: number
): GcsLifecycleRule[] {
  const preserved = (existingRules || []).filter((rule) => {
    const prefixes = rule.condition?.matchesPrefix || [];
    return !prefixes.includes("cloudbuild-sources/");
  });
  return [
    ...preserved,
    {
      action: { type: "Delete" },
      condition: { age: days, matchesPrefix: ["cloudbuild-sources/"] },
    },
  ];
}

async function ensureGcsLifecycleRule(
  bucket: string,
  days: number,
  token: string,
  quotaProject?: string
): Promise<void> {
  try {
    const bucketUrl = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}`;
    const meta = await googleApiJson<{
      lifecycle?: { rule?: GcsLifecycleRule[] };
    }>(bucketUrl, token, { method: "GET" }, quotaProject);

    const existingRules = meta.lifecycle?.rule || [];
    const mergedRules = mergeGcsLifecycleRules(existingRules, days);

    await googleApiJson(
      bucketUrl,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lifecycle: {
            rule: mergedRules,
          },
        }),
      },
      quotaProject
    );
  } catch {
    // Non-fatal if deployer SA only holds object-level bucket IAM without storage.buckets.update
  }
}

async function deployStaticToFirebaseHosting(
  project: ProjectRecord,
  siteDir: string,
  token: string,
  gcsReady: boolean
): Promise<CloudDeployExecutionResult> {
  const { projectId, bucket } = resolveCloudTargetConfig();
  const siteId = sanitizeSiteId(projectId, project.slug);
  const publicDir = resolveStaticServeDir(project, siteDir);

  let storageUri: string | null = project.storageUri ?? null;
  if (gcsReady && bucket) {
    const zipPath = fs.existsSync(getArchiveFilePath(project.slug))
      ? getArchiveFilePath(project.slug)
      : await buildSiteZipArchive(project.slug);
    const zipBuf = fs.readFileSync(zipPath);
    storageUri = await uploadObjectToGcs(
      bucket,
      `archives/${project.slug}/${Date.now()}.zip`,
      zipBuf,
      "application/zip",
      token,
      projectId
    );
  }

  // 1. Ensure site exists
  const siteUrl = `https://firebasehosting.googleapis.com/v1beta1/projects/${encodeURIComponent(
    projectId
  )}/sites/${encodeURIComponent(siteId)}`;
  try {
    await googleApiJson(siteUrl, token, { method: "GET" }, projectId);
  } catch {
    await googleApiJson(
      `https://firebasehosting.googleapis.com/v1beta1/projects/${encodeURIComponent(
        projectId
      )}/sites?siteId=${encodeURIComponent(siteId)}`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
      projectId
    );
  }

  // Snapshot latest release (if any) for rollback visibility
  let previousReleaseVersion: string | null = null;
  try {
    const releases = await googleApiJson<{
      releases?: Array<{ version?: { name?: string } }>;
    }>(
      `https://firebasehosting.googleapis.com/v1beta1/projects/${encodeURIComponent(
        projectId
      )}/sites/${encodeURIComponent(siteId)}/releases?pageSize=1`,
      token,
      { method: "GET" },
      projectId
    );
    previousReleaseVersion = releases.releases?.[0]?.version?.name || null;
  } catch {
    // ignore first-release lookup error
  }

  // 2. Create version
  const version = await googleApiJson<{ name: string }>(
    `https://firebasehosting.googleapis.com/v1beta1/projects/${encodeURIComponent(
      projectId
    )}/sites/${encodeURIComponent(siteId)}/versions`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        config: {
          cleanUrls: true,
          trailingSlashBehavior: "ADD",
        },
      }),
    },
    projectId
  );

  // 3. Populate file hashes
  const manifest = collectStaticHostingManifest(publicDir, project.poweredByRovan !== false);
  const filesMap: Record<string, string> = {};
  const byHash = new Map<string, Buffer>();
  for (const item of manifest) {
    filesMap[item.webPath] = item.sha256;
    byHash.set(item.sha256, item.gzipped);
  }

  const populate = await googleApiJson<{
    uploadRequiredHashes?: string[];
    uploadUrl?: string;
  }>(
    `https://firebasehosting.googleapis.com/v1beta1/${version.name}:populateFiles`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ files: filesMap }),
    },
    projectId
  );

  // 4. Upload required hashes
  if (populate.uploadUrl && Array.isArray(populate.uploadRequiredHashes)) {
    for (const hash of populate.uploadRequiredHashes) {
      const payload = byHash.get(hash);
      if (!payload) continue;
      const uploadRes = await fetch(`${populate.uploadUrl}/${hash}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/octet-stream",
        },
        body: new Uint8Array(payload),
      });
      if (!uploadRes.ok) {
        throw new Error(`Firebase Hosting file upload failed (${uploadRes.status})`);
      }
    }
  }

  // 5. Finalize version
  await googleApiJson(
    `https://firebasehosting.googleapis.com/v1beta1/${version.name}?updateMask=status`,
    token,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "FINALIZED" }),
    },
    projectId
  );

  // 6. Release live
  await googleApiJson(
    `https://firebasehosting.googleapis.com/v1beta1/projects/${encodeURIComponent(
      projectId
    )}/sites/${encodeURIComponent(siteId)}/releases?versionName=${encodeURIComponent(
      version.name
    )}`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: `ROVAN deploy ${project.slug}` }),
    },
    projectId
  );

  const liveUrl = `https://${siteId}.web.app`;
  return {
    ok: true,
    target: "firebase-hosting",
    liveUrl,
    storageUri,
    previousRevision: previousReleaseVersion,
    detail: `Published ${manifest.length} file(s) to Firebase Hosting CDN (${liveUrl}).`,
  };
}

async function pollOperation<T>(
  operationUrl: string,
  token: string,
  quotaProject: string,
  timeoutMs = 240_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const op = await googleApiJson<{
      done?: boolean;
      error?: { message?: string };
      response?: T;
    }>(operationUrl, token, { method: "GET" }, quotaProject);
    if (op.done) {
      if (op.error?.message) {
        throw new Error(op.error.message);
      }
      return (op.response ?? {}) as T;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("Google Cloud operation timed out");
}

async function deployDynamicToCloudRun(
  project: ProjectRecord,
  siteDir: string,
  token: string
): Promise<CloudDeployExecutionResult> {
  const { projectId, region, bucket, customerRuntimeSa, artifactRepo, storageLifecycleDays } =
    resolveCloudTargetConfig();
  const verifiedRuntimeSa = validateCustomerRuntimeSa(customerRuntimeSa);

  const ts = Date.now();
  const serviceName = sanitizeServiceName(project.slug);
  const imageUri = `${region}-docker.pkg.dev/${projectId}/${artifactRepo}/${serviceName}:${ts}`;
  const stagingDir = path.join("/tmp", `rovan-cb-${project.slug}-${ts}`);
  const tarballPath = `${stagingDir}.tar.gz`;

  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    // Copy site files safely excluding local node_modules/.git/.venv
    fs.cpSync(siteDir, stagingDir, {
      recursive: true,
      filter: (src) => {
        const base = path.basename(src);
        return (
          base !== "node_modules" &&
          base !== ".git" &&
          base !== ".venv" &&
          base !== "venv" &&
          base !== "__pycache__"
        );
      },
    });

    if (!fs.existsSync(path.join(stagingDir, "Dockerfile"))) {
      fs.writeFileSync(
        path.join(stagingDir, "Dockerfile"),
        generateRuntimeDockerfile(project, stagingDir),
        "utf-8"
      );
    }

    execFileSync("tar", ["-czf", tarballPath, "-C", stagingDir, "."], {
      stdio: "ignore",
    });
    const tarBuf = fs.readFileSync(tarballPath);

    await ensureGcsLifecycleRule(bucket, storageLifecycleDays, token, projectId);

    // Persist zip archive if available as well
    const zipPath = fs.existsSync(getArchiveFilePath(project.slug))
      ? getArchiveFilePath(project.slug)
      : await buildSiteZipArchive(project.slug);
    const storageUri = await uploadObjectToGcs(
      bucket,
      `archives/${project.slug}/${ts}.zip`,
      fs.readFileSync(zipPath),
      "application/zip",
      token,
      projectId
    );

    const buildSourceObj = `cloudbuild-sources/${project.slug}-${ts}.tar.gz`;
    await uploadObjectToGcs(
      bucket,
      buildSourceObj,
      tarBuf,
      "application/gzip",
      token,
      projectId
    );

    // Trigger Cloud Build targeting Artifact Registry
    const buildOp = await googleApiJson<{
      metadata?: { build?: { id?: string } };
    }>(
      `https://cloudbuild.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/builds`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: {
            storageSource: {
              bucket,
              object: buildSourceObj,
            },
          },
          steps: [
            {
              name: "gcr.io/cloud-builders/docker",
              args: ["build", "-t", imageUri, "."],
            },
          ],
          images: [imageUri],
          timeout: "300s",
        }),
      },
      projectId
    );

    const buildId = buildOp.metadata?.build?.id;
    if (!buildId) {
      throw new Error("Cloud Build did not return a build ID");
    }

    const buildDeadline = Date.now() + 300_000;
    let buildSucceeded = false;
    let lastBuildStatus = "UNKNOWN";
    let lastBuildLogUrl: string | undefined;

    while (Date.now() < buildDeadline) {
      const buildState = await googleApiJson<{ status?: string; logUrl?: string }>(
        `https://cloudbuild.googleapis.com/v1/projects/${encodeURIComponent(
          projectId
        )}/builds/${encodeURIComponent(buildId)}`,
        token,
        { method: "GET" },
        projectId
      );
      lastBuildStatus = buildState.status || "UNKNOWN";
      lastBuildLogUrl = buildState.logUrl;
      if (lastBuildStatus === "SUCCESS") {
        buildSucceeded = true;
        break;
      }
      if (
        lastBuildStatus === "FAILURE" ||
        lastBuildStatus === "INTERNAL_ERROR" ||
        lastBuildStatus === "TIMEOUT" ||
        lastBuildStatus === "CANCELLED" ||
        lastBuildStatus === "EXPIRED"
      ) {
        throw new Error(
          `Cloud Build ${buildId} finished with ${lastBuildStatus}${
            lastBuildLogUrl ? ` (${lastBuildLogUrl})` : ""
          }`
        );
      }
      await new Promise((r) => setTimeout(r, 3500));
    }

    if (!buildSucceeded) {
      throw new Error(
        `Cloud Build ${buildId} timed out after 300s (last status: ${lastBuildStatus})${
          lastBuildLogUrl ? ` (${lastBuildLogUrl})` : ""
        }`
      );
    }

    const runServiceName = `projects/${projectId}/locations/${region}/services/${serviceName}`;

    // Snapshot previous live revision before updating Cloud Run service
    let previousRevision: string | null = null;
    try {
      const existingSvc = await googleApiJson<{ latestReadyRevision?: string }>(
        `https://run.googleapis.com/v2/${runServiceName}`,
        token,
        { method: "GET" },
        projectId
      );
      previousRevision = existingSvc.latestReadyRevision || null;
    } catch {
      // Service does not exist yet
    }

    const envEntries = sanitizeCloudRunEnvVars(
      project.envVars,
      project.poweredByRovan !== false
    );

    const serviceBody: Record<string, unknown> = {
      ingress: "INGRESS_TRAFFIC_ALL",
      template: {
        serviceAccount: verifiedRuntimeSa,
        scaling: {
          minInstanceCount: 0,
          maxInstanceCount: project.maxInstances ?? 2,
        },
        containers: [
          {
            image: imageUri,
            ports: [{ containerPort: 8080 }],
            resources: {
              limits: {
                cpu: project.cpuLimit || "0.5",
                memory: project.memoryLimit || "256Mi",
              },
              cpuIdle: true,
            },
            env: envEntries,
          },
        ],
      },
    };

    const runOp = await googleApiJson<{ name: string }>(
      `https://run.googleapis.com/v2/${runServiceName}?allowMissing=true`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(serviceBody),
      },
      projectId
    );

    const serviceResult = await pollOperation<{ uri?: string }>(
      `https://run.googleapis.com/v2/${runOp.name}`,
      token,
      projectId
    );

    // Allow public unauthenticated HTTP access to the customer Cloud Run service only
    await googleApiJson(
      `https://run.googleapis.com/v2/${runServiceName}:setIamPolicy`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policy: {
            bindings: [
              {
                role: "roles/run.invoker",
                members: ["allUsers"],
              },
            ],
          },
        }),
      },
      projectId
    );

    const liveUrl = serviceResult.uri || "";
    if (!liveUrl) {
      throw new Error("Cloud Run deployment completed without returning a public service URL");
    }

    return {
      ok: true,
      target: "cloud-run",
      liveUrl,
      storageUri,
      buildId,
      imageUri,
      serviceName,
      previousRevision,
      detail: `Deployed isolated Cloud Run service ${serviceName} (${region}, SA=${verifiedRuntimeSa}, min=0, max=${
        project.maxInstances ?? 2
      }) at ${liveUrl}.`,
    };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    if (fs.existsSync(tarballPath)) fs.unlinkSync(tarballPath);
  }
}

export async function executeCloudDeployment(
  project: ProjectRecord,
  siteDir: string
): Promise<CloudDeployExecutionResult | CloudDeployBlockedResult> {
  const adapters = await inspectCloudAdapters(true);
  const isStatic = project.runtime === "static";
  const required = isStatic
    ? ["firebase-hosting"]
    : ["cloud-storage", "cloud-build", "cloud-run"];

  const blocked = adapters.filter(
    (a) => required.includes(a.provider) && a.status !== "CONFIGURED"
  );

  if (blocked.length > 0) {
    return {
      ok: false,
      status: "GCP BILLING / IAM REQUIRED",
      detail: `Cannot execute ${
        isStatic ? "Firebase Hosting" : "Cloud Build + Cloud Run"
      } deployment: ${blocked.map((b) => `${b.label} (${b.httpCode ?? "no-token"})`).join(", ")} not configured.`,
      adapters,
    };
  }

  const token = await getCloudAccessToken();
  if (!token) {
    return {
      ok: false,
      status: "GCP BILLING / IAM REQUIRED",
      detail: "No Google Cloud runtime metadata access token available.",
      adapters,
    };
  }

  if (isStatic) {
    const gcsReady = adapters.some(
      (a) => a.provider === "cloud-storage" && a.status === "CONFIGURED"
    );
    return deployStaticToFirebaseHosting(project, siteDir, token, gcsReady);
  }

  return deployDynamicToCloudRun(project, siteDir, token);
}

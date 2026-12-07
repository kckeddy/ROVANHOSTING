import { settings } from "../config.js";
import { getOperationalSettings, type ProjectRecord } from "../store.js";

export type AdapterAvailability = "GCP BILLING / IAM REQUIRED" | "CONFIGURED";

export interface CloudAdapterStatus {
  provider: "cloud-storage" | "cloud-build" | "cloud-run" | "firebase-hosting";
  label: string;
  projectId: string;
  region: string;
  status: AdapterAvailability;
  httpCode: number | null;
  detail: string;
  requirements: string[];
  checkedAt: string;
}

export interface CloudDeploymentPlan {
  projectSlug: string;
  runtime: ProjectRecord["runtime"];
  recommendedTarget: "firebase-hosting" | "cloud-run";
  status: AdapterAvailability;
  specs: {
    cloudBuild: {
      steps: string[];
      timeout: string;
      machineType: string;
    };
    cloudRunService?: {
      serviceName: string;
      region: string;
      ingress: string;
      billing: string;
      minInstances: number;
      maxInstances: number;
      cpuLimit: string;
      memoryLimit: string;
      serviceAccountNote: string;
    };
    firebaseHosting?: {
      siteId: string;
      publicDir: string;
      cleanUrls: boolean;
    };
    cloudStorageArchive: {
      bucket: string;
      objectPrefix: string;
    };
  };
}

let cachedProbe: {
  cacheKey: string;
  checkedAtMs: number;
  items: CloudAdapterStatus[];
} | null = null;

export function invalidateCloudProbeCache(): void {
  cachedProbe = null;
}

export function resolveCloudTargetConfig() {
  const op = getOperationalSettings();
  const projectId = (op.gcpProjectId || "").trim() || "unconfigured";
  const region = (op.gcpRegion || "europe-west2").trim();
  const bucket = (op.gcsBucket || (projectId !== "unconfigured" ? `${projectId}.firebasestorage.app` : "")).trim();
  const customerRuntimeSa = (op.customerRuntimeServiceAccount || "").trim();
  const artifactRepo = (settings.ARTIFACT_REGISTRY_REPO || "rovan-apps").trim();
  const storageLifecycleDays = op.storageLifecycleDays || 30;
  return {
    projectId,
    region,
    bucket,
    customerRuntimeSa,
    artifactRepo,
    storageLifecycleDays,
  };
}

export async function getCloudAccessToken(): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        signal: controller.signal,
      }
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string };
    return data.access_token || null;
  } catch {
    return null;
  }
}

async function probeEndpoint(
  url: string,
  token: string | null,
  quotaProject?: string
): Promise<{ status: number; message: string }> {
  if (!token) {
    return {
      status: 0,
      message: "No Google Cloud runtime metadata token detected in this environment.",
    };
  }
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (quotaProject && quotaProject !== "unconfigured") {
      headers["X-Goog-User-Project"] = quotaProject;
    }
    const res = await fetch(url, { headers });
    const text = await res.text();
    let message = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } };
      if (parsed?.error?.message) {
        message = parsed.error.message;
      }
    } catch {
      // ignore non-JSON body
    }
    return { status: res.status, message };
  } catch (err) {
    return {
      status: 0,
      message: err instanceof Error ? err.message : "Probe request failed",
    };
  }
}

export class CloudStorageAdapter {
  async checkStatus(token: string | null): Promise<CloudAdapterStatus> {
    const { projectId, region, bucket } = resolveCloudTargetConfig();
    const res = bucket
      ? await probeEndpoint(
          `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}`,
          token,
          projectId
        )
      : { status: 404, message: "GCS bucket is not configured." };
    const configured = res.status >= 200 && res.status < 300;
    return {
      provider: "cloud-storage",
      label: "Google Cloud Storage",
      projectId,
      region,
      status: configured ? "CONFIGURED" : "GCP BILLING / IAM REQUIRED",
      httpCode: res.status || null,
      detail: configured
        ? `Bucket gs://${bucket} reachable.`
        : `Bucket gs://${bucket || "unset"} unavailable (${res.status || "no-token"}): ${res.message}`,
      requirements: [
        "Upgrade project to Blaze / attach Cloud Billing",
        "Provision GCS bucket and apply lifecycle expiration policy",
        "Grant roles/storage.objectAdmin to deployer service account",
      ],
      checkedAt: new Date().toISOString(),
    };
  }
}

export class CloudBuildAdapter {
  async checkStatus(token: string | null): Promise<CloudAdapterStatus> {
    const { projectId, region } = resolveCloudTargetConfig();
    const res = await probeEndpoint(
      `https://cloudbuild.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/builds?pageSize=1`,
      token,
      projectId
    );
    const configured = res.status >= 200 && res.status < 300;
    return {
      provider: "cloud-build",
      label: "Cloud Build",
      projectId,
      region,
      status: configured ? "CONFIGURED" : "GCP BILLING / IAM REQUIRED",
      httpCode: res.status || null,
      detail: configured
        ? "Cloud Build API accessible for isolated container & frontend builds."
        : `Isolated builds unavailable (${res.status || "no-token"}): ${res.message}`,
      requirements: [
        "Enable cloudbuild.googleapis.com and artifactregistry.googleapis.com",
        "Attach Cloud Billing (120 free build-minutes/day tier applies)",
        "Grant roles/cloudbuild.builds.editor on user-owned project",
      ],
      checkedAt: new Date().toISOString(),
    };
  }
}

export class CloudRunAdapter {
  async checkStatus(token: string | null): Promise<CloudAdapterStatus> {
    const { projectId, region } = resolveCloudTargetConfig();
    const res = await probeEndpoint(
      `https://run.googleapis.com/v2/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(
        region
      )}/services`,
      token,
      projectId
    );
    const configured = res.status >= 200 && res.status < 300;
    return {
      provider: "cloud-run",
      label: "Google Cloud Run",
      projectId,
      region,
      status: configured ? "CONFIGURED" : "GCP BILLING / IAM REQUIRED",
      httpCode: res.status || null,
      detail: configured
        ? `Cloud Run Admin API ready in ${region}.`
        : `Isolated Cloud Run deployments unavailable (${res.status || "no-token"}): ${res.message}`,
      requirements: [
        "Enable run.googleapis.com with Cloud Billing active",
        "Create an unprivileged customer runtime SA with zero Firestore/Admin roles",
        "Grant roles/run.admin + roles/iam.serviceAccountUser to deployer",
      ],
      checkedAt: new Date().toISOString(),
    };
  }
}

export class FirebaseHostingAdapter {
  async checkStatus(token: string | null): Promise<CloudAdapterStatus> {
    const { projectId } = resolveCloudTargetConfig();
    const res = await probeEndpoint(
      `https://firebasehosting.googleapis.com/v1beta1/projects/${encodeURIComponent(projectId)}/sites`,
      token,
      projectId
    );
    const configured = res.status >= 200 && res.status < 300;
    return {
      provider: "firebase-hosting",
      label: "Firebase Hosting",
      projectId,
      region: "global-cdn",
      status: configured ? "CONFIGURED" : "GCP BILLING / IAM REQUIRED",
      httpCode: res.status || null,
      detail: configured
        ? "Firebase Hosting API ready for static/Vite CDN releases."
        : `Server-triggered Firebase Hosting deploys unavailable (${res.status || "no-token"}): ${res.message}`,
      requirements: [
        "Enable firebasehosting.googleapis.com",
        "Grant roles/firebasehosting.admin to deployer identity",
      ],
      checkedAt: new Date().toISOString(),
    };
  }
}

export async function inspectCloudAdapters(force = false): Promise<CloudAdapterStatus[]> {
  const cfg = resolveCloudTargetConfig();
  const cacheKey = `${cfg.projectId}|${cfg.region}|${cfg.bucket}`;
  if (
    !force &&
    cachedProbe &&
    cachedProbe.cacheKey === cacheKey &&
    Date.now() - cachedProbe.checkedAtMs < 60_000
  ) {
    return cachedProbe.items;
  }
  const token = await getCloudAccessToken();
  const [gcs, build, run, hosting] = await Promise.all([
    new CloudStorageAdapter().checkStatus(token),
    new CloudBuildAdapter().checkStatus(token),
    new CloudRunAdapter().checkStatus(token),
    new FirebaseHostingAdapter().checkStatus(token),
  ]);
  const items = [gcs, build, run, hosting];
  cachedProbe = { cacheKey, checkedAtMs: Date.now(), items };
  return items;
}

export function buildCloudDeploymentPlan(
  project: ProjectRecord,
  adapters?: CloudAdapterStatus[]
): CloudDeploymentPlan {
  const { projectId, region, bucket, customerRuntimeSa, artifactRepo } = resolveCloudTargetConfig();
  const isStatic = project.runtime === "static";
  const recommendedTarget = isStatic ? "firebase-hosting" : "cloud-run";

  let status: AdapterAvailability = "GCP BILLING / IAM REQUIRED";
  if (adapters && adapters.length > 0) {
    const requiredProviders = isStatic
      ? ["firebase-hosting"]
      : ["cloud-storage", "cloud-build", "cloud-run"];
    const ready = requiredProviders.every((id) =>
      adapters.some((a) => a.provider === id && a.status === "CONFIGURED")
    );
    status = ready ? "CONFIGURED" : "GCP BILLING / IAM REQUIRED";
  }

  return {
    projectSlug: project.slug,
    runtime: project.runtime,
    recommendedTarget,
    status,
    specs: {
      cloudBuild: {
        steps: isStatic
          ? ["npm ci --no-audit --no-fund", "npm run build", "upload static bundle"]
          : project.runtime === "python"
          ? [
              "python3 -m pip install -r requirements.txt",
              "package container image",
              `push to ${region}-docker.pkg.dev/${projectId}/${artifactRepo}`,
            ]
          : [
              "npm ci --no-audit --no-fund",
              "package Node.js container image",
              `push to ${region}-docker.pkg.dev/${projectId}/${artifactRepo}`,
            ],
        timeout: "300s",
        machineType: "E2_MEDIUM",
      },
      ...(isStatic
        ? {
            firebaseHosting: {
              siteId: `${projectId}-${project.slug}`
                .toLowerCase()
                .replace(/[^a-z0-9-]/g, "-")
                .slice(0, 30),
              publicDir: project.staticDir || ".",
              cleanUrls: true,
            },
          }
        : {
            cloudRunService: {
              serviceName: `rovan-app-${project.slug}`
                .toLowerCase()
                .replace(/[^a-z0-9-]/g, "-")
                .slice(0, 48),
              region,
              ingress: "INGRESS_TRAFFIC_ALL",
              billing: "request-based (idle CPU throttled)",
              minInstances: 0,
              maxInstances: project.maxInstances ?? 2,
              cpuLimit: project.cpuLimit || "0.5",
              memoryLimit: project.memoryLimit || "256Mi",
              serviceAccountNote: customerRuntimeSa
                ? `Dedicated unprivileged SA: ${customerRuntimeSa}`
                : "REQUIRED before deploy: configure isolated CUSTOMER_RUNTIME_SA (never Compute default SA)",
            },
          }),
      cloudStorageArchive: {
        bucket,
        objectPrefix: `archives/${project.slug}/`,
      },
    },
  };
}

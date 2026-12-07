import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ARCHIVES_DIR,
  BACKUPS_DIR,
  DATA_DIR,
  DEPLOYMENTS_DIR,
  LOGS_DIR,
  settings,
  STORE_FILE,
} from "./config.js";

export type RuntimeType = "static" | "node" | "python";
export type ProjectStatus = "running" | "stopped" | "deploying" | "error";
export type DeploymentTarget = "local-sandbox" | "firebase-hosting" | "cloud-run";

export interface ProjectRecord {
  id: number;
  name: string;
  slug: string;
  source: "upload" | "git" | "template";
  sourceUrl: string | null;
  runtime: RuntimeType;
  deploymentTarget?: DeploymentTarget;
  entry: string | null;
  staticDir: string | null;
  deployPath: string;
  archivePath?: string | null;
  storageUri?: string | null;
  cloudLiveUrl?: string | null;
  status: ProjectStatus;
  port: number | null;
  pid: number | null;
  envVars: Record<string, string>;
  autoStart: boolean;
  publicIndexable?: boolean;
  seoDescription?: string;
  poweredByRovan?: boolean;
  maxInstances?: number;
  cpuLimit?: string;
  memoryLimit?: string;
  restartCount: number;
  lastDeployedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DomainRecord {
  id: number;
  projectId: number;
  domain: string;
  domainType?: "custom" | "rovan-subdomain";
  routingProvider?: "firebase-hosting" | "cloud-run" | "cloudflare-proxy" | "origin-host";
  sslEnabled: boolean;
  verificationToken: string;
  verified: boolean;
  verifiedAt: string | null;
  lastCheckMessage: string | null;
  createdAt: string;
}

export interface DeploymentRecord {
  id: number;
  projectId: number;
  slug: string;
  source: string;
  sourceUrl: string | null;
  status: "success" | "error";
  runtime: RuntimeType;
  entry: string | null;
  deployPath: string;
  storageUri?: string | null;
  port: number | null;
  startedAt: string;
  errorMessage: string | null;
  createdAt: string;
}

export interface OperationalSettingsRecord {
  rovanRootDomain: string;
  gcpProjectId: string;
  gcsBucket: string;
  gcpRegion: string;
  customerRuntimeServiceAccount: string;
  maxUploadMb: number;
  maxConcurrentDeploys: number;
  defaultMaxInstances: number;
  defaultCpuLimit: string;
  defaultMemoryLimit: string;
  logRetentionDays: number;
  storageLifecycleDays: number;
  updatedAt: string;
}

interface PersistedState {
  nextProjectId: number;
  nextDomainId: number;
  nextDeploymentId: number;
  projects: ProjectRecord[];
  domains: DomainRecord[];
  deployments: DeploymentRecord[];
  operationalSettings?: OperationalSettingsRecord;
}

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
fs.mkdirSync(LOGS_DIR, { recursive: true });
fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

function defaultOperationalSettings(): OperationalSettingsRecord {
  return {
    rovanRootDomain: settings.ROVAN_ROOT_DOMAIN || "",
    gcpProjectId: settings.GCP_PROJECT_ID || settings.FIREBASE_PROJECT_ID || "",
    gcsBucket: settings.STORAGE_BUCKET || "",
    gcpRegion: settings.GCP_REGION || "europe-west2",
    customerRuntimeServiceAccount: settings.CUSTOMER_RUNTIME_SA || "",
    maxUploadMb: 50,
    maxConcurrentDeploys: 2,
    defaultMaxInstances: 2,
    defaultCpuLimit: "0.5",
    defaultMemoryLimit: "256Mi",
    logRetentionDays: 14,
    storageLifecycleDays: 30,
    updatedAt: new Date().toISOString(),
  };
}

let state: PersistedState = {
  nextProjectId: 1,
  nextDomainId: 1,
  nextDeploymentId: 1,
  projects: [],
  domains: [],
  deployments: [],
  operationalSettings: defaultOperationalSettings(),
};

function normalizeProjectDefaults(p: ProjectRecord): ProjectRecord {
  return {
    ...p,
    publicIndexable: p.publicIndexable !== false,
    seoDescription: p.seoDescription ?? "",
    poweredByRovan: p.poweredByRovan !== false,
    deploymentTarget: p.deploymentTarget ?? "local-sandbox",
    archivePath: p.archivePath ?? null,
    storageUri: p.storageUri ?? null,
    cloudLiveUrl: p.cloudLiveUrl ?? null,
    maxInstances: typeof p.maxInstances === "number" ? p.maxInstances : 2,
    cpuLimit: p.cpuLimit || "0.5",
    memoryLimit: p.memoryLimit || "256Mi",
  };
}

function loadState(): void {
  if (!fs.existsSync(STORE_FILE)) {
    return;
  }
  try {
    const raw = fs.readFileSync(STORE_FILE, "utf-8");
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    const defaults = defaultOperationalSettings();
    state = {
      nextProjectId: parsed.nextProjectId ?? 1,
      nextDomainId: parsed.nextDomainId ?? 1,
      nextDeploymentId: parsed.nextDeploymentId ?? 1,
      projects: Array.isArray(parsed.projects)
        ? parsed.projects.map(normalizeProjectDefaults)
        : [],
      domains: Array.isArray(parsed.domains)
        ? parsed.domains.map((d) => ({
            ...d,
            domainType: d.domainType ?? "custom",
            routingProvider: d.routingProvider ?? "origin-host",
            verificationToken:
              d.verificationToken || `rovan-verify-${crypto.randomBytes(8).toString("hex")}`,
            verified: Boolean(d.verified),
            verifiedAt: d.verifiedAt ?? null,
            lastCheckMessage: d.lastCheckMessage ?? null,
          }))
        : [],
      deployments: Array.isArray(parsed.deployments) ? parsed.deployments : [],
      operationalSettings: parsed.operationalSettings
        ? { ...defaults, ...parsed.operationalSettings }
        : defaults,
    };
  } catch {
    // Keep clean default state if store file is unreadable
  }
}

export function saveState(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpFile = `${STORE_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), "utf-8");
  fs.renameSync(tmpFile, STORE_FILE);
}

loadState();

export function hasAnyDataFile(): boolean {
  return fs.existsSync(STORE_FILE);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, "-")
    .slice(0, 40);
}

export function uniqueSlug(base: string): string {
  const clean = slugify(base) || "site";
  let candidate = clean;
  let n = 2;
  while (state.projects.some((p) => p.slug === candidate)) {
    candidate = `${clean}-${n}`;
    n += 1;
  }
  return candidate;
}

export function getOperationalSettings(): OperationalSettingsRecord {
  if (!state.operationalSettings) {
    state.operationalSettings = defaultOperationalSettings();
  }
  return { ...state.operationalSettings };
}

export function updateOperationalSettings(
  patch: Partial<OperationalSettingsRecord>
): OperationalSettingsRecord {
  const current = getOperationalSettings();
  const next: OperationalSettingsRecord = {
    rovanRootDomain:
      typeof patch.rovanRootDomain === "string"
        ? patch.rovanRootDomain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "")
        : current.rovanRootDomain,
    gcpProjectId:
      typeof patch.gcpProjectId === "string"
        ? patch.gcpProjectId.trim().toLowerCase().slice(0, 120)
        : current.gcpProjectId,
    gcsBucket:
      typeof patch.gcsBucket === "string"
        ? patch.gcsBucket.trim().replace(/^gs:\/\//, "").replace(/\/+$/, "").slice(0, 120)
        : current.gcsBucket,
    gcpRegion:
      typeof patch.gcpRegion === "string" && patch.gcpRegion.trim()
        ? patch.gcpRegion.trim().slice(0, 40)
        : current.gcpRegion,
    customerRuntimeServiceAccount:
      typeof patch.customerRuntimeServiceAccount === "string"
        ? patch.customerRuntimeServiceAccount.trim().slice(0, 250)
        : current.customerRuntimeServiceAccount,
    maxUploadMb:
      typeof patch.maxUploadMb === "number"
        ? Math.min(100, Math.max(1, Math.round(patch.maxUploadMb)))
        : current.maxUploadMb,
    maxConcurrentDeploys:
      typeof patch.maxConcurrentDeploys === "number"
        ? Math.min(5, Math.max(1, Math.round(patch.maxConcurrentDeploys)))
        : current.maxConcurrentDeploys,
    defaultMaxInstances:
      typeof patch.defaultMaxInstances === "number"
        ? Math.min(20, Math.max(1, Math.round(patch.defaultMaxInstances)))
        : current.defaultMaxInstances,
    defaultCpuLimit:
      typeof patch.defaultCpuLimit === "string" && patch.defaultCpuLimit.trim()
        ? patch.defaultCpuLimit.trim().slice(0, 20)
        : current.defaultCpuLimit,
    defaultMemoryLimit:
      typeof patch.defaultMemoryLimit === "string" && patch.defaultMemoryLimit.trim()
        ? patch.defaultMemoryLimit.trim().slice(0, 20)
        : current.defaultMemoryLimit,
    logRetentionDays:
      typeof patch.logRetentionDays === "number"
        ? Math.min(365, Math.max(1, Math.round(patch.logRetentionDays)))
        : current.logRetentionDays,
    storageLifecycleDays:
      typeof patch.storageLifecycleDays === "number"
        ? Math.min(3650, Math.max(1, Math.round(patch.storageLifecycleDays)))
        : current.storageLifecycleDays,
    updatedAt: nowIso(),
  };
  state.operationalSettings = next;
  saveState();
  return { ...next };
}

export function getAllProjects(): ProjectRecord[] {
  return [...state.projects].sort((a, b) => b.id - a.id);
}

export function getProjectById(id: number): ProjectRecord | null {
  return state.projects.find((p) => p.id === id) ?? null;
}

export function getProjectBySlug(slug: string): ProjectRecord | null {
  return state.projects.find((p) => p.slug === slug) ?? null;
}

export function createProjectRecord(
  params: Omit<ProjectRecord, "id" | "createdAt" | "updatedAt">
): ProjectRecord {
  const now = nowIso();
  const opSettings = getOperationalSettings();
  const project: ProjectRecord = normalizeProjectDefaults({
    publicIndexable: true,
    seoDescription: "",
    poweredByRovan: true,
    deploymentTarget: "local-sandbox",
    maxInstances: opSettings.defaultMaxInstances,
    cpuLimit: opSettings.defaultCpuLimit,
    memoryLimit: opSettings.defaultMemoryLimit,
    ...params,
    id: state.nextProjectId++,
    createdAt: now,
    updatedAt: now,
  });
  state.projects.push(project);
  saveState();
  return project;
}

export function updateProjectRecord(
  id: number,
  patch: Partial<ProjectRecord>
): ProjectRecord | null {
  const project = state.projects.find((p) => p.id === id);
  if (!project) return null;
  Object.assign(project, patch, { updatedAt: nowIso() });
  saveState();
  return project;
}

export function deleteProjectRecord(id: number): void {
  state.projects = state.projects.filter((p) => p.id !== id);
  state.domains = state.domains.filter((d) => d.projectId !== id);
  state.deployments = state.deployments.filter((d) => d.projectId !== id);
  saveState();
}

export function recordDeployment(
  params: Omit<DeploymentRecord, "id" | "createdAt">
): DeploymentRecord {
  const rec: DeploymentRecord = {
    ...params,
    id: state.nextDeploymentId++,
    createdAt: nowIso(),
  };
  state.deployments.unshift(rec);
  if (state.deployments.length > 200) {
    state.deployments = state.deployments.slice(0, 200);
  }
  saveState();
  return rec;
}

export function getDeploymentsByProject(projectId: number): DeploymentRecord[] {
  return state.deployments.filter((d) => d.projectId === projectId).slice(0, 50);
}

export function getAllDeployments(): DeploymentRecord[] {
  return state.deployments.slice(0, 100);
}

export function getDomainsByProject(projectId: number): DomainRecord[] {
  return state.domains
    .filter((d) => d.projectId === projectId)
    .sort((a, b) => a.domain.localeCompare(b.domain));
}

export function getAllDomains(): DomainRecord[] {
  return [...state.domains].sort((a, b) => b.id - a.id);
}

export function getDomainRecord(projectId: number, domain: string): DomainRecord | null {
  const clean = domain.trim().toLowerCase();
  return (
    state.domains.find((d) => d.projectId === projectId && d.domain === clean) ?? null
  );
}

export function getProjectByDomainHost(host: string): ProjectRecord | null {
  const normalized = host.split(",")[0].split(":")[0].trim().toLowerCase();
  const match = state.domains.find((d) => d.domain === normalized);
  if (!match) return null;
  return getProjectById(match.projectId);
}

export function addDomainRecord(
  projectId: number,
  domain: string,
  domainType: "custom" | "rovan-subdomain" = "custom",
  routingProvider: DomainRecord["routingProvider"] = "origin-host"
): DomainRecord {
  const clean = domain.trim().toLowerCase();
  if (state.domains.some((d) => d.domain === clean)) {
    throw new Error(`Domain '${clean}' is already mapped to a project`);
  }
  const rec: DomainRecord = {
    id: state.nextDomainId++,
    projectId,
    domain: clean,
    domainType,
    routingProvider,
    sslEnabled: false,
    verificationToken: `rovan-verify-${crypto.randomBytes(8).toString("hex")}`,
    verified: false,
    verifiedAt: null,
    lastCheckMessage: null,
    createdAt: nowIso(),
  };
  state.domains.push(rec);
  saveState();
  return rec;
}

export function reassignDomainRecord(
  fromProjectId: number,
  domain: string,
  toProjectId: number
): DomainRecord | null {
  const clean = domain.trim().toLowerCase();
  const rec = state.domains.find(
    (d) => d.projectId === fromProjectId && d.domain === clean
  );
  if (!rec) return null;
  if (!getProjectById(toProjectId)) {
    throw new Error("Target project does not exist");
  }
  rec.projectId = toProjectId;
  saveState();
  return rec;
}

export function updateDomainRecord(
  projectId: number,
  domain: string,
  patch: Partial<DomainRecord>
): DomainRecord | null {
  const clean = domain.trim().toLowerCase();
  const rec = state.domains.find(
    (d) => d.projectId === projectId && d.domain === clean
  );
  if (!rec) return null;
  Object.assign(rec, patch);
  saveState();
  return rec;
}

export function removeDomainRecord(projectId: number, domain: string): void {
  const clean = domain.trim().toLowerCase();
  state.domains = state.domains.filter(
    (d) => !(d.projectId === projectId && d.domain === clean)
  );
  saveState();
}

export function appendLog(slug: string, line: string): void {
  const logFile = path.join(LOGS_DIR, `${slug}.log`);
  const timestamped = `[${new Date().toISOString()}] ${line}\n`;
  fs.appendFileSync(logFile, timestamped, "utf-8");
}

export function readProjectLogs(slug: string, tail = 200): string[] {
  const logFile = path.join(LOGS_DIR, `${slug}.log`);
  if (!fs.existsSync(logFile)) return [];
  const retentionDays = getOperationalSettings().logRetentionDays;
  const cutoff = Date.now() - retentionDays * 86_400_000;
  const lines = fs
    .readFileSync(logFile, "utf-8")
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((line) => {
      const m = line.match(/^\[([^\]]+)\]/);
      if (!m) return true;
      const t = Date.parse(m[1]);
      return Number.isNaN(t) || t >= cutoff;
    });
  return lines.slice(-tail);
}

export function clearProjectLogs(slug: string): void {
  const logFile = path.join(LOGS_DIR, `${slug}.log`);
  if (fs.existsSync(logFile)) {
    fs.writeFileSync(logFile, "", "utf-8");
  }
}

export function readAllLogs(): Array<{ slug: string; lines: string[] }> {
  if (!fs.existsSync(LOGS_DIR)) return [];
  return fs
    .readdirSync(LOGS_DIR)
    .filter((f) => f.endsWith(".log"))
    .sort()
    .map((file) => {
      const slug = file.replace(/\.log$/, "");
      return { slug, lines: readProjectLogs(slug, 60) };
    });
}

export function exportMetadataSnapshot(): PersistedState {
  return JSON.parse(JSON.stringify(state)) as PersistedState;
}

export function restoreStateFromBackup(incoming: Partial<PersistedState>): {
  projectsRestored: number;
  domainsRestored: number;
  deploymentsRestored: number;
} {
  let projectsRestored = 0;
  let domainsRestored = 0;
  let deploymentsRestored = 0;

  if (Array.isArray(incoming.projects)) {
    for (const rawProj of incoming.projects) {
      if (!rawProj?.slug) continue;
      const existing = state.projects.find((p) => p.slug === rawProj.slug);
      if (!existing) {
        const normalized = normalizeProjectDefaults({
          ...rawProj,
          id: state.nextProjectId++,
          status: rawProj.runtime === "static" ? rawProj.status : "stopped",
          port: null,
          pid: null,
        });
        state.projects.push(normalized);
        projectsRestored += 1;
      } else {
        Object.assign(existing, {
          poweredByRovan: rawProj.poweredByRovan ?? existing.poweredByRovan,
          publicIndexable: rawProj.publicIndexable ?? existing.publicIndexable,
          seoDescription: rawProj.seoDescription ?? existing.seoDescription,
          envVars: { ...existing.envVars, ...(rawProj.envVars ?? {}) },
          maxInstances: rawProj.maxInstances ?? existing.maxInstances,
          cpuLimit: rawProj.cpuLimit ?? existing.cpuLimit,
          memoryLimit: rawProj.memoryLimit ?? existing.memoryLimit,
          updatedAt: nowIso(),
        });
      }
    }
  }

  if (Array.isArray(incoming.domains)) {
    for (const dom of incoming.domains) {
      if (!dom?.domain) continue;
      const clean = dom.domain.trim().toLowerCase();
      if (state.domains.some((d) => d.domain === clean)) continue;
      const matchedProj =
        state.projects.find((p) => p.id === dom.projectId) ||
        state.projects[0];
      if (!matchedProj) continue;
      state.domains.push({
        ...dom,
        id: state.nextDomainId++,
        projectId: matchedProj.id,
        domain: clean,
      });
      domainsRestored += 1;
    }
  }

  if (Array.isArray(incoming.deployments)) {
    for (const dep of incoming.deployments) {
      if (!dep?.slug || !dep?.createdAt) continue;
      const dup = state.deployments.some(
        (d) => d.slug === dep.slug && d.createdAt === dep.createdAt
      );
      if (!dup) {
        state.deployments.push({
          ...dep,
          id: state.nextDeploymentId++,
        });
        deploymentsRestored += 1;
      }
    }
    state.deployments.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  if (incoming.operationalSettings) {
    state.operationalSettings = {
      ...defaultOperationalSettings(),
      ...incoming.operationalSettings,
      updatedAt: nowIso(),
    };
  }

  saveState();
  return { projectsRestored, domainsRestored, deploymentsRestored };
}

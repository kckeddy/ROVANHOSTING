import { auth } from "./firebase";
import type {
  CloudStatusResponse,
  DirectoryResponse,
  DomainItem,
  DomainLookupResult,
  DomainVerifyResponse,
  FileEntry,
  HostInfo,
  OperationalSettings,
  OverviewResponse,
  Project,
  ProjectDetails,
} from "./types";

async function getAuthHeaders(extra?: HeadersInit): Promise<Headers> {
  const headers = new Headers(extra);
  const user = auth.currentUser;
  if (user) {
    const token = await user.getIdToken();
    headers.set("Authorization", `Bearer ${token}`);
  }
  return headers;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = await getAuthHeaders(init?.headers);
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { detail: text };
  }
  if (!res.ok) {
    const detail =
      data && typeof data === "object" && "detail" in data
        ? String((data as { detail: unknown }).detail)
        : `Request failed (${res.status})`;
    throw new Error(detail);
  }
  return data as T;
}

async function downloadAuthenticatedFile(url: string, fallbackFilename: string): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const text = await res.text();
    let msg = `Download failed (${res.status})`;
    try {
      const parsed = JSON.parse(text) as { detail?: string };
      if (parsed.detail) msg = parsed.detail;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

export const api = {
  getOverview: () => request<OverviewResponse>("/api/projects/overview"),
  listProjects: () => request<Project[]>("/api/projects"),
  getProjectDetails: (id: number) => request<ProjectDetails>(`/api/projects/${id}/details`),

  createFromTemplate: (payload: {
    name: string;
    slug?: string;
    template: "static" | "node" | "python";
    custom_html?: string;
    powered_by_rovan?: boolean;
  }) =>
    request<Project>("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, source: "template" }),
    }),

  createFromGit: (payload: {
    name: string;
    slug?: string;
    source_url: string;
    powered_by_rovan?: boolean;
  }) =>
    request<Project>("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, source: "git" }),
    }),

  createFromZip: (formData: FormData) =>
    request<Project>("/api/projects", {
      method: "POST",
      body: formData,
    }),

  createFromFolder: (formData: FormData) =>
    request<Project>("/api/projects", {
      method: "POST",
      body: formData,
    }),

  redeployZip: (id: number, formData: FormData) =>
    request<Project>(`/api/projects/${id}/redeploy`, {
      method: "POST",
      body: formData,
    }),

  redeployFolder: (id: number, formData: FormData) =>
    request<Project>(`/api/projects/${id}/redeploy`, {
      method: "POST",
      body: formData,
    }),

  redeployGit: (id: number, sourceUrl?: string) =>
    request<Project>(`/api/projects/${id}/redeploy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sourceUrl ? { source_url: sourceUrl } : {}),
    }),

  startProject: (id: number) =>
    request<Project>(`/api/projects/${id}/start`, { method: "POST" }),
  stopProject: (id: number) =>
    request<Project>(`/api/projects/${id}/stop`, { method: "POST" }),
  restartProject: (id: number) =>
    request<Project>(`/api/projects/${id}/restart`, { method: "POST" }),
  deleteProject: (id: number) =>
    request<{ id: number; status: string }>(`/api/projects/${id}`, { method: "DELETE" }),

  downloadProjectArchive: (id: number, slug: string) =>
    downloadAuthenticatedFile(`/api/projects/${id}/archive`, `${slug}-source.zip`),

  triggerCloudDeploy: (id: number) =>
    request<{
      ok: boolean;
      status: string;
      project?: Project;
      deployment?: {
        target: "firebase-hosting" | "cloud-run";
        liveUrl: string;
        storageUri: string | null;
        detail: string;
      };
    }>(`/api/projects/${id}/cloud-deploy`, { method: "POST" }),

  listFiles: (id: number) =>
    request<{ files: FileEntry[] }>(`/api/projects/${id}/files`),
  readFile: (id: number, filePath: string) =>
    request<{ path: string; content: string }>(
      `/api/projects/${id}/files?path=${encodeURIComponent(filePath)}`
    ),
  writeFile: (id: number, filePath: string, content: string) =>
    request<{ ok: boolean; path: string; files: FileEntry[] }>(
      `/api/projects/${id}/files`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: filePath, content }),
      }
    ),
  deleteFile: (id: number, filePath: string) =>
    request<{ ok: boolean; files: FileEntry[] }>(
      `/api/projects/${id}/files?path=${encodeURIComponent(filePath)}`,
      { method: "DELETE" }
    ),

  updateEnvVars: (id: number, envVars: Record<string, string>) =>
    request<Project>(`/api/projects/${id}/env`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env_vars: envVars }),
    }),

  updateBranding: (id: number, poweredByRovan: boolean) =>
    request<Project>(`/api/projects/${id}/branding`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ powered_by_rovan: poweredByRovan }),
    }),

  updateResources: (
    id: number,
    payload: {
      max_instances: number;
      cpu_limit: string;
      memory_limit: string;
      auto_start: boolean;
    }
  ) =>
    request<Project>(`/api/projects/${id}/resources`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  updateSeo: (
    id: number,
    payload: { public_indexable: boolean; seo_description: string }
  ) =>
    request<Project>(`/api/projects/${id}/seo`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  getLogs: (id: number) =>
    request<{ project_id: number; lines: string[] }>(`/api/projects/${id}/logs`),
  clearLogs: (id: number) =>
    request<{ ok: boolean }>(`/api/projects/${id}/logs`, { method: "DELETE" }),
  getAllLogs: () =>
    request<{ logs: Array<{ slug: string; lines: string[] }> }>("/api/projects/logs"),

  getHostInfo: () => request<HostInfo>("/api/domains/host-info"),
  lookupDomain: (domain: string) =>
    request<DomainLookupResult>(
      `/api/domains/lookup?domain=${encodeURIComponent(domain)}`
    ),
  getDirectory: (query = "") =>
    request<DirectoryResponse>(
      `/api/domains/directory${query ? `?q=${encodeURIComponent(query)}` : ""}`
    ),

  addDomain: (id: number, domain: string) =>
    request<{ project_id: number; target_host: string; domain: DomainItem }>(
      `/api/projects/${id}/domains`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain }),
      }
    ),
  generateRovanSubdomain: (id: number) =>
    request<{ project_id: number; target_host: string; domain: DomainItem }>(
      `/api/projects/${id}/domains/rovan-subdomain`,
      { method: "POST" }
    ),
  reassignDomain: (id: number, domain: string, targetProjectId: number) =>
    request<{ ok: boolean; domain: DomainItem }>(
      `/api/projects/${id}/domains/${encodeURIComponent(domain)}/reassign`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_project_id: targetProjectId }),
      }
    ),
  verifyDomain: (id: number, domain: string) =>
    request<DomainVerifyResponse>(
      `/api/projects/${id}/domains/${encodeURIComponent(domain)}/verify`,
      { method: "POST" }
    ),
  removeDomain: (id: number, domain: string) =>
    request<{ project_id: number; domain: string; status: string }>(
      `/api/projects/${id}/domains/${encodeURIComponent(domain)}`,
      { method: "DELETE" }
    ),

  getCloudStatus: (refresh = false) =>
    request<CloudStatusResponse>(`/api/cloud/status${refresh ? "?refresh=1" : ""}`),
  updateOperationalSettings: (payload: Partial<OperationalSettings>) =>
    request<{ operational_settings: OperationalSettings }>("/api/cloud/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  exportBackup: () =>
    downloadAuthenticatedFile(
      "/api/cloud/backup/export",
      `rovan-hosting-backup-${new Date().toISOString().slice(0, 10)}.json`
    ),
  restoreBackup: (bundle: unknown) =>
    request<{
      ok: boolean;
      projectsRestored: number;
      domainsRestored: number;
      deploymentsRestored: number;
      filesRestored: number;
    }>("/api/cloud/backup/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bundle),
    }),
};

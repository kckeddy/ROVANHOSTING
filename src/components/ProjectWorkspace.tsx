import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  Check,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Folder,
  FolderUp,
  Globe,
  Monitor,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Smartphone,
  Square,
  Terminal,
  Trash2,
  Upload,
} from "lucide-react";
import { api } from "../api";
import type { FileEntry, HostInfo, Project, ProjectDetails } from "../types";
import {
  buildFolderFormData,
  extractFromDataTransfer,
  extractFromFileList,
} from "../utils/folderUpload";

interface ProjectWorkspaceProps {
  projectId: number;
  allProjects: Project[];
  onBack: () => void;
  onChanged: () => void;
}

type WorkspaceTab = "preview" | "files" | "env" | "logs" | "domains";

export const ProjectWorkspace: React.FC<ProjectWorkspaceProps> = ({
  projectId,
  allProjects,
  onBack,
  onChanged,
}) => {
  const [details, setDetails] = useState<ProjectDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<WorkspaceTab>("preview");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: "error" | "ok"; text: string } | null>(null);

  // Preview state
  const [previewNonce, setPreviewNonce] = useState(0);
  const [previewWidth, setPreviewWidth] = useState<"desktop" | "mobile">("desktop");

  // File editor state
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState("");
  const [fileDirty, setFileDirty] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [creatingFile, setCreatingFile] = useState(false);

  // Env vars & resource limits state
  const [envRows, setEnvRows] = useState<Array<{ key: string; value: string }>>([]);
  const [maxInstances, setMaxInstances] = useState(2);
  const [cpuLimit, setCpuLimit] = useState("0.5");
  const [memoryLimit, setMemoryLimit] = useState("256Mi");
  const [autoStart, setAutoStart] = useState(true);

  // Logs state
  const [logLines, setLogLines] = useState<string[]>([]);
  const [autoRefreshLogs, setAutoRefreshLogs] = useState(true);

  // Domain & SEO state
  const [newDomain, setNewDomain] = useState("");
  const [reassignTargets, setReassignTargets] = useState<Record<string, number>>({});
  const [hostInfo, setHostInfo] = useState<HostInfo | null>(null);
  const [publicIndexable, setPublicIndexable] = useState(true);
  const [seoDescription, setSeoDescription] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Delete confirmation state
  const [confirmDelete, setConfirmDelete] = useState(false);

  const loadDetails = useCallback(async () => {
    try {
      const [data, info] = await Promise.all([
        api.getProjectDetails(projectId),
        api.getHostInfo().catch(() => null),
      ]);
      setDetails(data);
      if (info) setHostInfo(info);
      setPublicIndexable(data.public_indexable !== false);
      setSeoDescription(data.seo_description || "");
      setMaxInstances(data.max_instances ?? 2);
      setCpuLimit(data.cpu_limit || "0.5");
      setMemoryLimit(data.memory_limit || "256Mi");
      setAutoStart(Boolean(data.auto_start));
      setLogLines(data.logs);
      const entries = Object.entries(data.env_vars || {}).map(([key, value]) => ({
        key,
        value,
      }));
      setEnvRows(entries);
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to load site details",
      });
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    setSelectedFile(null);
    setConfirmDelete(false);
    loadDetails();
  }, [loadDetails]);

  const openFile = useCallback(
    async (filePath: string) => {
      try {
        const res = await api.readFile(projectId, filePath);
        setSelectedFile(res.path);
        setFileContent(res.content);
        setFileDirty(false);
      } catch (err) {
        setBanner({
          type: "error",
          text: err instanceof Error ? err.message : "Could not read file",
        });
      }
    },
    [projectId]
  );

  // Automatically select index.html or main entrypoint when switching to Files tab
  useEffect(() => {
    if (tab === "files" && !selectedFile && details?.files.length) {
      const preferred =
        details.files.find((f) => !f.isDir && f.path === "index.html") ||
        details.files.find((f) => !f.isDir && f.path === "server.js") ||
        details.files.find((f) => !f.isDir && f.path === "app.py") ||
        details.files.find((f) => !f.isDir);
      if (preferred) {
        openFile(preferred.path);
      }
    }
  }, [tab, selectedFile, details, openFile]);

  // Poll logs while on Logs tab
  useEffect(() => {
    if (tab !== "logs" || !autoRefreshLogs) return;
    const timer = setInterval(async () => {
      try {
        const res = await api.getLogs(projectId);
        setLogLines(res.lines);
      } catch {
        // ignore transient poll error
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [tab, autoRefreshLogs, projectId]);

  const runAction = async (label: string, fn: () => Promise<unknown>) => {
    setBusyAction(label);
    setBanner(null);
    try {
      await fn();
      await loadDetails();
      setPreviewNonce((n) => n + 1);
      onChanged();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : `${label} failed`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveFile = async () => {
    if (!selectedFile) return;
    setBusyAction("save-file");
    setBanner(null);
    try {
      await api.writeFile(projectId, selectedFile, fileContent);
      setFileDirty(false);
      await loadDetails();
      setPreviewNonce((n) => n + 1);
      setBanner({ type: "ok", text: `Saved ${selectedFile}` });
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to save file",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFileName.trim().replace(/^\/+/, "");
    if (!clean) return;
    try {
      await api.writeFile(projectId, clean, "");
      setNewFileName("");
      setCreatingFile(false);
      await loadDetails();
      await openFile(clean);
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to create file",
      });
    }
  };

  const handleDeleteFile = async (file: FileEntry) => {
    try {
      await api.deleteFile(projectId, file.path);
      if (selectedFile === file.path) {
        setSelectedFile(null);
        setFileContent("");
      }
      await loadDetails();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to delete file",
      });
    }
  };

  const handleSaveEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    const map: Record<string, string> = {};
    for (const row of envRows) {
      const k = row.key.trim();
      if (k) map[k] = row.value;
    }
    await runAction("save-env", async () => {
      await api.updateEnvVars(projectId, map);
      setBanner({ type: "ok", text: "Environment variables saved. Restart app to apply." });
    });
  };

  const handleAddDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDomain.trim()) return;
    await runAction("add-domain", async () => {
      await api.addDomain(projectId, newDomain.trim());
      setNewDomain("");
    });
  };

  const handleZipRedeploy = async (file: File | null) => {
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    await runAction("redeploy", () => api.redeployZip(projectId, fd));
    setBanner({ type: "ok", text: `Redeployed ${file.name}` });
  };

  const handleFolderRedeploy = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const payload = extractFromFileList(fileList);
    if (!payload) return;
    if (payload.kind === "zip") {
      await handleZipRedeploy(payload.file);
      return;
    }
    const fd = buildFolderFormData(payload.files, {});
    await runAction("redeploy", () => api.redeployFolder(projectId, fd));
    setBanner({ type: "ok", text: `Redeployed ${payload.files.length} file(s) from folder` });
  };

  const handleRedeployDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = await extractFromDataTransfer(e.dataTransfer);
    if (!payload) return;
    if (payload.kind === "zip") {
      await handleZipRedeploy(payload.file);
    } else {
      const fd = buildFolderFormData(payload.files, {});
      await runAction("redeploy", () => api.redeployFolder(projectId, fd));
      setBanner({ type: "ok", text: `Redeployed ${payload.files.length} file(s) from folder` });
    }
  };

  if (loading || !details) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
        Loading site workspace...
      </div>
    );
  }

  const statusTextClass =
    details.status === "running"
      ? "text-emerald-700"
      : details.status === "error"
      ? "text-red-700"
      : details.status === "deploying"
      ? "text-amber-700"
      : "text-slate-500";

  return (
    <div className="space-y-6">
      {/* Top Project Header */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              All Sites & Apps
            </button>
            <h1 className="text-xl font-semibold text-slate-900 truncate">{details.name}</h1>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
              <span className={`font-sans font-semibold capitalize ${statusTextClass}`}>
                {details.status}
              </span>
              <span aria-hidden="true">·</span>
              <span>{details.slug}</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">{details.runtime}</span>
              {details.entry && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{details.entry}</span>
                </>
              )}
              {details.port && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Port {details.port}</span>
                </>
              )}
              {details.pid && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>PID {details.pid}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href={details.live_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open Live Site
            </a>

            {details.status === "running" ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runAction("stop", () => api.stopProject(details.id))}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Square className="w-3.5 h-3.5" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runAction("start", () => api.startProject(details.id))}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                Start
              </button>
            )}

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => runAction("restart", () => api.restartProject(details.id))}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RotateCw className="w-3.5 h-3.5" />
              Restart
            </button>

            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white hover:bg-red-50 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5 pl-2">
                <span className="text-[11px] text-red-700 font-medium">
                  Deletes temporary container files!
                </span>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={async () => {
                    await api.deleteProject(details.id);
                    onChanged();
                    onBack();
                  }}
                  className="px-3 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg whitespace-nowrap shrink-0"
                >
                  Confirm Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>

        {details.last_error && (
          <div className="mt-4 px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg font-mono">
            {details.last_error}
          </div>
        )}

        {banner && (
          <div
            className={`mt-4 px-3 py-2 text-xs rounded-lg border ${
              banner.type === "error"
                ? "text-red-700 bg-red-50 border-red-200"
                : "text-emerald-700 bg-emerald-50 border-emerald-200"
            }`}
          >
            {banner.text}
          </div>
        )}

        {/* Workspace Sub-Navigation */}
        <div className="flex items-center gap-1 mt-5 pt-4 border-t border-slate-200 overflow-x-auto">
          {(
            [
              { id: "preview", label: "Live Preview" },
              { id: "files", label: `Files (${details.files.filter((f) => !f.isDir).length})` },
              { id: "env", label: `Env Vars (${Object.keys(details.env_vars || {}).length})` },
              { id: "logs", label: "Logs" },
              { id: "domains", label: "Domains & Deploys" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === t.id
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab 1: Live Preview & Quick Redeploy */}
      {tab === "preview" && (
        <div className="grid grid-cols-1 xl:grid-cols-4 gap-6">
          <div className="xl:col-span-3 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="flex items-center justify-between gap-4 px-4 py-3 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-mono text-slate-600 truncate">
                  {window.location.origin}
                  {details.live_url}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setPreviewWidth("desktop")}
                  className={`p-1.5 rounded-md transition-colors ${
                    previewWidth === "desktop"
                      ? "bg-white text-slate-900 border border-slate-200"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                  title="Desktop viewport"
                >
                  <Monitor className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewWidth("mobile")}
                  className={`p-1.5 rounded-md transition-colors ${
                    previewWidth === "mobile"
                      ? "bg-white text-slate-900 border border-slate-200"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                  title="Mobile viewport"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewNonce((n) => n + 1)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="w-3 h-3" />
                  Reload
                </button>
              </div>
            </div>

            <div className="bg-slate-100 p-4 flex justify-center">
              <iframe
                key={`${details.slug}-${previewNonce}`}
                src={`${details.live_url}?_preview=${previewNonce}`}
                title={`${details.name} live preview`}
                className={`bg-white border border-slate-200 rounded-md h-[520px] transition-all ${
                  previewWidth === "mobile" ? "w-[390px]" : "w-full"
                }`}
              />
            </div>
          </div>

          <div className="space-y-4">
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">Deployment &amp; Storage</h3>
              <dl className="space-y-2.5 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Source</dt>
                  <dd className="font-mono text-slate-900">{details.source}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Runtime</dt>
                  <dd className="font-mono text-slate-900">{details.runtime}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">File Storage</dt>
                  <dd className="font-mono text-amber-700">Temporary Container</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Directory</dt>
                  <dd className="font-mono text-slate-900 truncate">{details.deploy_path}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Restarts</dt>
                  <dd className="font-mono tabular-nums text-slate-900">{details.restart_count}</dd>
                </div>
                {details.source_url && (
                  <div className="pt-2 border-t border-slate-100">
                    <dt className="text-slate-500 mb-1">Repository URL</dt>
                    <dd className="font-mono text-slate-800 break-all">{details.source_url}</dd>
                  </div>
                )}
              </dl>

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  runAction("download-archive", () =>
                    api.downloadProjectArchive(details.id, details.slug)
                  )
                }
                className="flex items-center justify-center gap-1.5 w-full px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Download Source Archive (.zip)
              </button>
            </div>

            {/* Powered by ROVAN Toggle */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Powered by ROVAN</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Cobalt-blue &amp; metallic footer emblem. Persists across redeployments.
                  </p>
                </div>
                <input
                  type="checkbox"
                  aria-label="Toggle Powered by ROVAN branding"
                  checked={details.powered_by_rovan !== false}
                  disabled={busyAction !== null}
                  onChange={(e) =>
                    runAction("branding", () =>
                      api.updateBranding(details.id, e.target.checked)
                    )
                  }
                  className="h-4 w-4 accent-blue-700 mt-1 cursor-pointer"
                />
              </div>
              <div className="text-[11px] font-mono text-slate-600">
                Status:{" "}
                <span
                  className={
                    details.powered_by_rovan !== false
                      ? "text-blue-700 font-semibold"
                      : "text-slate-500"
                  }
                >
                  {details.powered_by_rovan !== false
                    ? "ON (rendered non-destructively)"
                    : "OFF (clean customer footer)"}
                </span>
              </div>
            </div>

            {/* Cloud Adapter Readiness Card */}
            {details.cloud_plan && (
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                    <Cloud className="w-4 h-4 text-slate-600" />
                    Cloud Target Plan
                  </h3>
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      details.cloud_plan.status === "CONFIGURED"
                        ? "text-emerald-700"
                        : "text-amber-700"
                    }`}
                  >
                    {details.cloud_plan.status}
                  </span>
                </div>
                <div className="text-slate-600">
                  Target:{" "}
                  <span className="font-mono text-slate-900">
                    {details.cloud_plan.recommendedTarget}
                  </span>
                </div>
                {details.cloud_live_url && (
                  <div className="p-2 bg-emerald-50 border border-emerald-200 rounded-md">
                    <div className="text-[11px] text-emerald-800 font-medium mb-0.5">
                      Cloud Live URL
                    </div>
                    <a
                      href={details.cloud_live_url}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-[11px] text-emerald-700 underline break-all"
                    >
                      {details.cloud_live_url}
                    </a>
                  </div>
                )}
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    runAction("cloud-deploy", async () => {
                      const res = await api.triggerCloudDeploy(details.id);
                      if (res.deployment?.detail) {
                        setBanner({ type: "ok", text: res.deployment.detail });
                      }
                    })
                  }
                  className={`w-full px-3 py-1.5 text-xs font-medium rounded-lg border ${
                    details.cloud_plan.status === "CONFIGURED"
                      ? "text-white bg-blue-700 hover:bg-blue-800 border-blue-700"
                      : "text-slate-700 bg-white hover:bg-slate-50 border-slate-200"
                  }`}
                >
                  {busyAction === "cloud-deploy"
                    ? "Deploying to Google Cloud..."
                    : details.cloud_plan.status === "CONFIGURED"
                    ? `Deploy to ${
                        details.cloud_plan.recommendedTarget === "firebase-hosting"
                          ? "Firebase Hosting"
                          : "Cloud Run"
                      }`
                    : "Check Cloud Deploy Readiness"}
                </button>
              </div>
            )}

            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleRedeployDrop}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
            >
              <h3 className="text-sm font-semibold text-slate-900">Redeploy</h3>
              <p className="text-xs text-slate-500">
                Drop a project folder or <span className="font-mono">.zip</span> here to update this
                deployment (replaces temporary files).
              </p>
              <label className="flex items-center justify-center gap-2 w-full px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer transition-colors">
                <FolderUp className="w-3.5 h-3.5" />
                Upload Folder
                <input
                  type="file"
                  multiple
                  {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                  className="hidden"
                  onChange={(e) => handleFolderRedeploy(e.target.files)}
                />
              </label>
              <label className="flex items-center justify-center gap-2 w-full px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer transition-colors">
                <Upload className="w-3.5 h-3.5" />
                Upload New ZIP
                <input
                  type="file"
                  accept=".zip"
                  className="hidden"
                  onChange={(e) => handleZipRedeploy(e.target.files?.[0] ?? null)}
                />
              </label>
              {details.source === "git" && details.source_url && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => runAction("git-pull", () => api.redeployGit(details.id))}
                  className="w-full px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors disabled:opacity-50"
                >
                  Pull &amp; Redeploy Git
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: File Manager & Code Editor */}
      {tab === "files" && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden grid grid-cols-1 lg:grid-cols-4 min-h-[540px]">
          <div className="border-b lg:border-b-0 lg:border-r border-slate-200 p-4 space-y-3 bg-slate-50/60">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Project Files</span>
              <button
                type="button"
                onClick={() => setCreatingFile((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700"
              >
                <Plus className="w-3.5 h-3.5" />
                New File
              </button>
            </div>

            {creatingFile && (
              <form onSubmit={handleCreateFile} className="flex gap-1.5">
                <input
                  type="text"
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  placeholder="about.html"
                  className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md whitespace-nowrap shrink-0"
                >
                  Add
                </button>
              </form>
            )}

            <ul className="space-y-0.5 max-h-[460px] overflow-y-auto">
              {details.files.map((f) => (
                <li key={f.path} className="flex items-center justify-between gap-1 group">
                  {f.isDir ? (
                    <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-slate-500 font-mono truncate">
                      <Folder className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                      <span className="truncate">{f.path}/</span>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => openFile(f.path)}
                        className={`flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-left text-xs font-mono rounded-md transition-colors ${
                          selectedFile === f.path
                            ? "bg-slate-900 text-white"
                            : "text-slate-700 hover:bg-slate-200/60"
                        }`}
                      >
                        <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{f.path}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteFile(f)}
                        className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-red-600 transition-opacity"
                        title={`Delete ${f.path}`}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-3 flex flex-col">
            {selectedFile ? (
              <>
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
                  <div className="flex items-center gap-2 text-xs font-mono text-slate-700">
                    <span>{selectedFile}</span>
                    {fileDirty && <span className="text-amber-700 font-sans">(unsaved)</span>}
                  </div>
                  <button
                    type="button"
                    disabled={busyAction === "save-file"}
                    onClick={handleSaveFile}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {busyAction === "save-file" ? "Saving..." : "Save File"}
                  </button>
                </div>
                <textarea
                  value={fileContent}
                  onChange={(e) => {
                    setFileContent(e.target.value);
                    setFileDirty(true);
                  }}
                  spellCheck={false}
                  className="flex-1 w-full p-4 text-xs font-mono leading-relaxed text-slate-900 bg-white focus:outline-none resize-none min-h-[460px]"
                />
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-xs text-slate-500 p-8">
                Select a file from the left tree to edit its contents.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Environment Variables & Resource Limits */}
      {tab === "env" && (
        <div className="space-y-6">
          <form
            onSubmit={handleSaveEnv}
            className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Environment Variables</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Injected into Node.js and Python processes when started.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEnvRows((prev) => [...prev, { key: "", value: "" }])}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Variable
              </button>
            </div>

            {envRows.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                No custom environment variables configured.
              </div>
            ) : (
              <div className="space-y-2">
                {envRows.map((row, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      value={row.key}
                      onChange={(e) => {
                        const next = [...envRows];
                        next[idx] = { ...row, key: e.target.value };
                        setEnvRows(next);
                      }}
                      placeholder="KEY"
                      className="col-span-5 px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                    <input
                      type="text"
                      value={row.value}
                      onChange={(e) => {
                        const next = [...envRows];
                        next[idx] = { ...row, value: e.target.value };
                        setEnvRows(next);
                      }}
                      placeholder="value"
                      className="col-span-6 px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                    <button
                      type="button"
                      onClick={() => setEnvRows((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 flex justify-center p-2 text-slate-400 hover:text-red-600"
                      aria-label="Remove variable"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-200">
              <button
                type="submit"
                disabled={busyAction === "save-env"}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                Save Variables
              </button>
            </div>
          </form>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              runAction("save-resources", async () => {
                await api.updateResources(details.id, {
                  max_instances: Number(maxInstances),
                  cpu_limit: cpuLimit,
                  memory_limit: memoryLimit,
                  auto_start: autoStart,
                });
                setBanner({
                  type: "ok",
                  text: "Resource limits saved and persisted to Firestore.",
                });
              });
            }}
            className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Cloud Run Resource Caps &amp; Scaling Defaults
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Minimum instances fixed at <span className="font-mono">0</span> (scale-to-zero) for cost optimization.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Max Instances</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={maxInstances}
                  onChange={(e) => setMaxInstances(Number(e.target.value))}
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">CPU Limit</label>
                <input
                  type="text"
                  value={cpuLimit}
                  onChange={(e) => setCpuLimit(e.target.value)}
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Memory Limit</label>
                <input
                  type="text"
                  value={memoryLimit}
                  onChange={(e) => setMemoryLimit(e.target.value)}
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={autoStart}
                onChange={(e) => setAutoStart(e.target.checked)}
              />
              Auto-start dynamic service when host server boots
            </label>
            <div className="flex justify-end pt-2 border-t border-slate-200">
              <button
                type="submit"
                disabled={busyAction === "save-resources"}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50"
              >
                Save Resource Caps
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Tab 4: Logs */}
      {tab === "logs" && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <Terminal className="w-4 h-4 text-slate-500" />
              Runtime & Deployment Output
            </div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRefreshLogs}
                  onChange={(e) => setAutoRefreshLogs(e.target.checked)}
                />
                Auto-refresh
              </label>
              <button
                type="button"
                onClick={async () => {
                  const res = await api.getLogs(projectId);
                  setLogLines(res.lines);
                }}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
              >
                Refresh
              </button>
              <button
                type="button"
                onClick={async () => {
                  await api.clearLogs(projectId);
                  setLogLines([]);
                }}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-red-700"
              >
                Clear
              </button>
            </div>
          </div>
          <pre className="p-4 bg-slate-950 text-slate-100 text-xs font-mono leading-relaxed overflow-x-auto max-h-[480px] min-h-[300px]">
            {logLines.length > 0 ? logLines.join("\n") : "No log entries recorded yet."}
          </pre>
        </div>
      )}

      {/* Tab 5: Domains, Search & Deployment History */}
      {tab === "domains" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Public URL & Search Engine Indexing
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Control how this site appears online and in{" "}
                  <span className="font-mono">/sitemap.xml</span>.
                </p>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2 text-xs">
                <div className="text-slate-500">Live Public URL</div>
                <div className="flex items-center justify-between gap-2">
                  <a
                    href={`${hostInfo?.origin || window.location.origin}${details.live_url}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-blue-600 hover:underline truncate"
                  >
                    {hostInfo?.origin || window.location.origin}
                    {details.live_url}
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      const full = `${hostInfo?.origin || window.location.origin}${details.live_url}`;
                      navigator.clipboard.writeText(full).catch(() => {});
                      setCopiedKey("live-url");
                      setTimeout(() => setCopiedKey(null), 1500);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 text-slate-600 bg-white border border-slate-200 rounded hover:text-slate-900 shrink-0"
                  >
                    {copiedKey === "live-url" ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    Copy
                  </button>
                </div>
                <div className="flex items-center gap-3 pt-1 font-mono text-[11px] text-slate-500">
                  <a
                    href={`${details.live_url}robots.txt`}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-slate-900 underline"
                  >
                    robots.txt
                  </a>
                  <a
                    href={`${details.live_url}sitemap.xml`}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-slate-900 underline"
                  >
                    sitemap.xml
                  </a>
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runAction("save-seo", async () => {
                    await api.updateSeo(details.id, {
                      public_indexable: publicIndexable,
                      seo_description: seoDescription,
                    });
                    setBanner({ type: "ok", text: "Search indexing settings updated." });
                  });
                }}
                className="space-y-3"
              >
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={publicIndexable}
                    onChange={(e) => setPublicIndexable(e.target.checked)}
                  />
                  List this site in <span className="font-mono">/sitemap.xml</span> and the
                  searchable directory
                </label>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Site Description (for directory & search listing)
                  </label>
                  <input
                    type="text"
                    value={seoDescription}
                    onChange={(e) => setSeoDescription(e.target.value)}
                    placeholder="Personal portfolio, web app, or project notes..."
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50"
                >
                  Save Search Settings
                </button>
              </form>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Custom Domains & Live DNS Verification
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Attach a domain you own, add the DNS records below at your registrar, and verify
                  live DNS resolution.
                </p>
              </div>
              <form onSubmit={handleAddDomain} className="flex gap-2">
                <input
                  type="text"
                  value={newDomain}
                  onChange={(e) => setNewDomain(e.target.value)}
                  placeholder="app.example.com"
                  className="flex-1 px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0"
                >
                  Add Domain
                </button>
              </form>

              <div className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px]">
                <span className="text-slate-600">
                  {hostInfo?.rovan_root_domain
                    ? `ROVAN Root: ${hostInfo.rovan_root_domain}`
                    : "ROVAN_ROOT_DOMAIN unset — using temporary preview URLs"}
                </span>
                <button
                  type="button"
                  disabled={!hostInfo?.rovan_root_domain || busyAction !== null}
                  onClick={() =>
                    runAction("rovan-subdomain", () =>
                      api.generateRovanSubdomain(details.id)
                    )
                  }
                  className="px-2.5 py-1 font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
                >
                  Attach Subdomain
                </button>
              </div>

              {details.domains.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">No custom domains mapped yet.</p>
              ) : (
                <div className="space-y-3 border-t border-slate-200 pt-3">
                  {details.domains.map((d) => {
                    const targetHost = hostInfo?.hostname || window.location.hostname;
                    const otherProjects = allProjects.filter((op) => op.id !== details.id);
                    const reassignTarget =
                      reassignTargets[d.domain] ?? otherProjects[0]?.id ?? "";
                    return (
                      <div
                        key={d.id}
                        className="border border-slate-200 rounded-lg p-3.5 space-y-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <Globe className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="font-mono font-semibold text-slate-900 truncate">
                              {d.domain}
                            </span>
                            <span className="text-slate-300">·</span>
                            <span
                              className={`font-semibold whitespace-nowrap ${
                                d.verified ? "text-emerald-700" : "text-amber-700"
                              }`}
                            >
                              {d.verified ? "DNS Verified" : "Pending DNS"}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() =>
                                runAction(`verify-${d.domain}`, async () => {
                                  const res = await api.verifyDomain(details.id, d.domain);
                                  setBanner({
                                    type: res.verification.verified ? "ok" : "error",
                                    text: res.verification.message,
                                  });
                                })
                              }
                              className="px-2.5 py-1 font-medium text-white bg-slate-900 hover:bg-slate-800 rounded disabled:opacity-50"
                            >
                              Verify DNS
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                runAction("remove-domain", () =>
                                  api.removeDomain(details.id, d.domain)
                                )
                              }
                              className="text-slate-500 hover:text-red-600"
                            >
                              Remove
                            </button>
                          </div>
                        </div>

                        <div className="bg-slate-50 border border-slate-200 rounded p-2.5 font-mono text-[11px] text-slate-700 space-y-1">
                          <div>
                            CNAME: <span className="text-slate-900">{d.domain}</span> →{" "}
                            <span className="text-blue-700">{targetHost}</span>
                          </div>
                          <div>
                            TXT: <span className="text-slate-900">_rovan-verify.{d.domain}</span> →{" "}
                            <span className="text-slate-900">{d.verificationToken}</span>
                          </div>
                        </div>

                        {otherProjects.length > 0 && (
                          <div className="flex items-center justify-end gap-2 pt-1">
                            <select
                              value={reassignTarget}
                              onChange={(e) =>
                                setReassignTargets((prev) => ({
                                  ...prev,
                                  [d.domain]: Number(e.target.value),
                                }))
                              }
                              className="px-2 py-1 text-[11px] bg-white border border-slate-200 rounded"
                            >
                              {otherProjects.map((op) => (
                                <option key={op.id} value={op.id}>
                                  {op.name} ({op.slug})
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={!reassignTarget || busyAction !== null}
                              onClick={() =>
                                runAction(`reassign-${d.domain}`, async () => {
                                  await api.reassignDomain(
                                    details.id,
                                    d.domain,
                                    Number(reassignTarget)
                                  );
                                  setBanner({
                                    type: "ok",
                                    text: `Reassigned ${d.domain} to selected website.`,
                                  });
                                })
                              }
                              className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50"
                            >
                              Reassign
                            </button>
                          </div>
                        )}

                        {d.lastCheckMessage && (
                          <div className="text-[11px] text-slate-600">{d.lastCheckMessage}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">Deployment History</h3>
            {details.deployments.length === 0 ? (
              <p className="text-xs text-slate-500">No deployments recorded.</p>
            ) : (
              <div className="divide-y divide-slate-100 border-t border-slate-200">
                {details.deployments.map((dep) => (
                  <div
                    key={dep.id}
                    className="py-2.5 flex items-center justify-between gap-4 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-medium capitalize ${
                            dep.status === "success" ? "text-emerald-700" : "text-red-700"
                          }`}
                        >
                          {dep.status}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono text-slate-700">{dep.runtime}</span>
                        {dep.port && (
                          <>
                            <span className="text-slate-400">·</span>
                            <span className="font-mono tabular-nums text-slate-600">
                              :{dep.port}
                            </span>
                          </>
                        )}
                      </div>
                      {dep.errorMessage && (
                        <p className="text-red-600 font-mono truncate mt-0.5">
                          {dep.errorMessage}
                        </p>
                      )}
                    </div>
                    <span className="font-mono tabular-nums text-slate-400 whitespace-nowrap shrink-0">
                      {new Date(dep.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

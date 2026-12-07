import React, { useEffect, useState } from "react";
import { Code2, FileArchive, FolderUp, GitBranch, Upload, X } from "lucide-react";
import { api } from "../api";
import type { Project } from "../types";
import {
  buildFolderFormData,
  detectProjectSummary,
  DroppedPayload,
  extractFromDataTransfer,
  extractFromFileList,
  formatBytes,
  StagedFile,
} from "../utils/folderUpload";

interface DeployModalProps {
  open: boolean;
  initialPayload?: DroppedPayload | null;
  onClose: () => void;
  onDeployed: (project: Project) => void;
}

type SourceMode = "folder" | "upload" | "git" | "template";
type TemplateKind = "static" | "node" | "python";

export const DeployModal: React.FC<DeployModalProps> = ({
  open,
  initialPayload,
  onClose,
  onDeployed,
}) => {
  const [mode, setMode] = useState<SourceMode>("folder");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [templateKind, setTemplateKind] = useState<TemplateKind>("static");
  const [customHtml, setCustomHtml] = useState("");
  const [gitUrl, setGitUrl] = useState("");
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [folderFiles, setFolderFiles] = useState<StagedFile[]>([]);
  const [folderBytes, setFolderBytes] = useState(0);
  const [poweredByRovan, setPoweredByRovan] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !initialPayload) return;
    if (initialPayload.kind === "zip") {
      setMode("upload");
      setZipFile(initialPayload.file);
      if (!name.trim()) setName(initialPayload.suggestedName);
    } else {
      setMode("folder");
      setFolderFiles(initialPayload.files);
      setFolderBytes(initialPayload.totalBytes);
      if (!name.trim()) setName(initialPayload.suggestedName);
    }
    setError(null);
  }, [open, initialPayload]);

  if (!open) return null;

  const resetAndClose = () => {
    setError(null);
    setSubmitting(false);
    setDragging(false);
    onClose();
  };

  const applyPayload = (payload: DroppedPayload | null) => {
    if (!payload) {
      setError("No deployable files were found in that selection.");
      return;
    }
    setError(null);
    if (payload.kind === "zip") {
      setMode("upload");
      setZipFile(payload.file);
      if (!name.trim()) setName(payload.suggestedName);
    } else {
      setMode("folder");
      setFolderFiles(payload.files);
      setFolderBytes(payload.totalBytes);
      if (!name.trim()) setName(payload.suggestedName);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    try {
      const payload = await extractFromDataTransfer(e.dataTransfer);
      applyPayload(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read dropped folder");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError("Enter a site or app name.");
      return;
    }

    setSubmitting(true);
    try {
      let created: Project;
      if (mode === "folder") {
        if (folderFiles.length === 0) {
          throw new Error("Drag and drop a project folder or choose files to deploy.");
        }
        const fd = buildFolderFormData(folderFiles, {
          name: name.trim(),
          slug: slug.trim() || name.trim(),
          source: "folder",
          powered_by_rovan: String(poweredByRovan),
        });
        created = await api.createFromFolder(fd);
      } else if (mode === "upload") {
        if (!zipFile) {
          throw new Error("Choose or drop a .zip archive to upload.");
        }
        const formData = new FormData();
        formData.append("name", name.trim());
        formData.append("slug", slug.trim() || name.trim());
        formData.append("source", "upload");
        formData.append("powered_by_rovan", String(poweredByRovan));
        formData.append("file", zipFile);
        created = await api.createFromZip(formData);
      } else if (mode === "git") {
        if (!gitUrl.trim()) {
          throw new Error("Enter a Git repository URL.");
        }
        created = await api.createFromGit({
          name: name.trim(),
          slug: slug.trim() || undefined,
          source_url: gitUrl.trim(),
          powered_by_rovan: poweredByRovan,
        });
      } else {
        created = await api.createFromTemplate({
          name: name.trim(),
          slug: slug.trim() || undefined,
          template: templateKind,
          custom_html: templateKind === "static" && customHtml.trim() ? customHtml : undefined,
          powered_by_rovan: poweredByRovan,
        });
      }

      setName("");
      setSlug("");
      setCustomHtml("");
      setGitUrl("");
      setZipFile(null);
      setFolderFiles([]);
      setFolderBytes(0);
      setPoweredByRovan(true);
      onDeployed(created);
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Deployment failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="deploy-modal-title"
    >
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="deploy-modal-title" className="text-base font-semibold text-slate-900">
              Deploy Website or App
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Hosted immediately under <span className="font-mono">/sites/&lt;slug&gt;/</span>
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            className="p-2 text-slate-400 hover:text-slate-700 rounded-lg transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {/* Source Selector Tabs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setMode("folder");
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                mode === "folder"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <FolderUp className="w-3.5 h-3.5" />
              Project Folder
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("upload");
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                mode === "upload"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <FileArchive className="w-3.5 h-3.5" />
              ZIP Archive
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("git");
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                mode === "git"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              Git Repo
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("template");
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                mode === "template"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Starter / HTML
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="site-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                Site or App Name
              </label>
              <input
                id="site-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My Personal Blog"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
                required
              />
            </div>
            <div>
              <label htmlFor="site-slug" className="block text-xs font-medium text-slate-700 mb-1.5">
                URL Slug <span className="text-slate-400 font-normal">(optional)</span>
              </label>
              <input
                id="site-slug"
                type="text"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="my-personal-blog"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
              />
            </div>
          </div>

          {mode === "folder" && (
            <div className="space-y-3">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                className={`flex flex-col items-center justify-center gap-3 p-6 border border-dashed rounded-lg transition-colors text-center ${
                  dragging
                    ? "border-blue-600 bg-blue-50/70"
                    : "border-slate-300 bg-slate-50 hover:bg-slate-100/70"
                }`}
              >
                <FolderUp className="w-6 h-6 text-slate-500" />
                <div>
                  <div className="text-sm font-medium text-slate-800">
                    Drag and drop your project folder here
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Automatically skips <span className="font-mono">node_modules</span> and{" "}
                    <span className="font-mono">.git</span>, detects runtime, installs deps, and
                    builds if needed
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <label className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer transition-colors">
                    Select Folder
                    <input
                      type="file"
                      multiple
                      {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) applyPayload(extractFromFileList(e.target.files));
                      }}
                    />
                  </label>
                  <label className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer transition-colors">
                    Select Files
                    <input
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) applyPayload(extractFromFileList(e.target.files));
                      }}
                    />
                  </label>
                </div>
              </div>

              {folderFiles.length > 0 && (
                <div className="border border-slate-200 rounded-lg p-3 bg-white space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-900">
                      {detectProjectSummary(folderFiles)}
                    </span>
                    <span className="font-mono tabular-nums text-slate-500">
                      {folderFiles.length} files · {formatBytes(folderBytes)}
                    </span>
                  </div>
                  <div className="max-h-28 overflow-y-auto text-xs font-mono text-slate-600 space-y-0.5 border-t border-slate-100 pt-2">
                    {folderFiles.slice(0, 12).map((f) => (
                      <div key={f.relativePath} className="truncate">
                        {f.relativePath}
                      </div>
                    ))}
                    {folderFiles.length > 12 && (
                      <div className="text-slate-400">
                        + {folderFiles.length - 12} more file(s)
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === "upload" && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
            >
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Application Archive (.zip)
              </label>
              <label
                className={`flex flex-col items-center justify-center gap-2 p-6 border border-dashed rounded-lg cursor-pointer transition-colors ${
                  dragging
                    ? "border-blue-600 bg-blue-50/70"
                    : "border-slate-300 bg-slate-50 hover:bg-slate-100/70"
                }`}
              >
                <Upload className="w-5 h-5 text-slate-500" />
                <span className="text-sm font-medium text-slate-700">
                  {zipFile ? zipFile.name : "Drop or choose a .zip bundle (max 100 MB)"}
                </span>
                <span className="text-xs text-slate-500">
                  Supports static HTML/Vite dist bundles, Node.js apps, or Python apps
                </span>
                <input
                  type="file"
                  accept=".zip"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setZipFile(f);
                    if (f && !name.trim()) setName(f.name.replace(/\.zip$/i, ""));
                  }}
                />
              </label>
            </div>
          )}

          {mode === "git" && (
            <div>
              <label htmlFor="git-url" className="block text-xs font-medium text-slate-700 mb-1.5">
                Public Git Repository URL
              </label>
              <input
                id="git-url"
                type="url"
                value={gitUrl}
                onChange={(e) => setGitUrl(e.target.value)}
                placeholder="https://github.com/username/website-repo.git"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
              />
              <p className="text-xs text-slate-500 mt-1.5">
                Automatically clones, installs dependencies, runs build scripts if present, and
                starts your app.
              </p>
            </div>
          )}

          {mode === "template" && (
            <div className="space-y-4">
              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1.5">Runtime</span>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: "static", label: "Static Site", desc: "HTML, CSS, JS" },
                      { id: "node", label: "Node.js App", desc: "HTTP server + API" },
                      { id: "python", label: "Python App", desc: "Python HTTP server" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTemplateKind(opt.id)}
                      className={`p-3 text-left border rounded-lg transition-colors ${
                        templateKind === opt.id
                          ? "border-slate-900 bg-slate-50"
                          : "border-slate-200 hover:border-slate-300"
                      }`}
                    >
                      <div className="text-xs font-semibold text-slate-900">{opt.label}</div>
                      <div className="text-xs text-slate-500 mt-0.5">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {templateKind === "static" && (
                <div>
                  <label
                    htmlFor="custom-html"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Custom <span className="font-mono">index.html</span>{" "}
                    <span className="text-slate-400 font-normal">
                      (leave blank for starter site)
                    </span>
                  </label>
                  <textarea
                    id="custom-html"
                    rows={5}
                    value={customHtml}
                    onChange={(e) => setCustomHtml(e.target.value)}
                    placeholder="<!doctype html><html><body><h1>Hello World</h1></body></html>"
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
                  />
                </div>
              )}
            </div>
          )}

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  Powered by ROVAN Emblem
                </div>
                <div className="text-[11px] text-slate-500">
                  Displays a responsive cobalt-blue &amp; metallic badge on your website footer (removable anytime).
                </div>
              </div>
              <input
                type="checkbox"
                checked={poweredByRovan}
                onChange={(e) => setPoweredByRovan(e.target.checked)}
                className="h-4 w-4 accent-blue-700"
              />
            </label>
            <div className="text-[11px] text-slate-500 border-t border-slate-200 pt-2">
              Metadata persists in Cloud Firestore. Source files remain in temporary container storage until Cloud Storage is activated—use Export Backup or Download Archive to keep a copy.
            </div>
          </div>

          {error && (
            <div className="px-3 py-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={resetAndClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? "Deploying..." : "Deploy Now"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

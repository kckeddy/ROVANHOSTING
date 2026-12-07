import React, { useState } from "react";
import {
  AlertTriangle,
  Cloud,
  Database,
  Download,
  RefreshCw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { api } from "../api";
import type { FirestoreOverviewSnapshot } from "../services/firestoreSync";
import type { CloudStatusResponse, OperationalSettings } from "../types";

interface CloudSettingsViewProps {
  cloudStatus: CloudStatusResponse | null;
  firestoreOverview: FirestoreOverviewSnapshot | null;
  firestoreStatusText: string;
  onRefreshCloud: (force?: boolean) => Promise<void>;
  onSyncFirestore: () => Promise<void>;
  onCreateBackupRecord: () => Promise<void>;
  onSettingsSaved: (updated: OperationalSettings) => Promise<void>;
  onRestored: () => Promise<void>;
}

function formatMb(bytes = 0): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const CloudSettingsView: React.FC<CloudSettingsViewProps> = ({
  cloudStatus,
  firestoreOverview,
  firestoreStatusText,
  onRefreshCloud,
  onSyncFirestore,
  onCreateBackupRecord,
  onSettingsSaved,
  onRestored,
}) => {
  const op = cloudStatus?.operational_settings;
  const [rovanRootDomain, setRovanRootDomain] = useState(op?.rovanRootDomain ?? "");
  const [gcpProjectId, setGcpProjectId] = useState(
    op?.gcpProjectId ?? cloudStatus?.project_id ?? ""
  );
  const [gcsBucket, setGcsBucket] = useState(
    op?.gcsBucket ?? cloudStatus?.storage_bucket ?? ""
  );
  const [gcpRegion, setGcpRegion] = useState(
    op?.gcpRegion ?? cloudStatus?.region ?? "europe-west2"
  );
  const [customerRuntimeSa, setCustomerRuntimeSa] = useState(
    op?.customerRuntimeServiceAccount ?? ""
  );
  const [maxUploadMb, setMaxUploadMb] = useState(op?.maxUploadMb ?? 50);
  const [maxConcurrentDeploys, setMaxConcurrentDeploys] = useState(
    op?.maxConcurrentDeploys ?? 2
  );
  const [defaultMaxInstances, setDefaultMaxInstances] = useState(
    op?.defaultMaxInstances ?? 2
  );
  const [defaultCpuLimit, setDefaultCpuLimit] = useState(op?.defaultCpuLimit ?? "0.5");
  const [defaultMemoryLimit, setDefaultMemoryLimit] = useState(
    op?.defaultMemoryLimit ?? "256Mi"
  );
  const [logRetentionDays, setLogRetentionDays] = useState(op?.logRetentionDays ?? 14);
  const [storageLifecycleDays, setStorageLifecycleDays] = useState(
    op?.storageLifecycleDays ?? 30
  );

  const [busy, setBusy] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  React.useEffect(() => {
    if (!op) return;
    setRovanRootDomain(op.rovanRootDomain || "");
    setGcpProjectId(op.gcpProjectId || cloudStatus?.project_id || "");
    setGcsBucket(op.gcsBucket || cloudStatus?.storage_bucket || "");
    setGcpRegion(op.gcpRegion || cloudStatus?.region || "europe-west2");
    setCustomerRuntimeSa(op.customerRuntimeServiceAccount || "");
    setMaxUploadMb(op.maxUploadMb);
    setMaxConcurrentDeploys(op.maxConcurrentDeploys);
    setDefaultMaxInstances(op.defaultMaxInstances);
    setDefaultCpuLimit(op.defaultCpuLimit);
    setDefaultMemoryLimit(op.defaultMemoryLimit);
    setLogRetentionDays(op.logRetentionDays);
    setStorageLifecycleDays(op.storageLifecycleDays);
  }, [op, cloudStatus?.project_id, cloudStatus?.storage_bucket, cloudStatus?.region]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("save-settings");
    setBanner(null);
    try {
      const res = await api.updateOperationalSettings({
        rovanRootDomain: rovanRootDomain.trim().toLowerCase(),
        gcpProjectId: gcpProjectId.trim().toLowerCase(),
        gcsBucket: gcsBucket.trim(),
        gcpRegion: gcpRegion.trim() || "europe-west2",
        customerRuntimeServiceAccount: customerRuntimeSa.trim(),
        maxUploadMb: Number(maxUploadMb),
        maxConcurrentDeploys: Number(maxConcurrentDeploys),
        defaultMaxInstances: Number(defaultMaxInstances),
        defaultCpuLimit: defaultCpuLimit.trim() || "0.5",
        defaultMemoryLimit: defaultMemoryLimit.trim() || "256Mi",
        logRetentionDays: Number(logRetentionDays),
        storageLifecycleDays: Number(storageLifecycleDays),
      });
      await onSettingsSaved(res.operational_settings);
      await onRefreshCloud(true);
      setBanner({
        type: "ok",
        text: "Operational cost limits, target GCP infrastructure, and domain settings saved.",
      });
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to save settings",
      });
    } finally {
      setBusy(null);
    }
  };

  const handleRestoreFile = async (file: File | null) => {
    if (!file) return;
    setBusy("restore");
    setBanner(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await api.restoreBackup(parsed);
      await onRestored();
      setBanner({
        type: "ok",
        text: `Restore complete: ${res.projectsRestored} site(s), ${res.domainsRestored} domain(s), ${res.deploymentsRestored} deployment(s), ${res.filesRestored} file(s).`,
      });
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Backup restore failed",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {banner && (
        <div
          className={`px-4 py-3 text-xs rounded-lg border ${
            banner.type === "error"
              ? "text-red-700 bg-red-50 border-red-200"
              : "text-emerald-700 bg-emerald-50 border-emerald-200"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Firestore Persistence & Migration Status */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <Database className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Cloud Firestore Persistence & Backup
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Project <span className="font-mono">{cloudStatus?.project_id || "—"}</span> ·{" "}
                {firestoreStatusText}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={async () => {
                setBusy("sync");
                setBanner(null);
                try {
                  await onSyncFirestore();
                  setBanner({
                    type: "ok",
                    text: "Synchronized local store.json metadata, domains, deployments, and settings into Firestore.",
                  });
                } catch (err) {
                  setBanner({
                    type: "error",
                    text: err instanceof Error ? err.message : "Firestore sync failed",
                  });
                } finally {
                  setBusy(null);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {busy === "sync" ? "Syncing..." : "Sync Store to Firestore"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={async () => {
                setBusy("snapshot");
                setBanner(null);
                try {
                  await onCreateBackupRecord();
                  setBanner({
                    type: "ok",
                    text: "Saved backup snapshot record to Cloud Firestore.",
                  });
                } catch (err) {
                  setBanner({
                    type: "error",
                    text: err instanceof Error ? err.message : "Snapshot failed",
                  });
                } finally {
                  setBusy(null);
                }
              }}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50"
            >
              Save Firestore Snapshot
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-xs">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
            <div className="text-slate-500">Firestore Websites</div>
            <div className="mt-1 text-lg font-mono font-semibold text-slate-900">
              {firestoreOverview ? firestoreOverview.websites.length : "—"}
            </div>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
            <div className="text-slate-500">Firestore Deployments</div>
            <div className="mt-1 text-lg font-mono font-semibold text-slate-900">
              {firestoreOverview ? firestoreOverview.deploymentsCount : "—"}
            </div>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
            <div className="text-slate-500">Firestore Domains</div>
            <div className="mt-1 text-lg font-mono font-semibold text-slate-900">
              {firestoreOverview ? firestoreOverview.domainsCount : "—"}
            </div>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
            <div className="text-slate-500">Firestore Backups</div>
            <div className="mt-1 text-lg font-mono font-semibold text-slate-900">
              {firestoreOverview ? firestoreOverview.backups.length : "—"}
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="text-xs text-slate-600">
            <span className="font-semibold text-slate-800">Temporary Container File Notice:</span>{" "}
            Website files currently live in local container storage ({formatMb(cloudStatus?.usage?.deployments_bytes)} active files, {formatMb(cloudStatus?.usage?.archives_bytes)} preserved ZIPs). Export a full backup before container replacement.
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy !== null}
              onClick={async () => {
                setBusy("export");
                try {
                  await api.exportBackup();
                  setBanner({ type: "ok", text: "Downloaded full JSON backup bundle." });
                } catch (err) {
                  setBanner({
                    type: "error",
                    text: err instanceof Error ? err.message : "Export failed",
                  });
                } finally {
                  setBusy(null);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" />
              Export Backup
            </button>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              Restore Backup
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  handleRestoreFile(e.target.files?.[0] ?? null);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        </div>
      </section>

      {/* Google Cloud Adapters Status */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Cloud className="w-5 h-5 text-slate-700 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Google Cloud Infrastructure Adapters
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live capability status for {cloudStatus?.project_id || "project"} ({cloudStatus?.region || "europe-west2"}). Paid infrastructure is never activated without approval.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onRefreshCloud(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Re-check APIs
          </button>
        </div>

        <div className="divide-y divide-slate-200">
          {(cloudStatus?.adapters ?? []).map((adapter) => (
            <div key={adapter.provider} className="p-4 flex flex-col md:flex-row md:items-start justify-between gap-3 text-xs">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900">{adapter.label}</span>
                  <span className="text-slate-300">·</span>
                  <span className="font-mono text-slate-500">{adapter.region}</span>
                </div>
                <p className="text-slate-600">{adapter.detail}</p>
                {adapter.status !== "CONFIGURED" && adapter.requirements.length > 0 && (
                  <ul className="list-disc list-inside text-[11px] text-slate-500 space-y-0.5 pt-0.5">
                    {adapter.requirements.map((req) => (
                      <li key={req}>{req}</li>
                    ))}
                  </ul>
                )}
              </div>
              <span
                className={`font-mono font-semibold whitespace-nowrap shrink-0 ${
                  adapter.status === "CONFIGURED" ? "text-emerald-700" : "text-amber-700"
                }`}
              >
                {adapter.status}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Operational Cost Controls & Configurable Root Domain */}
      <form
        onSubmit={handleSaveSettings}
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-5"
      >
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-slate-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Cost Controls, Resource Defaults & Root Domain
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Enforces upload size limits, concurrency caps, log retention, and default Cloud Run container limits.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Target GCP Project ID
            </label>
            <input
              type="text"
              value={gcpProjectId}
              onChange={(e) => setGcpProjectId(e.target.value)}
              placeholder="my-billed-gcp-project"
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Cloud Storage Bucket
            </label>
            <input
              type="text"
              value={gcsBucket}
              onChange={(e) => setGcsBucket(e.target.value)}
              placeholder="my-project-rovan-archives"
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              GCP Region
            </label>
            <input
              type="text"
              value={gcpRegion}
              onChange={(e) => setGcpRegion(e.target.value)}
              placeholder="europe-west2"
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Customer Runtime SA <span className="text-slate-400 font-normal">(isolated)</span>
            </label>
            <input
              type="text"
              value={customerRuntimeSa}
              onChange={(e) => setCustomerRuntimeSa(e.target.value)}
              placeholder="rovan-customer@project.iam.gserviceaccount.com"
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block font-medium text-slate-700 mb-1">
              ROVAN_ROOT_DOMAIN <span className="text-slate-400 font-normal">(optional, unset by default)</span>
            </label>
            <input
              type="text"
              value={rovanRootDomain}
              onChange={(e) => setRovanRootDomain(e.target.value)}
              placeholder="Leave blank until you connect a domain you own"
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Max Upload Size (MB)</label>
            <input
              type="number"
              min={1}
              max={100}
              value={maxUploadMb}
              onChange={(e) => setMaxUploadMb(Number(e.target.value))}
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Max Concurrent Deploys</label>
            <input
              type="number"
              min={1}
              max={5}
              value={maxConcurrentDeploys}
              onChange={(e) => setMaxConcurrentDeploys(Number(e.target.value))}
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">Default Max Instances</label>
            <input
              type="number"
              min={1}
              max={20}
              value={defaultMaxInstances}
              onChange={(e) => setDefaultMaxInstances(Number(e.target.value))}
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Default CPU Limit</label>
            <input
              type="text"
              value={defaultCpuLimit}
              onChange={(e) => setDefaultCpuLimit(e.target.value)}
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Default Memory Limit</label>
            <input
              type="text"
              value={defaultMemoryLimit}
              onChange={(e) => setDefaultMemoryLimit(e.target.value)}
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Log Retention (Days)</label>
            <input
              type="number"
              min={1}
              max={365}
              value={logRetentionDays}
              onChange={(e) => setLogRetentionDays(Number(e.target.value))}
              className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
            />
          </div>
        </div>

        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2.5 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <strong>Billing Risk Disclosure:</strong>{" "}
            {cloudStatus?.billing_notice ||
              "Budget alerts are notification-only and do not guarantee a hard spending cap. Always enforce max instances, storage lifecycle retention, and upload limits."}
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-slate-200">
          <span className="text-xs text-slate-500">
            Active builds: <span className="font-mono">{cloudStatus?.active_deploys ?? 0}</span> · Local archives:{" "}
            <span className="font-mono">{cloudStatus?.usage?.archive_count ?? 0}</span> · Lifecycle target:{" "}
            <span className="font-mono">{storageLifecycleDays}d</span>
          </span>
          <button
            type="submit"
            disabled={busy === "save-settings"}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50"
          >
            {busy === "save-settings" ? "Saving..." : "Save Cost & Domain Settings"}
          </button>
        </div>
      </form>
    </div>
  );
};

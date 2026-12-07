import React, { Component, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Cloud,
  ExternalLink,
  FolderGit2,
  FolderUp,
  Globe,
  HardDrive,
  Layers,
  LogOut,
  Menu,
  Play,
  Plus,
  RotateCw,
  Search,
  Server,
  Shield,
  Square,
  X,
} from "lucide-react";
import { onAuthStateChanged, signInWithPopup, signOut, User } from "firebase/auth";
import { api } from "./api";
import { CloudSettingsView } from "./components/CloudSettingsView";
import { DeployModal } from "./components/DeployModal";
import { DomainsSearchView } from "./components/DomainsSearchView";
import { ProjectWorkspace } from "./components/ProjectWorkspace";
import { ADMIN_EMAIL, auth, googleProvider, testFirestoreConnection } from "./firebase";
import {
  ensureAdminDocument,
  fetchFirestoreOverview,
  FirestoreOverviewSnapshot,
  migrateAllToFirestore,
  recordBackupInFirestore,
  upsertOperationalSettingsInFirestore,
} from "./services/firestoreSync";
import type { CloudStatusResponse, DomainItem, OverviewResponse, Project } from "./types";
import { DroppedPayload, extractFromDataTransfer } from "./utils/folderUpload";

type NavView = "sites" | "domains" | "deployments" | "metrics" | "cloud";
type FilterKind = "all" | "running" | "stopped" | "static" | "apps";

class DashboardErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || "Unexpected dashboard error" };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white border border-red-200 rounded-xl p-6 space-y-3">
            <h1 className="text-base font-semibold text-red-800">
              Dashboard Error
            </h1>
            <p className="text-xs font-mono text-red-700 break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: "" })}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg"
            >
              Retry
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function DashboardShell() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [view, setView] = useState<NavView>("sites");
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [cloudStatus, setCloudStatus] = useState<CloudStatusResponse | null>(null);
  const [firestoreOverview, setFirestoreOverview] =
    useState<FirestoreOverviewSnapshot | null>(null);
  const [firestoreStatusText, setFirestoreStatusText] = useState("Checking connection...");
  const [allLogs, setAllLogs] = useState<Array<{ slug: string; lines: string[] }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKind>("all");
  const [deployOpen, setDeployOpen] = useState(false);
  const [droppedPayload, setDroppedPayload] = useState<DroppedPayload | null>(null);
  const [globalDragging, setGlobalDragging] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const initialMigrationRan = useRef(false);

  const isAuthorizedAdmin =
    Boolean(user) &&
    Boolean(user?.emailVerified) &&
    user?.email?.toLowerCase() === ADMIN_EMAIL;

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        initialMigrationRan.current = false;
      }
    });
    return () => unsub();
  }, []);

  const syncWithFirestore = useCallback(
    async (
      uid: string,
      projList: Project[],
      ov: OverviewResponse,
      cloud: CloudStatusResponse
    ) => {
      const domainPairs: Array<{ slug: string; domain: DomainItem }> = [];
      for (const p of projList) {
        try {
          const det = await api.getProjectDetails(p.id);
          for (const d of det.domains) {
            domainPairs.push({ slug: p.slug, domain: d });
          }
        } catch {
          // ignore per-project detail fetch error
        }
      }
      await migrateAllToFirestore(
        uid,
        projList,
        ov.deployments,
        domainPairs,
        cloud.operational_settings
      );
      const fsSnap = await fetchFirestoreOverview(uid);
      setFirestoreOverview(fsSnap);
    },
    []
  );

  const refreshData = useCallback(
    async (forceCloudProbe = false) => {
      if (!isAuthorizedAdmin || !user) return;
      try {
        const [projList, ov, cloud] = await Promise.all([
          api.listProjects(),
          api.getOverview(),
          api.getCloudStatus(forceCloudProbe),
        ]);
        setProjects(projList);
        setOverview(ov);
        setCloudStatus(cloud);
        setError(null);

        if (!initialMigrationRan.current) {
          initialMigrationRan.current = true;
          const conn = await testFirestoreConnection();
          setFirestoreStatusText(conn.message);
          if (user.email) {
            await ensureAdminDocument(user.uid, user.email.toLowerCase());
            await syncWithFirestore(user.uid, projList, ov, cloud);
          }
        } else {
          fetchFirestoreOverview(user.uid)
            .then(setFirestoreOverview)
            .catch(() => {});
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load dashboard data");
      } finally {
        setLoading(false);
      }
    },
    [isAuthorizedAdmin, user, syncWithFirestore]
  );

  useEffect(() => {
    if (!isAuthorizedAdmin) return;
    refreshData();
    const timer = setInterval(() => refreshData(false), 12000);
    return () => clearInterval(timer);
  }, [isAuthorizedAdmin, refreshData]);

  useEffect(() => {
    if (isAuthorizedAdmin && view === "metrics" && selectedProjectId === null) {
      api
        .getAllLogs()
        .then((res) => setAllLogs(res.logs))
        .catch(() => {});
    }
  }, [isAuthorizedAdmin, view, selectedProjectId]);

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Google Sign-In failed");
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setProjects([]);
    setOverview(null);
    setCloudStatus(null);
    setFirestoreOverview(null);
    setSelectedProjectId(null);
  };

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (filter === "running" && p.status !== "running") return false;
      if (filter === "stopped" && p.status !== "stopped") return false;
      if (filter === "static" && p.runtime !== "static") return false;
      if (filter === "apps" && p.runtime === "static") return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.slug.toLowerCase().includes(q) ||
        p.runtime.toLowerCase().includes(q)
      );
    });
  }, [projects, search, filter]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  );

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 text-xs text-slate-500">
        Verifying administrator session...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-7 space-y-5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900">Rovan Hosting</h1>
              <p className="text-xs text-slate-500">Single-Administrator Control Plane</p>
            </div>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Management controls are restricted to administrator{" "}
            <span className="font-mono text-slate-900">{ADMIN_EMAIL}</span>. Hosted customer
            websites at <span className="font-mono">/sites/&lt;slug&gt;/</span> remain publicly
            accessible without sign-in.
          </p>
          {authError && (
            <div className="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {authError}
            </div>
          )}
          <button
            type="button"
            disabled={signingIn}
            onClick={handleGoogleSignIn}
            className="w-full py-2.5 px-4 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-50"
          >
            {signingIn ? "Signing in with Google..." : "Sign in with Google"}
          </button>
        </div>
      </div>
    );
  }

  if (!isAuthorizedAdmin) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-red-200 rounded-xl p-7 space-y-4 shadow-sm">
          <h1 className="text-base font-bold text-red-800">Administrator Access Restricted</h1>
          <p className="text-xs text-slate-600 leading-relaxed">
            Signed in as <span className="font-mono text-slate-900">{user.email}</span>{" "}
            ({user.emailVerified ? "verified" : "unverified"}). Only verified administrator{" "}
            <span className="font-mono text-slate-900">{ADMIN_EMAIL}</span> is permitted to access
            Rovan Hosting management controls.
          </p>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out &amp; Switch Account
          </button>
        </div>
      </div>
    );
  }

  const handleToggleRun = async (project: Project) => {
    setBusyId(project.id);
    setError(null);
    try {
      if (project.status === "running") {
        await api.stopProject(project.id);
      } else {
        await api.startProject(project.id);
      }
      await refreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusyId(null);
    }
  };

  const handleRestart = async (project: Project) => {
    setBusyId(project.id);
    setError(null);
    try {
      await api.restartProject(project.id);
      await refreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Restart failed");
    } finally {
      setBusyId(null);
    }
  };

  const handleFullSync = async () => {
    if (!user) return;
    const [projList, ov, cloud] = await Promise.all([
      api.listProjects(),
      api.getOverview(),
      api.getCloudStatus(false),
    ]);
    await syncWithFirestore(user.uid, projList, ov, cloud);
  };

  const breadcrumbLabel = selectedProject
    ? `Sites & Apps / ${selectedProject.name}`
    : view === "sites"
    ? "Sites & Apps"
    : view === "domains"
    ? "Domains & Search"
    : view === "deployments"
    ? "Deployments"
    : view === "cloud"
    ? "Cloud & Cost Controls"
    : "Host Metrics";

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200 w-64">
      <div className="h-16 flex items-center justify-between px-5 border-b border-slate-200 shrink-0">
        <button
          type="button"
          onClick={() => {
            setSelectedProjectId(null);
            setView("sites");
            setMobileMenuOpen(false);
          }}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap"
        >
          Rovan Hosting
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        <nav className="space-y-1">
          <button
            type="button"
            onClick={() => {
              setSelectedProjectId(null);
              setView("sites");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              view === "sites" && selectedProjectId === null
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            <Layers className="w-4 h-4 shrink-0" />
            Sites &amp; Apps
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedProjectId(null);
              setView("domains");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              view === "domains" && selectedProjectId === null
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            <Globe className="w-4 h-4 shrink-0" />
            Domains &amp; Search
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedProjectId(null);
              setView("deployments");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              view === "deployments" && selectedProjectId === null
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            <FolderGit2 className="w-4 h-4 shrink-0" />
            Deployments
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedProjectId(null);
              setView("cloud");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              view === "cloud" && selectedProjectId === null
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            <Cloud className="w-4 h-4 shrink-0" />
            Cloud &amp; Cost
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedProjectId(null);
              setView("metrics");
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              view === "metrics" && selectedProjectId === null
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            <Activity className="w-4 h-4 shrink-0" />
            Host Metrics
          </button>
        </nav>

        <div className="pt-4 border-t border-slate-200">
          <div className="px-3 mb-2 text-xs font-medium text-slate-400">Hosted Projects</div>
          {projects.length === 0 ? (
            <p className="px-3 text-xs text-slate-400">No sites deployed yet</p>
          ) : (
            <div className="space-y-0.5">
              {projects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setSelectedProjectId(p.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs rounded-md transition-colors ${
                    selectedProjectId === p.id
                      ? "bg-slate-100 text-slate-900 font-semibold"
                      : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                  }`}
                >
                  <span className="truncate">{p.name}</span>
                  <span
                    className={`font-mono text-[11px] shrink-0 ${
                      p.status === "running"
                        ? "text-emerald-700"
                        : p.status === "error"
                        ? "text-red-700"
                        : "text-slate-400"
                    }`}
                  >
                    {p.runtime}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="p-4 border-t border-slate-200 space-y-2 text-xs">
        <div className="font-mono text-slate-700 truncate" title={user.email || ""}>
          {user.email}
        </div>
        <button
          type="button"
          onClick={handleSignOut}
          className="inline-flex items-center gap-1.5 text-slate-500 hover:text-slate-900"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </div>
  );

  return (
    <div
      className="min-h-screen flex bg-slate-50 text-slate-900 relative"
      onDragOver={(e) => {
        if (selectedProjectId === null && !deployOpen && e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setGlobalDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setGlobalDragging(false);
        }
      }}
      onDrop={async (e) => {
        if (selectedProjectId !== null || deployOpen) return;
        e.preventDefault();
        setGlobalDragging(false);
        try {
          const payload = await extractFromDataTransfer(e.dataTransfer);
          if (payload) {
            setDroppedPayload(payload);
            setDeployOpen(true);
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : "Could not read dropped folder");
        }
      }}
    >
      {globalDragging && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-6 pointer-events-none"
          aria-hidden="true"
        >
          <div className="bg-white border-2 border-dashed border-blue-600 rounded-xl px-10 py-8 text-center shadow-xl">
            <FolderUp className="w-8 h-8 text-blue-600 mx-auto mb-3" />
            <div className="text-base font-semibold text-slate-900">
              Drop project folder or ZIP archive to deploy
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Release to open the deployment wizard with your files staged
            </p>
          </div>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside className="hidden lg:block shrink-0">{sidebarContent}</aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="relative z-10">{sidebarContent}</div>
          <div
            className="flex-1 bg-slate-900/30"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 text-slate-600 hover:text-slate-900 rounded-lg"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-slate-600 truncate">
              <span className="text-slate-400">Admin Console / </span>
              <span className="text-slate-900 font-semibold">{breadcrumbLabel}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setDeployOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Deploy Site
          </button>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto space-y-6">
          {error && (
            <div className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {error}
            </div>
          )}

          {selectedProjectId !== null ? (
            <ProjectWorkspace
              projectId={selectedProjectId}
              allProjects={projects}
              onBack={() => setSelectedProjectId(null)}
              onChanged={() => {
                refreshData();
                handleFullSync().catch(() => {});
              }}
            />
          ) : view === "sites" ? (
            <>
              {/* Overview Metrics Strip */}
              <section className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
                <div className="p-4 sm:p-5">
                  <div className="text-xs text-slate-500">Total Sites &amp; Apps</div>
                  <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {overview ? overview.total_websites : "—"}
                  </div>
                </div>
                <div className="p-4 sm:p-5">
                  <div className="text-xs text-slate-500">Active &amp; Serving</div>
                  <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-emerald-700">
                    {overview ? overview.running : "—"}
                  </div>
                </div>
                <div className="p-4 sm:p-5">
                  <div className="text-xs text-slate-500">Container Memory (Local)</div>
                  <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {overview ? `${overview.metrics.ram_used_percent}%` : "—"}
                  </div>
                  {overview && (
                    <div className="mt-0.5 text-xs font-mono tabular-nums text-slate-500">
                      {overview.metrics.ram_used_mb} / {overview.metrics.ram_total_mb} MB
                    </div>
                  )}
                </div>
                <div className="p-4 sm:p-5">
                  <div className="text-xs text-slate-500">Firestore Synced Sites</div>
                  <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-blue-700">
                    {firestoreOverview ? firestoreOverview.websites.length : "—"}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono text-slate-500 truncate">
                    {cloudStatus?.project_id || "Firebase Firestore"}
                  </div>
                </div>
              </section>

              {/* Sites Directory */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter by site name, slug, or runtime..."
                      className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-slate-400"
                    />
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "running", label: "Running" },
                        { id: "stopped", label: "Stopped" },
                        { id: "static", label: "Static" },
                        { id: "apps", label: "Node / Python" },
                      ] as const
                    ).map((tabItem) => (
                      <button
                        key={tabItem.id}
                        type="button"
                        onClick={() => setFilter(tabItem.id)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                          filter === tabItem.id
                            ? "bg-white text-slate-900 shadow-sm"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {tabItem.label}
                      </button>
                    ))}
                  </div>
                </div>

                {loading ? (
                  <div className="p-6 space-y-3">
                    {[1, 2, 3].map((n) => (
                      <div key={n} className="h-11 bg-slate-100 rounded-md animate-pulse" />
                    ))}
                  </div>
                ) : filteredProjects.length === 0 ? (
                  <div className="p-12 text-center space-y-3">
                    <div className="text-sm font-medium text-slate-900">
                      {projects.length === 0
                        ? "No websites or apps hosted yet"
                        : "No matching sites found"}
                    </div>
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      Deploy a static HTML site, upload a ZIP bundle, or clone a Git repository to
                      host it live on this server.
                    </p>
                    <div>
                      <button
                        type="button"
                        onClick={() => setDeployOpen(true)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Deploy First Site
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                          <th className="py-2.5 px-4">Site</th>
                          <th className="py-2.5 px-4">Runtime</th>
                          <th className="py-2.5 px-4">Live Route</th>
                          <th className="py-2.5 px-4">Branding</th>
                          <th className="py-2.5 px-4">Status</th>
                          <th className="py-2.5 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 text-sm">
                        {filteredProjects.map((p) => {
                          const statusColor =
                            p.status === "running"
                              ? "text-emerald-700"
                              : p.status === "error"
                              ? "text-red-700"
                              : p.status === "deploying"
                              ? "text-amber-700"
                              : "text-slate-500";
                          return (
                            <tr key={p.id} className="hover:bg-slate-50/80 transition-colors">
                              <td className="py-3 px-4">
                                <button
                                  type="button"
                                  onClick={() => setSelectedProjectId(p.id)}
                                  className="text-left group"
                                >
                                  <div className="font-medium text-slate-900 group-hover:text-blue-600 transition-colors">
                                    {p.name}
                                  </div>
                                  <div className="text-xs font-mono text-slate-500">
                                    {p.slug} · {p.source}
                                  </div>
                                </button>
                              </td>
                              <td className="py-3 px-4 text-xs font-mono text-slate-700">
                                <span className="capitalize font-sans font-medium">{p.runtime}</span>
                                {p.entry && (
                                  <span className="text-slate-400"> · {p.entry}</span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-xs font-mono">
                                <a
                                  href={p.live_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-blue-600 hover:underline"
                                >
                                  {p.live_url}
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              </td>
                              <td className="py-3 px-4 text-xs font-mono text-slate-600">
                                {p.powered_by_rovan !== false ? (
                                  <span className="text-blue-700">ROVAN ON</span>
                                ) : (
                                  <span className="text-slate-400">ROVAN OFF</span>
                                )}
                              </td>
                              <td className={`py-3 px-4 text-xs font-semibold capitalize ${statusColor}`}>
                                {p.status}
                              </td>
                              <td className="py-3 px-4">
                                <div className="flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    disabled={busyId === p.id}
                                    onClick={() => handleToggleRun(p)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
                                  >
                                    {p.status === "running" ? (
                                      <>
                                        <Square className="w-3 h-3" />
                                        Stop
                                      </>
                                    ) : (
                                      <>
                                        <Play className="w-3 h-3" />
                                        Start
                                      </>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyId === p.id}
                                    onClick={() => handleRestart(p)}
                                    className="p-1.5 text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-100 border border-slate-200 rounded-md disabled:opacity-50"
                                    title="Restart"
                                  >
                                    <RotateCw className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setSelectedProjectId(p.id)}
                                    className="px-2.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0"
                                  >
                                    Manage
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          ) : view === "domains" ? (
            <DomainsSearchView
              projects={projects}
              onSelectProject={(id) => setSelectedProjectId(id)}
            />
          ) : view === "cloud" ? (
            <CloudSettingsView
              cloudStatus={cloudStatus}
              firestoreOverview={firestoreOverview}
              firestoreStatusText={firestoreStatusText}
              onRefreshCloud={async (force) => {
                await refreshData(Boolean(force));
              }}
              onSyncFirestore={handleFullSync}
              onCreateBackupRecord={async () => {
                if (!user) return;
                await recordBackupInFirestore(user.uid, `Manual snapshot`, {
                  websiteCount: projects.length,
                  domainCount: firestoreOverview?.domainsCount ?? 0,
                  deploymentCount: overview?.deployments.length ?? 0,
                });
                const fsSnap = await fetchFirestoreOverview(user.uid);
                setFirestoreOverview(fsSnap);
              }}
              onSettingsSaved={async (updated) => {
                if (user) {
                  await upsertOperationalSettingsInFirestore(user.uid, updated);
                  const fsSnap = await fetchFirestoreOverview(user.uid);
                  setFirestoreOverview(fsSnap);
                }
                await refreshData();
              }}
              onRestored={async () => {
                await refreshData();
                await handleFullSync();
              }}
            />
          ) : view === "deployments" ? (
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Recent Deployments</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Deployment log across all hosted websites and applications.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => refreshData()}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                >
                  Refresh
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                      <th className="py-2.5 px-4">ID</th>
                      <th className="py-2.5 px-4">Project</th>
                      <th className="py-2.5 px-4">Source</th>
                      <th className="py-2.5 px-4">Runtime</th>
                      <th className="py-2.5 px-4">Port</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {(overview?.deployments ?? []).map((d) => (
                      <tr key={d.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">
                          #{d.id}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-900">{d.slug}</td>
                        <td className="py-2.5 px-4 text-slate-600">{d.source}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-700">{d.runtime}</td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                          {d.port ? `:${d.port}` : "—"}
                        </td>
                        <td
                          className={`py-2.5 px-4 font-semibold capitalize ${
                            d.status === "success" ? "text-emerald-700" : "text-red-700"
                          }`}
                        >
                          {d.status}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">
                          {new Date(d.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : (
            <div className="space-y-6">
              <div className="px-4 py-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-600">
                Metrics below reflect the <strong className="text-slate-900">local sandbox container</strong> runtime (OS telemetry), not Google Cloud provider billing metrics.
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>Container CPU Load</span>
                    <Server className="w-4 h-4 text-slate-400" />
                  </div>
                  <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {overview ? `${overview.metrics.cpu_percent}%` : "—"}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>Container Memory</span>
                    <Activity className="w-4 h-4 text-slate-400" />
                  </div>
                  <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {overview
                      ? `${overview.metrics.ram_used_mb} / ${overview.metrics.ram_total_mb} MB`
                      : "—"}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>Container Disk Space</span>
                    <HardDrive className="w-4 h-4 text-slate-400" />
                  </div>
                  <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {overview
                      ? `${overview.metrics.disk_used_gb} / ${overview.metrics.disk_total_gb} GB`
                      : "—"}
                  </div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">Recent Logs by Site</h2>
                  <button
                    type="button"
                    onClick={() => api.getAllLogs().then((res) => setAllLogs(res.logs))}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                  >
                    Refresh
                  </button>
                </div>
                <div className="divide-y divide-slate-200">
                  {allLogs.length === 0 ? (
                    <p className="p-6 text-xs text-slate-500">No logs available yet.</p>
                  ) : (
                    allLogs.map((entry) => (
                      <div key={entry.slug} className="p-4 space-y-2">
                        <div className="text-xs font-mono font-semibold text-slate-800">
                          {entry.slug}
                        </div>
                        <pre className="p-3 bg-slate-950 text-slate-100 rounded-md text-xs font-mono overflow-x-auto max-h-48">
                          {entry.lines.join("\n") || "(empty)"}
                        </pre>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      <DeployModal
        open={deployOpen}
        initialPayload={droppedPayload}
        onClose={() => {
          setDeployOpen(false);
          setDroppedPayload(null);
        }}
        onDeployed={(project) => {
          setDroppedPayload(null);
          refreshData();
          handleFullSync().catch(() => {});
          setSelectedProjectId(project.id);
        }}
      />
    </div>
  );
}

export function App() {
  return (
    <DashboardErrorBoundary>
      <DashboardShell />
    </DashboardErrorBoundary>
  );
}

export default App;

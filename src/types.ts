export type RuntimeType = "static" | "node" | "python";
export type ProjectStatus = "running" | "stopped" | "deploying" | "error";
export type DeploymentTarget = "local-sandbox" | "firebase-hosting" | "cloud-run";

export interface Project {
  id: number;
  name: string;
  slug: string;
  source: "upload" | "git" | "template";
  source_url: string | null;
  runtime: RuntimeType;
  deployment_target: DeploymentTarget;
  entry: string | null;
  static_dir: string | null;
  deploy_path: string;
  storage_uri: string | null;
  live_url: string;
  cloud_live_url?: string | null;
  status: ProjectStatus;
  port: number | null;
  pid: number | null;
  env_vars: Record<string, string>;
  auto_start: boolean;
  public_indexable: boolean;
  seo_description: string;
  powered_by_rovan: boolean;
  max_instances: number;
  cpu_limit: string;
  memory_limit: string;
  has_local_files: boolean;
  has_preserved_archive: boolean;
  storage_scope: "temporary-container" | "cloud-storage";
  restart_count: number;
  last_deployed_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface DomainItem {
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

export interface DnsSnapshot {
  a: string[];
  aaaa: string[];
  cname: string[];
  ns: string[];
  txt: string[];
  error: string | null;
}

export interface DomainLookupResult {
  domain: string;
  valid: boolean;
  dns: DnsSnapshot;
  rdap: {
    status: "registered" | "available" | "unknown";
    registrar: string | null;
    nameservers: string[];
    events: Array<{ action: string; date: string }>;
    rdapStatuses: string[];
    source: string;
  };
  pointsToThisServer: boolean;
  targetHost: string;
  checkedAt: string;
}

export interface DomainVerifyResponse {
  project_id: number;
  domain: DomainItem;
  verification: {
    verified: boolean;
    message: string;
    dns: DnsSnapshot;
    targetHost: string;
    checkedAt: string;
  };
}

export interface DirectoryResponse {
  origin: string;
  total_domains: number;
  verified_domains: number;
  sites: Array<{
    id: number;
    name: string;
    slug: string;
    runtime: RuntimeType;
    description: string;
    public_url: string;
    domains: Array<{ domain: string; verified: boolean }>;
    updated_at: string;
  }>;
}

export interface HostInfo {
  origin: string;
  hostname: string;
  rovan_root_domain: string;
  wildcard_routing_ready: boolean;
  routing_note: string;
  sitemap_url: string;
  robots_url: string;
}

export interface DeploymentItem {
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

export interface FileEntry {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
}

export interface CloudDeploymentPlan {
  projectSlug: string;
  runtime: RuntimeType;
  recommendedTarget: "firebase-hosting" | "cloud-run";
  status: "GCP BILLING / IAM REQUIRED" | "CONFIGURED";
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

export interface ProjectDetails extends Project {
  domains: DomainItem[];
  deployments: DeploymentItem[];
  files: FileEntry[];
  logs: string[];
  cloud_plan?: CloudDeploymentPlan;
}

export interface HostMetrics {
  metric_scope?: string;
  cpu_percent: number;
  ram_used_percent: number;
  ram_used_mb: number;
  ram_total_mb: number;
  disk_used_percent: number;
  disk_used_gb: number;
  disk_total_gb: number;
  deployments_bytes?: number;
  data_bytes?: number;
  archives_bytes?: number;
  archive_count?: number;
  active_processes?: number;
}

export interface OverviewResponse {
  total_websites: number;
  running: number;
  stopped: number;
  error: number;
  metrics: HostMetrics;
  deployments: DeploymentItem[];
}

export interface OperationalSettings {
  rovanRootDomain: string;
  gcpProjectId?: string;
  gcsBucket?: string;
  gcpRegion?: string;
  customerRuntimeServiceAccount?: string;
  maxUploadMb: number;
  maxConcurrentDeploys: number;
  defaultMaxInstances: number;
  defaultCpuLimit: string;
  defaultMemoryLimit: string;
  logRetentionDays: number;
  storageLifecycleDays: number;
  updatedAt?: string;
}

export interface CloudAdapterStatus {
  provider: "cloud-storage" | "cloud-build" | "cloud-run" | "firebase-hosting";
  label: string;
  projectId: string;
  region: string;
  status: "GCP BILLING / IAM REQUIRED" | "CONFIGURED";
  httpCode: number | null;
  detail: string;
  requirements: string[];
  checkedAt: string;
}

export interface CloudStatusResponse {
  project_id: string;
  firestore_database_id: string;
  storage_bucket: string;
  region: string;
  admin_email: string;
  iap_configured: boolean;
  operational_settings: OperationalSettings;
  active_deploys: number;
  usage: HostMetrics;
  adapters: CloudAdapterStatus[];
  billing_notice: string;
}

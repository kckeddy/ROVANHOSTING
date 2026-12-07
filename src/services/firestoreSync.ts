import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { db, handleFirestoreError, OperationType } from "../firebase";
import type {
  DeploymentItem,
  DomainItem,
  OperationalSettings,
  Project,
} from "../types";

export interface FirestoreWebsiteDoc {
  id: string;
  legacyId?: number;
  name: string;
  slug: string;
  source: "upload" | "git" | "template";
  sourceUrl?: string;
  runtime: "static" | "node" | "python";
  deploymentTarget: "local-sandbox" | "firebase-hosting" | "cloud-run";
  entry?: string;
  staticDir?: string;
  deployPath?: string;
  storageUri?: string;
  liveUrl?: string;
  status: "running" | "stopped" | "deploying" | "error";
  envVars?: Record<string, string>;
  autoStart?: boolean;
  publicIndexable?: boolean;
  seoDescription?: string;
  poweredByRovan: boolean;
  maxInstances?: number;
  cpuLimit?: string;
  memoryLimit?: string;
  restartCount?: number;
  lastDeployedAt?: string;
  lastError?: string;
  ownerUid: string;
}

export interface FirestoreBackupDoc {
  id: string;
  label: string;
  websiteCount: number;
  domainCount: number;
  deploymentCount: number;
  createdAt?: unknown;
}

export interface FirestoreOverviewSnapshot {
  websites: FirestoreWebsiteDoc[];
  deploymentsCount: number;
  domainsCount: number;
  backups: FirestoreBackupDoc[];
  settings: OperationalSettings | null;
}

function websiteDocId(slug: string): string {
  return `site-${slug.replace(/[^a-zA-Z0-9_-]/g, "-")}`.slice(0, 120);
}

function deploymentDocId(id: number): string {
  return `dep-${id}`;
}

function domainDocId(domain: string): string {
  return `dom-${domain.replace(/[^a-zA-Z0-9_-]/g, "-")}`.slice(0, 120);
}

function cleanStr(val: string | null | undefined, maxLen: number): string | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

export async function ensureAdminDocument(uid: string, email: string): Promise<void> {
  const path = `admins/${uid}`;
  try {
    const ref = doc(db, "admins", uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        email,
        role: "admin",
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function upsertWebsiteInFirestore(
  uid: string,
  project: Project
): Promise<void> {
  const docId = websiteDocId(project.slug);
  const path = `websites/${docId}`;
  try {
    const ref = doc(db, "websites", docId);
    const existing = await getDoc(ref);
    if (!existing.exists()) {
      const payload: Record<string, unknown> = {
        legacyId: project.id,
        name: project.name.slice(0, 120),
        slug: project.slug.slice(0, 48),
        source: project.source,
        runtime: project.runtime,
        deploymentTarget: project.deployment_target || "local-sandbox",
        status: project.status,
        envVars: project.env_vars || {},
        autoStart: Boolean(project.auto_start),
        publicIndexable: project.public_indexable !== false,
        seoDescription: (project.seo_description || "").slice(0, 300),
        poweredByRovan: project.powered_by_rovan !== false,
        maxInstances: project.max_instances ?? 2,
        cpuLimit: (project.cpu_limit || "0.5").slice(0, 20),
        memoryLimit: (project.memory_limit || "256Mi").slice(0, 20),
        restartCount: project.restart_count ?? 0,
        ownerUid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const optStr: Array<[string, string | null | undefined, number]> = [
        ["sourceUrl", project.source_url, 500],
        ["entry", project.entry, 120],
        ["staticDir", project.static_dir, 120],
        ["deployPath", project.deploy_path, 240],
        ["storageUri", project.storage_uri, 400],
        ["liveUrl", project.cloud_live_url || project.live_url, 400],
        ["lastDeployedAt", project.last_deployed_at, 64],
        ["lastError", project.last_error, 1000],
      ];
      for (const [k, v, max] of optStr) {
        const cleaned = cleanStr(v, max);
        if (cleaned !== undefined) payload[k] = cleaned;
      }
      await setDoc(ref, payload);
      return;
    }

    // Update deployment/runtime state branch
    const deployPatch: Record<string, unknown> = {
      source: project.source,
      runtime: project.runtime,
      deploymentTarget: project.deployment_target || "local-sandbox",
      status: project.status,
      restartCount: project.restart_count ?? 0,
      updatedAt: serverTimestamp(),
    };
    const deployOpt: Array<[string, string | null | undefined, number]> = [
      ["sourceUrl", project.source_url, 500],
      ["entry", project.entry, 120],
      ["staticDir", project.static_dir, 120],
      ["deployPath", project.deploy_path, 240],
      ["storageUri", project.storage_uri, 400],
      ["liveUrl", project.cloud_live_url || project.live_url, 400],
      ["lastDeployedAt", project.last_deployed_at, 64],
      ["lastError", project.last_error, 1000],
    ];
    for (const [k, v, max] of deployOpt) {
      const cleaned = cleanStr(v, max);
      if (cleaned !== undefined) deployPatch[k] = cleaned;
    }
    await updateDoc(ref, deployPatch);

    // Update branding/SEO branch
    await updateDoc(ref, {
      name: project.name.slice(0, 120),
      publicIndexable: project.public_indexable !== false,
      seoDescription: (project.seo_description || "").slice(0, 300),
      poweredByRovan: project.powered_by_rovan !== false,
      updatedAt: serverTimestamp(),
    });

    // Update resource limits & envVars branch
    await updateDoc(ref, {
      envVars: project.env_vars || {},
      autoStart: Boolean(project.auto_start),
      maxInstances: project.max_instances ?? 2,
      cpuLimit: (project.cpu_limit || "0.5").slice(0, 20),
      memoryLimit: (project.memory_limit || "256Mi").slice(0, 20),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteWebsiteInFirestore(slug: string): Promise<void> {
  const docId = websiteDocId(slug);
  const path = `websites/${docId}`;
  try {
    await deleteDoc(doc(db, "websites", docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertDeploymentInFirestore(
  uid: string,
  dep: DeploymentItem
): Promise<void> {
  const docId = deploymentDocId(dep.id);
  const path = `deployments/${docId}`;
  try {
    const ref = doc(db, "deployments", docId);
    const snap = await getDoc(ref);
    if (snap.exists()) return;
    const payload: Record<string, unknown> = {
      legacyId: dep.id,
      websiteId: websiteDocId(dep.slug),
      slug: dep.slug.slice(0, 48),
      source: (dep.source || "upload").slice(0, 32),
      status: dep.status,
      runtime: dep.runtime,
      ownerUid: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const opt: Array<[string, string | null | undefined, number]> = [
      ["sourceUrl", dep.sourceUrl, 500],
      ["entry", dep.entry, 120],
      ["storageUri", dep.storageUri, 400],
      ["errorMessage", dep.errorMessage, 1000],
    ];
    for (const [k, v, max] of opt) {
      const cleaned = cleanStr(v, max);
      if (cleaned !== undefined) payload[k] = cleaned;
    }
    await setDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function upsertDomainInFirestore(
  uid: string,
  projectSlug: string,
  dom: DomainItem
): Promise<void> {
  const docId = domainDocId(dom.domain);
  const path = `domains/${docId}`;
  try {
    const ref = doc(db, "domains", docId);
    const snap = await getDoc(ref);
    const websiteId = websiteDocId(projectSlug);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        websiteId,
        domain: dom.domain.slice(0, 253),
        domainType: dom.domainType || "custom",
        sslEnabled: Boolean(dom.sslEnabled),
        verificationToken: dom.verificationToken.slice(0, 120),
        verified: Boolean(dom.verified),
        routingProvider: dom.routingProvider || "origin-host",
        ownerUid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const verifiedAt = cleanStr(dom.verifiedAt, 64);
      if (verifiedAt) payload.verifiedAt = verifiedAt;
      const lastMsg = cleanStr(dom.lastCheckMessage, 500);
      if (lastMsg) payload.lastCheckMessage = lastMsg;
      await setDoc(ref, payload);
      return;
    }

    const data = snap.data();
    if (data.websiteId !== websiteId) {
      await updateDoc(ref, {
        websiteId,
        updatedAt: serverTimestamp(),
      });
    }
    const patch: Record<string, unknown> = {
      sslEnabled: Boolean(dom.sslEnabled),
      verified: Boolean(dom.verified),
      routingProvider: dom.routingProvider || "origin-host",
      updatedAt: serverTimestamp(),
    };
    const verifiedAt = cleanStr(dom.verifiedAt, 64);
    if (verifiedAt) patch.verifiedAt = verifiedAt;
    const lastMsg = cleanStr(dom.lastCheckMessage, 500);
    if (lastMsg) patch.lastCheckMessage = lastMsg;
    await updateDoc(ref, patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteDomainInFirestore(domain: string): Promise<void> {
  const docId = domainDocId(domain);
  const path = `domains/${docId}`;
  try {
    await deleteDoc(doc(db, "domains", docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertOperationalSettingsInFirestore(
  uid: string,
  op: OperationalSettings
): Promise<void> {
  const path = "settings/platform";
  try {
    const ref = doc(db, "settings", "platform");
    const snap = await getDoc(ref);
    const payload: Record<string, unknown> = {
      rovanRootDomain: (op.rovanRootDomain || "").slice(0, 253),
      gcpProjectId: (op.gcpProjectId || "").slice(0, 120),
      gcsBucket: (op.gcsBucket || "").slice(0, 120),
      gcpRegion: (op.gcpRegion || "europe-west2").slice(0, 40),
      customerRuntimeServiceAccount: (op.customerRuntimeServiceAccount || "").slice(0, 250),
      maxUploadMb: op.maxUploadMb,
      maxConcurrentDeploys: op.maxConcurrentDeploys,
      defaultMaxInstances: op.defaultMaxInstances,
      defaultCpuLimit: op.defaultCpuLimit.slice(0, 20),
      defaultMemoryLimit: op.defaultMemoryLimit.slice(0, 20),
      logRetentionDays: op.logRetentionDays,
      storageLifecycleDays: op.storageLifecycleDays,
      updatedAt: serverTimestamp(),
    };
    if (!snap.exists()) {
      await setDoc(ref, {
        ...payload,
        ownerUid: uid,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, payload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function recordBackupInFirestore(
  uid: string,
  label: string,
  counts: { websiteCount: number; domainCount: number; deploymentCount: number }
): Promise<void> {
  const id = `bkp-${Date.now()}`;
  const path = `backups/${id}`;
  try {
    await setDoc(doc(db, "backups", id), {
      label: label.slice(0, 120),
      websiteCount: counts.websiteCount,
      domainCount: counts.domainCount,
      deploymentCount: counts.deploymentCount,
      ownerUid: uid,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fetchFirestoreOverview(
  uid: string
): Promise<FirestoreOverviewSnapshot> {
  try {
    const websitesQ = query(
      collection(db, "websites"),
      where("ownerUid", "==", uid)
    );
    const deploymentsQ = query(
      collection(db, "deployments"),
      where("ownerUid", "==", uid)
    );
    const domainsQ = query(
      collection(db, "domains"),
      where("ownerUid", "==", uid)
    );
    const backupsQ = query(
      collection(db, "backups"),
      where("ownerUid", "==", uid)
    );

    const [webSnap, depSnap, domSnap, bkpSnap, settingsSnap] = await Promise.all([
      getDocs(websitesQ),
      getDocs(deploymentsQ),
      getDocs(domainsQ),
      getDocs(backupsQ),
      getDoc(doc(db, "settings", "platform")).catch(() => null),
    ]);

    const websites: FirestoreWebsiteDoc[] = webSnap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<FirestoreWebsiteDoc, "id">),
    }));

    const backups: FirestoreBackupDoc[] = bkpSnap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<FirestoreBackupDoc, "id">),
    }));

    const settingsData = settingsSnap?.exists()
      ? (settingsSnap.data() as OperationalSettings)
      : null;

    return {
      websites,
      deploymentsCount: depSnap.size,
      domainsCount: domSnap.size,
      backups,
      settings: settingsData,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, "websites");
  }
}

export async function migrateAllToFirestore(
  uid: string,
  projects: Project[],
  deployments: DeploymentItem[],
  domainsByProject: Array<{ slug: string; domain: DomainItem }>,
  opSettings: OperationalSettings
): Promise<{
  websitesSynced: number;
  deploymentsSynced: number;
  domainsSynced: number;
}> {
  for (const p of projects) {
    await upsertWebsiteInFirestore(uid, p);
  }
  for (const d of deployments.slice(0, 30)) {
    await upsertDeploymentInFirestore(uid, d);
  }
  for (const item of domainsByProject) {
    await upsertDomainInFirestore(uid, item.slug, item.domain);
  }
  await upsertOperationalSettingsInFirestore(uid, opSettings);

  return {
    websitesSynced: projects.length,
    deploymentsSynced: Math.min(deployments.length, 30),
    domainsSynced: domainsByProject.length,
  };
}

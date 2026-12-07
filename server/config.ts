import "dotenv/config";
import fs from "node:fs";
import path from "node:path";

export const ROOT_DIR = process.cwd();
export const DATA_DIR = path.join(ROOT_DIR, "data");
export const DEPLOYMENTS_DIR = path.join(ROOT_DIR, "deployments");
export const LOGS_DIR = path.join(DATA_DIR, "logs");
export const ARCHIVES_DIR = path.join(DATA_DIR, "archives");
export const BACKUPS_DIR = path.join(DATA_DIR, "backups");
export const STORE_FILE = path.join(DATA_DIR, "store.json");

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  const cfgPath = path.join(ROOT_DIR, "firebase-applet-config.json");
  if (!fs.existsSync(cfgPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(cfgPath, "utf-8")) as FirebaseAppletConfig;
  } catch {
    return {};
  }
}

const firebaseCfg = loadFirebaseAppletConfig();

export const settings = {
  HOST: process.env.HOST || "0.0.0.0",
  PORT: Number(process.env.PORT || 3000),
  PUBLIC_APP_URL: (process.env.PUBLIC_APP_URL || "").replace(/\/+$/, ""),
  ADMIN_EMAIL: (process.env.ADMIN_EMAIL || "kckeddy01@gmail.com").trim().toLowerCase(),
  FIREBASE_PROJECT_ID: (
    process.env.FIREBASE_PROJECT_ID ||
    firebaseCfg.projectId ||
    ""
  ).trim(),
  GCP_PROJECT_ID: (
    process.env.GCP_PROJECT_ID ||
    process.env.FIREBASE_PROJECT_ID ||
    firebaseCfg.projectId ||
    ""
  ).trim(),
  FIRESTORE_DATABASE_ID: (firebaseCfg.firestoreDatabaseId || "").trim(),
  STORAGE_BUCKET: (
    process.env.GCS_BUCKET ||
    firebaseCfg.storageBucket ||
    ""
  ).trim(),
  ROVAN_ROOT_DOMAIN: (process.env.ROVAN_ROOT_DOMAIN || "").trim().toLowerCase(),
  GCP_REGION: (process.env.GCP_REGION || "europe-west2").trim(),
  ARTIFACT_REGISTRY_REPO: (process.env.ARTIFACT_REGISTRY_REPO || "rovan-apps").trim(),
  CUSTOMER_RUNTIME_SA: (process.env.CUSTOMER_RUNTIME_SA || "").trim(),
  IAP_AUDIENCE: (process.env.IAP_AUDIENCE || "").trim(),
  ROVAN_DASHBOARD_ORIGINS: (process.env.ROVAN_DASHBOARD_ORIGINS || "").trim(),
};

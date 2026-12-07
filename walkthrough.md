# ROVAN Hosting — Option B Security & Production-Readiness Walkthrough

## Security Summary

### Reviewed Scope
- Control-plane HTTP server & CORS configuration (`server.ts`, `server/config.ts`)
- Single-administrator authentication & token verification (`server/auth.ts`, `src/firebase.ts`)
- Hosting runtime, archive extraction, Git cloning, file manager & reverse proxy (`server/engine.ts`)
- Google Cloud deployment engine & infrastructure adapters (`server/cloud/deployer.ts`, `server/cloud/adapters.ts`, `server/routes/cloud.ts`, `server/routes/projects.ts`)
- Domain management & DNS/RDAP lookups (`server/domains.ts`, `server/routes/domains.ts`)
- Firestore persistence, schema blueprint, security rules & frontend views (`firestore.rules`, `firestore.rules.test.ts`, `firebase-blueprint.json`, `src/services/firestoreSync.ts`, `src/App.tsx`, `src/components/*.tsx`, `Dockerfile`, `.env.example`)

### Vulnerabilities & Production-Readiness Gaps Resolved
1. **Cross-Origin Admin API Exposure to Hosted Customer Apps**: Removed the wildcard `*.run.app` origin allowance in `server.ts` (`buildAdminCorsMiddleware`), restricting credentialed/Bearer admin CORS strictly to explicitly configured dashboard hosts (`localhost:3000`, `127.0.0.1:3000`, `NG_ALLOWED_HOSTS`, `PUBLIC_APP_URL`, `APP_URL`, `ROVAN_DASHBOARD_ORIGINS`, `aistudio.google.com`, `*.corp.google.com`). Customer apps hosted on Cloud Run (`*.run.app`) can no longer issue cross-origin requests to the admin API.
2. **Customer Cloud Run Identity Privilege Escalation Prevention**: Updated `server/cloud/deployer.ts` (`validateCustomerRuntimeSa`) to require a dedicated, isolated customer runtime service account (`CUSTOMER_RUNTIME_SA`) before deploying dynamic containers and explicitly reject default Compute Engine service accounts (`*-compute@developer.gserviceaccount.com`).
3. **Silent Cloud Build Timeout Fallthrough**: Fixed `deployDynamicToCloudRun` in `server/cloud/deployer.ts` so exceeding the 300-second build polling window throws an error immediately rather than falling through to deploy an unbuilt container image.
4. **Artifact Registry Migration & Shell-Free Uvicorn Entrypoint**: Updated Cloud Build / Cloud Run image targets from deprecated `gcr.io` to Artifact Registry (`${region}-docker.pkg.dev/${projectId}/${artifactRepo}/${serviceName}:${ts}`) and replaced `sh -c` uvicorn wrappers in generated Dockerfiles with direct module-validated `python3 -c` execution.
5. **Reserved Runtime Env Var Override & GCS Lifecycle Preservation**: Filtered reserved Cloud Run / ROVAN environment variables (`PORT`, `HOST`, `ROVAN_POWERED_BY`, `K_SERVICE`, `K_REVISION`, `K_CONFIGURATION`) in both `PUT /api/projects/:pid/env` and `sanitizeCloudRunEnvVars()`, and updated `ensureGcsLifecycleRule()` to read and merge existing bucket lifecycle rules instead of overwriting unrelated rules.
6. **Cloud Deployment Concurrency, Loop Protection & Rollback Snapshots**: Added `activeDeployCount` concurrency caps, a per-project in-flight lock (`409`), a 15-second cooldown (`429`), failed deployment error logging (`recordDeployment`), and pre-deploy revision/release snapshotting (`previousRevision`) in `server/routes/projects.ts` and `server/cloud/deployer.ts`.
7. **Host Environment Leakage, Git SSRF & ZIP Symlink Hardening**: Sanitized child-process environments in `server/engine.ts` (`buildSanitizedChildEnv`) so host `process.env` is not passed to untrusted customer installs/processes; restricted Git clones to public `https://` hosts blocking loopback/private/metadata IPs (`169.254.169.254`, RFC1918, `localhost`); rejected ZIP symlinks and >250 MB uncompressed archives; and added `fs.realpathSync` containment checks on static file serving and file reads.

### Safeguards Verified
- Administrative endpoints fail closed (`401` on missing/forged Firebase ID tokens; `403` for non-admin emails or unverified email claims; `kckeddy01@gmail.com` allowlisted via `requireAdminAuth` and optional Cloud IAP ES256 JWT assertion).
- Public customer routes (`/sites/:slug/`, `/robots.txt`, `/sitemap.xml`, `/api/health`) remain accessible without sign-in, while `Powered by ROVAN` injects non-destructively at HTTP response time when enabled and is cleanly omitted when disabled.
- Existing local websites (`portfolio-demo`, `notes-service`), archives, and `data/store.json` remain intact.

---

## PoC Verification

### 1. Live Server Auth, Public Isolation & CORS Checks (`127.0.0.1:3000`)
- Verified `GET /sites/portfolio-demo/` returns `HTTP 200` with `#rovan-powered-emblem` present.
- Verified `GET /api/projects` without token returns `HTTP 401`; `GET /api/cloud/status` with forged `Bearer forged.jwt.token` returns `HTTP 401`; `POST /api/projects/1/cloud-deploy` without token returns `HTTP 401`.
- Verified `OPTIONS /api/projects` with rogue `Origin: https://rovan-app-customer-evil.a.run.app` omits `Access-Control-Allow-Origin`, while `Origin: http://localhost:3000` is allowed.

### 2. Cloud Deployer, Runtime Isolation & Ingestion Regression Suite
- Verified `validateCustomerRuntimeSa` rejects empty strings and `*-compute@developer.gserviceaccount.com`, and accepts a dedicated runtime service account.
- Verified `sanitizeCloudRunEnvVars` strips `PORT`, `HOST`, `ROVAN_POWERED_BY`, `K_SERVICE`, and invalid keys while preserving customer keys such as `APP_TITLE`.
- Verified `mergeGcsLifecycleRules` preserves existing bucket rules (e.g., `backups/`) when updating `cloudbuild-sources/` retention.
- Verified `validateSafeGitUrl` blocks `http://169.254.169.254/latest/meta-data/`, `https://169.254.169.254/latest/meta-data/`, `https://127.0.0.1/repo.git`, `https://localhost/repo.git`, `ssh://`, and `ext::` URLs while permitting public `https://` repositories.
- Verified `deployZipArchive` rejects ZIP entries carrying Unix symlink mode bits (`Symbolic link entry rejected`).
- Verified live GCP adapter probing (`inspectCloudAdapters(true)`) against `gen-lang-client-0764377524` honestly reports `GCP BILLING / IAM REQUIRED` (`404` GCS bucket missing, `403` Cloud Build/Firebase Hosting billing/permission missing, `403` Cloud Run API disabled) without claiming readiness.

### 3. Firestore Security Rules Verification
- Live Firestore REST API requests against `gen-lang-client-0764377524` database `ai-studio-rovanhosting-dcaf184d-e69b-4eb7-af37-4a6e11e616c9` returned `HTTP 403` on unauthenticated `GET`, `LIST`, and `PATCH` across `websites`, `deployments`, `domains`, `settings`, `backups`, and `admins`.
- `npx eslint firestore.rules` exited `0`.
- Attempted `npx firebase emulators:exec --only firestore` inside the AI Studio container; exited with `Error: Could not spawn java -version` because no Java JDK/JRE is installed in this sandbox runtime (the 12-case suite in `firestore.rules.test.ts` requires Java 17+ to run locally or in CI).

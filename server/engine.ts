import { ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Request, Response } from "express";
import { injectPoweredByRovan } from "./branding.js";
import { ARCHIVES_DIR, DATA_DIR, DEPLOYMENTS_DIR, LOGS_DIR } from "./config.js";
import {
  appendLog,
  createProjectRecord,
  getAllProjects,
  getProjectById,
  hasAnyDataFile,
  nowIso,
  ProjectRecord,
  recordDeployment,
  RuntimeType,
  uniqueSlug,
  updateProjectRecord,
} from "./store.js";

const execFileAsync = promisify(execFile);

const activeProcesses = new Map<number, ChildProcess>();

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".xml": "application/xml",
  ".wasm": "application/wasm",
  ".map": "application/json",
};

export function validateSlug(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug);
}

export function getProjectDir(slug: string): string {
  if (!validateSlug(slug)) {
    throw new Error("Invalid project slug");
  }
  const resolved = path.resolve(DEPLOYMENTS_DIR, slug);
  const base = path.resolve(DEPLOYMENTS_DIR);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error("Invalid project path");
  }
  return resolved;
}

function buildSanitizedChildEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const safeKeys = [
    "PATH",
    "HOME",
    "TMPDIR",
    "TEMP",
    "LANG",
    "LC_ALL",
    "TZ",
    "SSL_CERT_FILE",
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of safeKeys) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  return { ...env, ...extra };
}

export function resolveSafeFilePath(slug: string, relPath: string): string {
  const projectDir = getProjectDir(slug);
  const cleanRel = relPath.replace(/^[/\\]+/, "").replace(/\\/g, "/");
  if (!cleanRel || cleanRel.includes("\0") || cleanRel.split("/").includes("..")) {
    throw new Error("Invalid file path");
  }
  const resolved = path.resolve(projectDir, cleanRel);
  if (resolved !== projectDir && !resolved.startsWith(projectDir + path.sep)) {
    throw new Error("Path traversal detected");
  }
  if (fs.existsSync(projectDir) && fs.existsSync(resolved)) {
    const realProjectDir = fs.realpathSync(projectDir);
    const realResolved = fs.realpathSync(resolved);
    if (
      realResolved !== realProjectDir &&
      !realResolved.startsWith(realProjectDir + path.sep)
    ) {
      throw new Error("Symlink path escape detected");
    }
  }
  return resolved;
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", () => resolve(false));
    srv.listen({ port, host: "127.0.0.1" }, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function allocateFreePort(): Promise<number> {
  const usedPorts = new Set(
    getAllProjects()
      .map((p) => p.port)
      .filter((p): p is number => typeof p === "number")
  );
  for (let port = 4100; port < 4900; port++) {
    if (!usedPorts.has(port) && (await isPortFree(port))) {
      return port;
    }
  }
  throw new Error("No free local ports available");
}

function waitForPortOpen(port: number, timeoutMs = 6000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      const socket = net.connect({ port, host: "127.0.0.1" });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() < deadline) {
          setTimeout(attempt, 150);
        } else {
          resolve(false);
        }
      });
    };
    attempt();
  });
}

function runCommandLogged(
  slug: string,
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 180_000
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: buildSanitizedChildEnv({ CI: "true" }),
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      reject(new Error(`Command timed out: ${cmd} ${args.join(" ")}`));
    }, timeoutMs);

    const logChunk = (prefix: string) => (chunk: Buffer) => {
      for (const line of chunk.toString("utf-8").split(/\r?\n/)) {
        if (line.trim()) appendLog(slug, `${prefix}${line}`);
      }
    };

    child.stdout?.on("data", logChunk(""));
    child.stderr?.on("data", logChunk(""));

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${cmd} ${args.join(" ")} exited with code ${code ?? "null"}`));
      }
    });
  });
}

function flattenSingleTopDir(projectDir: string): void {
  const entries = fs
    .readdirSync(projectDir, { withFileTypes: true })
    .filter((e) => e.name !== "__MACOSX" && e.name !== ".DS_Store");
  if (entries.length === 1 && entries[0].isDirectory()) {
    const innerDir = path.join(projectDir, entries[0].name);
    for (const child of fs.readdirSync(innerDir)) {
      fs.renameSync(path.join(innerDir, child), path.join(projectDir, child));
    }
    fs.rmdirSync(innerDir);
  }
}

function clearDirectory(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const item of fs.readdirSync(dir)) {
    fs.rmSync(path.join(dir, item), { recursive: true, force: true });
  }
}

export function getArchiveFilePath(slug: string): string {
  if (!validateSlug(slug)) {
    throw new Error("Invalid project slug");
  }
  const resolved = path.resolve(ARCHIVES_DIR, `${slug}-latest.zip`);
  const base = path.resolve(ARCHIVES_DIR);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error("Invalid archive path");
  }
  return resolved;
}

export function preserveZipArchive(slug: string, zipBuffer: Buffer): string {
  fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
  const archiveFile = getArchiveFilePath(slug);
  fs.writeFileSync(archiveFile, zipBuffer);
  return archiveFile;
}

export async function buildSiteZipArchive(slug: string): Promise<string> {
  const projectDir = getProjectDir(slug);
  if (!fs.existsSync(projectDir)) {
    throw new Error("Site files not found in temporary container storage");
  }
  fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
  const archiveFile = getArchiveFilePath(slug);
  const pyScript = `
import os, sys, zipfile
src_dir, out_zip = sys.argv[1], sys.argv[2]
skip_dirs = {'node_modules', '.git', '__MACOSX'}
with zipfile.ZipFile(out_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(src_dir):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for fname in files:
            full = os.path.join(root, fname)
            rel = os.path.relpath(full, src_dir)
            zf.write(full, rel)
`;
  await execFileAsync("python3", ["-c", pyScript, projectDir, archiveFile], {
    timeout: 60_000,
  });
  return archiveFile;
}

export async function deployZipArchive(slug: string, zipBuffer: Buffer): Promise<void> {
  const projectDir = getProjectDir(slug);
  fs.mkdirSync(projectDir, { recursive: true });

  const tmpZip = path.join(os.tmpdir(), `rovan_${slug}_${Date.now()}.zip`);
  fs.writeFileSync(tmpZip, zipBuffer);

  try {
    // Validate ZIP entries against symlinks, path traversal, and zip bombs before extracting
    const validatePy = `
import json, stat, sys, zipfile
zip_path = sys.argv[1]
max_uncompressed = 250 * 1024 * 1024
total_size = 0
entries = []
with zipfile.ZipFile(zip_path, 'r') as zf:
    for info in zf.infolist():
        name = info.filename
        if '\\x00' in name or name.startswith('/') or name.startswith('\\\\'):
            raise ValueError(f'Unsafe archive path rejected: {name}')
        parts = name.replace('\\\\', '/').split('/')
        if '..' in parts:
            raise ValueError(f'Path traversal archive entry rejected: {name}')
        mode = (info.external_attr >> 16) & 0o170000
        if stat.S_ISLNK(mode):
            raise ValueError(f'Symbolic link entry rejected: {name}')
        total_size += max(0, info.file_size)
        if total_size > max_uncompressed:
            raise ValueError('Archive uncompressed size exceeds 250 MB safety limit')
        entries.append(name)
print(json.dumps(len(entries)))
`;
    const validatedCountRaw = execFileSync("python3", ["-c", validatePy, tmpZip], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const entryCount = Number.parseInt(validatedCountRaw, 10) || 0;

    clearDirectory(projectDir);

    execFileSync("unzip", ["-q", "-o", tmpZip, "-d", projectDir], {
      stdio: "pipe",
    });

    const macosx = path.join(projectDir, "__MACOSX");
    if (fs.existsSync(macosx)) {
      fs.rmSync(macosx, { recursive: true, force: true });
    }
    flattenSingleTopDir(projectDir);
    preserveZipArchive(slug, zipBuffer);
    appendLog(slug, `Extracted ${entryCount} archive entries (original archive preserved locally)`);
  } finally {
    if (fs.existsSync(tmpZip)) {
      fs.rmSync(tmpZip, { force: true });
    }
  }
}

export interface UploadedFolderFile {
  relativePath: string;
  buffer: Buffer;
}

export function deployFolderFiles(slug: string, files: UploadedFolderFile[]): void {
  if (files.length === 0) {
    throw new Error("No files found in the uploaded folder");
  }

  const projectDir = getProjectDir(slug);
  fs.mkdirSync(projectDir, { recursive: true });
  clearDirectory(projectDir);

  // Normalize and strip a single shared root folder if all paths share one
  const normalized = files.map((f) => ({
    rel: f.relativePath.replace(/\\/g, "/").replace(/^\/+/, ""),
    buffer: f.buffer,
  }));

  const firstSegments = new Set(
    normalized.map((f) => (f.rel.includes("/") ? f.rel.split("/")[0] : ""))
  );
  const sharedRoot =
    firstSegments.size === 1 && !firstSegments.has("") ? Array.from(firstSegments)[0] : null;

  let written = 0;
  for (const item of normalized) {
    let rel = item.rel;
    if (sharedRoot && rel.startsWith(`${sharedRoot}/`)) {
      rel = rel.slice(sharedRoot.length + 1);
    }
    if (!rel) continue;
    const parts = rel.split("/");
    if (parts.includes("..")) {
      throw new Error(`Unsafe file path rejected: ${rel}`);
    }
    if (parts.includes(".git") || parts.includes("node_modules") || parts.includes("__MACOSX")) {
      continue;
    }
    const dest = resolveSafeFilePath(slug, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, item.buffer);
    written += 1;
  }

  if (written === 0) {
    throw new Error("No deployable files found in folder");
  }
  appendLog(slug, `Uploaded ${written} file(s) from project folder`);
}

function isPrivateOrMetadataIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, "");
  if (net.isIPv4(clean)) {
    const parts = clean.split(".").map((n) => Number.parseInt(n, 10));
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // cloud metadata / link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  const lower = clean.toLowerCase();
  if (lower === "::1" || lower === "::" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) {
    return true;
  }
  return false;
}

export async function validateSafeGitUrl(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith("-") || /^ext::/i.test(trimmed)) {
    throw new Error("Unsafe Git repository URL rejected");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid Git repository URL. Use an https:// repository URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only https:// Git repository URLs are permitted for security.");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".local")
  ) {
    throw new Error("Private or internal Git repository hosts are blocked.");
  }
  if (net.isIP(host)) {
    if (isPrivateOrMetadataIp(host)) {
      throw new Error("Private, loopback, or metadata IP Git URLs are blocked.");
    }
  } else {
    try {
      const addrs = await dns.lookup(host, { all: true });
      if (addrs.some((a) => isPrivateOrMetadataIp(a.address))) {
        throw new Error(`Git host ${host} resolves to a private or metadata IP address.`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("private or metadata IP")) {
        throw err;
      }
      // Allow git clone to surface standard DNS resolution failure if unresolvable
    }
  }
  return trimmed;
}

export async function deployGitRepo(slug: string, repoUrl: string): Promise<void> {
  const trimmed = await validateSafeGitUrl(repoUrl);

  const projectDir = getProjectDir(slug);
  if (fs.existsSync(projectDir)) {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(projectDir), { recursive: true });

  appendLog(slug, `Cloning repository ${trimmed}...`);
  await execFileAsync("git", ["clone", "--depth", "1", "--", trimmed, projectDir], {
    timeout: 120_000,
    env: buildSanitizedChildEnv({ GIT_TERMINAL_PROMPT: "0" }),
  });
  appendLog(slug, "Git clone completed");
}

export function deployTemplateFiles(
  slug: string,
  template: "static" | "node" | "python",
  projectName: string,
  customHtml?: string
): void {
  const projectDir = getProjectDir(slug);
  fs.mkdirSync(projectDir, { recursive: true });

  if (template === "static") {
    const html =
      customHtml?.trim() ||
      `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(projectName)}</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <main class="container">
    <p class="eyebrow">Hosted on Rovan</p>
    <h1>${escapeHtml(projectName)}</h1>
    <p class="lead">Your static site is live. Edit <code>index.html</code>, <code>styles.css</code>, or <code>app.js</code> directly from the dashboard.</p>
    <div class="card">
      <div class="row"><span>Slug</span><strong>${escapeHtml(slug)}</strong></div>
      <div class="row"><span>Client Time</span><strong id="clock">--:--:--</strong></div>
    </div>
  </main>
  <script src="./app.js"></script>
</body>
</html>`;

    fs.writeFileSync(path.join(projectDir, "index.html"), html, "utf-8");

    if (!customHtml?.trim()) {
      fs.writeFileSync(
        path.join(projectDir, "styles.css"),
        `* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: system-ui, -apple-system, sans-serif;
  background: #f8fafc;
  color: #0f172a;
  display: grid;
  place-items: center;
  min-height: 100vh;
  padding: 24px;
}
.container {
  max-width: 560px;
  width: 100%;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 32px;
}
.eyebrow {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: #2563eb;
}
h1 {
  margin: 0 0 12px;
  font-size: 28px;
  letter-spacing: -0.02em;
}
.lead {
  margin: 0 0 24px;
  color: #475569;
  line-height: 1.6;
}
code {
  background: #f1f5f9;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 0.9em;
}
.card {
  border-top: 1px solid #e2e8f0;
  padding-top: 16px;
  display: grid;
  gap: 10px;
}
.row {
  display: flex;
  justify-content: space-between;
  font-size: 14px;
  color: #64748b;
}
.row strong { color: #0f172a; font-family: ui-monospace, monospace; }
`,
        "utf-8"
      );
      fs.writeFileSync(
        path.join(projectDir, "app.js"),
        `const clock = document.getElementById("clock");
if (clock) {
  const update = () => { clock.textContent = new Date().toLocaleTimeString(); };
  update();
  setInterval(update, 1000);
}
`,
        "utf-8"
      );
    }
    appendLog(slug, "Created static site files");
    return;
  }

  if (template === "node") {
    fs.writeFileSync(
      path.join(projectDir, "package.json"),
      JSON.stringify(
        {
          name: slug,
          version: "1.0.0",
          type: "module",
          scripts: {
            start: "node server.js",
          },
        },
        null,
        2
      ),
      "utf-8"
    );

    fs.writeFileSync(
      path.join(projectDir, "server.js"),
      `import http from "node:http";

const PORT = Number(process.env.PORT || 4100);
const APP_TITLE = process.env.APP_TITLE || ${JSON.stringify(projectName)};
const notes = [
  { id: 1, text: "Deployed ${escapeHtml(projectName)} on Rovan Hosting", createdAt: new Date().toISOString() },
];

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");

  if (url.pathname === "/api/notes" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ app: APP_TITLE, port: PORT, notes }));
    return;
  }

  if (url.pathname === "/api/notes" && req.method === "POST") {
    const raw = await readBody(req);
    const body = JSON.parse(raw || "{}");
    if (body.text) {
      notes.unshift({ id: Date.now(), text: String(body.text), createdAt: new Date().toISOString() });
    }
    res.writeHead(201, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ notes }));
    return;
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(\`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>\${APP_TITLE}</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 32px 16px; }
    .wrap { max-width: 600px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; }
    h1 { margin: 0 0 6px; font-size: 24px; }
    p { margin: 0 0 20px; color: #475569; font-size: 14px; }
    form { display: flex; gap: 8px; margin-bottom: 20px; }
    input { flex: 1; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px; }
    button { padding: 10px 16px; background: #0f172a; color: #fff; border: none; border-radius: 8px; cursor: pointer; font-weight: 500; }
    ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
    li { padding: 12px; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 14px; display: flex; justify-content: space-between; gap: 12px; }
    time { color: #64748b; font-size: 12px; font-family: ui-monospace, monospace; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>\${APP_TITLE}</h1>
    <p>Live Node.js process running on internal port \${PORT}</p>
    <form id="note-form">
      <input id="note-input" placeholder="Add a live server note..." required />
      <button type="submit">Add</button>
    </form>
    <ul id="notes"></ul>
  </div>
  <script>
    const list = document.getElementById("notes");
    const form = document.getElementById("note-form");
    const input = document.getElementById("note-input");
    function render(items) {
      list.innerHTML = items.map(n => "<li><span>" + n.text.replace(/</g, "&lt;") + "</span><time>" + new Date(n.createdAt).toLocaleTimeString() + "</time></li>").join("");
    }
    fetch("./api/notes").then(r => r.json()).then(d => render(d.notes));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      const res = await fetch("./api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text })
      });
      const data = await res.json();
      render(data.notes);
    });
  </script>
</body>
</html>\`);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(\`[\${APP_TITLE}] listening on 127.0.0.1:\${PORT}\`);
});
`,
      "utf-8"
    );
    appendLog(slug, "Created Node.js app template");
    return;
  }

  // Python template
  fs.writeFileSync(
    path.join(projectDir, "app.py"),
    `import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT = int(os.environ.get("PORT", "4100"))
APP_NAME = os.environ.get("APP_TITLE", ${JSON.stringify(projectName)})

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            payload = json.dumps({"status": "ok", "app": APP_NAME, "port": PORT}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(payload)
            return
        html = f"""<!doctype html>
<html><body style="font-family:system-ui;padding:40px;background:#f8fafc;color:#0f172a">
<h1>{APP_NAME}</h1>
<p>Live Python HTTP server running on internal port {PORT}.</p>
</body></html>""".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(html)

    def log_message(self, format, *args):
        print(f"[{APP_NAME}] " + (format % args), flush=True)

if __name__ == "__main__":
    print(f"Starting {APP_NAME} on 127.0.0.1:{PORT}", flush=True)
    HTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
`,
    "utf-8"
  );
  appendLog(slug, "Created Python HTTP app template");
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function prepareProjectRuntime(
  slug: string
): Promise<{ runtime: RuntimeType; entry: string | null; staticDir: string | null }> {
  const projectDir = getProjectDir(slug);
  const pkgPath = path.join(projectDir, "package.json");

  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
      main?: string;
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const hasDeps = Object.keys(allDeps).length > 0;
    const scripts = pkg.scripts ?? {};

    // Check if pre-built static output already exists without needing build
    const prebuiltDir = ["dist", "build", "out"].find((dir) =>
      fs.existsSync(path.join(projectDir, dir, "index.html"))
    );

    const nodeEntryCandidates = [
      "server.js",
      "index.js",
      "app.js",
      "main.js",
      "dist/server.js",
      "dist/index.js",
      pkg.main,
    ].filter((x): x is string => Boolean(x));
    const foundNodeEntry = nodeEntryCandidates.find((f) =>
      fs.existsSync(path.join(projectDir, f))
    );

    const tsEntryCandidates = ["server.ts", "index.ts", "app.ts", "src/server.ts"].filter(
      (f) => fs.existsSync(path.join(projectDir, f))
    );

    const isFrontendOnlyBuild =
      Boolean(scripts.build) &&
      !foundNodeEntry &&
      tsEntryCandidates.length === 0 &&
      (!scripts.start || scripts.start.includes("vite") || scripts.start.includes("serve"));

    if (isFrontendOnlyBuild && prebuiltDir && !fs.existsSync(path.join(projectDir, "src"))) {
      return { runtime: "static", entry: "index.html", staticDir: prebuiltDir };
    }

    if (hasDeps && !fs.existsSync(path.join(projectDir, "node_modules"))) {
      appendLog(slug, "Installing npm dependencies...");
      await runCommandLogged(slug, "npm", ["install", "--no-audit", "--no-fund"], projectDir);
      appendLog(slug, "npm install finished");
    }

    if (scripts.build && isFrontendOnlyBuild) {
      appendLog(slug, "Running npm run build...");
      await runCommandLogged(slug, "npm", ["run", "build"], projectDir);
      appendLog(slug, "Build completed");
      for (const candidate of ["dist", "build", "out", "public", ".output/public"]) {
        if (fs.existsSync(path.join(projectDir, candidate, "index.html"))) {
          return { runtime: "static", entry: "index.html", staticDir: candidate };
        }
      }
    }

    if (scripts.start && !scripts.start.includes("vite")) {
      return { runtime: "node", entry: "npm start", staticDir: null };
    }

    if (foundNodeEntry) {
      return { runtime: "node", entry: foundNodeEntry, staticDir: null };
    }

    if (scripts.dev && !scripts.dev.includes("vite")) {
      return { runtime: "node", entry: "npm run dev", staticDir: null };
    }

    if (tsEntryCandidates.length > 0) {
      return { runtime: "node", entry: `tsx:${tsEntryCandidates[0]}`, staticDir: null };
    }
  }

  for (const pyCandidate of ["app.py", "main.py", "server.py"]) {
    if (fs.existsSync(path.join(projectDir, pyCandidate))) {
      return { runtime: "python", entry: pyCandidate, staticDir: null };
    }
  }

  for (const dirCandidate of [".", "dist", "build", "public", "out", "docs"]) {
    if (fs.existsSync(path.join(projectDir, dirCandidate, "index.html"))) {
      return { runtime: "static", entry: "index.html", staticDir: dirCandidate };
    }
  }

  const rootFiles = fs.readdirSync(projectDir);
  const firstHtml = rootFiles.find((f) => f.toLowerCase().endsWith(".html")) ?? null;
  return { runtime: "static", entry: firstHtml, staticDir: "." };
}

export async function startProject(projectId: number): Promise<ProjectRecord> {
  const project = getProjectById(projectId);
  if (!project) throw new Error("Project not found");

  if (project.runtime === "static") {
    const updated = updateProjectRecord(projectId, {
      status: "running",
      port: null,
      pid: null,
      lastError: null,
    });
    appendLog(project.slug, `Static site active at /sites/${project.slug}/`);
    return updated!;
  }

  if (activeProcesses.has(projectId)) {
    await stopProject(projectId);
  }

  const projectDir = getProjectDir(project.slug);
  const port = await allocateFreePort();
  const safeCustomerVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(project.envVars || {})) {
    if (k !== "PORT" && k !== "HOST" && k !== "ROVAN_POWERED_BY") {
      safeCustomerVars[k] = String(v);
    }
  }
  const env: NodeJS.ProcessEnv = buildSanitizedChildEnv({
    ...safeCustomerVars,
    PORT: String(port),
    HOST: "127.0.0.1",
    ROVAN_POWERED_BY: project.poweredByRovan !== false ? "true" : "false",
  });

  let cmd = "node";
  let args: string[] = [];

  if (project.runtime === "node") {
    if (project.entry === "npm start") {
      cmd = "npm";
      args = ["start"];
    } else if (project.entry === "npm run dev") {
      cmd = "npm";
      args = ["run", "dev"];
    } else if (project.entry?.startsWith("tsx:")) {
      cmd = "npx";
      args = ["tsx", project.entry.slice(4)];
    } else {
      cmd = "node";
      args = [project.entry || "server.js"];
    }
  } else if (project.runtime === "python") {
    cmd = "python3";
    args = [project.entry || "app.py"];
  }

  appendLog(project.slug, `Starting ${cmd} ${args.join(" ")} on port ${port}...`);

  const child = spawn(cmd, args, {
    cwd: projectDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  activeProcesses.set(projectId, child);

  const handleChunk = (prefix: string) => (chunk: Buffer) => {
    const text = chunk.toString("utf-8");
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) {
        appendLog(project.slug, `${prefix}${line}`);
      }
    }
  };

  child.stdout?.on("data", handleChunk(""));
  child.stderr?.on("data", handleChunk("[stderr] "));

  child.on("exit", (code, signal) => {
    activeProcesses.delete(projectId);
    const current = getProjectById(projectId);
    appendLog(
      project.slug,
      `Process exited (code=${code ?? "null"}, signal=${signal ?? "null"})`
    );
    if (current && current.status === "running") {
      updateProjectRecord(projectId, {
        status: code && code !== 0 ? "error" : "stopped",
        port: null,
        pid: null,
        lastError: code && code !== 0 ? `Exited with code ${code}` : null,
      });
    }
  });

  updateProjectRecord(projectId, {
    status: "running",
    port,
    pid: child.pid ?? null,
    lastError: null,
  });

  const ready = await waitForPortOpen(port, 6000);
  if (!ready && !activeProcesses.has(projectId)) {
    const failed = getProjectById(projectId)!;
    throw new Error(failed.lastError || "Application process exited before listening on PORT");
  }

  appendLog(project.slug, `Live on port ${port} (PID ${child.pid ?? "?"})`);
  return getProjectById(projectId)!;
}

export async function stopProject(projectId: number): Promise<ProjectRecord> {
  const project = getProjectById(projectId);
  if (!project) throw new Error("Project not found");

  const child = activeProcesses.get(projectId);
  if (child) {
    activeProcesses.delete(projectId);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve();
      }, 2000);

      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });

      try {
        child.kill("SIGTERM");
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  appendLog(project.slug, "Stopped");
  return updateProjectRecord(projectId, {
    status: "stopped",
    port: null,
    pid: null,
  })!;
}

export async function restartProject(projectId: number): Promise<ProjectRecord> {
  const project = getProjectById(projectId);
  if (!project) throw new Error("Project not found");
  if (project.status === "running") {
    await stopProject(projectId);
  }
  await startProject(projectId);
  return updateProjectRecord(projectId, {
    restartCount: project.restartCount + 1,
    lastDeployedAt: nowIso(),
  })!;
}

export async function removeProjectCompletely(projectId: number): Promise<void> {
  const project = getProjectById(projectId);
  if (!project) return;
  if (activeProcesses.has(projectId)) {
    await stopProject(projectId);
  }
  const projectDir = getProjectDir(project.slug);
  if (fs.existsSync(projectDir)) {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
  const logFile = path.join(LOGS_DIR, `${project.slug}.log`);
  if (fs.existsSync(logFile)) {
    fs.rmSync(logFile, { force: true });
  }
}

export interface FileEntry {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
}

export function listProjectFiles(slug: string): FileEntry[] {
  const projectDir = getProjectDir(slug);
  if (!fs.existsSync(projectDir)) return [];

  const results: FileEntry[] = [];
  const walk = (dir: string, relBase: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push({ path: rel, name: entry.name, isDir: true, size: 0 });
        walk(full, rel);
      } else {
        const stat = fs.statSync(full);
        results.push({ path: rel, name: entry.name, isDir: false, size: stat.size });
      }
    }
  };
  walk(projectDir, "");
  return results;
}

export function readProjectFileContent(slug: string, relPath: string): string {
  const fullPath = resolveSafeFilePath(slug, relPath);
  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    throw new Error("File not found");
  }
  const stat = fs.statSync(fullPath);
  if (stat.size > 1024 * 1024) {
    throw new Error("File too large to edit in browser (>1 MB)");
  }
  return fs.readFileSync(fullPath, "utf-8");
}

export function writeProjectFileContent(slug: string, relPath: string, content: string): void {
  const fullPath = resolveSafeFilePath(slug, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf-8");
  appendLog(slug, `Updated file ${relPath}`);
}

export function deleteProjectFileItem(slug: string, relPath: string): void {
  const fullPath = resolveSafeFilePath(slug, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error("File not found");
  }
  fs.rmSync(fullPath, { recursive: true, force: true });
  appendLog(slug, `Deleted ${relPath}`);
}

export function resolveStaticServeDir(project: ProjectRecord, siteDir: string): string {
  const candidate = project.staticDir ? path.resolve(siteDir, project.staticDir) : siteDir;
  if (candidate !== siteDir && !candidate.startsWith(siteDir + path.sep)) {
    return siteDir;
  }
  return fs.existsSync(candidate) ? candidate : siteDir;
}

export function hasLocalFilesForProject(slug: string): boolean {
  try {
    const dir = getProjectDir(slug);
    return fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

export function hasPreservedArchive(slug: string): boolean {
  try {
    return fs.existsSync(getArchiveFilePath(slug));
  } catch {
    return false;
  }
}

export function exportSiteFilesSnapshot(
  slug: string,
  maxTotalBytes = 5 * 1024 * 1024
): Array<{ path: string; encoding: "base64"; data: string }> {
  const projectDir = getProjectDir(slug);
  if (!fs.existsSync(projectDir)) return [];
  const entries = listProjectFiles(slug).filter((e) => !e.isDir);
  const out: Array<{ path: string; encoding: "base64"; data: string }> = [];
  let running = 0;
  for (const entry of entries) {
    if (entry.size > 1024 * 1024) continue;
    if (running + entry.size > maxTotalBytes) break;
    const full = resolveSafeFilePath(slug, entry.path);
    const buf = fs.readFileSync(full);
    running += buf.length;
    out.push({ path: entry.path, encoding: "base64", data: buf.toString("base64") });
  }
  return out;
}

export function restoreSiteFilesSnapshot(
  slug: string,
  files: Array<{ path: string; encoding: string; data: string }>
): number {
  const projectDir = getProjectDir(slug);
  fs.mkdirSync(projectDir, { recursive: true });
  let count = 0;
  for (const item of files) {
    if (!item?.path || typeof item.data !== "string") continue;
    const dest = resolveSafeFilePath(slug, item.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(item.data, "base64"));
    count += 1;
  }
  return count;
}

function walkBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += walkBytes(full);
    } else {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore
      }
    }
  }
  return total;
}

export function getHostSystemMetrics() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const ramUsedMb = Math.round(usedMem / 1024 / 1024);
  const ramTotalMb = Math.round(totalMem / 1024 / 1024);
  const ramUsedPercent = totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0;

  const cpuCount = os.cpus().length || 1;
  const load = os.loadavg()[0] || 0;
  const cpuPercent = Math.min(100, Math.round((load / cpuCount) * 100));

  let diskUsedGb = 0;
  let diskTotalGb = 0;
  let diskUsedPercent = 0;
  try {
    const stat = fs.statfsSync(DEPLOYMENTS_DIR);
    const totalBytes = stat.blocks * stat.bsize;
    const freeBytes = stat.bavail * stat.bsize;
    const usedBytes = totalBytes - freeBytes;
    diskTotalGb = Math.round((totalBytes / 1024 / 1024 / 1024) * 10) / 10;
    diskUsedGb = Math.round((usedBytes / 1024 / 1024 / 1024) * 10) / 10;
    diskUsedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;
  } catch {
    // ignore if statfs unsupported
  }

  const deploymentsBytes = walkBytes(DEPLOYMENTS_DIR);
  const dataBytes = walkBytes(DATA_DIR);
  const archivesBytes = walkBytes(ARCHIVES_DIR);
  const archiveCount = fs.existsSync(ARCHIVES_DIR)
    ? fs.readdirSync(ARCHIVES_DIR).filter((f) => f.endsWith(".zip")).length
    : 0;

  return {
    metric_scope: "local-sandbox-container",
    cpu_percent: cpuPercent,
    ram_used_percent: ramUsedPercent,
    ram_used_mb: ramUsedMb,
    ram_total_mb: ramTotalMb,
    disk_used_percent: diskUsedPercent,
    disk_used_gb: diskUsedGb,
    disk_total_gb: diskTotalGb,
    deployments_bytes: deploymentsBytes,
    data_bytes: dataBytes,
    archives_bytes: archivesBytes,
    archive_count: archiveCount,
    active_processes: activeProcesses.size,
  };
}

export function handleSiteRequest(
  project: ProjectRecord,
  req: Request,
  res: Response,
  subPath: string
): void {
  if (project.status !== "running") {
    res.status(503).send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(project.name)} — Stopped</title>
<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0}
.box{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:32px;max-width:440px;text-align:center}
a{display:inline-block;margin-top:16px;padding:8px 16px;background:#0f172a;color:#fff;text-decoration:none;border-radius:8px;font-size:14px}</style>
</head><body><div class="box"><h2>${escapeHtml(project.name)} is currently stopped</h2>
<p style="color:#64748b">Start this ${escapeHtml(project.runtime)} project from the Rovan Hosting dashboard to view it live.</p>
<a href="/" target="_top">Back to Dashboard</a></div></body></html>`);
    return;
  }

  if (project.runtime === "static") {
    const projectDir = getProjectDir(project.slug);
    const staticRoot = path.resolve(projectDir, project.staticDir || ".");
    const realStaticRoot = fs.existsSync(staticRoot) ? fs.realpathSync(staticRoot) : staticRoot;
    const cleanSub = decodeURIComponent(subPath.split("?")[0]).replace(/^\/+/, "");
    let targetPath = path.resolve(staticRoot, cleanSub || project.entry || "index.html");

    if (!targetPath.startsWith(staticRoot + path.sep) && targetPath !== staticRoot) {
      res.status(403).send("Forbidden");
      return;
    }

    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
      targetPath = path.join(targetPath, "index.html");
    }

    if (fs.existsSync(targetPath)) {
      const realTarget = fs.realpathSync(targetPath);
      if (realTarget !== realStaticRoot && !realTarget.startsWith(realStaticRoot + path.sep)) {
        res.status(403).send("Forbidden");
        return;
      }
      targetPath = realTarget;
    }

    if (!fs.existsSync(targetPath)) {
      if (cleanSub === "robots.txt") {
        const proto =
          (Array.isArray(req.headers["x-forwarded-proto"])
            ? req.headers["x-forwarded-proto"][0]
            : req.headers["x-forwarded-proto"]?.split(",")[0].trim()) ||
          req.protocol ||
          "http";
        const host =
          (Array.isArray(req.headers["x-forwarded-host"])
            ? req.headers["x-forwarded-host"][0]
            : req.headers["x-forwarded-host"]?.split(",")[0].trim()) ||
          req.headers.host ||
          "localhost:3000";
        const siteBase = `${proto}://${host}/sites/${project.slug}`;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.send(
          project.publicIndexable === false
            ? "User-agent: *\nDisallow: /\n"
            : `User-agent: *\nAllow: /\nSitemap: ${siteBase}/sitemap.xml\n`
        );
        return;
      }
      if (cleanSub === "sitemap.xml") {
        const proto =
          (Array.isArray(req.headers["x-forwarded-proto"])
            ? req.headers["x-forwarded-proto"][0]
            : req.headers["x-forwarded-proto"]?.split(",")[0].trim()) ||
          req.protocol ||
          "http";
        const host =
          (Array.isArray(req.headers["x-forwarded-host"])
            ? req.headers["x-forwarded-host"][0]
            : req.headers["x-forwarded-host"]?.split(",")[0].trim()) ||
          req.headers.host ||
          "localhost:3000";
        const loc = `${proto}://${host}/sites/${project.slug}/`;
        res.setHeader("Content-Type", "application/xml; charset=utf-8");
        res.send(
          `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${escapeHtml(
            loc
          )}</loc>\n    <lastmod>${escapeHtml(project.updatedAt)}</lastmod>\n  </url>\n</urlset>\n`
        );
        return;
      }

      const fallback = path.join(staticRoot, project.entry || "index.html");
      if (!path.extname(cleanSub) && fs.existsSync(fallback)) {
        targetPath = fallback;
      } else {
        res.status(404).send("404 — File not found");
        return;
      }
    }

    const ext = path.extname(targetPath).toLowerCase();
    res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
    res.setHeader("Cache-Control", "no-store");
    if ((ext === ".html" || ext === ".htm") && project.poweredByRovan !== false) {
      const rawHtml = fs.readFileSync(targetPath, "utf-8");
      res.send(injectPoweredByRovan(rawHtml));
      return;
    }
    res.sendFile(targetPath);
    return;
  }

  if (!project.port) {
    res.status(502).send("Upstream port unavailable");
    return;
  }

  const queryIndex = req.originalUrl.indexOf("?");
  const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : "";
  const cleanPath = subPath.split("?")[0];
  const upstreamPath = (cleanPath.startsWith("/") ? cleanPath : `/${cleanPath}`) + query;

  const headers: Record<string, string | string[] | undefined> = { ...req.headers };
  delete headers.host;
  delete headers["content-length"];
  if (project.poweredByRovan !== false) {
    delete headers["accept-encoding"];
  }

  const proxyReq = http.request(
    {
      hostname: "127.0.0.1",
      port: project.port,
      path: upstreamPath,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      const resHeaders = { ...proxyRes.headers };
      if (typeof resHeaders.location === "string" && resHeaders.location.startsWith("/")) {
        resHeaders.location = `/sites/${project.slug}${resHeaders.location}`;
      }

      const contentType = String(resHeaders["content-type"] || "").toLowerCase();
      const contentEncoding = String(resHeaders["content-encoding"] || "").toLowerCase();
      const shouldInjectBranding =
        project.poweredByRovan !== false &&
        contentType.includes("text/html") &&
        !contentEncoding;

      if (shouldInjectBranding) {
        const chunks: Buffer[] = [];
        proxyRes.on("data", (chunk: Buffer) => chunks.push(chunk));
        proxyRes.on("end", () => {
          const html = injectPoweredByRovan(Buffer.concat(chunks).toString("utf-8"));
          delete resHeaders["content-length"];
          delete resHeaders["transfer-encoding"];
          resHeaders["content-length"] = String(Buffer.byteLength(html, "utf-8"));
          res.writeHead(proxyRes.statusCode || 200, resHeaders);
          res.end(html);
        });
        return;
      }

      res.writeHead(proxyRes.statusCode || 200, resHeaders);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on("error", (err) => {
    if (!res.headersSent) {
      res.status(502).send(`Bad Gateway: ${err.message}`);
    }
  });

  if (req.method !== "GET" && req.method !== "HEAD") {
    if (req.readableEnded && req.body !== undefined) {
      const bodyStr = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
      proxyReq.setHeader("Content-Length", Buffer.byteLength(bodyStr));
      proxyReq.end(bodyStr);
      return;
    }
    req.pipe(proxyReq);
  } else {
    proxyReq.end();
  }
}

export async function initializeHostingEngine(): Promise<void> {
  if (!hasAnyDataFile()) {
    const portfolioSlug = uniqueSlug("portfolio-demo");
    deployTemplateFiles(portfolioSlug, "static", "Studio Portfolio");
    const portfolioRuntime = await prepareProjectRuntime(portfolioSlug);
    const portfolio = createProjectRecord({
      name: "Studio Portfolio",
      slug: portfolioSlug,
      source: "template",
      sourceUrl: null,
      runtime: portfolioRuntime.runtime,
      entry: portfolioRuntime.entry,
      staticDir: portfolioRuntime.staticDir,
      deployPath: `deployments/${portfolioSlug}`,
      status: "stopped",
      port: null,
      pid: null,
      envVars: {},
      autoStart: true,
      restartCount: 0,
      lastDeployedAt: nowIso(),
      lastError: null,
    });
    recordDeployment({
      projectId: portfolio.id,
      slug: portfolio.slug,
      source: "template",
      sourceUrl: null,
      status: "success",
      runtime: portfolio.runtime,
      entry: portfolio.entry,
      deployPath: portfolio.deployPath,
      port: null,
      startedAt: nowIso(),
      errorMessage: null,
    });
    await startProject(portfolio.id);

    const notesSlug = uniqueSlug("notes-service");
    deployTemplateFiles(notesSlug, "node", "Notes App");
    const notesRuntime = await prepareProjectRuntime(notesSlug);
    const notesApp = createProjectRecord({
      name: "Notes App",
      slug: notesSlug,
      source: "template",
      sourceUrl: null,
      runtime: notesRuntime.runtime,
      entry: notesRuntime.entry,
      staticDir: notesRuntime.staticDir,
      deployPath: `deployments/${notesSlug}`,
      status: "stopped",
      port: null,
      pid: null,
      envVars: { APP_TITLE: "Personal Notes Service" },
      autoStart: true,
      restartCount: 0,
      lastDeployedAt: nowIso(),
      lastError: null,
    });
    const startedNotes = await startProject(notesApp.id);
    recordDeployment({
      projectId: notesApp.id,
      slug: notesApp.slug,
      source: "template",
      sourceUrl: null,
      status: "success",
      runtime: notesApp.runtime,
      entry: notesApp.entry,
      deployPath: notesApp.deployPath,
      port: startedNotes.port,
      startedAt: nowIso(),
      errorMessage: null,
    });
  } else {
    for (const p of getAllProjects()) {
      if (p.runtime !== "static" && (p.status === "running" || p.autoStart)) {
        try {
          await startProject(p.id);
        } catch (err) {
          updateProjectRecord(p.id, {
            status: "error",
            port: null,
            pid: null,
            lastError: err instanceof Error ? err.message : "Failed to auto-start",
          });
        }
      }
    }
  }
}

export function shutdownAllProcesses(): void {
  for (const child of activeProcesses.values()) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  activeProcesses.clear();
}

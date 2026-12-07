export interface StagedFile {
  file: File;
  relativePath: string;
}

export type DroppedPayload =
  | { kind: "zip"; file: File; suggestedName: string }
  | { kind: "folder"; files: StagedFile[]; suggestedName: string; totalBytes: number };

interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
}

interface FsFileEntry extends FsEntry {
  file: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
}

interface FsDirReader {
  readEntries: (cb: (entries: FsEntry[]) => void, err?: (e: unknown) => void) => void;
}

interface FsDirEntry extends FsEntry {
  createReader: () => FsDirReader;
}

const IGNORED_DIRS = new Set(["node_modules", ".git", "__MACOSX"]);
const IGNORED_FILES = new Set([".DS_Store", "Thumbs.db"]);

function shouldSkipPath(relPath: string): boolean {
  const parts = relPath.split("/").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    if (IGNORED_DIRS.has(parts[i])) return true;
  }
  const fileName = parts[parts.length - 1] || "";
  return IGNORED_FILES.has(fileName);
}

function readAllDirectoryEntries(reader: FsDirReader): Promise<FsEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FsEntry[] = [];
    const readBatch = () => {
      reader.readEntries((entries) => {
        if (entries.length === 0) {
          resolve(all);
        } else {
          all.push(...entries);
          readBatch();
        }
      }, reject);
    };
    readBatch();
  });
}

async function traverseEntry(entry: FsEntry, prefix: string): Promise<StagedFile[]> {
  const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (shouldSkipPath(rel)) return [];

  if (entry.isFile) {
    const fileEntry = entry as FsFileEntry;
    const file = await new Promise<File>((resolve, reject) => {
      fileEntry.file(resolve, reject);
    });
    return [{ file, relativePath: rel }];
  }

  if (entry.isDirectory) {
    const dirEntry = entry as FsDirEntry;
    const entries = await readAllDirectoryEntries(dirEntry.createReader());
    const collected: StagedFile[] = [];
    for (const child of entries) {
      const sub = await traverseEntry(child, rel);
      collected.push(...sub);
    }
    return collected;
  }

  return [];
}

function normalizeFolderFiles(raw: StagedFile[]): {
  files: StagedFile[];
  suggestedName: string;
  totalBytes: number;
} {
  const firstSegments = new Set(
    raw.map((f) => (f.relativePath.includes("/") ? f.relativePath.split("/")[0] : ""))
  );
  const sharedRoot =
    firstSegments.size === 1 && !firstSegments.has("") ? Array.from(firstSegments)[0] : "";

  const files = raw.map((item) => {
    let rel = item.relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (sharedRoot && rel.startsWith(`${sharedRoot}/`)) {
      rel = rel.slice(sharedRoot.length + 1);
    }
    return { file: item.file, relativePath: rel };
  });

  const totalBytes = files.reduce((acc, f) => acc + f.file.size, 0);
  return {
    files,
    suggestedName: sharedRoot || "my-site",
    totalBytes,
  };
}

export async function extractFromDataTransfer(
  dataTransfer: DataTransfer
): Promise<DroppedPayload | null> {
  const items = Array.from(dataTransfer.items || []);
  const entries: FsEntry[] = [];

  for (const item of items) {
    const withEntry = item as DataTransferItem & {
      webkitGetAsEntry?: () => FsEntry | null;
    };
    if (typeof withEntry.webkitGetAsEntry === "function") {
      const entry = withEntry.webkitGetAsEntry();
      if (entry) entries.push(entry);
    }
  }

  // Handle single dropped .zip file
  if (
    entries.length === 1 &&
    entries[0].isFile &&
    entries[0].name.toLowerCase().endsWith(".zip")
  ) {
    const file = await new Promise<File>((resolve, reject) => {
      (entries[0] as FsFileEntry).file(resolve, reject);
    });
    return {
      kind: "zip",
      file,
      suggestedName: file.name.replace(/\.zip$/i, ""),
    };
  }

  if (entries.length > 0) {
    const collected: StagedFile[] = [];
    for (const entry of entries) {
      const sub = await traverseEntry(entry, "");
      collected.push(...sub);
    }
    if (collected.length === 0) return null;
    const normalized = normalizeFolderFiles(collected);
    return {
      kind: "folder",
      ...normalized,
    };
  }

  // Fallback to FileList
  const rawFiles = Array.from(dataTransfer.files || []);
  if (rawFiles.length === 1 && rawFiles[0].name.toLowerCase().endsWith(".zip")) {
    return {
      kind: "zip",
      file: rawFiles[0],
      suggestedName: rawFiles[0].name.replace(/\.zip$/i, ""),
    };
  }
  if (rawFiles.length === 0) return null;
  return extractFromFileList(rawFiles);
}

export function extractFromFileList(fileList: FileList | File[]): DroppedPayload | null {
  const arr = Array.from(fileList);
  if (arr.length === 0) return null;

  if (arr.length === 1 && arr[0].name.toLowerCase().endsWith(".zip") && !arr[0].webkitRelativePath) {
    return {
      kind: "zip",
      file: arr[0],
      suggestedName: arr[0].name.replace(/\.zip$/i, ""),
    };
  }

  const staged: StagedFile[] = [];
  for (const file of arr) {
    const rel = (file.webkitRelativePath || file.name).replace(/\\/g, "/").replace(/^\/+/, "");
    if (!shouldSkipPath(rel)) {
      staged.push({ file, relativePath: rel });
    }
  }
  if (staged.length === 0) return null;
  const normalized = normalizeFolderFiles(staged);
  return {
    kind: "folder",
    ...normalized,
  };
}

export function buildFolderFormData(
  files: StagedFile[],
  fields: Record<string, string>
): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    fd.append(k, v);
  }
  fd.append(
    "relative_paths",
    JSON.stringify(files.map((f) => f.relativePath))
  );
  for (const item of files) {
    fd.append("files", item.file, item.relativePath);
  }
  return fd;
}

export function detectProjectSummary(files: StagedFile[]): string {
  const names = new Set(files.map((f) => f.relativePath.toLowerCase()));
  if (names.has("package.json")) return "Node.js / Vite project detected";
  if (names.has("app.py") || names.has("main.py") || names.has("server.py")) {
    return "Python app detected";
  }
  if (
    names.has("index.html") ||
    names.has("dist/index.html") ||
    names.has("build/index.html") ||
    names.has("public/index.html")
  ) {
    return "Static / built web site detected";
  }
  return `${files.length} file(s) staged`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

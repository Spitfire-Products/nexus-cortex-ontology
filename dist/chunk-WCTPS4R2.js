import {
  DRAFTER_VERSION,
  SCHEMA_ROWS,
  VERSION,
  introspect,
  schemaFromSource
} from "./chunk-7Q7AYLRO.js";
import {
  OntologyError,
  SqliteSource,
  appendJsonl,
  assertSelectOnly,
  configFiles,
  isNoDemo,
  loadConfig,
  loadOntology,
  ontologyHash,
  ontologyRevision,
  openSource,
  ownEntry,
  pickSource,
  planSqliteOpen,
  readSqliteHeader,
  revisionsDir,
  siblingPath,
  sqliteAvailable,
  validateOntology
} from "./chunk-HVTQI2O6.js";

// src/setup.ts
import fs2 from "node:fs";
import os2 from "node:os";
import path2 from "node:path";

// src/mutate.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
function defaultWho(env = process.env) {
  const v = env["USER"] || env["USERNAME"] || env["LOGNAME"];
  if (v) return String(v);
  try {
    return os.userInfo().username || "unknown";
  } catch {
    return "unknown";
  }
}
function resolveSource(name, o = {}) {
  const env = o.env ?? process.env;
  const cwd = o.cwd ?? process.cwd();
  let want = name?.trim();
  if (!want) {
    const cfg2 = loadConfig(void 0, env, cwd);
    want = pickSource(cfg2, cwd).name;
    if (!want) throw new SetupError("not-found", "No data source is connected yet. Connect one first: nexus-ontology connect --sqlite <file> | --stdb <database>.");
  }
  const { file, doc, entry } = locate(want, { env, cwd });
  const key = Object.keys(doc.sources ?? {}).find((k) => k === want || k.toLowerCase() === want.toLowerCase()) ?? want;
  if (!entry.ontology) throw new SetupError("no-ontology-file", `"${key}" has no ontology file (it uses built-in definitions), so there is nothing to certify, review or learn into. Connect your own database to get one: nexus-ontology connect --sqlite <file> | --stdb <database>.`);
  const ontologyFile = path.resolve(path.dirname(file), entry.ontology);
  const cfg = loadConfig(file, env, cwd);
  return { name: key, configFile: file, entry, ontologyFile, reviewed: typeof entry.reviewed === "boolean" ? entry.reviewed : null, cfg };
}
async function mutateOntology(file, o, apply) {
  return withLock(file, () => {
    let raw;
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
      raw = JSON.parse(text);
    } catch (e) {
      throw new SetupError("invalid-draft", `The ontology file ${file} cannot be read (${e.message}); nothing was changed.`);
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SetupError("invalid-draft", `The ontology file ${file} is not a JSON object; nothing was changed.`);
    const before = JSON.parse(text);
    const revisionBefore = ontologyRevision(before);
    const hashBefore = ontologyHash(before);
    const warnings = apply(raw) ?? [];
    raw["revision"] = revisionBefore + 1;
    try {
      validateOntology(JSON.parse(JSON.stringify(raw)));
    } catch (e) {
      throw new SetupError("invalid-draft", e instanceof OntologyError ? `The change would make ${path.basename(file)} invalid, so nothing was written:
 - ${e.issues.join("\n - ")}` : e.message);
    }
    const snap = path.join(revisionsDir(file), `${revisionBefore}.json`);
    try {
      if (!fs.existsSync(snap)) {
        fs.mkdirSync(path.dirname(snap), { recursive: true });
        fs.writeFileSync(snap, JSON.stringify(before, null, 2) + "\n", { flag: "wx" });
      }
    } catch {
    }
    writeAtomic(file, raw);
    const hashAfter = ontologyHash(raw);
    const changelog = siblingPath(file, "changelog");
    appendJsonl(changelog, { revision: revisionBefore + 1, when: (o.now ?? /* @__PURE__ */ new Date()).toISOString(), who: o.who, what: o.what, ...o.detail ?? {}, ...warnings.length ? { warnings } : {}, hashBefore, hashAfter });
    const res = { file, revisionBefore, revisionAfter: revisionBefore + 1, hashBefore, hashAfter, changelog, warnings };
    o.afterWrite?.(res);
    return res;
  });
}

// src/setup.ts
var SetupError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "SetupError";
  }
};
function isReadOnly(env = process.env) {
  const v = String(env["ONTOLOGY_READONLY"] ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}
var needWritable = (env, what) => {
  if (isReadOnly(env)) throw new SetupError("read-only", `The ontology is read-only here (ONTOLOGY_READONLY is set), so it will not ${what}. Run it from your own terminal or session to change the data connections.`);
};
var homeDir = (env) => (
  /* CORTEX_HOME = the parent of .cortex, as in the harness and the librarian */
  env["CORTEX_HOME"] || env["HOME"] || os2.homedir()
);
var canon = (p) => {
  try {
    return fs2.realpathSync(p);
  } catch {
    return path2.resolve(p);
  }
};
var foldCase = process.platform === "win32" || process.platform === "darwin";
var same = (a, b) => foldCase ? a.toLowerCase() === b.toLowerCase() : a === b;
var isInside = (outer, inner) => {
  const r = path2.relative(outer, inner);
  return r === "" || !r.startsWith("..") && !path2.isAbsolute(r);
};
var inside = (outer, inner) => foldCase ? isInside(outer.toLowerCase(), inner.toLowerCase()) : isInside(outer, inner);
var REFUSED_PATHS = [
  { what: "a path that does not exist or cannot be read", why: "there is nothing to look at" },
  { what: "the filesystem root, your home directory itself, or any directory that contains it (detect only)", why: "far too broad: pick the folder that holds the data" },
  { what: "~/.ssh, ~/.gnupg, ~/.aws, ~/.kube, ~/.docker, ~/.azure, ~/.password-store, ~/.config/gcloud and ~/.cortex (and anything inside them)", why: "credentials, keys and the harness's own data" },
  { what: "system directories: /etc /proc /sys /dev /boot /bin /sbin /lib* /run /root /usr/bin /usr/sbin /usr/lib* /var/lib /System /Library/Keychains /private/etc (and inside them); on Windows the Windows, Program Files and ProgramData directories", why: "not user data, and some hold credentials" }
];
var POSIX_INSIDE = ["/etc", "/proc", "/sys", "/dev", "/boot", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/run", "/root", "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/lib32", "/usr/lib64", "/usr/libexec", "/usr/local/bin", "/usr/local/sbin", "/var/run", "/var/lib", "/System", "/Library/Keychains", "/private/etc"];
var POSIX_EXACT = ["/usr", "/var", "/opt", "/tmp", "/mnt", "/media", "/srv", "/home", "/Users", "/Volumes", "/Applications", "/Library", "/private", "/private/var", "/private/tmp", "/usr/local", "/usr/share", "/var/log"];
var HOME_SENSITIVE = [".ssh", ".gnupg", ".aws", ".kube", ".docker", ".azure", ".password-store", path2.join(".config", "gcloud"), ".cortex"];
function refusalFor(real, homes, isDir) {
  if (path2.parse(real).root === real) return "that is the filesystem root.";
  if (isDir) for (const h of homes) {
    if (same(h, real)) return "that is your home directory itself: too broad and full of private files. Pick a folder inside it.";
    if (inside(real, h)) return "that directory contains your home directory: too broad.";
  }
  const underHome = homes.some((h) => inside(h, real));
  for (const h of homes) for (const s of HOME_SENSITIVE) {
    if (inside(path2.join(h, s), real)) return `${path2.join("~", s)} holds credentials or the harness's own data; it is never used as a data source.`;
  }
  if (process.platform === "win32") {
    const win = [process.env["SystemRoot"], process.env["ProgramFiles"], process.env["ProgramFiles(x86)"], process.env["ProgramData"]].filter((x) => !!x);
    for (const w of win) if (inside(w, real)) return `${w} is a system directory.`;
    return null;
  }
  if (!underHome) {
    if (isDir) {
      for (const d of POSIX_EXACT) if (same(d, real)) return `${d} is a system directory that holds everything under it: pick the specific folder instead.`;
    }
    for (const d of POSIX_INSIDE) if (inside(d, real)) return `${d} is a system directory, not user data.`;
  }
  return null;
}
var homesOf = (env) => [.../* @__PURE__ */ new Set([canon(homeDir(env)), canon(os2.homedir())])];
function resolveInput(input, what, cwd, env) {
  if (typeof input !== "string" || !input.trim()) throw new SetupError("bad-path", `${what} is required.`);
  let p = input.trim();
  if (p.includes("\0") || p.length > 4096) throw new SetupError("bad-path", "That is not a usable path.");
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(p)) throw new SetupError("credentials-refused", "That looks like a connection URL, not a file path. A connection string is never accepted (it may hold a password); only a SQLite file path or a SpacetimeDB database name can be connected.");
  if (p === "~" || p.startsWith("~/") || p.startsWith("~" + path2.sep)) p = path2.join(homeDir(env), p.slice(1));
  const abs = path2.resolve(cwd, p);
  try {
    return { abs, real: fs2.realpathSync(abs) };
  } catch (e) {
    throw new SetupError("bad-path", e.code === "ENOENT" ? `${abs} does not exist.` : `${abs} cannot be read (${e.code ?? "error"}).`);
  }
}
function validateDir(input, o = {}) {
  const env = o.env ?? process.env;
  const { real } = resolveInput(input, "A directory path", o.cwd ?? process.cwd(), env);
  let st;
  try {
    st = fs2.statSync(real);
  } catch {
    throw new SetupError("bad-path", `${real} cannot be read.`);
  }
  if (!st.isDirectory()) throw new SetupError("bad-path", `${real} is not a directory.`);
  try {
    fs2.accessSync(real, fs2.constants.R_OK | fs2.constants.X_OK);
    fs2.readdirSync(real);
  } catch {
    throw new SetupError("bad-path", `${real} is not readable by this user.`);
  }
  const why = refusalFor(real, homesOf(env), true);
  if (why) throw new SetupError("refused-path", `Refusing ${real}: ${why}`);
  return real;
}
function validateDbFile(input, o = {}) {
  const env = o.env ?? process.env;
  const { real } = resolveInput(input, "The path of the SQLite file", o.cwd ?? process.cwd(), env);
  let st;
  try {
    st = fs2.statSync(real);
  } catch {
    throw new SetupError("bad-path", `${real} cannot be read.`);
  }
  if (!st.isFile()) throw new SetupError("bad-path", `${real} is not a regular file${st.isDirectory() ? " (it is a directory; give the database file itself, or use detect on the directory)" : ""}.`);
  const why = refusalFor(real, homesOf(env), false);
  if (why) throw new SetupError("refused-path", `Refusing ${real}: ${why}`);
  try {
    fs2.accessSync(real, fs2.constants.R_OK);
  } catch {
    throw new SetupError("bad-path", `${real} is not readable by this user.`);
  }
  const h = readSqliteHeader(real);
  if (!h.isSqlite) throw new SetupError("not-sqlite", `${real} is not a SQLite database (its first bytes are not "SQLite format 3"); the extension does not matter, the header does.`);
  return { real, wal: h.wal, size: h.size };
}
function readConfigDoc(file) {
  let text;
  try {
    text = fs2.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return void 0;
    throw new SetupError("corrupt-config", `Cannot read ${file} (${e.code ?? "error"}); nothing was changed.`);
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new SetupError("corrupt-config", `${file} is not valid JSON (${e.message}); it was left untouched. Fix or move it, then try again.`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new SetupError("corrupt-config", `${file} is not a JSON object; it was left untouched.`);
  const d = doc;
  if (d.sources !== void 0 && (!d.sources || typeof d.sources !== "object" || Array.isArray(d.sources))) throw new SetupError("corrupt-config", `${file} has a "sources" value that is not an object; it was left untouched.`);
  return d;
}
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withLock(file, fn) {
  const lock = file + ".lock";
  fs2.mkdirSync(path2.dirname(file), { recursive: true });
  let fd = -1;
  const until = Date.now() + 5e3;
  for (; ; ) {
    try {
      fd = fs2.openSync(lock, "wx");
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw new SetupError("write-failed", `Cannot lock ${file} (${e.code ?? "error"}).`);
      try {
        if (Date.now() - fs2.statSync(lock).mtimeMs > 3e4) {
          fs2.unlinkSync(lock);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > until) throw new SetupError("write-failed", `${file} is being changed by another process (lock ${lock}); try again in a moment.`);
      await sleep(25);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      fs2.closeSync(fd);
    } catch {
    }
    try {
      fs2.unlinkSync(lock);
    } catch {
    }
  }
}
function writeAtomic(file, doc) {
  let target = file;
  try {
    if (fs2.lstatSync(file).isSymbolicLink()) target = fs2.realpathSync(file);
  } catch {
  }
  const tmp = `${target}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const fd = fs2.openSync(tmp, "w", 420);
    try {
      fs2.writeFileSync(fd, JSON.stringify(doc, null, 2) + "\n");
      fs2.fsyncSync(fd);
    } finally {
      fs2.closeSync(fd);
    }
    fs2.renameSync(tmp, target);
  } catch (e) {
    try {
      fs2.unlinkSync(tmp);
    } catch {
    }
    throw new SetupError("write-failed", `Could not write ${file} (${e.code ?? e.message}); nothing was changed.`);
  }
}
async function updateConfig(file, mutate) {
  return withLock(file, () => {
    const cur = readConfigDoc(file);
    const next = mutate(cur ?? {}, cur !== void 0);
    if (!next) return false;
    writeAtomic(file, next);
    return true;
  });
}
function configTarget(scope, o = {}) {
  const env = o.env ?? process.env;
  const cwd = o.cwd ?? process.cwd();
  const file = scope === "project" ? path2.join(canon(cwd), ".cortex", "ontology.json") : env["ONTOLOGY_CONFIG"] ? path2.resolve(cwd, env["ONTOLOGY_CONFIG"]) : path2.join(homeDir(env), ".cortex", "ontology.json");
  return { file, draftDir: path2.join(path2.dirname(file), "ontology") };
}
var DETECT_MAX_DEPTH = 3;
var DETECT_MAX_ENTRIES = 2e4;
var MAX_ENV_BYTES = 256 * 1024;
var DB_EXT = /\.(db|db3|sqlite|sqlite3|sdb)$/i;
var CONN_NAME = /^(?:[A-Z0-9_]*DATABASE_URL|DB_URL|DB_CONNECTION_STRING|[A-Z0-9_]*_DSN|DSN|PG(?:HOST|PORT|USER|PASSWORD|DATABASE|SERVICE|URL|SSLMODE)|PG_[A-Z0-9_]+|POSTGRES_[A-Z0-9_]+|POSTGRESQL_[A-Z0-9_]+|MYSQL_[A-Z0-9_]+|MONGO(?:DB)?_(?:URI|URL)|REDIS_URL)$/;
var ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
var SAFE_DB_NAME = /^[A-Za-z0-9_-]{1,128}$/;
var rel = (root, p) => path2.relative(root, p) || ".";
function findDatabaseName(v, depth = 0) {
  if (depth > 4 || !v || typeof v !== "object") return void 0;
  if (Array.isArray(v)) {
    for (const x of v) {
      const r = findDatabaseName(x, depth + 1);
      if (r) return r;
    }
    return void 0;
  }
  const o = v;
  for (const k of ["database", "database-name", "database_name", "db"]) if (typeof o[k] === "string" && SAFE_DB_NAME.test(o[k])) return o[k];
  for (const x of Object.values(o)) {
    const r = findDatabaseName(x, depth + 1);
    if (r) return r;
  }
  return void 0;
}
var readSmall = (file, max) => {
  try {
    const st = fs2.statSync(file);
    if (!st.isFile() || st.size > max) return void 0;
    return fs2.readFileSync(file, "utf8");
  } catch {
    return void 0;
  }
};
function registered(o) {
  const sqlite = /* @__PURE__ */ new Map();
  const stdb = /* @__PURE__ */ new Map();
  try {
    const cfg = loadConfig(void 0, o.env ?? process.env, o.cwd ?? process.cwd());
    for (const [n, e] of Object.entries(cfg.sources ?? {})) {
      if (e.source?.type === "sqlite") sqlite.set(canon(e.source.path), n);
      else if (e.source?.type === "stdb") stdb.set(e.source.database, n);
    }
  } catch {
  }
  return { sqlite, stdb };
}
async function detectSources(dir, o = {}) {
  const env = o.env ?? process.env;
  const cwd = o.cwd ?? process.cwd();
  const root = validateDir(dir ?? cwd, { cwd, env });
  const maxDepth = o.maxDepth ?? DETECT_MAX_DEPTH;
  const maxEntries = o.maxEntries ?? DETECT_MAX_ENTRIES;
  const reg = registered({ cwd, env });
  const canOpen = await sqliteAvailable();
  const scanned = { directories: 0, files: 0, truncated: false };
  const skipped = { symlinks: 0, ignoredDirs: 0, notDatabases: 0 };
  const candidates = [];
  const stdbDirs = /* @__PURE__ */ new Map();
  let opened = 0;
  const stdbAt = (d) => {
    let c = stdbDirs.get(d);
    if (!c) {
      c = { kind: "stdb-module", path: rel(root, d), connectable: false, reason: "" };
      stdbDirs.set(d, c);
      candidates.push(c);
    }
    return c;
  };
  const queue = [{ dir: root, depth: 0 }];
  let seen = 0;
  while (queue.length) {
    const { dir: d, depth } = queue.shift();
    scanned.directories++;
    let entries;
    try {
      entries = fs2.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const e of entries) {
      if (++seen > maxEntries) {
        scanned.truncated = true;
        break;
      }
      const full = path2.join(d, e.name);
      if (e.isSymbolicLink()) {
        skipped.symlinks++;
        continue;
      }
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name.startsWith(".")) {
          skipped.ignoredDirs++;
          continue;
        }
        if (depth < maxDepth) queue.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!e.isFile()) continue;
      scanned.files++;
      if (e.name === ".env" || e.name.startsWith(".env.") || e.name.endsWith(".env")) {
        const text = readSmall(full, MAX_ENV_BYTES);
        if (text === void 0) continue;
        const names = /* @__PURE__ */ new Set();
        for (const line of text.split(/\r?\n/)) {
          const m = ENV_LINE.exec(line);
          if (m && CONN_NAME.test(m[1])) names.add(m[1]);
        }
        if (names.size) candidates.push({ kind: "connection-variables", path: rel(root, full), connectable: false, names: [...names].sort(), reason: "found, adapter not available: only SQLite files and SpacetimeDB databases can be connected (the values were not read into this report)" });
        continue;
      }
      if (e.name === "spacetime.json" || e.name === "spacetime.local.json") {
        const c2 = stdbAt(d);
        const text = readSmall(full, 256 * 1024);
        let name;
        if (text !== void 0) {
          try {
            name = findDatabaseName(JSON.parse(text));
          } catch {
            try {
              name = findDatabaseName(JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")));
            } catch {
            }
          }
        }
        if (name && !c2.database) c2.database = name;
        continue;
      }
      if (e.name === "Cargo.toml") {
        const text = readSmall(full, 64 * 1024);
        if (text !== void 0 && /^\s*spacetimedb\s*=|^\s*\[dependencies\.spacetimedb\]/m.test(text)) stdbAt(d);
        continue;
      }
      let size = -1;
      try {
        size = fs2.statSync(full).size;
      } catch {
        continue;
      }
      if (size < 512) {
        if (DB_EXT.test(e.name)) skipped.notDatabases++;
        continue;
      }
      const h = readSqliteHeader(full);
      if (!h.isSqlite) {
        if (DB_EXT.test(e.name)) skipped.notDatabases++;
        continue;
      }
      const real = canon(full);
      const c = { kind: "sqlite", path: rel(root, full), connectable: false, reason: "", sizeBytes: size, walMode: h.wal };
      const already = reg.sqlite.get(real);
      if (already) {
        c.connectable = false;
        c.connectedAs = already;
        c.reason = `already connected as "${already}"`;
        candidates.push(c);
        continue;
      }
      const refusal = refusalFor(real, homesOf(env), false);
      if (refusal) {
        c.reason = `not connectable: ${refusal}`;
        candidates.push(c);
        continue;
      }
      if (!canOpen) {
        c.reason = "a SQLite database, but this Node.js has no built-in SQLite (needs Node 22.5 or newer), so it cannot be connected";
        candidates.push(c);
        continue;
      }
      const plan = planSqliteOpen(full);
      if (!plan.ok) {
        c.reason = `a SQLite database that cannot be opened safely: ${plan.reason}`;
        candidates.push(c);
        continue;
      }
      if (opened < 50) {
        opened++;
        try {
          const src = await SqliteSource.open(full);
          try {
            c.tables = (await src.tables()).length;
          } finally {
            src.close();
          }
        } catch {
        }
      }
      c.connectable = true;
      c.reason = `SQLite database${c.tables !== void 0 ? ` with ${c.tables} table${c.tables === 1 ? "" : "s"}/view${c.tables === 1 ? "" : "s"}` : ""}${h.wal ? " (WAL mode)" : ""}; can be connected read-only`;
      candidates.push(c);
    }
    if (scanned.truncated) break;
  }
  for (const c of stdbDirs.values()) {
    const dbName = c.database;
    if (dbName && reg.stdb.has(dbName)) {
      c.connectable = false;
      c.connectedAs = reg.stdb.get(dbName);
      c.reason = `a SpacetimeDB module is defined here; its database "${dbName}" is already connected as "${c.connectedAs}"`;
    } else if (dbName) {
      c.connectable = true;
      c.reason = `a SpacetimeDB module is defined here; its config names the database "${dbName}" (connect it with kind stdb; the SpacetimeDB CLI login supplies access, no password is needed here)`;
    } else {
      c.connectable = false;
      c.reason = "a SpacetimeDB module is defined here, but no config file states its database name: ask the user which published database to connect";
    }
  }
  const order = { sqlite: 0, "stdb-module": 1, "connection-variables": 2 };
  candidates.sort((a, b) => order[a.kind] - order[b.kind] || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const n = candidates.filter((c) => c.connectable).length;
  const message = candidates.length ? `Found ${candidates.length} candidate${candidates.length === 1 ? "" : "s"} in ${root} (${n} can be connected). Nothing was connected or changed.` : `No data sources found in ${root} (looked ${maxDepth} levels deep; ${scanned.files} files). Nothing was connected or changed.`;
  return { dir: root, candidates, scanned, skipped, message };
}
var MAX_TABLES = 200;
var NAME_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
var IDENT = /^[A-Za-z_]\w*$/;
var CREDENTIAL_KEYS = /^(token|password|passwd|secret|credential|credentials|apikey|api_key|key|dsn|connectionstring|connection_string|connection-string|url|uri|authorization|bearer)$/i;
var parseTables = (t) => {
  if (t === void 0 || t === null) return void 0;
  const list = (Array.isArray(t) ? t : String(t).split(",")).map((x) => String(x).trim()).filter(Boolean);
  for (const x of list) if (!IDENT.test(x)) throw new SetupError("bad-argument", `"${x}" is not a usable table name (letters, digits and _; it must not start with a digit).`);
  return list.length ? [...new Set(list)] : void 0;
};
var kebab = (s) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "") || "data";
function normalizeHost(host) {
  if (host === void 0 || host === null || String(host).trim() === "") return void 0;
  let u;
  try {
    u = new URL(String(host).trim());
  } catch {
    throw new SetupError("bad-argument", "The host is not a URL (use something like https://maincloud.spacetimedb.com).");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new SetupError("bad-argument", "The host must be an http:// or https:// URL.");
  if (u.username || u.password) throw new SetupError("credentials-refused", "The host URL must not carry a user name or password. Credentials are never stored here: the SpacetimeDB CLI login supplies access at run time.");
  if (u.search || u.hash) throw new SetupError("bad-argument", "The host must be a plain base URL (no query string or fragment).");
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
}
var siblings = (file) => {
  const dir = path2.dirname(file);
  const base = path2.basename(file);
  try {
    return fs2.readdirSync(dir).filter((n) => n === base || n.startsWith(base + "-") || n.startsWith(base + ".")).sort().join("\n");
  } catch {
    return "";
  }
};
var fingerprint = (file) => {
  try {
    const s = fs2.statSync(file);
    return `${s.size}:${s.mtimeMs}:${s.ino}`;
  } catch {
    return "gone";
  }
};
var NOT_CATEGORICAL = /(^|_)(uuid|guid|hash|token|url|uri|path|email|phone|address|description|notes?|comments?|message|body|text|content|title|json|payload)$/i;
var CATEGORICAL_MAX_VALUES = 40;
async function markCategoricalDimensions(source, ont, notes) {
  let probed = 0;
  for (const [id, d] of Object.entries(ont.dimensions)) {
    if (d.type !== "string" || d.values || NOT_CATEGORICAL.test(d.column)) continue;
    if (++probed > 30) break;
    const table = ont.entities[d.entity]?.table;
    if (!table) continue;
    try {
      const rows = await source.fetch(table, { columns: [d.column], limit: 2e3 });
      const seen = /* @__PURE__ */ new Set();
      let longest = 0;
      for (const r of rows) {
        const v = r[d.column];
        if (v === null || v === void 0 || v === "") continue;
        const t = String(v);
        seen.add(t);
        if (t.length > longest) longest = t.length;
        if (seen.size > CATEGORICAL_MAX_VALUES) break;
      }
      if (seen.size >= 1 && seen.size <= CATEGORICAL_MAX_VALUES && longest <= 60) {
        d.values = { sample: true };
        notes.push(`${id}: ${seen.size} distinct value${seen.size === 1 ? "" : "s"} seen \u2014 value words (e.g. "${[...seen][0]}") are matched against this column`);
      }
    } catch {
    }
  }
}
async function markUnmatchedJoins(source, ont, notes) {
  const values = async (entity, column) => {
    const rows = await source.fetch(ont.entities[entity].table, { columns: [column], limit: SCHEMA_ROWS });
    return new Set(rows.map((r) => r[column]).filter((v) => v !== null && v !== void 0 && v !== "").map(String));
  };
  for (const [id, j] of Object.entries(ont.joins ?? {})) {
    if (j.unreviewed || j.on.length !== 1) continue;
    try {
      const { left, right } = j.on[0];
      const l = await values(j.from, left);
      if (!l.size) continue;
      const r = await values(j.to, right);
      if (!r.size) continue;
      if ([...l].some((v) => r.has(v))) continue;
      j.unreviewed = true;
      j.description = `${j.description ?? id}. UNREVIEWED: no value of ${j.from}.${left} is found in ${j.to}.${right}, so this join matches no row. Fix or delete it; when it is right, delete the line "unreviewed": true.`;
      notes.push(`${id}: no value of ${j.from}.${left} is found in ${j.to}.${right} (0 rows match): the join is marked "unreviewed": true`);
    } catch {
    }
  }
}
var cleanTable = (s, notes) => {
  const out = { tables: [] };
  for (const t of s.tables) {
    if (!IDENT.test(t.name)) {
      notes.push(`table "${t.name}" has a name the engine cannot use safely (letters, digits and _ only) and was left out`);
      continue;
    }
    const cols = t.columns.filter((c) => IDENT.test(c.name));
    if (cols.length !== t.columns.length) notes.push(`${t.name}: ${t.columns.length - cols.length} column(s) with unusable names were left out`);
    out.tables.push({ ...t, columns: cols });
  }
  return out;
};
async function connectSource(o) {
  const env = o.env ?? process.env;
  const cwd = o.cwd ?? process.cwd();
  needWritable(env, "connect a data source");
  for (const k of Object.keys(o)) if (CREDENTIAL_KEYS.test(k)) throw new SetupError("credentials-refused", `"${k}" cannot be given: credentials are never accepted here, stored in the config, or put in a chat. For SpacetimeDB the CLI login (spacetime login) supplies access at run time; for a SQLite file the file permissions do.`);
  if (o.kind !== "sqlite" && o.kind !== "stdb") throw new SetupError(o.kind === void 0 ? "bad-argument" : "unsupported", o.kind === void 0 ? 'Say what to connect: kind "sqlite" (with a file path) or "stdb" (with a database name).' : `"${String(o.kind)}" cannot be connected: only sqlite files and SpacetimeDB (stdb) databases have adapters. A DATABASE_URL-style connection (Postgres, MySQL, \u2026) is not supported yet.`);
  const scope = o.scope === "project" ? "project" : "global";
  const only = parseTables(o.tables);
  const { file: configFile, draftDir } = configTarget(scope, { cwd, env });
  const existing = readConfigDoc(configFile);
  let spec;
  let where;
  let entryRoot;
  let method = "";
  let baseName;
  let access;
  let fileGuard;
  if (o.kind === "sqlite") {
    if (o.database !== void 0 || o.host !== void 0) throw new SetupError("bad-argument", "A sqlite connection takes a file path only (no database or host).");
    const v = validateDbFile(o.path, { cwd, env });
    if (!await sqliteAvailable()) throw new SetupError("unsupported", "This Node.js has no built-in SQLite (it needs Node 22.5 or newer), so a SQLite file cannot be connected.");
    const plan = planSqliteOpen(v.real);
    if (!plan.ok) throw new SetupError("source-error", plan.reason);
    spec = { type: "sqlite", path: v.real };
    where = v.real;
    entryRoot = path2.dirname(v.real);
    baseName = path2.basename(v.real).replace(/\.[^.]*$/, "");
    method = plan.immutable ? "opened read-only through the immutable URI (a WAL-mode database at rest: no -shm/-wal files are created)" : plan.wal ? "opened read-only (WAL-mode database in use: its -wal/-shm files already exist)" : "opened read-only (SQLITE_OPEN_READONLY) with PRAGMA query_only";
    fileGuard = { file: v.real, before: { sib: siblings(v.real), fp: fingerprint(v.real) } };
    access = { mode: "read-only", method, check: "pending" };
  } else {
    if (o.path !== void 0) throw new SetupError("bad-argument", "A stdb connection takes a database name (and optionally a host), not a file path.");
    const db = String(o.database ?? "").trim();
    if (!db) throw new SetupError("bad-argument", 'A SpacetimeDB database name is required (for example "my-database").');
    if (!SAFE_DB_NAME.test(db)) throw new SetupError("bad-argument", "That is not a usable database name (letters, digits, - and _; at most 128 characters). A connection string is never accepted.");
    const host = normalizeHost(o.host);
    spec = { type: "stdb", database: db, ...host ? { host } : {}, ...only ? { tables: only } : {} };
    where = `${db}@${host ?? "https://maincloud.spacetimedb.com"}`;
    baseName = db;
    method = "HTTP SQL endpoint, single SELECT statements only (anything else is refused before it is sent); the SpacetimeDB CLI token is read at run time and never stored";
    access = { mode: "read-only", method, check: "pending" };
  }
  const sources = existing?.sources ?? {};
  for (const [n, e] of Object.entries(sources)) {
    if (spec.type === "sqlite" && e.source?.type === "sqlite" && same(canon(e.source.path), spec.path)) throw new SetupError("already-added", `${spec.path} is already connected as "${n}". Remove it first to connect it again.`);
    if (spec.type === "stdb" && e.source?.type === "stdb" && e.source.database === spec.database && (e.source.host ?? "") === (spec.host ?? "")) throw new SetupError("already-added", `${spec.database} is already connected as "${n}". Remove it first to connect it again.`);
  }
  let name;
  const draftTaken = (n) => fs2.existsSync(path2.join(draftDir, `${n}.draft.json`));
  if (o.name !== void 0 && String(o.name).trim()) {
    name = String(o.name).trim().toLowerCase();
    if (!NAME_RE.test(name)) throw new SetupError("bad-argument", `"${o.name}" is not a usable name (letters, digits, . _ - ; at most 63 characters).`);
    if (ownEntry(sources, name)) throw new SetupError("id-in-use", `The name "${name}" is already used by another source; choose another name.`);
    if (draftTaken(name)) throw new SetupError("draft-exists", `A draft file for "${name}" already exists (${path2.join(draftDir, `${name}.draft.json`)}). Delete it or choose another name; it is never overwritten.`);
  } else {
    const b = kebab(baseName);
    name = b;
    for (let n = 2; ownEntry(sources, name) || draftTaken(name); n++) name = `${b}-${n}`;
  }
  const draftFile = path2.join(draftDir, `${name}.draft.json`);
  const notes = [];
  let source;
  let schema;
  let drafted;
  try {
    try {
      source = await (o.open ?? (async (s) => (await openSource(s)).source))(spec);
    } catch (e) {
      throw new SetupError("source-error", `Could not open the data source read-only: ${e.message}`);
    }
    let all;
    try {
      all = await source.tables();
    } catch (e) {
      throw new SetupError("source-error", `Could not list the tables: ${e.message}`);
    }
    const chosen = only ? all.filter((t) => only.includes(t)) : all.filter((t) => !t.startsWith("sqlite_"));
    if (only) {
      for (const t of only) if (!all.includes(t)) notes.push(`table "${t}" was asked for but does not exist in the source`);
    }
    if (chosen.length > MAX_TABLES) throw new SetupError("too-large", `The source has ${chosen.length} tables (limit ${MAX_TABLES}). Name the tables to include (tables: ["orders", "customers"]) so the draft stays reviewable.`);
    if (!chosen.length) throw new SetupError("bad-argument", only ? "None of the named tables exists in the source." : "The source has no tables to describe.");
    try {
      schema = cleanTable(await schemaFromSource(source, void 0, chosen), notes);
    } catch (e) {
      throw new SetupError("source-error", `Could not read the schema: ${e.message}`);
    }
    if (!schema.tables.length) throw new SetupError("bad-argument", "No table has a name and columns the engine can use.");
    drafted = introspect(schema, { name });
    await markCategoricalDimensions(source, drafted.ontology, drafted.report.reviewNotes);
    await markUnmatchedJoins(source, drafted.ontology, drafted.report.reviewNotes);
    try {
      validateOntology(JSON.parse(JSON.stringify(drafted.ontology)));
    } catch (e) {
      throw new SetupError("source-error", `The drafted ontology did not validate (${e.message}); nothing was written.`);
    }
    if (!Object.keys(drafted.ontology.entities).length) throw new SetupError("source-error", "No table could be described (every table was skipped); nothing was written.");
    if (fileGuard) {
      const after = { sib: siblings(fileGuard.file), fp: fingerprint(fileGuard.file) };
      if (after.sib !== fileGuard.before.sib || after.fp !== fileGuard.before.fp) throw new SetupError("write-failed", `The database or the files beside it changed while it was being read (${fileGuard.file}). Nothing was written; this should never happen, please report it.`);
      access.check = "verified: the database file (size, modification time) and the files beside it are identical before and after reading";
    } else {
      const sent = source.statements;
      if (Array.isArray(sent)) {
        for (const s of sent) assertSelectOnly(s);
        access.check = `verified: ${sent.length} statement${sent.length === 1 ? "" : "s"} sent, every one a single SELECT`;
      } else access.check = "every statement goes through the SELECT-only adapter";
    }
  } finally {
    try {
      source?.close?.();
    } catch {
    }
  }
  const { report } = drafted;
  const excluded = (drafted.ontology.governance?.excludeColumns ?? []).slice().sort();
  const cur = existing?.default;
  const curEntry = cur ? ownEntry(sources, cur) : void 0;
  const becomesDefault = !existing || !cur || !curEntry || curEntry.source?.type === "fixture";
  const real = (f) => path2.join(canon(path2.dirname(f)), path2.basename(f));
  const effective = configFiles(env, cwd).find((f) => {
    if (same(real(f), real(configFile))) return true;
    try {
      return fs2.statSync(f).isFile();
    } catch {
      return false;
    }
  });
  if (effective && !same(real(effective), real(configFile))) notes.push(`NOTE: ${effective} is read before ${configFile} and replaces it while you work here (the package reads the first config file it finds); this source is not visible from there until it is added to that file.`);
  if (scope === "project" && !env["ONTOLOGY_CONFIG"]) notes.push(`NOTE: a project config replaces the global one while you work in ${canon(cwd)} (the package reads the first config file it finds).`);
  const summary = {
    name,
    kind: o.kind,
    where,
    scope,
    dryRun: o.dryRun === true,
    configFile,
    draftFile,
    tables: schema.tables.map((t) => ({ name: t.name, columns: t.columns.length })),
    drafted: { entities: report.entities, dimensions: report.dimensions, metrics: report.metrics, joins: report.joins },
    excludedColumns: excluded,
    skippedTables: report.skippedTables,
    reviewNotes: report.reviewNotes,
    becomesDefault,
    reviewed: false,
    access,
    notes
  };
  if (o.dryRun) return summary;
  if (fs2.existsSync(draftFile)) throw new SetupError("draft-exists", `A draft file already exists at ${draftFile}; it is never overwritten.`);
  fs2.mkdirSync(draftDir, { recursive: true });
  writeAtomic(draftFile, drafted.ontology);
  const entry = { source: spec, ontology: draftFile, reviewed: false, addedAt: (o.now ?? /* @__PURE__ */ new Date()).toISOString(), ...entryRoot ? { root: entryRoot } : {} };
  try {
    await updateConfig(configFile, (doc, existed) => {
      const list = doc.sources ?? {};
      if (ownEntry(list, name)) throw new SetupError("id-in-use", `The name "${name}" was just taken in ${configFile}; try again.`);
      const curDefault = doc.default;
      const makeDefault = !existed || !curDefault || !ownEntry(list, curDefault) || ownEntry(list, curDefault).source?.type === "fixture";
      return { ...doc, sources: { ...list, [name]: entry }, ...makeDefault ? { default: name } : {} };
    });
  } catch (e) {
    try {
      fs2.unlinkSync(draftFile);
    } catch {
    }
    throw e;
  }
  return summary;
}
function isOlderVersion(v, cur = DRAFTER_VERSION) {
  const parse = (x) => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(x.trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const a = v ? parse(v) : null;
  const b = parse(cur);
  if (!a) return true;
  if (!b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
function looksDrafted(file) {
  try {
    return String(JSON.parse(fs2.readFileSync(file, "utf8")).description ?? "").startsWith("DRAFT generated by nexus-ontology");
  } catch {
    return false;
  }
}
function draftedByOf(file) {
  try {
    const j = JSON.parse(fs2.readFileSync(file, "utf8"));
    return typeof j.draftedBy === "string" ? j.draftedBy : null;
  } catch {
    return null;
  }
}
var draftedText = (by) => by ? `version ${by}` : "an earlier version (the file records none)";
var staleDraftNotice = (name, by) => `The definitions for "${name}" were drafted by ${draftedText(by)}; this is ${VERSION}. To pick up the new defaults: nexus-ontology remove ${name} --delete-draft, re-run \`nexus-ontology connect \u2026\` (the connect command that registered it; see \`nexus-ontology sources\`), review and approve it again. Until then the old definitions are used as they are.`;
async function draftOntologyFrom(source, name, only) {
  const all = await source.tables();
  const chosen = only?.length ? all.filter((t) => only.includes(t)) : all.filter((t) => !t.startsWith("sqlite_"));
  if (!chosen.length) throw new Error("the source has no tables to describe");
  const schema = cleanTable(await schemaFromSource(source, void 0, chosen), []);
  const drafted = introspect(schema, { name });
  await markCategoricalDimensions(source, drafted.ontology, drafted.report.reviewNotes);
  await markUnmatchedJoins(source, drafted.ontology, drafted.report.reviewNotes);
  validateOntology(JSON.parse(JSON.stringify(drafted.ontology)));
  if (!Object.keys(drafted.ontology.entities).length) throw new Error("no table could be described");
  return drafted.ontology;
}
async function refreshStaleDraft(name, entry, o = {}) {
  const file = entry.ontology;
  if (typeof entry.reviewed !== "boolean" || !file) return {};
  const by = draftedByOf(file);
  if (!isOlderVersion(by)) return {};
  const env = o.env ?? process.env;
  if (entry.reviewed === true) return { notice: staleDraftNotice(name, by) };
  if (by === null && !looksDrafted(file)) return { notice: `"${name}" is marked "reviewed": false, but ${file} records no "draftedBy" and does not look like a draft this package wrote, so it was NOT re-drafted. If you wrote it by hand, remove "reviewed" from the source's entry in the config (or run: nexus-ontology approve ${name}). If it is an old draft and you want a new one, add "draftedBy": "0.1.0" to the file.` };
  try {
    if (JSON.parse(fs2.readFileSync(file, "utf8")).revision) return { notice: staleDraftNotice(name, by) };
  } catch {
  }
  if (isReadOnly(env)) return { notice: `The unreviewed draft for "${name}" was made by ${draftedText(by)}; this is ${VERSION}, but the package is read-only here (ONTOLOGY_READONLY), so it was not re-drafted. Run any question from your own terminal (nexus-ontology ask "\u2026") and it is re-drafted, or: nexus-ontology remove ${name} --delete-draft, then connect again.` };
  let source;
  try {
    const old = JSON.parse(fs2.readFileSync(file, "utf8"));
    source = await (o.open ?? (async (spec) => (await openSource(spec)).source))(entry.source);
    const ont = await draftOntologyFrom(source, typeof old.name === "string" && old.name ? old.name : name, entry.source.type === "stdb" ? entry.source.tables : void 0);
    const backup = `${file}.${by ?? "unversioned"}.bak`;
    fs2.copyFileSync(file, backup);
    writeAtomic(file, ont);
    return { redrafted: true, backup, once: `The unreviewed draft for "${name}" was made by ${draftedText(by)}; it was re-drafted from the live source with ${VERSION} because it had not been approved (the previous file is kept as ${backup}). Look at the new draft, then: nexus-ontology approve ${name}.` };
  } catch (e) {
    return { notice: `The unreviewed draft for "${name}" was made by ${draftedText(by)} and could not be re-drafted now (${e.message}); the old draft is still in use. To redo it: nexus-ontology remove ${name} --delete-draft, then connect again.` };
  } finally {
    try {
      source?.close?.();
    } catch {
    }
  }
}
function locate(name, o) {
  const env = o.env ?? process.env;
  const cwd = o.cwd ?? process.cwd();
  const want = String(name ?? "").trim();
  if (!want) throw new SetupError("bad-argument", "A source name is required.");
  const known = [];
  for (const f of configFiles(env, cwd)) {
    const doc = readConfigDoc(f);
    if (!doc) continue;
    const key = Object.keys(doc.sources ?? {}).find((k) => k === want || k.toLowerCase() === want.toLowerCase());
    if (key) return { file: f, doc, entry: doc.sources[key] };
    known.push(...Object.keys(doc.sources ?? {}));
  }
  throw new SetupError("not-found", `No data source "${want}" is configured. Known: ${known.join(", ") || "(none)"}.`);
}
var keyOf = (doc, name) => Object.keys(doc.sources ?? {}).find((k) => k === name || k.toLowerCase() === name.toLowerCase()) ?? name;
async function approveDraft(name, o = {}) {
  const env = o.env ?? process.env;
  needWritable(env, "approve a draft");
  const { file, doc, entry } = locate(name, o);
  const key = keyOf(doc, name);
  const ontFile = entry.ontology ? path2.resolve(path2.dirname(file), entry.ontology) : "";
  if (entry.reviewed === void 0) throw new SetupError("not-a-draft", `"${key}" has no review state (it was written by hand, not drafted by connect), so there is nothing to approve.`);
  if (!ontFile) throw new SetupError("invalid-draft", `"${key}" has no ontology file configured.`);
  let ont;
  try {
    ont = loadOntology(ontFile);
  } catch (e) {
    throw new SetupError("invalid-draft", e instanceof OntologyError ? `The ontology file ${ontFile} is not valid, so "${key}" was NOT approved. Fix these and try again:
 - ${e.issues.join("\n - ")}` : `The ontology file ${ontFile} cannot be read (${e.message}), so "${key}" was NOT approved.`);
  }
  const counts = { entities: Object.keys(ont.entities).length, dimensions: Object.keys(ont.dimensions).length, metrics: Object.keys(ont.metrics).length, joins: Object.keys(ont.joins ?? {}).length };
  const unreviewedJoins = Object.entries(ont.joins ?? {}).filter(([, j]) => j.unreviewed).map(([id]) => id);
  if (entry.reviewed === true) return { name: key, configFile: file, ontologyFile: ontFile, alreadyApproved: true, reviewedAt: entry.reviewedAt ?? "", counts, unreviewedJoins };
  const at = (o.now ?? /* @__PURE__ */ new Date()).toISOString();
  await updateConfig(file, (d) => {
    const cur = d.sources?.[key];
    if (!cur) throw new SetupError("not-found", `"${key}" is no longer in ${file}.`);
    return { ...d, sources: { ...d.sources, [key]: { ...cur, reviewed: true, reviewedAt: at } } };
  });
  let revision;
  try {
    revision = (await mutateOntology(ontFile, { who: o.by ?? defaultWho(env), what: `approve draft "${key}"`, detail: { action: "approve", source: key }, now: o.now ?? /* @__PURE__ */ new Date() }, () => void 0)).revisionAfter;
  } catch {
  }
  return { name: key, configFile: file, ontologyFile: ontFile, alreadyApproved: false, reviewedAt: at, ...revision !== void 0 ? { revision } : {}, counts, unreviewedJoins };
}
async function removeSource(name, o = {}) {
  const env = o.env ?? process.env;
  needWritable(env, "remove a data source");
  const { file, doc, entry } = locate(name, o);
  const key = keyOf(doc, name);
  let newDefault;
  let remaining = [];
  await updateConfig(file, (d) => {
    const list = { ...d.sources ?? {} };
    if (!list[key]) throw new SetupError("not-found", `"${key}" is no longer in ${file}.`);
    delete list[key];
    remaining = Object.keys(list);
    const next = { ...d, sources: list };
    if (d.default === key) {
      if (remaining[0]) {
        next.default = remaining[0];
        newDefault = remaining[0];
      } else delete next.default;
    }
    return next;
  });
  let draftDeleted = false;
  if (o.deleteDraft && entry.ontology) {
    const f = path2.resolve(path2.dirname(file), entry.ontology);
    const dir = path2.join(path2.dirname(file), "ontology");
    if (path2.dirname(f) === dir && f.endsWith(".draft.json")) {
      try {
        fs2.rmSync(f, { force: true });
        draftDeleted = true;
      } catch {
      }
    }
  }
  return { name: key, configFile: file, draftDeleted, ...newDefault ? { newDefault } : {}, remaining };
}
var whereOf = (s) => !s ? "?" : s.type === "sqlite" ? s.path : s.type === "stdb" ? `${s.database}@${s.host ?? "https://maincloud.spacetimedb.com"}` : s.type === "multi" ? `${s.parts?.length ?? 0} parts` : "built-in demo data";
function listSources(o = {}) {
  const env = o.env ?? process.env;
  const cwd = o.cwd ?? process.cwd();
  const file = configFiles(env, cwd).find((f) => {
    try {
      return fs2.statSync(f).isFile();
    } catch {
      return false;
    }
  }) ?? null;
  const cfg = loadConfig(void 0, env, cwd);
  const pick = pickSource(cfg, cwd);
  const here = canon(cwd);
  const sources = Object.entries(cfg.sources ?? {}).map(([name, e]) => ({
    name,
    kind: e.source?.type ?? "?",
    where: whereOf(e.source),
    reviewed: typeof e.reviewed === "boolean" ? e.reviewed : null,
    default: cfg.default === name,
    readOnly: true,
    inScope: !!e.root && inside(canon(e.root), here),
    ...e.root ? { root: e.root } : {},
    ...e.addedAt ? { addedAt: e.addedAt } : {},
    ...e.ontology ? { ontology: e.ontology } : {},
    ...typeof e.reviewed === "boolean" && e.ontology ? (() => {
      const by = draftedByOf(e.ontology);
      return { draftedBy: by, ...isOlderVersion(by) && (by !== null || e.reviewed || looksDrafted(e.ontology)) ? { definitionsNote: e.reviewed ? staleDraftNotice(name, by) : `The unreviewed draft was made by ${draftedText(by)}; this is ${VERSION}. It is re-drafted from the live source on the next question (the old file is kept as a .bak beside it).` } : {} };
    })() : {}
  }));
  const demo = !file && !isNoDemo(env);
  const message = !sources.length ? demo ? "No data source is configured." : "No data source is connected yet." : pick.reason === "directory" ? `From ${cwd}, a question uses "${pick.name}" (its folder contains this directory).` : pick.reason === "default" ? `From ${cwd}, a question uses the default source "${pick.name}".` : `From ${cwd}, a question uses "${pick.name}" (the first source; no default is set).`;
  return { configFile: file, demo, sources: demo ? [{ name: "demo", kind: "fixture", where: "built-in synthetic demo data", reviewed: null, default: true, readOnly: true, inScope: false }] : sources, scope: { cwd, source: demo ? "demo" : pick.name ?? null, reason: demo ? "default" : pick.reason }, message: demo ? "No config file: only the built-in synthetic demo exists (it is never offered to the agent). Connect your own: nexus-ontology connect --sqlite <file> | --stdb <database>." : message };
}
function describeScope(cwd = process.cwd(), o = {}) {
  const r = listSources({ ...o, cwd });
  return { ...r.scope, message: r.message };
}
var kb = (n) => n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
function formatDetect(r) {
  const L = [r.message];
  for (const c of r.candidates) {
    const tag = c.connectable ? "CAN CONNECT" : c.kind === "connection-variables" ? "NOT SUPPORTED" : "cannot connect";
    L.push(`  [${tag}] ${c.kind} ${c.path}${c.sizeBytes ? ` (${kb(c.sizeBytes)})` : ""}`, `      ${c.reason}${c.names ? `: ${c.names.join(", ")}` : ""}`);
  }
  if (r.skipped.notDatabases) L.push(`  (${r.skipped.notDatabases} file${r.skipped.notDatabases === 1 ? "" : "s"} named like a database but without the SQLite header ${r.skipped.notDatabases === 1 ? "was" : "were"} ignored)`);
  return L.join("\n");
}
function formatConnect(s) {
  const L = [
    s.dryRun ? `Preview (nothing written): "${s.name}" would connect ${s.kind} ${s.where}` : `Connected "${s.name}" (${s.kind}) ${s.where}`,
    `  ${s.tables.length} table${s.tables.length === 1 ? "" : "s"}: ${s.tables.slice(0, 12).map((t) => `${t.name} (${t.columns} column${t.columns === 1 ? "" : "s"})`).join(", ")}${s.tables.length > 12 ? `, \u2026 +${s.tables.length - 12}` : ""}`,
    `  drafted ontology: ${s.drafted.entities} entities, ${s.drafted.dimensions} dimensions, ${s.drafted.metrics} metrics, ${s.drafted.joins} joins`,
    `  ${s.excludedColumns.length} secret-looking column${s.excludedColumns.length === 1 ? "" : "s"} excluded${s.excludedColumns.length ? ": " + s.excludedColumns.slice(0, 10).join(", ") : ""} (their values are never read)`,
    `  access: read-only. ${s.access.method}. ${s.access.check}`,
    `  ${s.dryRun ? "would write" : "wrote"} the draft ontology ${s.draftFile}`,
    `  ${s.dryRun ? "would register in" : "registered in"} ${s.configFile} (${s.scope})${s.becomesDefault ? " as the default source" : ""}`
  ];
  if (s.skippedTables.length) L.push(`  skipped tables: ${s.skippedTables.join(", ")}`);
  if (s.reviewNotes.length) L.push("  review notes:", ...s.reviewNotes.slice(0, 25).map((n) => `    - ${n}`), ...s.reviewNotes.length > 25 ? [`    \u2026 +${s.reviewNotes.length - 25} more (all of them are in the draft's report: nexus-ontology introspect)`] : []);
  for (const n of s.notes) L.push(`  ${n}`);
  L.push(s.dryRun ? `  The draft is usable at once, but every answer from it says its definitions are UNREVIEWED until you approve it (nexus-ontology approve ${s.name}).` : `  Answers from "${s.name}" are marked UNREVIEWED until you approve the draft (edit ${s.draftFile} first if you like, then: nexus-ontology approve ${s.name}).`);
  L.push(s.dryRun ? "  Next: run it again without --dry-run to connect for real." : `  Next: 1. look at the draft (${s.draftFile})  2. nexus-ontology approve ${s.name}  3. ask: nexus-ontology ask "<question>"   (from the harness: cortex data "<question>")`);
  return L.join("\n");
}
function formatApprove(s) {
  return s.alreadyApproved ? `"${s.name}" is already approved${s.reviewedAt ? ` (${s.reviewedAt})` : ""}.` : `Approved "${s.name}": ${s.counts.entities} entities, ${s.counts.dimensions} dimensions, ${s.counts.metrics} metrics, ${s.counts.joins} joins from ${s.ontologyFile}. Answers from it are no longer marked unreviewed.${s.unreviewedJoins.length ? ` ${s.unreviewedJoins.length} proposed join${s.unreviewedJoins.length === 1 ? " is" : "s are"} still marked "unreviewed" in the draft (${s.unreviewedJoins.join(", ")}): answers that use one say so until you delete its "unreviewed": true line.` : ""} Ask with: nexus-ontology ask "<question>"   (from the harness: cortex data "<question>").`;
}
function formatRemove(s) {
  return `Removed "${s.name}" from ${s.configFile}${s.draftDeleted ? " and deleted its draft file" : ""}. The database itself was not touched.${s.newDefault ? ` The default source is now "${s.newDefault}".` : ""}${s.remaining.length ? "" : " No sources remain."}`;
}
function formatSources(r) {
  const flags = (s) => [s.default ? "default" : "", s.reviewed === false ? "UNREVIEWED draft" : s.reviewed === true ? "reviewed" : "hand-written (no review state)", "read-only", s.inScope ? "in scope here" : ""].filter(Boolean).join(" \xB7 ");
  const L = [r.message, ...r.sources.map((s) => `  ${s.default ? "*" : " "} ${s.name}  ${s.kind}  ${s.where}  [${flags(s)}]`), ...r.configFile ? [`  config: ${r.configFile}`] : []];
  if (!r.sources.length || r.demo && r.sources.length === 1) L.push("Next: nexus-ontology detect [dir]   to look for databases, then: nexus-ontology connect --sqlite <file> | --stdb <database>   (from the harness: cortex ontology connect \u2026)");
  for (const s of r.sources.filter((x) => x.definitionsNote)) L.push(`Note: ${s.definitionsNote}`);
  for (const s of r.sources.filter((x) => x.reviewed === false)) L.push(`Next: look at the draft${s.ontology ? ` (${s.ontology})` : ""}, then: nexus-ontology approve ${s.name}   (answers from "${s.name}" say UNREVIEWED until then)`);
  return L.join("\n");
}

export {
  defaultWho,
  resolveSource,
  mutateOntology,
  SetupError,
  isReadOnly,
  needWritable,
  REFUSED_PATHS,
  validateDir,
  validateDbFile,
  withLock,
  writeAtomic,
  configTarget,
  DETECT_MAX_DEPTH,
  DETECT_MAX_ENTRIES,
  detectSources,
  MAX_TABLES,
  CATEGORICAL_MAX_VALUES,
  markCategoricalDimensions,
  markUnmatchedJoins,
  connectSource,
  isOlderVersion,
  draftedByOf,
  staleDraftNotice,
  draftOntologyFrom,
  refreshStaleDraft,
  locate,
  approveDraft,
  removeSource,
  listSources,
  describeScope,
  formatDetect,
  formatConnect,
  formatApprove,
  formatRemove,
  formatSources
};
//# sourceMappingURL=chunk-WCTPS4R2.js.map

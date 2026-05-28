#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const skillRoot = path.resolve(__dirname, "..");
const manifestDir = path.join(os.homedir(), ".codex", "send-to-wecom");
const manifestPath = path.join(manifestDir, "manifest.json");
const configDir = process.env.WECOM_CLI_CONFIG_DIR || path.join(os.homedir(), ".config", "wecom");
const localWecomCli = path.join(__dirname, "node_modules", ".bin", process.platform === "win32" ? "wecom-cli.cmd" : "wecom-cli");
const converterPath = path.join(__dirname, "convert_to_markdown.py");

const SUPPORTED_EXTS = new Set([".md", ".markdown", ".txt", ".docx", ".csv", ".xlsx", ".html", ".htm"]);
const SKIP_DIRS = new Set([".git", "node_modules", ".conda", ".venv", "__pycache__", ".cache", "dist", "build"]);

function usage() {
  return `send-to-wecom

Usage:
  node send_to_wecom.mjs doctor
  node send_to_wecom.mjs auth init
  node send_to_wecom.mjs capabilities
  node send_to_wecom.mjs sync --inputs <paths...>
  node send_to_wecom.mjs sync --inputs <paths...> --execute --confirm
  node send_to_wecom.mjs manifest list
  node send_to_wecom.mjs manifest get --path <source-path>

Defaults:
  - sync is dry-run unless --execute is present.
  - WeCom writes require both --execute and --confirm.
  - V1 creates/updates WeCom online docs only; it does not upload raw files to WeDrive.
  - auth init starts the per-user WeCom QR authorization flow through wecom-cli.
`;
}

function parseArgs(argv) {
  const flags = { execute: false, confirm: false, dryRun: true };
  const values = { inputs: [] };
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--execute") {
      flags.execute = true;
      flags.dryRun = false;
    } else if (arg === "--dry-run") {
      flags.dryRun = true;
      flags.execute = false;
    } else if (arg === "--confirm") {
      flags.confirm = true;
    } else if (arg === "--inputs") {
      while (argv[i + 1] && !argv[i + 1].startsWith("--")) {
        values.inputs.push(argv[i + 1]);
        i += 1;
      }
    } else if (arg === "--input") {
      if (!argv[i + 1]) throw new Error("--input requires a path.");
      values.inputs.push(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        values[key] = true;
      } else {
        values[key] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }

  return { flags, values, positional };
}

function printJson(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function redact(value) {
  if (typeof value !== "string") return value;
  return value
    .replace(/("([^"]*(secret|token|cookie|password|corpsecret|botsecret|encodingaeskey|authorization|api[_-]?key|access[_-]?key|private[_-]?key)[^"]*)"\s*:\s*")([^"]+)(")/gi, "$1[REDACTED]$5")
    .replace(/((^|\s)[A-Z0-9_]*(SECRET|TOKEN|COOKIE|PASSWORD|AUTHORIZATION|API_KEY|ACCESS_KEY|PRIVATE_KEY|ENCODINGAESKEY|BOTSECRET|CORPSECRET)[A-Z0-9_]*=)([^\s]+)/g, "$1[REDACTED]");
}

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || __dirname,
    encoding: "utf8",
    stdio: options.stdio || "pipe",
    env: process.env,
    maxBuffer: options.maxBuffer || 50 * 1024 * 1024
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: redact(result.stdout || ""),
    stderr: redact(result.stderr || ""),
    error: result.error ? result.error.message : null
  };
}

function getWecomCliCommand() {
  if (fs.existsSync(localWecomCli)) return localWecomCli;
  return "wecom-cli";
}

function getPythonCommand() {
  if (process.env.SEND_TO_WECOM_PYTHON) return process.env.SEND_TO_WECOM_PYTHON;
  const bundled = path.join(os.homedir(), ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies", "python", "bin", "python3");
  if (fs.existsSync(bundled)) return bundled;
  return "python3";
}

function parseJsonFromOutput(output) {
  const trimmed = (output || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function allNestedValues(value, seen = new Set()) {
  const values = [];
  if (value === null || value === undefined) return values;
  if (typeof value === "string") {
    values.push(value);
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        values.push(...allNestedValues(JSON.parse(trimmed), seen));
      } catch {
        // Ignore non-JSON strings.
      }
    }
    return values;
  }
  if (typeof value !== "object") {
    values.push(value);
    return values;
  }
  if (seen.has(value)) return values;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) values.push(...allNestedValues(item, seen));
  } else {
    for (const item of Object.values(value)) values.push(...allNestedValues(item, seen));
  }
  return values;
}

function findDeepKey(value, key, seen = new Set()) {
  if (!value || typeof value !== "object") return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);
  if (Object.prototype.hasOwnProperty.call(value, key)) return value[key];
  for (const item of Object.values(value)) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
        try {
          const found = findDeepKey(JSON.parse(trimmed), key, seen);
          if (found !== undefined) return found;
        } catch {
          // Ignore non-JSON strings.
        }
      }
    } else if (item && typeof item === "object") {
      const found = findDeepKey(item, key, seen);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function businessOk(result) {
  if (result.status !== 0) return false;
  const parsed = parseJsonFromOutput(result.stdout);
  const errcode = findDeepKey(parsed, "errcode");
  if (errcode === undefined || errcode === null) return true;
  return Number(errcode) === 0;
}

function requireWriteConfirmation(flags) {
  if (!flags.execute || !flags.confirm) {
    throw new Error("Refusing to write to WeCom: sync execution requires --execute --confirm.");
  }
}

function ensureManifestShape(raw) {
  if (!raw || typeof raw !== "object") {
    return { version: 1, updated_at: null, records: {} };
  }
  if (raw.records && typeof raw.records === "object" && !Array.isArray(raw.records)) {
    return { version: raw.version || 1, updated_at: raw.updated_at || null, records: raw.records };
  }
  if (Array.isArray(raw.records)) {
    const records = {};
    for (const item of raw.records) {
      if (item?.source_path) records[item.source_path] = item;
    }
    return { version: raw.version || 1, updated_at: raw.updated_at || null, records };
  }
  return { version: 1, updated_at: null, records: {} };
}

function readManifest() {
  if (!fs.existsSync(manifestPath)) return ensureManifestShape(null);
  return ensureManifestShape(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
}

function writeManifest(manifest) {
  fs.mkdirSync(manifestDir, { recursive: true });
  manifest.version = 1;
  manifest.updated_at = new Date().toISOString();
  const temp = `${manifestPath}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.renameSync(temp, manifestPath);
}

function resolveSource(input) {
  return path.resolve(process.cwd(), input);
}

function shouldSkipDir(name) {
  return SKIP_DIRS.has(name) || (name.startsWith(".") && name !== ".well-known");
}

function walkFiles(root) {
  const result = [];
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.name !== ".DS_Store")
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!shouldSkipDir(entry.name)) walk(full);
      } else if (entry.isFile()) {
        result.push(full);
      }
    }
  }
  walk(root);
  return result;
}

function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function hashSource(sourcePath) {
  const stat = fs.statSync(sourcePath);
  const hash = crypto.createHash("sha256");
  if (stat.isDirectory()) {
    for (const filePath of walkFiles(sourcePath)) {
      const relative = path.relative(sourcePath, filePath);
      hash.update(relative);
      hash.update("\0");
      hash.update(fs.readFileSync(filePath));
      hash.update("\0");
    }
    return hash.digest("hex");
  }
  return hashFile(sourcePath);
}

function isSupportedFile(filePath) {
  return SUPPORTED_EXTS.has(path.extname(filePath).toLowerCase());
}

function collectSources(inputs) {
  const collected = [];
  const seen = new Set();
  for (const rawInput of inputs) {
    const sourcePath = resolveSource(rawInput);
    if (!fs.existsSync(sourcePath)) {
      collected.push({ source_path: sourcePath, status: "missing", reason: "Path does not exist." });
      continue;
    }
    const stat = fs.statSync(sourcePath);
    const add = (item) => {
      if (seen.has(item.source_path)) return;
      seen.add(item.source_path);
      collected.push(item);
    };
    if (stat.isDirectory()) {
      add({ source_path: sourcePath, source_kind: "directory-index", convertible: true });
      for (const filePath of walkFiles(sourcePath)) {
        if (isSupportedFile(filePath)) {
          add({ source_path: filePath, source_kind: "file", convertible: true });
        }
      }
    } else if (stat.isFile() && isSupportedFile(sourcePath)) {
      add({ source_path: sourcePath, source_kind: "file", convertible: true });
    } else {
      add({ source_path: sourcePath, status: "unsupported", reason: "Unsupported top-level file type in V1." });
    }
  }
  return collected;
}

function convertSource(sourcePath) {
  const result = runCommand(getPythonCommand(), [converterPath, "--source", sourcePath], { maxBuffer: 100 * 1024 * 1024 });
  const parsed = parseJsonFromOutput(result.stdout);
  if (result.status !== 0 || !parsed?.ok) {
    const message = parsed?.error || result.stderr || result.error || "Unknown conversion error.";
    throw new Error(`Failed to convert ${sourcePath}: ${message}`);
  }
  return parsed;
}

function buildPlan(inputs, manifest) {
  if (!inputs.length) throw new Error("sync requires --inputs <paths...>.");
  const collected = collectSources(inputs);
  const actions = [];
  const now = new Date().toISOString();

  for (const item of collected) {
    if (!item.convertible) {
      actions.push({
        action: item.status || "unsupported",
        source_path: item.source_path,
        reason: item.reason || "Not convertible in V1."
      });
      continue;
    }

    try {
      const converted = convertSource(item.source_path);
      const sourceHash = hashSource(item.source_path);
      const existing = manifest.records[item.source_path] || null;
      const target = {
        source_path: item.source_path,
        source_kind: converted.source_kind,
        source_hash: sourceHash,
        title: converted.title,
        converter: converted.converter,
        markdown: converted.markdown,
        markdown_length: converted.markdown_length,
        raw_assets_count: Array.isArray(converted.raw_assets) ? converted.raw_assets.length : 0,
        unsupported_files_count: Array.isArray(converted.unsupported_files) ? converted.unsupported_files.length : 0
      };

      if (existing?.docid || existing?.url) {
        if (existing.source_hash === sourceHash && existing.status === "active") {
          actions.push({
            action: "skip",
            ...target,
            markdown: undefined,
            docid: existing.docid || null,
            url: existing.url || null,
            reason: "Source hash unchanged."
          });
        } else {
          actions.push({
            action: "update",
            ...target,
            docid: existing.docid || null,
            url: existing.url || null,
            previous_hash: existing.source_hash || null
          });
        }
      } else {
        actions.push({
          action: "create",
          ...target,
          planned_at: now
        });
      }
    } catch (error) {
      actions.push({
        action: "unsupported",
        source_path: item.source_path,
        reason: error.message
      });
    }
  }

  for (const record of Object.values(manifest.records)) {
    if (record?.source_path && !fs.existsSync(record.source_path)) {
      actions.push({
        action: "orphan",
        source_path: record.source_path,
        title: record.title || null,
        docid: record.docid || null,
        url: record.url || null,
        reason: "Local source no longer exists. V1 reports only and does not delete WeCom docs."
      });
    }
  }

  return actions;
}

function publicAction(action) {
  const copy = { ...action };
  delete copy.markdown;
  return copy;
}

function summarizeActions(actions) {
  const summary = {};
  for (const action of actions) summary[action.action] = (summary[action.action] || 0) + 1;
  return summary;
}

function executeCreate(action) {
  const createPayload = { doc_type: 3, doc_name: action.title };
  const createResult = runCommand(getWecomCliCommand(), ["doc", "create_doc", "--json", JSON.stringify(createPayload)]);
  if (!businessOk(createResult)) {
    throw new Error(`WeCom create_doc failed for ${action.source_path}: ${createResult.stderr || createResult.stdout || createResult.error}`);
  }
  const parsed = parseJsonFromOutput(createResult.stdout);
  const docid = findDeepKey(parsed, "docid");
  const url = findDeepKey(parsed, "url");
  if (!docid && !url) {
    throw new Error(`WeCom create_doc did not return docid or url for ${action.source_path}.`);
  }

  const editPayload = {
    content: action.markdown,
    content_type: 1
  };
  if (docid) editPayload.docid = docid;
  else editPayload.url = url;

  const editResult = runCommand(getWecomCliCommand(), ["doc", "edit_doc_content", "--json", JSON.stringify(editPayload)]);
  if (!businessOk(editResult)) {
    throw new Error(`WeCom edit_doc_content failed after create for ${action.source_path}: ${editResult.stderr || editResult.stdout || editResult.error}`);
  }

  return { docid: docid || null, url: url || null, createResult, editResult };
}

function executeUpdate(action) {
  const editPayload = {
    content: action.markdown,
    content_type: 1
  };
  if (action.docid) editPayload.docid = action.docid;
  else if (action.url) editPayload.url = action.url;
  else throw new Error(`Cannot update ${action.source_path}: missing docid/url in manifest.`);

  const editResult = runCommand(getWecomCliCommand(), ["doc", "edit_doc_content", "--json", JSON.stringify(editPayload)]);
  if (!businessOk(editResult)) {
    throw new Error(`WeCom edit_doc_content failed for ${action.source_path}: ${editResult.stderr || editResult.stdout || editResult.error}`);
  }
  return { docid: action.docid || null, url: action.url || null, editResult };
}

function recordFromAction(action, result) {
  return {
    source_path: action.source_path,
    source_kind: action.source_kind,
    source_hash: action.source_hash,
    title: action.title,
    docid: result.docid || null,
    url: result.url || null,
    last_synced_at: new Date().toISOString(),
    converter: action.converter,
    status: "active"
  };
}

function executeSync(actions, manifest) {
  const results = [];
  for (const action of actions) {
    if (action.action === "create") {
      const result = executeCreate(action);
      manifest.records[action.source_path] = recordFromAction(action, result);
      writeManifest(manifest);
      results.push({ action: "create", source_path: action.source_path, docid: result.docid, url: result.url, ok: true });
    } else if (action.action === "update") {
      const result = executeUpdate(action);
      manifest.records[action.source_path] = recordFromAction(action, result);
      writeManifest(manifest);
      results.push({ action: "update", source_path: action.source_path, docid: result.docid, url: result.url, ok: true });
    } else {
      results.push({ action: action.action, source_path: action.source_path, ok: true, skipped: true, reason: action.reason || null });
    }
  }
  return results;
}

function schemaProbe(category, method) {
  const result = runCommand(getWecomCliCommand(), [category, method, "--schema"]);
  const parsed = parseJsonFromOutput(result.stdout);
  const props = parsed?.inputSchema?.properties ? Object.keys(parsed.inputSchema.properties) : [];
  const combined = `${result.stdout}\n${result.stderr}\n${result.error || ""}`.trim();
  let status = "error_or_unavailable";
  if (result.status === 0 && parsed?.inputSchema) status = "available";
  else if (combined.includes("暂不支持授权机器人") || combined.includes("授权")) status = "blocked_by_authorization";
  return {
    category,
    method,
    status,
    properties: props,
    required: Array.isArray(parsed?.inputSchema?.required) ? parsed.inputSchema.required : [],
    message: parsed?.description || combined
  };
}

function doctor() {
  const pythonCheck = runCommand(getPythonCommand(), [converterPath, "--check"]);
  const authorized = fs.existsSync(path.join(configDir, "bot.enc"));
  const wecomVersion = runCommand(getWecomCliCommand(), ["--version"]);
  const payload = {
    skillRoot,
    scriptsDir: __dirname,
    manifestPath,
    manifestPresent: fs.existsSync(manifestPath),
    configDir,
    credentialFilePresent: authorized,
    authorized,
    nextAction: authorized ? null : "Run node send_to_wecom.mjs auth init to start WeCom QR authorization.",
    localWecomCliFound: fs.existsSync(localWecomCli),
    node: process.version,
    python: parseJsonFromOutput(pythonCheck.stdout),
    checks: [
      {
        label: "wecom-cli",
        command: getWecomCliCommand(),
        ok: wecomVersion.status === 0,
        output: (wecomVersion.stdout || wecomVersion.stderr || wecomVersion.error || "").trim()
      },
      {
        label: "converter",
        command: getPythonCommand(),
        ok: pythonCheck.status === 0
      }
    ]
  };
  printJson(payload);
  return payload.checks.every((check) => check.ok) ? 0 : 1;
}

function authCommand(subcommand) {
  if (subcommand !== "init") {
    throw new Error(`Unknown auth subcommand: ${subcommand || "(missing)"}`);
  }
  const command = getWecomCliCommand();
  process.stderr.write("Starting WeCom QR authorization with wecom-cli init --noninteractive...\n");
  const result = spawnSync(command, ["init", "--noninteractive"], {
    cwd: __dirname,
    stdio: "inherit",
    env: process.env
  });
  if (result.error) {
    printJson({ ok: false, command, error: result.error.message });
    return 1;
  }
  return result.status || 0;
}

function capabilities() {
  const probes = [
    schemaProbe("doc", "create_doc"),
    schemaProbe("doc", "edit_doc_content"),
    schemaProbe("doc", "get_doc_content")
  ];
  const createProps = probes.find((probe) => probe.method === "create_doc")?.properties || [];
  printJson({
    generatedAt: new Date().toISOString(),
    manifestPath,
    credentialFilePresent: fs.existsSync(path.join(configDir, "bot.enc")),
    probes,
    summary: {
      docCreateAvailable: probes.find((probe) => probe.method === "create_doc")?.status === "available",
      docEditAvailable: probes.find((probe) => probe.method === "edit_doc_content")?.status === "available",
      docReadAvailable: probes.find((probe) => probe.method === "get_doc_content")?.status === "available",
      createDocSupportsTargetFolder: createProps.some((prop) => ["spaceid", "fatherid", "folderid"].includes(prop))
    },
    v1Boundary: "BOT-only: creates/updates WeCom online docs; no raw file upload and no shared-space folder placement."
  });
  return 0;
}

function manifestCommand(subcommand, values) {
  const manifest = readManifest();
  if (subcommand === "list") {
    printJson({
      manifestPath,
      count: Object.keys(manifest.records).length,
      records: Object.values(manifest.records)
    });
    return 0;
  }
  if (subcommand === "get") {
    const source = values.path || values.source;
    if (!source) throw new Error("manifest get requires --path <source-path>.");
    const sourcePath = resolveSource(source);
    printJson({
      manifestPath,
      source_path: sourcePath,
      record: manifest.records[sourcePath] || null
    });
    return manifest.records[sourcePath] ? 0 : 1;
  }
  throw new Error(`Unknown manifest subcommand: ${subcommand || "(missing)"}`);
}

function syncCommand(flags, values, extraInputs) {
  const inputs = [...values.inputs, ...extraInputs];
  const manifest = readManifest();
  const actions = buildPlan(inputs, manifest);

  if (!flags.execute || flags.dryRun) {
    printJson({
      mode: "dry-run",
      manifestPath,
      summary: summarizeActions(actions),
      actions: actions.map(publicAction),
      note: "Dry-run only. No WeCom writes and no manifest writes were performed."
    });
    return 0;
  }

  requireWriteConfirmation(flags);
  const results = executeSync(actions, manifest);
  printJson({
    mode: "execute",
    manifestPath,
    summary: summarizeActions(actions),
    results
  });
  return results.every((item) => item.ok) ? 0 : 1;
}

function main() {
  try {
    const command = process.argv[2] || "help";
    const { flags, values, positional } = parseArgs(process.argv.slice(3));
    if (command === "help" || command === "--help" || command === "-h") {
      process.stdout.write(usage());
      return 0;
    }
    if (command === "doctor") return doctor();
    if (command === "auth") return authCommand(positional[0]);
    if (command === "capabilities") return capabilities();
    if (command === "sync") return syncCommand(flags, values, positional);
    if (command === "manifest") return manifestCommand(positional[0], values);
    throw new Error(`Unknown command: ${command}`);
  } catch (error) {
    printJson({ ok: false, error: error.message });
    return 1;
  }
}

process.exitCode = main();

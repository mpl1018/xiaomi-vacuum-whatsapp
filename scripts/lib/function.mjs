// Loads functions/xiaomi-vacuum/index.js exactly as Kapso runs it (a plain script that
// defines `handler`), so the local CLI, login script and tests share the deployed code.
import { readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const FUNCTION_PATH = path.join(ROOT, "functions/xiaomi-vacuum/index.js");
export const ENV_PATH = path.join(ROOT, ".env.local");
const KV_PATH = path.join(ROOT, ".kv-local.json");

const EXPORTS = [
  "handler",
  "runCommand",
  "XiaomiCloud",
  "signedRequest",
  "loginWithPassToken",
  "fetchServiceToken",
  "findCookie",
  "parseJson",
  "decryptJson",
  "rc4",
  "signNonce",
  "encryptParams",
  "encryptedSignature",
  "generateNonce",
  "base64ToBytes",
  "bytesToBase64",
  "apiBaseUrl",
  "cookieHeader",
  "isAllowedPhone",
  "DEFAULT_USER_AGENT",
  "SDK_VERSION",
  "MODEL",
];

export function loadFunction() {
  const code = readFileSync(FUNCTION_PATH, "utf8");
  // eslint-disable-next-line no-new-func
  return new Function(`${code}\nreturn { ${EXPORTS.join(", ")} };`)();
}

export function readEnvFile(file = ENV_PATH) {
  if (!existsSync(file)) return {};
  const env = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match) env[match[1]] = match[2].replace(/^"(.*)"$/, "$1");
  }
  return env;
}

export function writeEnvFile(values, file = ENV_PATH) {
  const existing = readEnvFile(file);
  const merged = { ...existing, ...values };
  const body = Object.entries(merged)
    .map(([key, value]) => `${key}=${value ?? ""}`)
    .join("\n");
  writeFileSync(file, `${body}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return merged;
}

// Minimal stand-in for the Kapso project KV binding, persisted to .kv-local.json.
export function fileKV(file = KV_PATH) {
  const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
  const save = (data) => writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  return {
    async get(key, options = {}) {
      const value = load()[key];
      if (value === undefined) return null;
      return options.type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value) {
      const data = load();
      data[key] = value;
      save(data);
    },
    async delete(key) {
      const data = load();
      delete data[key];
      save(data);
    },
  };
}

export async function invoke(fn, env, body) {
  const request = new Request("https://local.invoke/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const response = await fn.handler(request, env);
  return response.json();
}

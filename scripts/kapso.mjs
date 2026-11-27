#!/usr/bin/env node
// Kapso helpers that the CLI doesn't cover, using the Platform API and KAPSO_API_KEY
// (from the environment or .env.local).
//
//   npm run kapso -- secrets            # upload the function secrets from .env.local
//   npm run kapso -- invoke status      # run the deployed function (from Cloudflare)
//   npm run kapso -- invoke clean_rooms --rooms '["pasillo"]' --dry_run true
import { readEnvFile } from "./lib/function.mjs";

const API = "https://api.kapso.ai/platform/v1";
const FUNCTION_SLUG = "xiaomi-vacuum";
const SECRET_NAMES = [
  "XIAOMI_USER_ID",
  "XIAOMI_PASS_TOKEN",
  "XIAOMI_SSECURITY",
  "XIAOMI_SERVICE_TOKEN",
  "XIAOMI_DEVICE_ID",
  "XIAOMI_REGION",
  "VACUUM_DID",
  "ALLOWED_PHONES",
];

const localEnv = readEnvFile();
const apiKey = process.env.KAPSO_API_KEY || localEnv.KAPSO_API_KEY;
if (!apiKey) {
  console.error("Falta KAPSO_API_KEY (en el entorno o en .env.local). Créala en Kapso → API keys.");
  process.exit(1);
}

async function api(method, path, body) {
  const response = await fetch(API + path, {
    method,
    headers: { "X-API-Key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!response.ok) {
    const detail = typeof json === "string" ? json : JSON.stringify(json);
    throw new Error(`${method} ${path} → HTTP ${response.status}: ${detail?.slice(0, 300)}`);
  }
  return json;
}

async function findFunction() {
  const response = await api("GET", "/functions?per_page=100");
  const list = Array.isArray(response) ? response : response?.data || [];
  const fn = list.find((item) => item.slug === FUNCTION_SLUG);
  if (!fn) throw new Error(`No existe la función "${FUNCTION_SLUG}" en Kapso. Ejecuta primero \`kapso push\`.`);
  return fn;
}

async function syncSecrets() {
  const fn = await findFunction();
  const existing = await api("GET", `/functions/${fn.id}/secrets`);
  // The API answers { data: { secrets: [...] } }; older docs show { data: [...] }.
  const list = Array.isArray(existing?.data) ? existing.data : existing?.data?.secrets || [];
  const names = new Set(list.map((secret) => secret.name));
  for (const name of SECRET_NAMES) {
    const value = localEnv[name];
    if (!value) {
      console.log(`  ⚠️  ${name}: vacío en .env.local, no se sube`);
      continue;
    }
    if (names.has(name)) await api("DELETE", `/functions/${fn.id}/secrets/${name}`);
    await api("POST", `/functions/${fn.id}/secrets`, { secret: { name, value } });
    console.log(`  ✓ ${name}`);
  }
  console.log(`Secretos de "${FUNCTION_SLUG}" actualizados.`);
}

function parseInput(args) {
  const [command = "status", ...rest] = args;
  const input = { command };
  for (let i = 0; i < rest.length; i += 1) {
    if (!rest[i].startsWith("--")) continue;
    const key = rest[i].slice(2);
    const raw = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[(i += 1)] : "true";
    try {
      input[key] = JSON.parse(raw);
    } catch {
      input[key] = raw;
    }
  }
  return input;
}

async function invoke(args) {
  const fn = await findFunction();
  const started = Date.now();
  const result = await api("POST", `/functions/${fn.id}/invoke`, parseInput(args));
  const payload = result?.data && !("ok" in result) ? result.data : result;
  console.log(`(${Date.now() - started} ms desde Kapso/Cloudflare)`);
  console.log(payload?.summary ?? JSON.stringify(payload, null, 2));
  if (payload?.data || payload?.details) console.log(JSON.stringify(payload.data ?? payload.details, null, 2));
  process.exitCode = payload?.ok === false ? 1 : 0;
}

const [subcommand, ...args] = process.argv.slice(2);
try {
  if (subcommand === "secrets") await syncSecrets();
  else if (subcommand === "invoke") await invoke(args);
  else {
    console.error("Uso: npm run kapso -- secrets | invoke <command> [--clave valor]");
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`✖ ${error.message}`);
  process.exitCode = 1;
}

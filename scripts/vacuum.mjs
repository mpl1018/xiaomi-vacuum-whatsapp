#!/usr/bin/env node
// Run the Kapso function locally against your real vacuum, using .env.local.
//
//   npm run vacuum -- status
//   npm run vacuum -- start --clean_mode vacuum --suction strong
//   npm run vacuum -- pause | resume | stop | dock | locate
//   npm run vacuum -- set_water --water low
//   npm run vacuum -- list_rooms
//   npm run vacuum -- raw --op get --siid 2 --piid 16
//   npm run vacuum -- raw --op action --siid 6 --aiid 1
//   npm run vacuum -- status --as 34600111222   # simulate a WhatsApp caller (allowlist check)
import { loadFunction, readEnvFile, fileKV, invoke, ENV_PATH } from "./lib/function.mjs";

const [command = "status", ...rest] = process.argv.slice(2);
const input = { command };
let asPhone = null;

for (let i = 0; i < rest.length; i += 1) {
  if (!rest[i].startsWith("--")) continue;
  const key = rest[i].slice(2);
  const raw = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[(i += 1)] : "true";
  if (key === "as") {
    asPhone = raw;
    continue;
  }
  input[key] = coerce(raw);
}

function coerce(value) {
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value === "true" || value === "false") return value === "true";
  if (/^[[{]/.test(value)) {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

const env = { ...readEnvFile(), KV: fileKV() };
if (!env.XIAOMI_USER_ID) {
  console.error(`No hay credenciales en ${ENV_PATH}. Ejecuta primero: npm run login`);
  process.exit(1);
}

// Without --as this is a direct invoke (like the private invoke URL); with --as it
// mimics an agent tool call coming from a WhatsApp conversation.
const body = asPhone
  ? { input, execution_context: { context: { phone_number: asPhone } }, flow_info: { id: "local" } }
  : input;

const result = await invoke(loadFunction(), env, body);
console.log(result.summary);
if (result.data || result.details) {
  console.log(JSON.stringify(result.data ?? result.details, null, 2));
}
process.exit(result.ok ? 0 : 1);

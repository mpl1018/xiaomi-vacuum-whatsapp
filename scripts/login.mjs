#!/usr/bin/env node
// Xiaomi account login by QR code (no password, no 2FA), vacuum discovery, and
// secrets for the Kapso function. Writes everything to .env.local (chmod 600).
//
//   npm run login                       # scan the QR with the Xiaomi Home app
//   npm run login -- --phone 34600111222 # also sets ALLOWED_PHONES
import { writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";
import { ROOT, ENV_PATH, loadFunction, readEnvFile, writeEnvFile } from "./lib/function.mjs";

const REGIONS = ["de", "cn", "us", "ru", "tw", "sg", "in", "i2"];
const QR_PATH = path.join(ROOT, ".xiaomi-login-qr.png");

const args = parseArgs(process.argv.slice(2));
const fn = loadFunction();

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function randomDeviceId() {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => letters[b % letters.length]).join("");
}

function mask(value) {
  const text = String(value ?? "");
  if (text.length <= 8) return "•".repeat(text.length);
  return `${text.slice(0, 4)}…${text.slice(-4)} (${text.length} chars)`;
}

async function requestQrLogin(deviceId) {
  const params = new URLSearchParams({
    _qrsize: "480",
    qs: "%3Fsid%3Dxiaomiio%26_json%3Dtrue",
    callback: "https://sts.api.io.mi.com/sts",
    _hasLogo: "false",
    sid: "xiaomiio",
    serviceParam: "",
    _locale: "es_ES",
    _dc: String(Date.now()),
  });
  const response = await fetch(`https://account.xiaomi.com/longPolling/loginUrl?${params}`, {
    headers: {
      "User-Agent": fn.DEFAULT_USER_AGENT,
      Cookie: fn.cookieHeader({ deviceId, sdkVersion: fn.SDK_VERSION }),
    },
  });
  const json = fn.parseJson(await response.text());
  if (!response.ok || !json?.qr || !json?.lp) {
    throw new Error(`No se pudo pedir el QR de login (HTTP ${response.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

async function showQr(qrUrl, loginUrl) {
  const image = await fetch(qrUrl);
  writeFileSync(QR_PATH, Buffer.from(await image.arrayBuffer()));
  console.log("\n1) Abre la app Xiaomi Home en el móvil → escanear (icono + arriba a la derecha → Escanear)");
  console.log(`2) Escanea el QR que se acaba de abrir: ${QR_PATH}`);
  console.log(`   Si no se abre, ábrelo tú o visita esta URL: ${loginUrl}\n`);
  if (process.platform === "darwin") execFile("open", [QR_PATH], () => {});
}

async function waitForScan(longPollingUrl, timeoutSeconds) {
  const deadline = Date.now() + (Number(timeoutSeconds) || 300) * 1000;
  process.stdout.write("Esperando a que escanees el QR");
  while (Date.now() < deadline) {
    try {
      const response = await fetch(longPollingUrl, {
        headers: { "User-Agent": fn.DEFAULT_USER_AGENT },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 200) {
        const json = fn.parseJson(await response.text());
        if (json?.ssecurity && json?.location) {
          process.stdout.write(" ✓\n");
          return json;
        }
      }
      // Answered without a session yet: don't hammer the endpoint.
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } catch (error) {
      if (error.name !== "TimeoutError" && error.name !== "AbortError") throw error;
    }
    process.stdout.write(".");
  }
  throw new Error("El QR ha caducado. Vuelve a ejecutar `npm run login`.");
}

async function api(session, region, apiPath, data) {
  const response = await fn.signedRequest(session, region, apiPath, data);
  if (response.authError) throw new Error(`Error de autenticación en ${region}${apiPath}`);
  return response.json;
}

async function findDevices(session, regions) {
  const found = [];
  for (const region of regions) {
    process.stdout.write(`Buscando dispositivos en la región "${region}"… `);
    try {
      const homes = await api(session, region, "/v2/homeroom/gethome", {
        fg: true,
        fetch_share: true,
        fetch_share_dev: true,
        limit: 300,
        app_ver: 7,
      });
      const homeList = homes?.result?.homelist || [];
      let count = 0;
      for (const home of homeList) {
        const devices = await api(session, region, "/v2/home/home_device_list", {
          home_owner: Number(session.userId),
          home_id: Number(home.id),
          limit: 200,
          get_split_device: true,
          support_smart_home: true,
        });
        for (const device of devices?.result?.device_info || []) {
          found.push({ region, home: home.name, ...device });
          count += 1;
        }
      }
      console.log(`${count} dispositivo(s)`);
    } catch (error) {
      console.log(`error (${error.message})`);
    }
    if (found.some((d) => d.model === fn.MODEL)) break;
  }
  return found;
}

async function main() {
  const existing = readEnvFile();
  const deviceId = existing.XIAOMI_DEVICE_ID || randomDeviceId();

  const qr = await requestQrLogin(deviceId);
  await showQr(qr.qr, qr.loginUrl);
  const login = await waitForScan(qr.lp, qr.timeout);
  const serviceToken = await fn.fetchServiceToken(login.location);

  const session = {
    userId: String(login.userId),
    ssecurity: login.ssecurity,
    serviceToken,
    passToken: login.passToken,
  };
  console.log(`Sesión iniciada como usuario ${session.userId}.\n`);

  const regions = args.region ? [String(args.region)] : REGIONS;
  const devices = await findDevices(session, regions);
  const vacuums = devices.filter((d) => String(d.model || "").includes(".vacuum."));

  console.log("");
  for (const d of devices) {
    console.log(`  ${d.model === fn.MODEL ? "★" : " "} ${d.name} — ${d.model} — did ${d.did} — región ${d.region}`);
  }

  const vacuum = vacuums.find((d) => d.model === fn.MODEL) || vacuums[0];
  if (!vacuum) {
    throw new Error("No he encontrado ninguna aspiradora en tu cuenta. ¿Está añadida en Xiaomi Home?");
  }
  if (vacuum.model !== fn.MODEL) {
    console.warn(`\n⚠️  La aspiradora encontrada es ${vacuum.model}, no ${fn.MODEL}. El spec puede no coincidir.`);
  }
  console.log(`\nUsando: ${vacuum.name} (${vacuum.model}, did ${vacuum.did}, región ${vacuum.region})`);

  const values = {
    XIAOMI_USER_ID: session.userId,
    XIAOMI_PASS_TOKEN: session.passToken,
    XIAOMI_SSECURITY: session.ssecurity,
    XIAOMI_SERVICE_TOKEN: session.serviceToken,
    XIAOMI_DEVICE_ID: deviceId,
    XIAOMI_REGION: vacuum.region,
    VACUUM_DID: vacuum.did,
    ALLOWED_PHONES: args.phone ? String(args.phone) : existing.ALLOWED_PHONES || "",
  };
  writeEnvFile(values);

  // Smoke test through the same code that runs in Kapso.
  const result = await fn.runCommand({ command: "status" }, values).catch((error) => ({
    summary: `⚠️  ${error.userMessage || error.message}`,
  }));
  console.log(`\nPrueba de estado: ${result.summary}`);

  console.log(`\nSecretos guardados en ${ENV_PATH} (no se suben a git).`);
  console.log("Cópialos en Kapso → Functions → xiaomi-vacuum → Secrets:\n");
  for (const [key, value] of Object.entries(values)) {
    console.log(`  ${key.padEnd(22)} ${mask(value)}`);
  }
  if (!values.ALLOWED_PHONES) {
    console.log("\n⚠️  ALLOWED_PHONES está vacío: añade tu número (p. ej. 34600111222) o nadie podrá usar la aspiradora.");
  }
  console.log("\nLos valores completos están en .env.local (`cat .env.local`).");
}

main().catch((error) => {
  console.error(`\n✖ ${error.message}`);
  process.exit(1);
});

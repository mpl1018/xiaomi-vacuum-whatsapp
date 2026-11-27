import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { loadFunction, invoke } from "../scripts/lib/function.mjs";

const fn = loadFunction();
const realFetch = globalThis.fetch;

// Vectors produced with the reference Python implementation
// (PiotrMachowski/Xiaomi-cloud-tokens-extractor, pycryptodome ARC4).
const VECTOR = {
  ssecurity: "AAECAwQFBgcICQoLDA0ODw==",
  nonce: "BwcHBwcHBwcBuoFA",
  data: '{"params":{"did":"123456789","siid":2,"aiid":1,"in":[]}}',
  signedNonce: "lRkjTJeTAe57vgxxWm2xkNCF3V1JsyjTc8dif76ecu4=",
  fields: {
    data: "0pb6TOk7o3dXAh0LRcFrpJsqAzNwHPC2HJNLGFwov3+vctvNXcDURXSKJg3spfauBX3IqFzfybU=",
    rc4_hash__: "6sHudNNugVQtXlYaYp4g8fluQGc2B5LaGeMBBw==",
    signature: "2sRRHHWtFJyn0vuFVoJSN0/LDgg=",
    ssecurity: "AAECAwQFBgcICQoLDA0ODw==",
    _nonce: "BwcHBwcHBwcBuoFA",
  },
  encryptedReply: "0pbpQv8/7D5FFERERNt858ZtEDthR66iB4kAXwN/oGLkLILVDIOSQT/ZclKr",
};

const OWNER = "+34 600 111 222";
const ENV = {
  XIAOMI_USER_ID: "1234567",
  XIAOMI_PASS_TOKEN: "pass-token",
  XIAOMI_SSECURITY: VECTOR.ssecurity,
  XIAOMI_SERVICE_TOKEN: "service-token",
  XIAOMI_DEVICE_ID: "abcdefghijklmnop",
  XIAOMI_REGION: "de",
  VACUUM_DID: "987654321",
  ALLOWED_PHONES: "34600111222, 34699000000",
};

function memoryKV() {
  const store = new Map();
  return {
    store,
    async get(key, options = {}) {
      const value = store.get(key);
      if (value === undefined) return null;
      return options.type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
}

// A fake Xiaomi cloud: decrypts each signed request exactly like the real one would
// have to, hands the decoded payload to `reply`, and encrypts the response.
function mockXiaomi({ reply, ssecurity = VECTOR.ssecurity, validTokens = ["service-token"], account } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === "account.xiaomi.com" || u.hostname === "sts.api.io.mi.com") {
      calls.push({ host: u.hostname, path: u.pathname, cookie: init.headers?.Cookie });
      return account(u, init);
    }
    const path = u.pathname.replace(/^\/app/, "");
    const form = new URLSearchParams(init.body);
    const token = /serviceToken=([^;]+)/.exec(init.headers.Cookie)?.[1];
    if (!validTokens.includes(token)) return new Response("auth err", { status: 401 });

    const sessionSecurity = form.get("ssecurity");
    const signedNonce = await fn.signNonce(sessionSecurity, form.get("_nonce"));
    const key = fn.base64ToBytes(signedNonce);
    const decrypt = (value) => new TextDecoder().decode(fn.rc4(key, fn.base64ToBytes(value)));
    const data = JSON.parse(decrypt(form.get("data")));

    // Verify the signature over the encrypted fields, as the server does.
    const expected = await fn.encryptedSignature("POST", path, signedNonce, {
      data: form.get("data"),
      rc4_hash__: form.get("rc4_hash__"),
    });
    assert.equal(form.get("signature"), expected, "request signature");
    assert.equal(sessionSecurity, ssecurity);

    calls.push({ path, data });
    const body = reply(path, data);
    const encrypted = fn.bytesToBase64(fn.rc4(key, new TextEncoder().encode(JSON.stringify(body))));
    return new Response(encrypted, { status: 200 });
  };
  return calls;
}

function propsReply(values) {
  return (path, data) => {
    if (path === "/miotspec/prop/get") {
      return {
        code: 0,
        message: "ok",
        result: data.params.map((p) => {
          const value = values[`${p.siid}.${p.piid}`];
          return value === undefined
            ? { ...p, code: -704040002 }
            : { ...p, code: 0, value };
        }),
      };
    }
    if (path === "/miotspec/prop/set") {
      return { code: 0, message: "ok", result: data.params.map((p) => ({ ...p, code: 0 })) };
    }
    if (path === "/miotspec/action") {
      return { code: 0, message: "ok", result: { ...data.params, code: 0 } };
    }
    throw new Error(`unexpected path ${path}`);
  };
}

const flowCall = (input, phone = OWNER) => ({
  input,
  execution_context: { context: { phone_number: phone }, vars: {} },
  flow_info: { id: "flow_1", name: "Aspiradora WhatsApp", step_id: "aspiradora" },
});

beforeEach(() => {
  globalThis.fetch = async () => {
    throw new Error("network disabled in tests");
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

// --- crypto -----------------------------------------------------------------

test("rc4 matches the classic test vector", () => {
  const out = fn.rc4(new TextEncoder().encode("Key"), new TextEncoder().encode("Plaintext"), 0);
  assert.equal(Buffer.from(out).toString("hex"), "bbf316e8d940af0ad3");
});

test("signed nonce and encrypted params match the Python reference", async () => {
  const signedNonce = await fn.signNonce(VECTOR.ssecurity, VECTOR.nonce);
  assert.equal(signedNonce, VECTOR.signedNonce);
  const fields = await fn.encryptParams(
    "POST",
    "/miotspec/action",
    signedNonce,
    VECTOR.nonce,
    { data: VECTOR.data },
    VECTOR.ssecurity,
  );
  assert.deepEqual(fields, VECTOR.fields);
});

test("decrypts a reply encrypted by the Python reference", async () => {
  assert.deepEqual(await fn.decryptJson(VECTOR.signedNonce, VECTOR.encryptedReply), {
    code: 0,
    message: "ok",
    result: { code: 0 },
  });
});

test("nonce embeds the minute counter big-endian", () => {
  const nonce = fn.base64ToBytes(fn.generateNonce(29000000 * 60000));
  assert.equal(nonce.length, 12);
  assert.equal(new DataView(nonce.buffer).getUint32(8, false), 29000000);
});

// --- access control -------------------------------------------------------

test("decide gate routes owners to the agent and everyone else away", async () => {
  const gate = (phone) =>
    invoke(fn, ENV, {
      available_edges: ["allowed", "denied"],
      execution_context: { context: { phone_number: phone } },
    });
  assert.deepEqual(await gate("34600111222"), { next_edge: "allowed" });
  assert.deepEqual(await gate("+34 699 000 000"), { next_edge: "allowed" });
  assert.deepEqual(await gate("34611111111"), { next_edge: "denied" });
  assert.deepEqual(await gate(undefined), { next_edge: "denied" });
  assert.deepEqual(await invoke(fn, { ...ENV, ALLOWED_PHONES: "" }, {
    available_edges: ["allowed", "denied"],
    execution_context: { context: { phone_number: "34600111222" } },
  }), { next_edge: "denied" });
});

test("agent tool calls from unknown numbers never reach Xiaomi", async () => {
  const result = await invoke(fn, ENV, flowCall({ command: "start" }, "34611111111"));
  assert.equal(result.ok, false);
  assert.equal(result.error, "unauthorized");
});

test("raw command is refused from a WhatsApp flow", async () => {
  mockXiaomi({ reply: propsReply({}) });
  const result = await invoke(fn, ENV, flowCall({ command: "raw", op: "action", siid: 10, aiid: 1 }));
  assert.equal(result.ok, false);
  assert.equal(result.error, "forbidden");
});

// --- commands --------------------------------------------------------------

test("status reads the spec properties and summarises them in Spanish", async () => {
  const calls = mockXiaomi({
    reply: propsReply({
      "2.2": 2, "2.3": 0, "3.1": 87, "3.2": 1, "2.9": 3, "2.10": 2, "2.4": 3, "2.89": 0,
      "2.97": 1, "2.98": 0, "9.1": 50, "12.1": 80, "13.1": 7, "14.1": 60, "4.2": 40,
    }),
  });
  const result = await invoke(fn, ENV, flowCall({ command: "status" }));
  assert.equal(result.ok, true);
  assert.match(result.summary, /charging, battery at 87%, strong suction/);
  assert.match(result.summary, /dirty water tank is full/);
  assert.match(result.summary, /side brush is due for a replacement \(7%\)/);
  assert.equal(result.data.water_level, "medium");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/miotspec/prop/get");
  assert.ok(calls[0].data.params.every((p) => p.did === ENV.VACUUM_DID));
});

test("start with suction sets the property before starting the chosen mode", async () => {
  const calls = mockXiaomi({ reply: propsReply({}) });
  const result = await invoke(fn, ENV, flowCall({ command: "start", clean_mode: "vacuum", suction: "max" }));
  assert.equal(result.ok, true, result.summary);
  assert.deepEqual(
    calls.map((c) => [c.path, c.data.params]),
    [
      ["/miotspec/prop/set", [{ did: ENV.VACUUM_DID, siid: 2, piid: 9, value: 4 }]],
      ["/miotspec/action", { did: ENV.VACUUM_DID, siid: 2, aiid: 4, in: [] }],
    ],
  );
  assert.match(result.summary, /vacuum only.*max suction/);
});

test("start while paused resumes instead of restarting", async () => {
  const calls = mockXiaomi({ reply: propsReply({ "2.2": 5 }) });
  const result = await invoke(fn, ENV, flowCall({ command: "start" }));
  assert.equal(result.ok, true);
  assert.deepEqual(calls[1].data.params, { did: ENV.VACUUM_DID, siid: 2, aiid: 8, in: [] });
  assert.match(result.summary, /where it left off/);
});

test("simple actions map to the right siid/aiid", async () => {
  const expected = {
    pause: [2, 7], resume: [2, 8], stop: [2, 2], dock: [2, 3], locate: [6, 1],
    empty_dustbin: [2, 18], wash_mop: [2, 19],
  };
  for (const [command, [siid, aiid]] of Object.entries(expected)) {
    const calls = mockXiaomi({ reply: propsReply({}) });
    const result = await invoke(fn, ENV, flowCall({ command }));
    assert.equal(result.ok, true, `${command}: ${result.summary}`);
    assert.equal(calls[0].data.params.siid, siid, command);
    assert.equal(calls[0].data.params.aiid, aiid, command);
  }
});

// Example map as the S40 Pro reports it (room-information 2.16), with Xiaomi's default
// English room names. Your ids will be different.
const HOME_MAP = JSON.stringify({
  rooms: [
    { id: 3, name: "Fitness room" },
    { id: 4, name: "Bedroom" },
    { id: 5, name: "Living room" },
    { id: 6, name: "Kitchen" },
    { id: 7, name: "" },
    { id: 8, name: "Reception room" },
    { id: 9, name: "Corridor" },
    { id: 12, name: "Bathroom" },
    { id: 11, name: "Bathroom1" },
  ],
  map_uid: 1,
});

test("clean_rooms sets the mode and sends room ids as a plain CSV input", async () => {
  const calls = mockXiaomi({ reply: propsReply({ "2.16": HOME_MAP }) });
  const result = await invoke(
    fn,
    ENV,
    flowCall({ command: "clean_rooms", rooms: ["cocina", "pasillo"], clean_mode: "vacuum" }),
  );
  assert.equal(result.ok, true, result.summary);
  assert.deepEqual(
    calls.map((c) => c.path),
    ["/miotspec/prop/get", "/miotspec/prop/set", "/miotspec/action"],
  );
  assert.deepEqual(calls[1].data.params, [{ did: ENV.VACUUM_DID, siid: 2, piid: 4, value: 1 }]);
  assert.deepEqual(calls[2].data.params, { did: ENV.VACUUM_DID, siid: 2, aiid: 16, in: ["6,9"] });
  assert.equal(result.summary, "Cleaning: Kitchen, Corridor (vacuum only).");
});

test("every room resolves by its Spanish and English name", async () => {
  const expected = {
    cocina: 6, kitchen: 6, "la cocina": 6, "the kitchen": 6,
    "salón": 5, salon: 5, "living room": 5, "el salón": 5,
    pasillo: 9, corridor: 9,
    "habitación": 4, dormitorio: 4, bedroom: 4,
    "recepción": 8, reception: 8, "reception room": 8,
    "baño 1": 12, bathroom: 12,
    "baño 2": 11, "Baño2": 11, "bathroom 1": 11, Bathroom1: 11,
    gimnasio: 3, gym: 3, "fitness room": 3,
    7: 7,
  };
  mockXiaomi({ reply: propsReply({ "2.16": HOME_MAP }) });
  for (const [name, id] of Object.entries(expected)) {
    const result = await invoke(fn, ENV, flowCall({ command: "clean_rooms", rooms: [name], dry_run: true }));
    assert.equal(result.ok, true, `${name}: ${result.summary}`);
    assert.deepEqual(result.data.room_ids, [id], name);
  }
});

test("room groups, duplicates, ambiguity and unknown rooms", async () => {
  const calls = mockXiaomi({ reply: propsReply({ "2.16": HOME_MAP }) });
  const run = (rooms) => invoke(fn, ENV, flowCall({ command: "clean_rooms", rooms, dry_run: true }));

  assert.deepEqual((await run(["baños"])).data.room_ids, [12, 11]);
  assert.deepEqual((await run(["cocina", "kitchen", "pasillo"])).data.room_ids, [6, 9]);

  const ambiguous = await run(["baño"]);
  assert.equal(ambiguous.error, "ambiguous_room");
  assert.match(ambiguous.summary, /Bathroom \(baño 1\) or Bathroom1 \(baño 2\)/);

  const unknown = await run(["terraza"]);
  assert.equal(unknown.error, "unknown_room");
  assert.match(unknown.summary, /terraza.*Kitchen \(cocina\)/);

  // dry runs and failed lookups never start the robot
  assert.ok(calls.every((c) => c.path === "/miotspec/prop/get"));
});

test("clean_rooms never sends empty ids (the robot would clean the whole home)", async () => {
  const calls = mockXiaomi({ reply: propsReply({ "2.16": HOME_MAP }) });
  for (const rooms of [[], [""], " , ", undefined]) {
    const result = await invoke(fn, ENV, flowCall({ command: "clean_rooms", rooms }));
    assert.equal(result.error, "no_rooms_requested");
  }
  assert.equal(calls.length, 0);
});

test("status explains known faults and how long ago they happened", async () => {
  const ts = Math.floor(Date.now() / 1000) - 5 * 60;
  mockXiaomi({
    reply: propsReply({
      "2.2": 2, "2.3": 210005, "3.1": 99, "2.66": JSON.stringify({ ts, fault: [210005] }),
    }),
  });
  const result = await invoke(fn, ENV, flowCall({ command: "status" }));
  assert.match(result.summary, /last warning: couldn't reach the room \(5 min ago\)/);
  assert.equal(result.data.fault, "couldn't reach the room");
});

test("invalid arguments are rejected before calling the cloud", async () => {
  const calls = mockXiaomi({ reply: propsReply({}) });
  const suction = await invoke(fn, ENV, flowCall({ command: "set_suction", suction: "nuclear" }));
  const volume = await invoke(fn, ENV, flowCall({ command: "set_volume", volume: 300 }));
  assert.equal(suction.error, "invalid_suction");
  assert.equal(volume.error, "invalid_volume");
  assert.equal(calls.length, 0);
});

test("device errors become friendly messages", async () => {
  mockXiaomi({
    reply: () => ({ code: 0, message: "ok", result: { code: -704042011 } }),
  });
  const result = await invoke(fn, ENV, flowCall({ command: "dock" }));
  assert.equal(result.ok, false);
  assert.match(result.summary, /offline/);
});

test("missing secrets produce a setup hint", async () => {
  const result = await invoke(fn, { ...ENV, VACUUM_DID: "" }, flowCall({ command: "status" }));
  assert.equal(result.ok, false);
  assert.match(result.summary, /VACUUM_DID/);
});

// --- session refresh --------------------------------------------------------

test("expired service token is refreshed with the passToken and cached in KV", async () => {
  const newSecurity = "EBESExQVFhcYGRobHB0eHw==";
  const kv = memoryKV();
  const calls = mockXiaomi({
    ssecurity: newSecurity,
    validTokens: ["fresh-token"],
    reply: propsReply({}),
    account: (url, init) => {
      if (url.pathname === "/pass/serviceLogin") {
        assert.match(init.headers.Cookie, /passToken=pass-token/);
        assert.match(init.headers.Cookie, /deviceId=abcdefghijklmnop/);
        return new Response(
          `&&&START&&&${JSON.stringify({
            code: 0,
            userId: 1234567,
            ssecurity: newSecurity,
            passToken: "pass-token",
            location: "https://sts.api.io.mi.com/sts?d=x&nonce=1",
          })}`,
        );
      }
      if (url.pathname === "/sts") {
        return new Response("ok", {
          headers: { "Set-Cookie": "serviceToken=fresh-token; path=/; domain=.sts.api.io.mi.com" },
        });
      }
      throw new Error(`unexpected ${url}`);
    },
  });

  const env = { ...ENV, KV: kv };
  const first = await invoke(fn, env, flowCall({ command: "locate" }));
  assert.equal(first.ok, true, first.summary);
  assert.deepEqual(
    calls.map((c) => c.path),
    ["/pass/serviceLogin", "/sts", "/miotspec/action"],
  );
  const cached = JSON.parse(kv.store.get("xiaomi-vacuum:session:1234567"));
  assert.equal(cached.serviceToken, "fresh-token");
  assert.equal(cached.ssecurity, newSecurity);

  // Second call uses the cached session straight away.
  calls.length = 0;
  const second = await invoke(fn, env, flowCall({ command: "locate" }));
  assert.equal(second.ok, true);
  assert.deepEqual(calls.map((c) => c.path), ["/miotspec/action"]);
});

test("a failed refresh asks the owner to log in again", async () => {
  mockXiaomi({
    validTokens: [],
    reply: propsReply({}),
    account: () => new Response(`&&&START&&&${JSON.stringify({ code: 70016, desc: "login required" })}`),
  });
  const result = await invoke(fn, ENV, flowCall({ command: "status" }));
  assert.equal(result.ok, false);
  assert.equal(result.error, "auth");
  assert.match(result.summary, /npm run login/);
});

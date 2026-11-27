/**
 * Kapso Function: xiaomi-vacuum
 *
 * Controls a Xiaomi Robot Vacuum S40 Pro (model xiaomi.vacuum.ov71gl) through the
 * Xiaomi Cloud MIoT-spec API (the same unofficial API the Mi Home app uses).
 *
 * Runtime: Kapso Functions (Cloudflare Workers). Kapso wraps this file and calls
 * `handler(request, env)`, so there are no imports and no `export default`.
 *
 * Secrets (Kapso → Functions → xiaomi-vacuum → Secrets). `npm run login` prints them:
 *   XIAOMI_USER_ID        Xiaomi account user id
 *   XIAOMI_PASS_TOKEN     long-lived token used to mint new service tokens
 *   XIAOMI_SSECURITY      session secret used to sign/encrypt API calls
 *   XIAOMI_SERVICE_TOKEN  session token (refreshed automatically when it expires)
 *   XIAOMI_DEVICE_ID      client device id used at login (keeps refreshes consistent)
 *   XIAOMI_REGION         cloud region of the account: de, cn, us, ru, tw, sg, in, i2
 *   VACUUM_DID            device id of the vacuum
 *   ALLOWED_PHONES        comma-separated WhatsApp numbers allowed to control it
 *
 * Optional: env.KV (Kapso project KV) caches refreshed sessions between invocations.
 *
 * Used two ways in the workflow:
 *   - Decide node: body.available_edges present → returns { next_edge: "allowed" | "denied" }
 *     based on the caller's phone number, so strangers never reach the agent.
 *   - Agent function tool: runs a vacuum command (below).
 *
 * Input (agent tool → body.input, direct invoke → body):
 *   { command: "status" | "start" | "pause" | "resume" | "stop" | "dock" | "locate"
 *              | "set_suction" | "set_water" | "set_volume" | "empty_dustbin"
 *              | "wash_mop" | "list_rooms" | "clean_rooms",
 *     clean_mode?, suction?, water?, volume?, room_ids? }
 */

const MODEL = "xiaomi.vacuum.ov71gl";
const KV_SESSION_PREFIX = "xiaomi-vacuum:session:";
const SDK_VERSION = "accountsdk-18.8.15";
const DEFAULT_USER_AGENT =
  "kapsovacuumclientab-EBDCACDEDBBEE APP/com.xiaomi.mihome APPV/10.5.201";

// ---------------------------------------------------------------------------
// MIoT spec for xiaomi.vacuum.ov71gl
// (urn:miot-spec-v2:device:vacuum:0000A006:xiaomi-ov71gl:1)
// ---------------------------------------------------------------------------

const PROP = {
  status: { siid: 2, piid: 2 },
  fault: { siid: 2, piid: 3 },
  faultIds: { siid: 2, piid: 66 },
  cleanType: { siid: 2, piid: 4 },
  sweepType: { siid: 2, piid: 5 },
  cleaningArea: { siid: 2, piid: 6 },
  cleaningTime: { siid: 2, piid: 7 },
  suction: { siid: 2, piid: 9 },
  water: { siid: 2, piid: 10 },
  roomInformation: { siid: 2, piid: 16 },
  cleaningProgress: { siid: 2, piid: 89 },
  sewageTank: { siid: 2, piid: 97 },
  waterTank: { siid: 2, piid: 98 },
  battery: { siid: 3, piid: 1 },
  chargingState: { siid: 3, piid: 2 },
  volume: { siid: 4, piid: 2 },
  mopLife: { siid: 9, piid: 1 },
  mainBrushLife: { siid: 12, piid: 1 },
  sideBrushLife: { siid: 13, piid: 1 },
  filterLife: { siid: 14, piid: 1 },
};

const ACTION = {
  startSweep: { siid: 2, aiid: 1 },
  stopSweeping: { siid: 2, aiid: 2 },
  stopAndGoCharge: { siid: 2, aiid: 3 },
  startOnlySweep: { siid: 2, aiid: 4 },
  startMop: { siid: 2, aiid: 5 },
  startSweepMop: { siid: 2, aiid: 6 },
  pauseSweeping: { siid: 2, aiid: 7 },
  continueSweep: { siid: 2, aiid: 8 },
  startRoomSweep: { siid: 2, aiid: 16 },
  startDustArrest: { siid: 2, aiid: 18 },
  startMopWash: { siid: 2, aiid: 19 },
  startSweepBeforeMopping: { siid: 2, aiid: 50 },
  identify: { siid: 6, aiid: 1 },
};

const STATUS_LABELS = {
  1: "idle",
  2: "charging",
  3: "charging before it carries on cleaning",
  4: "vacuuming",
  5: "paused",
  6: "heading back to the dock",
  7: "heading back to wash the mop",
  8: "under remote control",
  9: "fully charged",
  10: "building the map",
  11: "updating its firmware",
  12: "waiting while the station works",
  13: "recharging between tasks",
  14: "waiting while the station works",
  15: "in an error state",
  16: "vacuuming and mopping",
  17: "mopping",
  18: "paused while mapping",
  19: "stopped on its way to the dock",
  20: "stopped while washing the mop",
  21: "heading back to the dock after mapping",
  22: "being helped by the station",
  23: "done with the assisted clean",
  24: "heading back to the dock (assisted clean)",
};

// Statuses in which the robot is actively cleaning.
const CLEANING_STATUSES = new Set([4, 16, 17]);
const PAUSED_STATUSES = new Set([5]);

const SUCTION = { silent: 1, standard: 2, strong: 3, max: 4 };
const SUCTION_LABELS = { 1: "quiet", 2: "standard", 3: "strong", 4: "max" };

const WATER = { off: 0, low: 1, medium: 2, high: 3 };
const WATER_LABELS = { 0: "off", 1: "low", 2: "medium", 3: "high" };

const CLEAN_TYPE_LABELS = {
  1: "vacuum only",
  2: "mop only",
  3: "vacuum and mop",
  4: "vacuum, then mop",
};

const CLEAN_MODE_ACTIONS = {
  vacuum: ACTION.startOnlySweep,
  mop: ACTION.startMop,
  vacuum_and_mop: ACTION.startSweepMop,
  vacuum_then_mop: ACTION.startSweepBeforeMopping,
};

// sweep-mop-type (2.4) values for each clean_mode.
const CLEAN_MODE_TYPES = { vacuum: 1, mop: 2, vacuum_and_mop: 3, vacuum_then_mop: 4 };

const CLEAN_MODE_LABELS = {
  vacuum: "vacuum only",
  mop: "mop only",
  vacuum_and_mop: "vacuum and mop",
  vacuum_then_mop: "vacuum, then mop",
};

const CHARGING_LABELS = { 1: "charging", 2: "not charging", 3: "can't charge" };

// Fault codes (2.3 / 2.66) confirmed on this robot. Unknown codes are reported raw.
const FAULT_LABELS = {
  210005: "couldn't reach the room",
};

// Rooms as named in the robot map (room-information 2.16), with the Spanish names
// people use for them. Xiaomi names rooms in English by default. Lookups ignore case,
// accents, spaces and articles ("el baño 2" = "bano2"), and the map names always work
// ("bathroom 1" = "Bathroom1"). "baño" alone is ambiguous on purpose so the agent asks
// which one; "baños" / "bathrooms" means both.
const ROOM_ALIASES = {
  Kitchen: { spanish: "cocina", aliases: ["cocina"] },
  "Living room": { spanish: "salón", aliases: ["salón", "sala", "sala de estar", "living"] },
  Corridor: { spanish: "pasillo", aliases: ["pasillo", "hall"] },
  Bedroom: { spanish: "habitación", aliases: ["habitación", "dormitorio", "cuarto"] },
  "Reception room": { spanish: "recepción", aliases: ["recepción", "reception", "recibidor", "entrada"] },
  Bathroom: { spanish: "baño 1", aliases: ["baño 1", "baño uno", "primer baño"] },
  Bathroom1: { spanish: "baño 2", aliases: ["baño 2", "baño dos", "segundo baño"] },
  "Fitness room": { spanish: "gimnasio", aliases: ["gimnasio", "gym", "fitness"] },
};

// Names that cover several rooms at once.
const ROOM_GROUPS = {
  baños: ["Bathroom", "Bathroom1"],
  bathrooms: ["Bathroom", "Bathroom1"],
};

const AMBIGUOUS_ROOMS = {
  baño: ["Bathroom", "Bathroom1"],
};

const MIOT_ERRORS = {
  "-704042011": "the vacuum is offline (no Wi-Fi, or switched off?)",
  "-704040002": "this model doesn't support that",
  "-704040003": "that property is read-only",
  "-704220043": "that value isn't valid for this property",
  "-704053036": "the vacuum didn't answer in time",
  "-704083036": "the vacuum didn't answer in time",
};

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function handler(request, env) {
  const body = await request.json().catch(() => ({}));
  const fromFlow = Boolean(body.execution_context || body.whatsapp_context || body.flow_info);
  const input = (body.input && typeof body.input === "object" ? body.input : body) || {};

  // Decide node ("gate"): route the conversation before any LLM runs.
  if (Array.isArray(body.available_edges)) {
    const allowed = isAllowedPhone(callerPhone(body), env.ALLOWED_PHONES);
    return jsonResponse({ next_edge: allowed ? "allowed" : "denied" });
  }

  if (fromFlow) {
    const phone = callerPhone(body);
    if (!isAllowedPhone(phone, env.ALLOWED_PHONES)) {
      return jsonResponse({
        ok: false,
        error: "unauthorized",
        summary:
          "This number isn't allowed to control the vacuum. " +
          "Don't share any details about the vacuum and don't try again.",
      });
    }
  }

  try {
    const result = await runCommand(input, env, { allowRaw: !fromFlow });
    return jsonResponse({ ok: true, ...result });
  } catch (error) {
    return jsonResponse({
      ok: false,
      error: error.code || "error",
      summary: error.userMessage || `Unexpected error: ${error.message}`,
      details: error.details,
    });
  }
}

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    headers: { "Content-Type": "application/json" },
  });
}

function callerPhone(body) {
  return (
    body.execution_context?.context?.phone_number ||
    body.whatsapp_context?.conversation?.phone_number ||
    body.whatsapp_context?.contact?.phone_number ||
    null
  );
}

function digitsOnly(value) {
  return String(value || "").replace(/\D/g, "");
}

function isAllowedPhone(phone, allowList) {
  const caller = digitsOnly(phone);
  if (!caller || !allowList) return false;
  return String(allowList)
    .split(",")
    .map(digitsOnly)
    .filter(Boolean)
    .some((allowed) => allowed === caller);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function runCommand(input, env, { allowRaw = false } = {}) {
  const vacuum = new Vacuum(env);
  const command = String(input.command || "status").toLowerCase();

  switch (command) {
    case "status":
      return vacuum.status();
    case "start":
      return vacuum.start(input);
    case "pause":
      await vacuum.action(ACTION.pauseSweeping);
      return { summary: "Cleaning paused." };
    case "resume":
      await vacuum.action(ACTION.continueSweep);
      return { summary: "Cleaning resumed." };
    case "stop":
      await vacuum.action(ACTION.stopSweeping);
      return { summary: "Cleaning stopped. The vacuum stays where it is." };
    case "dock":
      await vacuum.action(ACTION.stopAndGoCharge);
      return { summary: "Heading back to the dock." };
    case "locate":
      await vacuum.action(ACTION.identify);
      return { summary: "The vacuum is playing a sound so you can find it." };
    case "set_suction":
      return vacuum.setSuction(input.suction);
    case "set_water":
      return vacuum.setWater(input.water);
    case "set_volume":
      return vacuum.setVolume(input.volume);
    case "empty_dustbin":
      await vacuum.action(ACTION.startDustArrest);
      return { summary: "Emptying the dust bin at the station." };
    case "wash_mop":
      await vacuum.action(ACTION.startMopWash);
      return { summary: "Washing the mop at the station." };
    case "list_rooms":
      return vacuum.listRooms();
    case "clean_rooms":
      return vacuum.cleanRooms(input);
    case "raw":
      if (!allowRaw) throw userError("forbidden", "The raw command is only available from the CLI.");
      return vacuum.raw(input);
    default:
      throw userError("unknown_command", `Unknown command: ${command}`);
  }
}

class Vacuum {
  constructor(env) {
    if (!env.VACUUM_DID) throw configError("VACUUM_DID");
    this.env = env;
    this.did = String(env.VACUUM_DID);
    this.cloud = new XiaomiCloud(env);
  }

  async getProps(props) {
    const params = props.map(({ siid, piid }) => ({ did: this.did, siid, piid }));
    const response = await this.cloud.call("/miotspec/prop/get", { datasource: 1, params });
    const results = Array.isArray(response.result) ? response.result : [];
    return props.map(({ siid, piid }) => {
      const hit = results.find((r) => r.siid === siid && r.piid === piid);
      return hit && hit.code === 0 ? hit.value : undefined;
    });
  }

  async setProp({ siid, piid }, value) {
    const response = await this.cloud.call("/miotspec/prop/set", {
      params: [{ did: this.did, siid, piid, value }],
    });
    const result = Array.isArray(response.result) ? response.result[0] : response.result;
    assertMiotOk(result?.code, `write ${siid}.${piid}`);
    return result;
  }

  async action({ siid, aiid }, args = []) {
    const response = await this.cloud.call("/miotspec/action", {
      params: { did: this.did, siid, aiid, in: args },
    });
    assertMiotOk(response.result?.code, `run action ${siid}.${aiid}`);
    return response.result;
  }

  async status() {
    const keys = [
      "status", "fault", "battery", "chargingState", "suction", "water", "cleanType",
      "cleaningProgress", "cleaningArea", "cleaningTime", "sewageTank", "waterTank",
      "mopLife", "mainBrushLife", "sideBrushLife", "filterLife", "volume", "faultIds",
    ];
    const values = await this.getProps(keys.map((k) => PROP[k]));
    const v = Object.fromEntries(keys.map((k, i) => [k, values[i]]));

    if (values.every((value) => value === undefined)) {
      throw userError(
        "offline",
        "Couldn't read the status: the vacuum seems to be offline from the Xiaomi cloud.",
      );
    }

    const data = {
      status: STATUS_LABELS[v.status] || `in status ${v.status}`,
      status_code: v.status,
      battery_percent: v.battery,
      charging: CHARGING_LABELS[v.chargingState],
      suction: SUCTION_LABELS[v.suction],
      water_level: WATER_LABELS[v.water],
      clean_type: CLEAN_TYPE_LABELS[v.cleanType],
      cleaning_progress_percent: v.cleaningProgress,
      cleaning_area: v.cleaningArea,
      cleaning_time: v.cleaningTime,
      fault_code: v.fault || 0,
      fault: v.fault ? FAULT_LABELS[v.fault] || null : null,
      fault_minutes_ago: faultMinutesAgo(v.faultIds),
      sewage_tank_full: v.sewageTank === 1,
      clean_water_tank_empty: v.waterTank === 1,
      mop_life_percent: v.mopLife,
      main_brush_life_percent: v.mainBrushLife,
      side_brush_life_percent: v.sideBrushLife,
      filter_life_percent: v.filterLife,
      volume: v.volume,
    };

    const parts = [`The vacuum is ${data.status}`];
    if (data.battery_percent !== undefined) parts.push(`battery at ${data.battery_percent}%`);
    if (CLEANING_STATUSES.has(v.status) && data.cleaning_progress_percent !== undefined) {
      parts.push(`${data.cleaning_progress_percent}% done`);
    }
    if (data.suction) parts.push(`${data.suction} suction`);
    const warnings = [];
    if (data.fault_code) {
      const what = data.fault || `warning code ${data.fault_code}`;
      const when = typeof data.fault_minutes_ago === "number" ? ` (${formatMinutes(data.fault_minutes_ago)} ago)` : "";
      warnings.push(`last warning: ${what}${when}`);
    }
    if (data.sewage_tank_full) warnings.push("the dirty water tank is full");
    if (data.clean_water_tank_empty) warnings.push("the clean water tank is empty");
    for (const [key, label] of [
      ["mop_life_percent", "the mop"],
      ["main_brush_life_percent", "the main brush"],
      ["side_brush_life_percent", "the side brush"],
      ["filter_life_percent", "the filter"],
    ]) {
      if (typeof data[key] === "number" && data[key] <= 10) {
        warnings.push(`${label} is due for a replacement (${data[key]}%)`);
      }
    }

    let summary = parts.join(", ") + ".";
    if (warnings.length) summary += ` Warnings: ${warnings.join("; ")}.`;
    return { summary, data };
  }

  async start({ clean_mode: cleanMode, suction, water } = {}) {
    const notes = [];
    if (suction !== undefined && suction !== null && suction !== "") {
      await this.setSuction(suction);
      notes.push(`${SUCTION_LABELS[SUCTION[suction]]} suction`);
    }
    if (water !== undefined && water !== null && water !== "") {
      await this.setWater(water);
      notes.push(`${WATER_LABELS[WATER[water]]} water`);
    }

    if (!cleanMode) {
      const [status] = await this.getProps([PROP.status]);
      if (PAUSED_STATUSES.has(status)) {
        await this.action(ACTION.continueSweep);
        return { summary: withNotes("Picked the clean back up where it left off", notes) };
      }
      await this.action(ACTION.startSweep);
      return {
        summary: withNotes("Started a full clean with the app's current settings", notes),
      };
    }

    const action = CLEAN_MODE_ACTIONS[cleanMode];
    if (!action) {
      throw userError(
        "invalid_clean_mode",
        `Invalid clean mode: ${cleanMode}. Use vacuum, mop, vacuum_and_mop or vacuum_then_mop.`,
      );
    }
    await this.action(action);
    return { summary: withNotes(`Started cleaning (${CLEAN_MODE_LABELS[cleanMode]})`, notes) };
  }

  async setSuction(level) {
    const value = SUCTION[level];
    if (value === undefined) {
      throw userError("invalid_suction", `Invalid suction level: ${level}. Use silent, standard, strong or max.`);
    }
    await this.setProp(PROP.suction, value);
    return { summary: `Suction set to ${SUCTION_LABELS[value]}.` };
  }

  async setWater(level) {
    const value = WATER[level];
    if (value === undefined) {
      throw userError("invalid_water", `Invalid water level: ${level}. Use off, low, medium or high.`);
    }
    await this.setProp(PROP.water, value);
    return { summary: `Mop water set to ${WATER_LABELS[value]}.` };
  }

  async setVolume(volume) {
    const value = Math.round(Number(volume));
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw userError("invalid_volume", "Volume has to be a number from 0 to 100.");
    }
    await this.setProp(PROP.volume, value);
    return { summary: `Voice volume set to ${value}.` };
  }

  async readRooms() {
    const [raw] = await this.getProps([PROP.roomInformation]);
    let parsed = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    const rooms = Array.isArray(parsed?.rooms) ? parsed.rooms : [];
    if (!rooms.length) {
      throw userError("no_rooms", "The vacuum didn't return any rooms from its map.");
    }
    return rooms.map((room) => ({ id: room.id, name: room.name || "", label: roomLabel(room) }));
  }

  async listRooms() {
    const rooms = await this.readRooms();
    return { summary: `Rooms: ${rooms.map(describeRoom).join(", ")}.`, data: { rooms } };
  }

  // start-vacuum-room-sweep (2.16) takes vacuum-room-ids as a plain `in` value: a CSV
  // string of room ids from room-information (2.16), e.g. "6" or "6,9". Verified on
  // the S40 Pro; `[{piid, value}]` or "[6]" are rejected with -706012015. Never send
  // an empty value: the robot treats it as a whole-home clean. Room sweeps use the
  // current sweep-mop-type (2.4), so clean_mode is written first.
  async cleanRooms(input = {}) {
    const { clean_mode: cleanMode, suction, water, dry_run: dryRun } = input;
    const requested = [...toList(input.rooms), ...toList(input.room_ids)];
    if (!requested.length) {
      throw userError("no_rooms_requested", "Say which rooms to clean.");
    }
    if (cleanMode && CLEAN_MODE_TYPES[cleanMode] === undefined) {
      throw userError(
        "invalid_clean_mode",
        `Invalid clean mode: ${cleanMode}. Use vacuum, mop, vacuum_and_mop or vacuum_then_mop.`,
      );
    }

    const selected = resolveRooms(requested, await this.readRooms());
    const ids = selected.map((room) => room.id);
    const labels = selected.map((room) => room.label);
    if (!ids.length) throw userError("no_rooms_requested", "Say which rooms to clean.");

    if (dryRun) {
      return { summary: `Would clean: ${labels.join(", ")}.`, data: { room_ids: ids, rooms: selected } };
    }

    const notes = [];
    if (cleanMode) {
      await this.setProp(PROP.cleanType, CLEAN_MODE_TYPES[cleanMode]);
      notes.push(CLEAN_MODE_LABELS[cleanMode]);
    }
    if (suction !== undefined && suction !== null && suction !== "") {
      await this.setSuction(suction);
      notes.push(`${SUCTION_LABELS[SUCTION[suction]]} suction`);
    }
    if (water !== undefined && water !== null && water !== "") {
      await this.setWater(water);
      notes.push(`${WATER_LABELS[WATER[water]]} water`);
    }

    await this.action(ACTION.startRoomSweep, [ids.join(",")]);
    return {
      summary: withNotes(`Cleaning: ${labels.join(", ")}`, notes),
      data: { room_ids: ids, rooms: selected },
    };
  }

  // CLI-only escape hatch for exploring the spec.
  async raw({ op, siid, piid, aiid, value, args }) {
    if (op === "get") {
      const [result] = await this.getProps([{ siid: Number(siid), piid: Number(piid) }]);
      return { summary: `${siid}.${piid} = ${JSON.stringify(result)}`, data: { value: result } };
    }
    if (op === "set") {
      const result = await this.setProp({ siid: Number(siid), piid: Number(piid) }, value);
      return { summary: `Wrote ${siid}.${piid}`, data: result };
    }
    if (op === "action") {
      const result = await this.action({ siid: Number(siid), aiid: Number(aiid) }, args || []);
      return { summary: `Ran action ${siid}.${aiid}`, data: result };
    }
    throw userError("invalid_raw", "raw needs op = get | set | action");
  }
}

function toList(value) {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : String(value).split(",");
  return items.map((item) => String(item).trim()).filter(Boolean);
}

function normalizeRoomName(value) {
  return String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(el|la|los|las|the)\b/g, " ")
    .replace(/[^a-z0-9]/g, "");
}

function roomLabel(room) {
  return room.name || `unnamed room (id ${room.id})`;
}

// "Kitchen (cocina)": the map name plus its Spanish name, when there is one.
function describeRoom(room) {
  const spanish = ROOM_ALIASES[room.name]?.spanish;
  return spanish ? `${roomLabel(room)} (${spanish})` : roomLabel(room);
}

// Turns names in Spanish or English (or numeric ids) into rooms of the current map.
function resolveRooms(requested, rooms) {
  const byName = new Map(rooms.map((room) => [room.name, room]));
  const lookup = new Map();
  const add = (key, names) => {
    const normalized = normalizeRoomName(key);
    if (normalized && !lookup.has(normalized)) lookup.set(normalized, names);
  };
  for (const room of rooms) if (room.name) add(room.name, [room.name]);
  for (const [name, { aliases }] of Object.entries(ROOM_ALIASES)) {
    for (const alias of aliases) add(alias, [name]);
  }
  for (const [group, names] of Object.entries(ROOM_GROUPS)) add(group, names);
  const ambiguous = new Map(
    Object.entries(AMBIGUOUS_ROOMS).map(([key, names]) => [normalizeRoomName(key), names]),
  );

  const selected = [];
  const unknown = [];
  for (const ref of requested) {
    let matches = [];
    if (/^\d+$/.test(ref)) {
      matches = rooms.filter((room) => room.id === Number(ref));
    } else {
      const key = normalizeRoomName(ref);
      if (ambiguous.has(key)) {
        const options = ambiguous.get(key).map((name) => byName.get(name)).filter(Boolean);
        throw userError(
          "ambiguous_room",
          `"${ref}" could be ${options.map(describeRoom).join(" or ")}. Ask which one.`,
          { options: options.map(({ id, label }) => ({ id, label })) },
        );
      }
      matches = (lookup.get(key) || []).map((name) => byName.get(name)).filter(Boolean);
    }
    if (!matches.length) unknown.push(ref);
    for (const room of matches) {
      if (!selected.some((picked) => picked.id === room.id)) selected.push(room);
    }
  }

  if (unknown.length) {
    throw userError(
      "unknown_room",
      `Not on the map: ${unknown.join(", ")}. Rooms available: ${rooms
        .map(describeRoom)
        .join(", ")}.`,
    );
  }
  return selected;
}

// fault-ids (2.66) looks like {"ts":1795805086,"fault":[210005]}.
function faultMinutesAgo(raw, nowMs = Date.now()) {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!parsed?.ts) return null;
    return Math.max(0, Math.round((nowMs - parsed.ts * 1000) / 60000));
  } catch {
    return null;
  }
}

function formatMinutes(minutes) {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} days`;
}

function withNotes(text, notes) {
  return notes.length ? `${text} (${notes.join(", ")}).` : `${text}.`;
}

function assertMiotOk(code, what) {
  // 0 = done, 1 = accepted and running asynchronously on the device.
  if (code === 0 || code === 1 || code === undefined) return;
  const known = MIOT_ERRORS[String(code)];
  throw userError("miot_error", known ? `Couldn't ${what}: ${known}.` : `Couldn't ${what} (code ${code}).`, {
    code,
  });
}

function userError(code, userMessage, details) {
  const error = new Error(userMessage);
  error.code = code;
  error.userMessage = userMessage;
  error.details = details;
  return error;
}

function configError(name) {
  return userError(
    "config",
    `The xiaomi-vacuum Kapso function is missing the ${name} secret. Run \`npm run login\`, then \`npm run kapso -- secrets\`.`,
  );
}

// ---------------------------------------------------------------------------
// Xiaomi Cloud client (RC4-encrypted MIoT API + passToken session refresh)
// ---------------------------------------------------------------------------

class XiaomiCloud {
  constructor(env) {
    for (const name of ["XIAOMI_USER_ID", "XIAOMI_REGION"]) {
      if (!env[name]) throw configError(name);
    }
    this.env = env;
    this.userId = String(env.XIAOMI_USER_ID);
    this.region = String(env.XIAOMI_REGION).toLowerCase();
    this.kvKey = KV_SESSION_PREFIX + this.userId;
  }

  async call(path, data) {
    let session = await this.getSession();
    let response = await signedRequest(session, this.region, path, data);
    if (response.authError) {
      session = await this.refreshSession(session);
      response = await signedRequest(session, this.region, path, data);
    }
    if (response.authError) {
      throw userError(
        "auth",
        "The Xiaomi session expired and couldn't be renewed. Run `npm run login`, then `npm run kapso -- secrets`.",
      );
    }
    if (!response.json) {
      throw userError("bad_response", `Unexpected response from the Xiaomi cloud (HTTP ${response.status}).`, {
        body: response.text?.slice(0, 300),
      });
    }
    if (response.json.code !== 0) {
      throw userError(
        "cloud_error",
        `The Xiaomi cloud returned an error: ${response.json.message || response.json.code}.`,
        { code: response.json.code },
      );
    }
    return response.json;
  }

  async getSession() {
    const cached = await this.readCachedSession();
    if (cached) return cached;
    if (this.env.XIAOMI_SERVICE_TOKEN && this.env.XIAOMI_SSECURITY) {
      return {
        userId: this.userId,
        serviceToken: this.env.XIAOMI_SERVICE_TOKEN,
        ssecurity: this.env.XIAOMI_SSECURITY,
        passToken: this.env.XIAOMI_PASS_TOKEN,
      };
    }
    return this.refreshSession();
  }

  async readCachedSession() {
    if (!this.env.KV) return null;
    try {
      const cached = await this.env.KV.get(this.kvKey, { type: "json" });
      // Ignore the cache if the secrets were replaced by a newer login.
      if (cached && cached.secretPassToken === (this.env.XIAOMI_PASS_TOKEN || null)) return cached;
    } catch {
      // KV unavailable: fall back to secrets.
    }
    return null;
  }

  async refreshSession(previous) {
    const candidates = [previous?.passToken, this.env.XIAOMI_PASS_TOKEN].filter(
      (token, index, all) => token && all.indexOf(token) === index,
    );
    if (!candidates.length) throw configError("XIAOMI_PASS_TOKEN");

    let lastError;
    for (const passToken of candidates) {
      try {
        const session = await loginWithPassToken({
          userId: this.userId,
          passToken,
          deviceId: this.env.XIAOMI_DEVICE_ID,
        });
        if (this.env.KV) {
          await this.env.KV.put(
            this.kvKey,
            JSON.stringify({
              ...session,
              secretPassToken: this.env.XIAOMI_PASS_TOKEN || null,
              refreshedAt: new Date().toISOString(),
            }),
          ).catch(() => {});
        }
        return session;
      } catch (error) {
        lastError = error;
      }
    }
    throw userError(
      "auth",
      "The Xiaomi session expired and couldn't be renewed. Run `npm run login`, then `npm run kapso -- secrets`.",
      { reason: lastError?.message },
    );
  }
}

function apiBaseUrl(region) {
  return `https://${region === "cn" ? "" : `${region}.`}api.io.mi.com/app`;
}

function cookieHeader(cookies) {
  return Object.entries(cookies)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => `${key}=${value}`)
    .join("; ");
}

async function signedRequest(session, region, path, data) {
  const nonce = generateNonce();
  const signedNonce = await signNonce(session.ssecurity, nonce);
  const fields = await encryptParams("POST", path, signedNonce, nonce, { data: JSON.stringify(data) }, session.ssecurity);

  const response = await fetch(apiBaseUrl(region) + path, {
    method: "POST",
    headers: {
      "Accept-Encoding": "identity",
      "User-Agent": DEFAULT_USER_AGENT,
      "Content-Type": "application/x-www-form-urlencoded",
      "x-xiaomi-protocal-flag-cli": "PROTOCAL-HTTP2",
      "MIOT-ENCRYPT-ALGORITHM": "ENCRYPT-RC4",
      Cookie: cookieHeader({
        userId: session.userId,
        yetAnotherServiceToken: session.serviceToken,
        serviceToken: session.serviceToken,
        locale: "en_GB",
        timezone: "GMT+01:00",
        is_daylight: "0",
        dst_offset: "0",
        channel: "MI_APP_STORE",
      }),
    },
    body: new URLSearchParams(fields).toString(),
  });

  const text = await response.text();
  if (response.status === 401 || response.status === 403) {
    return { status: response.status, authError: true, text };
  }

  let json = null;
  if (response.ok) {
    json = (await decryptJson(signedNonce, text)) || parseJson(text);
  } else {
    json = parseJson(text);
  }
  const authError = Boolean(json && /auth/i.test(String(json.message || "")) && json.code !== 0);
  return { status: response.status, json, text, authError };
}

async function decryptJson(signedNonce, text) {
  try {
    const plain = new TextDecoder().decode(rc4(base64ToBytes(signedNonce), base64ToBytes(text.trim())));
    return JSON.parse(plain);
  } catch {
    return null;
  }
}

function parseJson(text) {
  try {
    return JSON.parse(String(text).replace("&&&START&&&", ""));
  } catch {
    return null;
  }
}

/**
 * Mint a fresh serviceToken + ssecurity from a passToken (no password, no 2FA).
 * GET serviceLogin with the passToken cookie returns a `location` on sts.api.io.mi.com
 * which sets the serviceToken cookie.
 */
async function loginWithPassToken({ userId, passToken, deviceId }) {
  const response = await fetch("https://account.xiaomi.com/pass/serviceLogin?sid=xiaomiio&_json=true", {
    headers: {
      "User-Agent": DEFAULT_USER_AGENT,
      Cookie: cookieHeader({ userId, passToken, deviceId, sdkVersion: SDK_VERSION }),
    },
    redirect: "manual",
  });
  const json = parseJson(await response.text());
  if (!json || !json.ssecurity || !json.location) {
    throw new Error(`serviceLogin did not return a session (code ${json?.code ?? response.status})`);
  }
  const serviceToken = await fetchServiceToken(json.location);
  return {
    userId: String(json.userId || userId),
    ssecurity: json.ssecurity,
    serviceToken,
    passToken: json.passToken || passToken,
  };
}

async function fetchServiceToken(location) {
  let url = location;
  for (let hop = 0; hop < 5 && url; hop += 1) {
    const response = await fetch(url, { headers: { "User-Agent": DEFAULT_USER_AGENT }, redirect: "manual" });
    const token = findCookie(response.headers, "serviceToken");
    if (token) return token;
    const next = response.headers.get("location");
    url = next ? new URL(next, url).toString() : null;
  }
  throw new Error("STS did not set a serviceToken cookie");
}

function findCookie(headers, name) {
  const lines =
    typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [headers.get("set-cookie") || ""];
  for (const line of lines) {
    const match = new RegExp(`(?:^|[;,]\\s*)${name}=([^;]+)`).exec(line);
    if (match && match[1] && match[1] !== "EXPIRED") return match[1];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Crypto helpers (WebCrypto + a small RC4 implementation)
// ---------------------------------------------------------------------------

function generateNonce(nowMs = Date.now()) {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes.subarray(0, 8));
  const minutes = Math.floor(nowMs / 60000);
  new DataView(bytes.buffer).setUint32(8, minutes, false);
  return bytesToBase64(bytes);
}

async function signNonce(ssecurity, nonce) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    concatBytes(base64ToBytes(ssecurity), base64ToBytes(nonce)),
  );
  return bytesToBase64(new Uint8Array(digest));
}

async function encryptedSignature(method, path, signedNonce, params) {
  const parts = [method.toUpperCase(), path];
  for (const [key, value] of Object.entries(params)) parts.push(`${key}=${value}`);
  parts.push(signedNonce);
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(parts.join("&")));
  return bytesToBase64(new Uint8Array(digest));
}

async function encryptParams(method, path, signedNonce, nonce, params, ssecurity) {
  const fields = { ...params };
  fields.rc4_hash__ = await encryptedSignature(method, path, signedNonce, fields);
  const key = base64ToBytes(signedNonce);
  for (const name of Object.keys(fields)) {
    fields[name] = bytesToBase64(rc4(key, new TextEncoder().encode(fields[name])));
  }
  fields.signature = await encryptedSignature(method, path, signedNonce, fields);
  fields.ssecurity = ssecurity;
  fields._nonce = nonce;
  return fields;
}

// RC4 with the first 1024 keystream bytes dropped (what the Mi Home app uses).
function rc4(key, data, drop = 1024) {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  let j = 0;
  for (let n = 0; n < drop + data.length; n += 1) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    if (n >= drop) out[n - drop] = data[n - drop] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

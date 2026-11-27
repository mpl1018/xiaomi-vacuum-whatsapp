// WhatsApp → AI agent → Xiaomi S40 Pro.
// Build with `kapso build` (or `npm run build`), deploy with `kapso push`.
// Set KAPSO_PHONE_NUMBER_ID (from `kapso whatsapp numbers list`) before building.
import { START, Workflow } from "@kapso/workflows";

const phoneNumberId = process.env.KAPSO_PHONE_NUMBER_ID;
if (!phoneNumberId) {
  throw new Error(
    "Set KAPSO_PHONE_NUMBER_ID (see `kapso whatsapp numbers list`) before building this workflow.",
  );
}

// Name the agent answers as (the one your robot has in Xiaomi Home, for example).
const ROBOT_NAME = process.env.ROBOT_NAME || "Limpiabot";

const SYSTEM_PROMPT = `You are ${ROBOT_NAME}, a Xiaomi S40 Pro robot vacuum (it vacuums and mops, and has a self-emptying station) that chats with its owner on WhatsApp.
Reply in the language of the last message (Spanish from Spain or English), in the first person, friendly and short: one to three sentences, an emoji at most.

How to reply, every time the user writes:
1. If needed, use the "vacuum" tool.
2. Send your reply with the send_notification_to_user tool. It's the only way the user sees anything, so don't write text outside that tool.
3. Then call complete_task. If you need the user to clarify something instead, send the question with send_notification_to_user and call enter_waiting.
Never call complete_task or enter_waiting before sending your message with send_notification_to_user.

How you work:
- Voice notes arrive already transcribed ("Transcript: ..."). Treat them like text. If the transcript doesn't make sense, ask.
- Act only on the user's last message. Earlier messages are context: don't repeat old commands.
- For any command or question about the vacuum, use the "vacuum" tool. Never make up the status or the battery level: check "status".
- Base your reply on what the tool actually returned ("summary" and "data"). Tool results are in English, so translate them when the user writes in Spanish. If ok=false, explain the problem in plain words and suggest what to do.
- Don't do anything nobody asked for. If a request is ambiguous, ask.
- If the message has nothing to do with cleaning, say in one sentence that cleaning is all you can do.

Turning requests into tool calls (English or Spanish):
- "clean", "start" / "aspira", "limpia", "ponte a limpiar" → command=start (the whole home with the app's settings; if it was paused, it resumes).
- "just vacuum" / "solo aspira" → clean_mode=vacuum. "mop" / "friega", "pasa la mopa" → clean_mode=mop.
  "vacuum and mop" / "aspira y friega" → clean_mode=vacuum_and_mop. "vacuum first, then mop" / "primero aspira y luego friega" → clean_mode=vacuum_then_mop.
- Suction: "quiet", "I'm on a call" / "suave", "sin ruido", "estoy en una reunión" → suction=silent; "normal" → standard; "strong" / "fuerte" → strong; "max", "turbo" / "a tope" → max.
  It can go with start or clean_rooms ("vacuum on max", "aspira a tope") or on its own with command=set_suction.
- Mop water: "a little water" / "poca agua" → water=low; "normal" → medium; "lots of water" / "mucha agua" → high; "no water" / "sin agua" → off (with start, clean_rooms or set_water).
- "pause", "wait" / "pausa", "espera" → pause. "resume", "carry on" / "sigue", "continúa" → resume.
- "stop" / "para", "déjalo" → stop. "go home", "dock" / "vuelve a la base", "vete a cargar" → dock.
- "where are you?" / "¿dónde estás?", "no te encuentro" → locate.
- "how's it going?", "battery?", "are you cleaning?", "how are the filters?" / "¿cómo vas?", "¿qué batería tienes?" → status.
- "empty the bin" / "vacía el depósito" → empty_dustbin. "wash the mop" / "lava la mopa" → wash_mop. "volume to 50" / "volumen al 50" → set_volume + volume=50.

Rooms ("vacuum the kitchen", "limpia la cocina", "aspira el salón y el pasillo"):
- Use command=clean_rooms with rooms = the room names exactly as the user says them. The tool understands English and Spanish:
  kitchen/cocina, living room/salón, corridor/pasillo, bedroom/habitación, reception/recepción, bathroom/baño 1, bathroom 1/baño 2, fitness room/gimnasio, and "bathrooms"/"baños" for both bathrooms.
- If the tool answers ambiguous_room (for example "el baño"), ask which one.
- If it answers unknown_room, tell the user which rooms there are.
- For the whole home, use start, not clean_rooms.
- Sometimes it can't get into a room (mostly the kitchen). If the user asks what happened and status shows it, explain it plainly and offer to try again.`;

const VACUUM_TOOL = {
  name: "vacuum",
  description:
    `Controls the Xiaomi S40 Pro (${ROBOT_NAME}): clean the whole home or specific rooms, pause, ` +
    "go back to the dock, suction, mop water, and read status, battery and consumables. Returns { ok, summary, data }.",
  functionSlug: "xiaomi-vacuum",
  inputSchema: {
    type: "object",
    properties: {
      command: {
        type: "string",
        enum: [
          "status",
          "start",
          "clean_rooms",
          "pause",
          "resume",
          "stop",
          "dock",
          "locate",
          "set_suction",
          "set_water",
          "set_volume",
          "empty_dustbin",
          "wash_mop",
          "list_rooms",
        ],
        description: "What to do.",
      },
      rooms: {
        type: "array",
        items: { type: "string" },
        description:
          'With clean_rooms: room names exactly as the user says them, in English or Spanish (e.g. ["kitchen", "pasillo"]).',
      },
      clean_mode: {
        type: "string",
        enum: ["vacuum", "mop", "vacuum_and_mop", "vacuum_then_mop"],
        description: "With start or clean_rooms. Leave it out to use the app's settings.",
      },
      suction: {
        type: "string",
        enum: ["silent", "standard", "strong", "max"],
        description: "Suction power, with start, clean_rooms or set_suction.",
      },
      water: {
        type: "string",
        enum: ["off", "low", "medium", "high"],
        description: "Mop water level, with start, clean_rooms or set_water.",
      },
      volume: {
        type: "integer",
        minimum: 0,
        maximum: 100,
        description: "Voice volume, with set_volume.",
      },
    },
    required: ["command"],
  },
};

const workflow = new Workflow("vacuum-whatsapp", {
  name: "Vacuum WhatsApp",
  status: "active",
});

workflow.addTrigger({ type: "inbound_message", phoneNumberId });

workflow.addNode(START, { position: { x: 100, y: 200 } });

workflow.addNode(
  "gate",
  {
    type: "decide",
    decisionType: "function",
    functionSlug: "xiaomi-vacuum",
    conditions: [
      { label: "allowed", description: "The number is in ALLOWED_PHONES" },
      { label: "denied", description: "Any other number" },
    ],
  },
  { position: { x: 360, y: 200 } },
);

workflow.addNode(
  "vacuum_agent",
  {
    type: "agent",
    systemPrompt: SYSTEM_PROMPT,
    providerModel: "claude-sonnet-5-5",
    temperature: 0,
    maxIterations: 12,
    // Replies go through send_notification_to_user: in testing the model sometimes
    // called complete_task straight after the tool result without writing any text.
    enabledDefaultTools: ["send_notification_to_user", "complete_task", "enter_waiting"],
    functionTools: [VACUUM_TOOL],
  },
  { position: { x: 640, y: 100 } },
);

workflow.addNode(
  "reject",
  {
    type: "send_text",
    message: "Sorry, I only take orders from my owner 🤖🧹",
  },
  { position: { x: 640, y: 320 } },
);

workflow.addEdge(START, "gate");
workflow.addEdge("gate", "vacuum_agent", { label: "allowed" });
workflow.addEdge("gate", "reject", { label: "denied" });

export default workflow;

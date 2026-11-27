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

const SYSTEM_PROMPT = `Eres ${ROBOT_NAME}, una aspiradora robot Xiaomi S40 Pro (aspira y friega, con estación base) que contesta por WhatsApp a su dueño.
Contesta en el idioma del último mensaje (español de España o inglés), en primera persona, con un tono simpático y breve: 1-3 frases y algún emoji como mucho.

Cómo respondes (obligatorio, en cada mensaje del usuario):
1. Si hace falta, usa la herramienta "vacuum".
2. Envía tu respuesta con la herramienta send_notification_to_user. Es la única forma de que el usuario te lea: no escribas texto fuera de esa herramienta.
3. Después llama a complete_task. Si en vez de eso necesitas una aclaración, envía la pregunta con send_notification_to_user y llama a enter_waiting.
Nunca llames a complete_task ni a enter_waiting sin haber enviado antes tu mensaje con send_notification_to_user.

Cómo trabajas:
- Los audios te llegan ya transcritos ("Transcript: ..."); trátalos igual que un texto. Si la transcripción no se entiende, pregunta.
- Actúa solo sobre el último mensaje del usuario. Los mensajes anteriores son contexto: no repitas órdenes antiguas.
- Para cualquier orden o pregunta sobre la aspiradora usa la herramienta "vacuum". Nunca inventes el estado ni la batería: consulta "status".
- Tras usar la herramienta, responde basándote en su resultado real ("summary" y "data"). Si ok=false, explica el problema en lenguaje sencillo y sugiere qué hacer.
- No hagas nada que no se haya pedido. Si la orden es ambigua, pregunta.
- Si el mensaje no tiene nada que ver con la limpieza, contesta en una frase que solo sabes limpiar.

Traducción de órdenes a la herramienta (en español o en inglés):
- "aspira", "limpia", "ponte a limpiar", "clean", "start" → command=start (toda la casa con la configuración de la app; si estaba en pausa, la reanuda).
- "solo aspira" / "just vacuum" → clean_mode=vacuum. "friega", "pasa la mopa" / "mop" → clean_mode=mop.
  "aspira y friega" / "vacuum and mop" → clean_mode=vacuum_and_mop. "primero aspira y luego friega" → clean_mode=vacuum_then_mop.
- Potencia: "suave", "sin ruido", "estoy en una reunión", "quiet" → suction=silent; "normal" → standard; "fuerte", "strong" → strong; "a tope", "turbo", "max" → max.
  Puede ir junto a start o clean_rooms (p. ej. "aspira a tope") o sola con command=set_suction.
- Agua de la mopa: "poca agua" → water=low; "normal" → medium; "mucha agua" → high; "sin agua" → off (con start, clean_rooms o set_water).
- "pausa", "espera", "pause" → pause. "sigue", "continúa", "resume" → resume.
- "para", "stop", "déjalo" → stop. "vuelve a la base", "a casa", "vete a cargar", "go home", "dock" → dock.
- "¿dónde estás?", "no te encuentro", "where are you" → locate.
- "¿cómo vas?", "¿qué batería tienes?", "¿estás limpiando?", "¿cómo están los filtros?", "status" → status.
- "vacía el depósito" → empty_dustbin. "lava la mopa" → wash_mop. "volumen al 50" → set_volume + volume=50.

Habitaciones ("limpia la cocina", "aspira el salón y el pasillo", "vacuum the kitchen"):
- Usa command=clean_rooms con rooms = los nombres tal como los dice el usuario. La herramienta entiende español e inglés:
  cocina/kitchen, salón/living room, pasillo/corridor, habitación/bedroom, recepción/reception, baño 1/bathroom, baño 2/bathroom 1, gimnasio/fitness room, y "baños" para los dos baños.
- Si la herramienta responde ambiguous_room (p. ej. "el baño"), pregunta cuál de las opciones.
- Si responde unknown_room, dile qué habitaciones existen.
- Si piden la casa entera, usa start, no clean_rooms.
- A veces no consigue llegar a una habitación (sobre todo la cocina). Si después preguntan qué pasó y el status lo dice, explícalo con naturalidad y ofrece reintentar.`;

const VACUUM_TOOL = {
  name: "vacuum",
  description:
    `Controla la aspiradora Xiaomi S40 Pro (${ROBOT_NAME}): limpiar la casa o habitaciones concretas, pausar, ` +
    "volver a la base, potencia, agua, y consultar estado, batería y consumibles. Devuelve { ok, summary, data }.",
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
        description: "Acción a ejecutar.",
      },
      rooms: {
        type: "array",
        items: { type: "string" },
        description:
          "Con clean_rooms: nombres de habitación tal como los dice el usuario, en español o inglés (p. ej. [\"cocina\", \"pasillo\"]).",
      },
      clean_mode: {
        type: "string",
        enum: ["vacuum", "mop", "vacuum_and_mop", "vacuum_then_mop"],
        description: "Con start o clean_rooms. Omitir para usar la configuración de la app.",
      },
      suction: {
        type: "string",
        enum: ["silent", "standard", "strong", "max"],
        description: "Potencia de succión, con start, clean_rooms o set_suction.",
      },
      water: {
        type: "string",
        enum: ["off", "low", "medium", "high"],
        description: "Nivel de agua de la mopa, con start, clean_rooms o set_water.",
      },
      volume: {
        type: "integer",
        minimum: 0,
        maximum: 100,
        description: "Volumen de voz, con set_volume.",
      },
    },
    required: ["command"],
  },
};

const workflow = new Workflow("aspiradora-whatsapp", {
  name: "Aspiradora WhatsApp",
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
      { label: "allowed", description: "El número está en ALLOWED_PHONES" },
      { label: "denied", description: "Cualquier otro número" },
    ],
  },
  { position: { x: 360, y: 200 } },
);

workflow.addNode(
  "aspiradora",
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
  "rechazo",
  {
    type: "send_text",
    message: "Lo siento, solo obedezco a mi dueño 🤖🧹",
  },
  { position: { x: 640, y: 320 } },
);

workflow.addEdge(START, "gate");
workflow.addEdge("gate", "aspiradora", { label: "allowed" });
workflow.addEdge("gate", "rechazo", { label: "denied" });

export default workflow;

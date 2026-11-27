# Mi aspiradora tiene WhatsApp

Le mando un audio a mi Xiaomi S40 Pro diciendo «aspira la cocina» y se va a la cocina. Le pregunto cuánta batería le queda y me contesta. Funciona con texto o con voz, en español o en inglés.

No hay ningún servidor en casa ni Home Assistant de por medio. Todo vive en [Kapso](https://kapso.ai): el número de WhatsApp, un agente de IA y una función pequeña que habla con la nube de Xiaomi igual que lo hace la app Mi Home.

```
Yo (audio):  ¿Cuánta batería tienes?
Limpiabot:   Estoy al 100 % y en la base, lista para salir 🔋

Yo:          Aspira la cocina, solo aspirar
Limpiabot:   Voy para la cocina 🧹
```

En este repo está todo lo necesario para montarlo con tu aspiradora. Se tarda unos 15 minutos.

## Cómo funciona

```mermaid
flowchart LR
    A["Tu WhatsApp<br/>texto o audio"] --> B["Kapso<br/>recibe y transcribe"]
    B --> C{"¿Número<br/>autorizado?"}
    C -- no --> D["«Solo obedezco<br/>a mi dueño»"]
    C -- sí --> E["Agente IA<br/>(Claude)"]
    E -- "herramienta vacuum" --> F["Función xiaomi-vacuum<br/>Cloudflare Worker"]
    F -- "petición firmada" --> G["Nube de Xiaomi"]
    G --> H["Aspiradora"]
    E -. respuesta .-> A
```

Son cuatro piezas:

1. **WhatsApp y Kapso.** Kapso pone el número y recibe los mensajes. Si llega un audio, lo transcribe antes de pasarlo al workflow; viene activado por defecto.
2. **Un filtro.** Lo primero que hace el workflow es mirar quién escribe. Si el número no está en tu lista, contesta «Lo siento, solo obedezco a mi dueño» y ahí acaba: el agente ni se entera.
3. **Un agente de IA** (Claude, dentro de Kapso). Entiende lo que le pides y lo convierte en una orden concreta: `status`, `start`, `clean_rooms`, `dock`…
4. **La función `xiaomi-vacuum`**, que corre en Cloudflare Workers dentro de Kapso. Firma la petición como lo haría la app de Xiaomi y la manda a la nube de Xiaomi, que se la pasa al robot.

Como todo pasa por la nube de Xiaomi, da igual dónde estés. Si la app Xiaomi Home te funciona desde fuera de casa, esto también.

### Un mensaje, de principio a fin

```mermaid
sequenceDiagram
    autonumber
    actor Yo
    participant K as Kapso
    participant G as Filtro
    participant A as Agente
    participant F as xiaomi-vacuum
    participant X as Nube Xiaomi
    participant R as Robot

    Yo->>K: Audio «aspira la cocina»
    K->>K: Transcribe el audio
    K->>G: ¿Quién escribe?
    G-->>K: Autorizado
    K->>A: Transcript: aspira la cocina
    A->>F: clean_rooms, rooms = cocina
    F->>X: Lee el mapa (propiedad 2.16)
    X-->>F: Kitchen tiene el id 6
    F->>X: Acción 2.16 con la habitación 6
    X->>R: Empieza por la cocina
    X-->>F: OK
    F-->>A: Limpiando: cocina
    A->>K: send_notification_to_user
    K-->>Yo: «Voy para la cocina 🧹»
```

Desde que mandas el audio hasta que te contesta pasan unos 9 segundos. Casi todo es la transcripción y el modelo; la llamada a Xiaomi se lleva uno o dos.

## Qué necesitas

- Una **Xiaomi Robot Vacuum S40 Pro** (`xiaomi.vacuum.ov71gl`) dada de alta en la app Xiaomi Home. Otras Xiaomi con el mismo spec (ov21gl, ov43gb, ov51gl/H40) deberían funcionar cambiando poco, pero no lo he probado.
- Una cuenta de **Kapso**. Para probar basta con el número sandbox.
- **Node.js 20** o superior.
- El móvil con Xiaomi Home a mano, para escanear un QR.

## Paso a paso

### 1. Clona e instala

```bash
git clone https://github.com/mpl1018/xiaomi-vacuum-whatsapp.git
cd xiaomi-vacuum-whatsapp
npm install
```

### 2. Inicia sesión en Xiaomi con un QR

```bash
npm run login -- --phone 34600111222
```

`--phone` es **tu** número de WhatsApp, el que va a dar las órdenes, con prefijo y sin `+`. Si quieres que otra persona también pueda mandarle órdenes, añade su número más tarde, separado por una coma.

Se abre un QR. En Xiaomi Home toca `+` → Escanear y confirma en el móvil. No hace falta contraseña ni código de verificación.

El script busca la aspiradora en las regiones de Xiaomi (en España suele ser `de`) y lee su estado para comprobar que todo va bien. Las credenciales quedan en `.env.local`, que no se sube a git.

### 3. Pruébalo desde el ordenador

Antes de tocar Kapso, comprueba que la aspiradora obedece:

```bash
npm run vacuum -- status        # estado, batería, consumibles
npm run vacuum -- locate        # debería sonar
npm run vacuum -- list_rooms    # las habitaciones de tu mapa
npm run vacuum -- clean_rooms --rooms '["cocina"]' --dry_run true   # resuelve el nombre sin moverla
```

Esto ejecuta el mismo código que luego corre en Kapso. Si aquí funciona, allí también.

### 4. Crea una API key en Kapso

En el panel de Kapso, crea una API key de proyecto y añádela como una línea más de `.env.local`:

```
KAPSO_API_KEY=...
```

### 5. Prepara el número de WhatsApp

Para probar, usa el sandbox. En **WhatsApp → Sandbox → Add Test Number**, mete tu número y manda desde tu WhatsApp el código de 6 caracteres que te dan. Caduca a los 15 minutos.

Después busca el `phone_number_id` del número. El del sandbox aparece como `Sandbox WhatsApp`:

```bash
export $(grep KAPSO_API_KEY .env.local)
npx @kapso/cli whatsapp numbers list
```

### 6. Despliega

```bash
export KAPSO_PHONE_NUMBER_ID=<phone_number_id>
npx @kapso/cli push
```

Esto crea la función `xiaomi-vacuum` y el workflow `aspiradora-whatsapp`. El workflow se crea en borrador; lo activas en el paso 7, cuando la función ya tenga los secretos.

Si tu aspiradora tiene otro nombre, exporta también `ROBOT_NAME=...` antes del push y el agente contestará con ese nombre.

### 7. Sube los secretos, prueba y activa

```bash
npm run kapso -- secrets          # sube las credenciales de .env.local a la función
npm run kapso -- invoke status    # ejecuta la función ya desplegada
```

Si `invoke status` te devuelve el estado de la aspiradora, la nube de Xiaomi acepta las llamadas que salen de Cloudflare. Ya solo queda abrir el workflow en Kapso y activarlo.

### 8. Mándale un mensaje

Escribe o manda un audio al número de Kapso:

- «¿Cuánta batería tienes?»
- «Ponte a aspirar a tope»
- «Aspira la cocina y el pasillo, solo aspirar»
- «Friega los baños con poca agua»
- «Para», «sigue», «vuelve a la base»
- «¿Dónde estás?» (suena para que la encuentres)
- «Vacuum the living room»

## Habitaciones

No hace falta saberse ningún id. La función lee el mapa que guarda el propio robot y busca ahí el nombre que le das, en español o en inglés. No importan las tildes, las mayúsculas ni los artículos: «el salón», «Salon» y «living room» van al mismo sitio.

Xiaomi pone por defecto los nombres en inglés. Estos son los alias que trae el repo:

| Dices | Nombre en el mapa |
| - | - |
| cocina | Kitchen |
| salón, sala | Living room |
| pasillo | Corridor |
| habitación, dormitorio | Bedroom |
| recepción, recibidor, entrada | Reception room |
| baño 1 | Bathroom |
| baño 2 | Bathroom1 |
| gimnasio, gym | Fitness room |
| baños | los dos baños |

Si dices «el baño» a secas, te pregunta cuál de los dos. El nombre tal como aparece en el mapa funciona siempre, y puedes añadir los tuyos en `ROOM_ALIASES`, dentro de `functions/xiaomi-vacuum/index.js`.

## Por dentro

### Cómo se habla con la nube de Xiaomi

Xiaomi no tiene una API pública para esto. La app Mi Home habla con `{región}.api.io.mi.com` usando el [spec MIoT](https://miot-spec.org/miot-spec-v2/instance?type=urn:miot-spec-v2:device:vacuum:0000A006:xiaomi-ov71gl:1) del aparato. Ahí, cada cosa que sabe hacer el robot es una propiedad (`siid.piid`) o una acción (`siid.aiid`): la batería es la propiedad 3.1 y «vuelve a la base» es la acción 2.3.

Cada petición va firmada con SHA y cifrada con RC4 a partir de un secreto de sesión, el `ssecurity`. Cloudflare Workers no trae RC4, así que la función lo implementa en unas 20 líneas, junto a WebCrypto para los hashes. Los tests comparan el resultado, byte a byte, con la implementación de referencia en Python.

### La sesión

```mermaid
flowchart TD
    QR["npm run login<br/>escaneas un QR"] --> T["passToken, serviceToken<br/>y ssecurity"]
    T --> S["Secretos de la función en Kapso"]
    S --> C{"¿serviceToken<br/>válido?"}
    C -- sí --> OK["Llamada a la nube"]
    C -- "no (401)" --> R["Pide uno nuevo con el passToken<br/>sin contraseña ni 2FA"]
    R --> KV["Guarda la sesión en el KV de Kapso"]
    KV --> OK
    R -- "si falla" --> L["Te pide repetir npm run login"]
```

El `serviceToken` caduca de vez en cuando. Cuando pasa, la función pide uno nuevo con el `passToken` y lo guarda en el KV de Kapso para las siguientes llamadas. Solo si eso falla te pedirá que repitas el login.

### Seguridad

- **Dos filtros por número.** El nodo `gate`, antes del agente, y otra comprobación dentro de la función en cada orden. Si `ALLOWED_PHONES` está vacío, nadie tiene acceso.
- **Función privada.** Para invocarla desde fuera del workflow hace falta la API key de Kapso.
- **Credenciales.** Solo están en `.env.local` y en los secretos cifrados de Kapso. El `passToken` da acceso a tu cuenta de Xiaomi, así que trátalo como una contraseña. Si se te escapa, cambia la contraseña de Xiaomi y las sesiones dejan de valer.

## Cosas que aprendí por el camino

**El formato de las habitaciones no está documentado en ninguna parte.** Hicieron falta tres intentos. Con `[{piid: 15, value: "6"}]` y con `"[6]"` el robot responde `-706012015`. Lo que funciona en la S40 Pro es la acción 2.16 con los ids como un valor suelto, separados por comas: `in: ["6"]` o `in: ["6,9"]`. La pista salió de [xiaomi-vac](https://github.com/letitbe-dull/xiaomi-vac). Y ojo: si le llega una lista vacía, limpia la casa entera, así que la función nunca la manda.

**«No he podido llegar a la habitación».** Es el fallo 210005. Sale cuando el robot no consigue entrar en la habitación que le pides; a mí me pasa a veces con la cocina. El estado lo muestra como un aviso y ya está.

**El agente que no contestaba.** En la primera prueba de verdad, el agente consultó la batería y cerró la tarea sin escribir nada, así que no me llegó ninguna respuesta. Ahora cada respuesta sale por la herramienta `send_notification_to_user`, y solo después se cierra la tarea.

**Lo que escribes tarda en verse.** Si cambias una propiedad, por ejemplo el modo a «solo aspirar», y la lees justo después, durante unos segundos puede seguir saliendo el valor anterior. Es la caché de la nube, no un fallo.

**Activar el workflow por la API descoloca a la CLI.** Si lo activas fuera de `kapso push`, el siguiente push falla con «Remote workflow changed since the last pull». Se arregla así:

```bash
npx @kapso/cli pull workflow aspiradora-whatsapp --overwrite
npx @kapso/cli build
npx @kapso/cli push
```

## Referencia de la herramienta `vacuum`

| `command` | Parámetros | MIoT |
| - | - | - |
| `status` | — | estado 2.2, batería 3.1, succión 2.9, agua 2.10, progreso 2.89, consumibles, avisos 2.3 y 2.66 |
| `start` | `clean_mode?` (`vacuum`, `mop`, `vacuum_and_mop`, `vacuum_then_mop`), `suction?`, `water?` | acciones 2.1, 2.4, 2.5, 2.6, 2.50; si está en pausa, 2.8 |
| `clean_rooms` | `rooms` (nombres o ids), `clean_mode?`, `suction?`, `water?`, `dry_run?` | escribe 2.4 y lanza la acción 2.16 |
| `pause`, `resume`, `stop`, `dock` | — | acciones 2.7, 2.8, 2.2, 2.3 |
| `locate` | — | acción 6.1 |
| `set_suction` | `suction`: `silent`, `standard`, `strong`, `max` | propiedad 2.9 |
| `set_water` | `water`: `off`, `low`, `medium`, `high` | propiedad 2.10 |
| `set_volume` | `volume`: 0-100 | propiedad 4.2 |
| `empty_dustbin`, `wash_mop` | — | acciones 2.18, 2.19 |
| `list_rooms` | — | propiedad 2.16 |

Para curiosear el resto del spec desde el ordenador: `npm run vacuum -- raw --op get --siid 2 --piid 16`. Este comando `raw` está bloqueado cuando la llamada llega por WhatsApp.

## Qué hay en el repo

| Ruta | Qué es |
| - | - |
| `functions/xiaomi-vacuum/index.js` | La función de Kapso: cliente de la nube de Xiaomi, comandos, habitaciones y filtro por número. |
| `workflows/aspiradora-whatsapp/workflow.js` | El workflow como código: trigger de WhatsApp, filtro y agente. |
| `scripts/login.mjs` | Login en Xiaomi por QR y búsqueda de la aspiradora. |
| `scripts/vacuum.mjs` | Ejecuta la función en local contra tu aspiradora. |
| `scripts/kapso.mjs` | Sube los secretos e invoca la función desplegada. |
| `test/` | Tests de cifrado, comandos, habitaciones y renovación de sesión. |

## Desarrollo

```bash
npm test
```

Los tests no tocan la red. Usan una nube de Xiaomi simulada que descifra y comprueba la firma de cada petición, y unos vectores de cifrado sacados de la implementación de referencia en Python.

## Limitaciones

- Usa la API **no oficial** de Xiaomi, la misma que la app. Si Xiaomi la cambia, puede dejar de funcionar.
- Solo lo he probado con una S40 Pro.
- WhatsApp está empezando a ocultar los números de teléfono detrás de ids de usuario. Si algún día el filtro te bloquea a ti, es por eso: habría que permitir también tu id de usuario.
- No sé todavía en qué unidades vienen el área y el tiempo de limpieza (`cleaning_area`, `cleaning_time`).

## Créditos

- [Xiaomi-cloud-tokens-extractor](https://github.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor) (MIT), de Piotr Machowski: el login por QR y la firma de las peticiones a la nube.
- [xiaomi-vac](https://github.com/letitbe-dull/xiaomi-vac): el formato de la limpieza por habitaciones en esta familia de aspiradoras.
- [miot-spec.org](https://miot-spec.org): el spec del aparato.
- [Kapso](https://kapso.ai): WhatsApp, agente, funciones y transcripción de audios.

Licencia MIT.

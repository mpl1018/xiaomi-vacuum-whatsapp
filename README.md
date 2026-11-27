# My robot vacuum is on WhatsApp

I send my Xiaomi S40 Pro a voice note saying "vacuum the kitchen" and it goes and vacuums the kitchen. I ask how much battery it has left and it tells me. It takes text or voice, in English or Spanish.

There's no server at home and no Home Assistant involved. Everything runs on [Kapso](https://kapso.ai): the WhatsApp number, an AI agent, and a small function that talks to the Xiaomi cloud the same way the Mi Home app does.

```
Me (voice note):  Hey, how's your battery?
Limpiabot:        I'm at 100% and sitting on the dock, ready to go 🔋

Me:               Aspira la cocina, solo aspirar
Limpiabot:        Voy para la cocina 🧹
```

This repo has everything you need to set it up with your own vacuum. It takes about 15 minutes.

## How it works

```mermaid
flowchart LR
    A["Your WhatsApp<br/>text or voice note"] --> B["Kapso<br/>receives and transcribes"]
    B --> C{"Allowed<br/>number?"}
    C -- no --> D["'Sorry, I only take<br/>orders from my owner'"]
    C -- yes --> E["AI agent<br/>(Claude)"]
    E -- "vacuum tool" --> F["xiaomi-vacuum function<br/>Cloudflare Worker"]
    F -- "signed request" --> G["Xiaomi cloud"]
    G --> H["Vacuum"]
    E -. reply .-> A
```

There are four pieces:

1. **WhatsApp and Kapso.** Kapso provides the number and receives the messages. Voice notes get transcribed before they reach the workflow (this is on by default).
2. **A gate.** The first thing the workflow does is check who's writing. If the number isn't on your list, it replies "Sorry, I only take orders from my owner" and stops there. The agent never sees the message.
3. **An AI agent** (Claude, running inside Kapso). It works out what you're asking for and turns it into a concrete command: `status`, `start`, `clean_rooms`, `dock`…
4. **The `xiaomi-vacuum` function**, running on Cloudflare Workers inside Kapso. It signs the request the way the Xiaomi app would and sends it to the Xiaomi cloud, which passes it on to the robot.

Since everything goes through the Xiaomi cloud, it doesn't matter where you are. If the Xiaomi Home app works for you away from home, so does this.

### One message, start to finish

```mermaid
sequenceDiagram
    autonumber
    actor Me
    participant K as Kapso
    participant G as Gate
    participant A as Agent
    participant F as xiaomi-vacuum
    participant X as Xiaomi cloud
    participant R as Robot

    Me->>K: Voice note "vacuum the kitchen"
    K->>K: Transcribes it
    K->>G: Who's writing?
    G-->>K: Allowed
    K->>A: Transcript: vacuum the kitchen
    A->>F: clean_rooms, rooms = kitchen
    F->>X: Read the map (property 2.16)
    X-->>F: Kitchen has id 6
    F->>X: Action 2.16 with room 6
    X->>R: Start with the kitchen
    X-->>F: OK
    F-->>A: Cleaning: Kitchen
    A->>K: send_notification_to_user
    K-->>Me: "Heading to the kitchen 🧹"
```

From sending the voice note to getting a reply takes about 9 seconds. Most of that is the transcription and the model; the Xiaomi call itself takes a second or two.

## What you need

- A **Xiaomi Robot Vacuum S40 Pro** (`xiaomi.vacuum.ov71gl`) set up in the Xiaomi Home app. Other Xiaomi models with the same spec (ov21gl, ov43gb, ov51gl/H40) should work with small changes, but I haven't tried them.
- A **Kapso** account. The sandbox number is enough for testing.
- **Node.js 20** or newer.
- Your phone with Xiaomi Home, to scan a QR code.

## Step by step

### 1. Clone and install

```bash
git clone https://github.com/mpl1018/xiaomi-vacuum-whatsapp.git
cd xiaomi-vacuum-whatsapp
npm install
```

### 2. Sign in to Xiaomi with a QR code

```bash
npm run login -- --phone 34600111222
```

`--phone` is **your** WhatsApp number, the one that will be giving orders, with the country code and without the `+`. If someone else should be able to use it too, add their number later, separated by a comma.

A QR code opens. In Xiaomi Home, tap `+` → Scan and confirm on your phone. No password, no verification code.

The script looks for your vacuum across Xiaomi's regions (in Europe it's usually `de`) and reads its status to make sure everything works. The credentials end up in `.env.local`, which git ignores.

### 3. Try it from your computer

Before touching Kapso, check that the vacuum does what it's told:

```bash
npm run vacuum -- status        # status, battery, consumables
npm run vacuum -- locate        # it should make a sound
npm run vacuum -- list_rooms    # the rooms on your map
npm run vacuum -- clean_rooms --rooms '["kitchen"]' --dry_run true   # resolves the name without moving it
```

This runs the exact same code that will run in Kapso later. If it works here, it works there.

### 4. Create a Kapso API key

In the Kapso dashboard, create a project API key and add it as a new line in `.env.local`:

```
KAPSO_API_KEY=...
```

### 5. Get a WhatsApp number

For testing, use the sandbox. Go to **WhatsApp → Sandbox → Add Test Number**, enter your number and send the 6-character code it gives you from your WhatsApp. The code expires after 15 minutes.

Then find the number's `phone_number_id`. The sandbox one shows up as `Sandbox WhatsApp`:

```bash
export $(grep KAPSO_API_KEY .env.local)
npx @kapso/cli whatsapp numbers list
```

### 6. Deploy

```bash
export KAPSO_PHONE_NUMBER_ID=<phone_number_id>
npx @kapso/cli push
```

This creates the `xiaomi-vacuum` function and the `vacuum-whatsapp` workflow. The workflow starts as a draft; you'll turn it on in step 7, once the function has its secrets.

If your vacuum has a name, also export `ROBOT_NAME=...` before pushing and the agent will answer as that.

### 7. Upload the secrets, test, and turn it on

```bash
npm run kapso -- secrets          # uploads the credentials in .env.local to the function
npm run kapso -- invoke status    # runs the deployed function
```

If `invoke status` comes back with your vacuum's status, the Xiaomi cloud is happy to take requests coming from Cloudflare. All that's left is opening the workflow in Kapso and activating it.

### 8. Send it a message

Write or send a voice note to the Kapso number:

- "How much battery do you have?"
- "Vacuum on max"
- "Vacuum the kitchen and the corridor, no mopping"
- "Mop the bathrooms with a little water"
- "Stop", "carry on", "go home"
- "Where are you?" (it makes a sound so you can find it)
- "Aspira el salón" (Spanish works too)

## Rooms

You don't need to know any room ids. The function reads the map stored on the robot itself and looks up the name you give it, in English or Spanish. Case, accents and articles don't matter: "the kitchen", "Kitchen" and "la cocina" all go to the same place.

Xiaomi names rooms in English by default. These are the names the repo understands out of the box:

| English (name on the map) | Spanish |
| - | - |
| Kitchen | cocina |
| Living room | salón, sala |
| Corridor | pasillo |
| Bedroom | habitación, dormitorio |
| Reception room, reception | recepción, recibidor, entrada |
| Bathroom | baño 1 |
| Bathroom1, bathroom 1 | baño 2 |
| Fitness room, gym | gimnasio |
| bathrooms (both) | baños |

If you just say "el baño", it asks which one. The name exactly as it appears on your map always works, and you can add your own in `ROOM_ALIASES`, in `functions/xiaomi-vacuum/index.js`.

## Under the hood

### Talking to the Xiaomi cloud

Xiaomi has no public API for this. The Mi Home app talks to `{region}.api.io.mi.com` using the device's [MIoT spec](https://miot-spec.org/miot-spec-v2/instance?type=urn:miot-spec-v2:device:vacuum:0000A006:xiaomi-ov71gl:1). In that spec, everything the robot can do is either a property (`siid.piid`) or an action (`siid.aiid`): the battery is property 3.1, and "go back to the dock" is action 2.3.

Every request is signed with SHA and encrypted with RC4 using a session secret called `ssecurity`. Cloudflare Workers doesn't ship RC4, so the function implements it in about 20 lines, plus WebCrypto for the hashes. The tests check the output byte for byte against the reference Python implementation.

### The session

```mermaid
flowchart TD
    QR["npm run login<br/>you scan a QR code"] --> T["passToken, serviceToken<br/>and ssecurity"]
    T --> S["Kapso function secrets"]
    S --> C{"serviceToken<br/>still valid?"}
    C -- yes --> OK["Call the cloud"]
    C -- "no (401)" --> R["Get a new one with the passToken<br/>no password, no 2FA"]
    R --> KV["Save the session in Kapso KV"]
    KV --> OK
    R -- "if that fails" --> L["Asks you to run npm run login again"]
```

The `serviceToken` expires every now and then. When it does, the function gets a new one with the `passToken` and keeps it in Kapso's KV store for the following calls. It only asks you to log in again if that fails.

### Security

- **Two number checks.** The `gate` node runs before the agent, and the function checks again on every command. If `ALLOWED_PHONES` is empty, nobody gets in.
- **Private function.** Calling it from outside the workflow requires your Kapso API key.
- **Credentials.** They only live in `.env.local` and in Kapso's encrypted secrets. The `passToken` gives access to your Xiaomi account, so treat it like a password. If it leaks, change your Xiaomi password and the existing sessions stop working.

## Things I learned along the way

**The room format isn't documented anywhere.** It took three tries. With `[{piid: 15, value: "6"}]` or with `"[6]"`, the robot answers `-706012015`. What works on the S40 Pro is action 2.16 with the ids as a single plain value, comma-separated: `in: ["6"]` or `in: ["6,9"]`. The hint came from [xiaomi-vac](https://github.com/letitbe-dull/xiaomi-vac). One catch: if it gets an empty list, it cleans the whole home, so the function never sends one.

**"I couldn't reach the room."** That's fault 210005. It shows up when the robot can't get into the room you asked for; mine does it now and then with the kitchen. The status reports it as a warning and that's it.

**The agent that wouldn't reply.** On the first real test, the agent checked the battery and then closed the task without writing anything, so no reply ever arrived. Now every reply goes out through the `send_notification_to_user` tool, and only after that does the task close.

**Writes take a moment to show up.** If you change a property, like switching the mode to "vacuum only", and read it right away, you can get the old value back for a few seconds. That's the cloud's cache, not a bug.

**Activating the workflow through the API confuses the CLI.** If you activate it outside `kapso push`, the next push fails with "Remote workflow changed since the last pull". This fixes it:

```bash
npx @kapso/cli pull workflow vacuum-whatsapp --overwrite
npx @kapso/cli build
npx @kapso/cli push
```

## `vacuum` tool reference

| `command` | Parameters | MIoT |
| - | - | - |
| `status` | — | status 2.2, battery 3.1, suction 2.9, water 2.10, progress 2.89, consumables, warnings 2.3 and 2.66 |
| `start` | `clean_mode?` (`vacuum`, `mop`, `vacuum_and_mop`, `vacuum_then_mop`), `suction?`, `water?` | actions 2.1, 2.4, 2.5, 2.6, 2.50; 2.8 if paused |
| `clean_rooms` | `rooms` (names or ids), `clean_mode?`, `suction?`, `water?`, `dry_run?` | writes 2.4, then runs action 2.16 |
| `pause`, `resume`, `stop`, `dock` | — | actions 2.7, 2.8, 2.2, 2.3 |
| `locate` | — | action 6.1 |
| `set_suction` | `suction`: `silent`, `standard`, `strong`, `max` | property 2.9 |
| `set_water` | `water`: `off`, `low`, `medium`, `high` | property 2.10 |
| `set_volume` | `volume`: 0-100 | property 4.2 |
| `empty_dustbin`, `wash_mop` | — | actions 2.18, 2.19 |
| `list_rooms` | — | property 2.16 |

To poke at the rest of the spec from your computer: `npm run vacuum -- raw --op get --siid 2 --piid 16`. The `raw` command is blocked when the call comes from WhatsApp.

## What's in the repo

| Path | What it is |
| - | - |
| `functions/xiaomi-vacuum/index.js` | The Kapso function: Xiaomi cloud client, commands, rooms and the number check. |
| `workflows/vacuum-whatsapp/workflow.js` | The workflow as code: WhatsApp trigger, gate and agent. |
| `scripts/login.mjs` | Xiaomi login by QR code and vacuum discovery. |
| `scripts/vacuum.mjs` | Runs the function locally against your vacuum. |
| `scripts/kapso.mjs` | Uploads the secrets and invokes the deployed function. |
| `test/` | Tests for the crypto, commands, rooms and session refresh. |

## Development

```bash
npm test
```

The tests never touch the network. They use a fake Xiaomi cloud that decrypts every request and checks its signature, plus crypto test vectors generated with the reference Python implementation.

## Limitations

- It uses Xiaomi's **unofficial** API, the same one the app uses. If Xiaomi changes it, this can break.
- I've only tried it with one S40 Pro.
- WhatsApp is starting to hide phone numbers behind user ids. If the gate ever blocks you, that's why, and your user id would need to be allowed too.
- I don't know yet which units the cleaning area and time come in (`cleaning_area`, `cleaning_time`).

## Credits

- [Xiaomi-cloud-tokens-extractor](https://github.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor) (MIT) by Piotr Machowski: the QR login and the request signing for the Xiaomi cloud.
- [xiaomi-vac](https://github.com/letitbe-dull/xiaomi-vac): the room cleaning format for this family of vacuums.
- [miot-spec.org](https://miot-spec.org): the device spec.
- [Kapso](https://kapso.ai): WhatsApp, the agent, functions and voice note transcription.

MIT license.

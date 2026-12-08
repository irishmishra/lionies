# 🦁 Lionies

**An online third-person arena shooter that runs in the browser.** Open the page, pick a callsign, and you're in a live deathmatch — no install, no plugins. Share the invite link and friends drop into the same arena with you. Bots keep the lobby full so you can play solo too.

![Arena](docs/screenshot-arena.png)

## Play

```bash
npm install
npm start
# → http://localhost:3000
```

Open the URL, enter a callsign, press **Enter the arena**. To play with others:

- **Same machine / LAN:** open the server's IP (e.g. `http://192.168.1.20:3000`) on other devices.
- **Online:** deploy it (see below), then hit **copy invite link** in the HUD — the URL carries the room code (`?room=K7XQ2`), so everyone who opens it lands in your match.

## Controls

| Action | Key |
| --- | --- |
| Move | `W` `A` `S` `D` |
| Look | Mouse (click the canvas to lock the pointer) |
| Sprint | `Shift` |
| Jump | `Space` |
| Shoot | Left mouse button |
| Reload | `R` |
| Chat | `T` |
| Release mouse | `Esc` |

First player to **25 frags** wins the match. Headshots do 2.1× damage.

## What's in the box

- **Authoritative server** (`server/`) — runs the simulation at 20 Hz, owns all movement, hit detection, damage, respawns and the scoreboard. Clients can't teleport or set their own health.
- **Client-side prediction** — your own body moves instantly using the *same* physics module the server runs, then reconciles against server state; remote players are interpolated for smoothness.
- **Third-person camera** — over-the-shoulder orbit camera with wall-aware collision. Its forward axis *is* the aim axis, so the centre crosshair always matches the server's hitscan ray.
- **Real gameplay** — hitscan rifle with per-shot tracers, headshot multiplier, reload cycle, spawn selection that avoids nearby enemies, kill feed, chat, damage numbers, hitmarkers and synthesized audio (no asset downloads).
- **Bots** — pathing-free but purposeful: they pick targets, strafe, check line of sight and shoot with human-ish reaction times. They deal reduced damage and rotate out as humans join.
- **Room codes** — invite links deep-link straight into a specific match; anyone without a code joins the first open arena.

## Project layout

```
lionies/
├── server/index.js        # HTTP static server + Socket.IO game server (authoritative)
├── shared/
│   ├── config.js          # tuning numbers, arena geometry, ray/box math (used by both sides)
│   └── physics.js         # movement + collision solver (used by both sides)
├── public/
│   ├── index.html         # menu, HUD, screens
│   ├── main.js            # Three.js renderer, camera, input, netcode, FX
│   └── vendor/            # pinned three.js build (served locally, no CDN needed)
├── scripts/smoke-test.js  # headless 2-client protocol test
└── docs/                  # screenshots
```

`shared/` being imported by both the Node server and the browser bundle is the important bit: physics and level geometry can never drift out of sync.

## Networking model

| Socket event | Direction | Purpose |
| --- | --- | --- |
| `join` | client → server | `{ name, room? }` — join or create an arena |
| `joined` | server → client | your id, room code, full initial state |
| `input` | client → server | 20 Hz move/aim intent |
| `state` | server → client | 20 Hz world snapshot (positions, hp, scores) |
| `shoot` | client → server | camera origin + aim direction; server raycasts |
| `shot` | server → client | resolved shot: tracer path, who was hit, headshot flag |
| `kill`, `matchEnd`, `chat` | server → client | events for feed, end screen and chat |

Anti-cheat basics: shot origin must be within 9 m of your own body, fire rate and magazine are enforced server-side, all damage/score changes happen on the server, and names/chat are sanitised.

## Deploy

Any Node host works (Render, Railway, Fly.io, a VPS, Docker). Requirements: Node 18+, one open port, WebSockets enabled.

```bash
PORT=8080 npm start
```

If the host terminates WebSockets on a separate path, keep the default Socket.IO path (`/socket.io/`). Static files are served by the same process, so there's nothing else to configure.

## Configuration

| Env var | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP + WebSocket port |
| `BOTS` | `4` | bots per arena (`0` disables them, handy for tests) |

Tuning lives in `shared/config.js` — movement speeds, damage, fire rate, magazine, arena walls, and the spawn points.

## Testing

```bash
npm run dev            # server
npm test               # in another terminal: real 2-client Socket.IO test
```

The test asserts that movement is server-authoritative, shots are relayed, kills register with the right killer/victim, respawn restores full health, and chat is sanitised.

## Roadmap

- [ ] Team deathmatch and capture-the-flag modes
- [ ] Multiple arena maps (geometry already data-driven in `shared/config.js`)
- [ ] Weapon pickups (shotgun / marksman rifle) with per-weapon tuning
- [ ] Lag compensation (rewind hit detection to the shooter's view)
- [ ] Persistent stats and match history

## License

MIT — see [LICENSE](LICENSE).

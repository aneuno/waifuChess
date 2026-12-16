# WaifuChess Cloudflare backend (migration in progress)

## Architecture decision

This is an additive backend, not a cutover. GitHub Pages remains the static frontend and Supabase Auth remains the identity provider so existing username/password, Discord and GitHub accounts are not disrupted.

The first service moved is real-time chess transport and authoritative move validation:

- Cloudflare Worker: authenticates each WebSocket handshake against Supabase Auth.
- Durable Object, one instance per room: owns the authoritative chess FEN/version, validates moves with chess.js, and broadcasts state over WebSockets.
- The Worker checks Supabase Auth and room membership before issuing a 30-second HMAC-signed ticket. The access token itself is never sent to the Durable Object or placed in the WebSocket URL.
- Existing Supabase room/player/profile/cosmetic data remains authoritative during this first phase.
- D1 is intentionally not introduced yet. Moving tables before the new game path is proven would add migration risk and extra reads/writes. D1 can later take over profiles, friendships, inventory and durable match history in controlled batches.

## Why this design

A move is no longer an HTTP Edge Function invocation plus a Postgres Realtime change event. A move is one small WebSocket message to the room Durable Object, validated in memory, then broadcast to both players. The live FEN/version is carried in hibernation-safe WebSocket attachments and checkpointed to Durable Object SQLite every 20 plies, at game end, and when the final player disconnects. This avoids a persistent storage write for every move. The SQLite-backed Durable Object uses the Free-plan-compatible storage backend.

The worker does not contain a service-role key. It uses the public Supabase key plus the player's bearer token to verify identity and membership under existing RLS policies.

## Local setup

1. Install Node.js LTS.
2. In this directory run `npm install`.
3. Configure the Supabase public key as a Worker secret:

   `npx wrangler secret put SUPABASE_ANON_KEY`
   
   Enter the existing Supabase publishable key when prompted. Never use a service-role or secret key.

   `npx wrangler secret put TICKET_SECRET`

   Enter a new random secret of at least 32 characters. Keep it private; it is used to sign short-lived connection tickets.
4. For local development run `npm run dev`.
5. Check `http://localhost:8787/health`.

## Deploy

From this directory:

```powershell
npm install
npx wrangler login
npx wrangler secret put SUPABASE_ANON_KEY
npx wrangler secret put TICKET_SECRET
npm run deploy
```

Cloudflare account authentication and deployment are user-authorized steps. The deployed endpoint is not used by the live frontend until the integration phase is completed and tested.

## WebSocket protocol

1. Request a short-lived signed ticket with `POST https://<worker-host>/ticket/<room-uuid>` and the current Supabase access token in the `Authorization: Bearer <token>` header.
2. Connect to `wss://<worker-host>/ws/chess/<room-uuid>?ticket=<signed-ticket>`. The ticket expires after 30 seconds. The access token is never placed in the WebSocket URL.

Send:

```json
{"type":"move","move":{"from":"e2","to":"e4","promotion":null}}
```

Receive:

```json
{"type":"state","fen":"...","version":1,"move":{"from":"e2","to":"e4","promotion":null,"san":"e4"}}
```

The room server derives the player's seat from the existing `room_players` table and the same deterministic white/black assignment as the current frontend.

## Initial free-tier capacity model

For 1,000 players each participating in 20 games per day, that is approximately 10,000 actual two-player games per day if both participants come from that same player population. At 40–80 total plies per game:

- About 20,000 player connections/day.
- About 400,000–800,000 inbound WebSocket move messages/day.
- WebSocket inbound messages are billed at a 20:1 request ratio, so roughly 20,000–40,000 message-equivalent Durable Object requests/day.
- Including 20,000 room WebSocket upgrades, roughly 40,000–60,000 Durable Object requests/day.
- The Worker handles roughly 40,000 requests/day for ticket issuance and WebSocket upgrades.
- Checkpointing every 20 plies plus final disconnects is designed to keep Durable Object storage writes well below the 100,000/day free allowance in this scenario.

This is a planning estimate, not a capacity guarantee. Reconnects, longer games, other Worker traffic, and actual storage-row accounting all consume quota. A load test with realistic concurrent matches is required before claiming support for 1,000 highly active players.

Official quota references: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/).

## Migration safety

- Supabase is not paused, deleted, or modified by this phase.
- Existing profiles, friends, cosmetics, gems, inventory and OAuth identities stay intact.
- The current frontend continues to use the existing Supabase game path until a later client adapter is implemented.
- Do not merge this branch or switch traffic until the Cloudflare Worker has been deployed and two-account multiplayer tests pass.

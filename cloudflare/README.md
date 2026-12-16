# WaifuChess — Cloudflare chess backend

## What this branch changes

This is a progressive migration. It does not delete Supabase or alter existing accounts, profiles, friendships, gems, cosmetics, or inventories.

- GitHub Pages remains the static website host.
- Supabase Auth remains the identity provider.
- Supabase remains the room and player-membership authority, and keeps a durable copy of chess positions. Two small RPCs consolidate ticket authorization and durable checkpoints to reduce REST round-trips.
- Cloudflare Workers issues short-lived signed connection tickets.
- One SQLite-backed Durable Object per chess room owns the live FEN/version, validates moves with `chess.js`, and broadcasts them over hibernatable WebSockets.
- The frontend adapter is in `src/services/chess-realtime.js`; only multiplayer chess uses it. Tic-tac-toe, War, profiles, friends, and cosmetics continue using their existing Supabase paths.
- Chess no longer sends a Supabase heartbeat every 20 seconds per player. Each active chess room uses one Durable Object alarm every 20 minutes to refresh room presence; a disconnect marks the room stale so the existing cleanup job can remove abandoned players. War and Tic-tac-toe keep their existing 20-second Supabase heartbeat.
- The migration `supabase/migrations/202612160008_cloudflare_chess_presence.sql` changes the stale timeout to 25 minutes for chess only; other game modes retain the 90-second timeout. Apply this migration in Supabase SQL Editor before deploying the Worker.

The Supabase access token is used only for the HTTPS ticket request. It is not put in the WebSocket URL or forwarded to the Durable Object. The WebSocket URL contains only a 30-second HMAC-signed ticket.

## Persistence and match safety

- Every move is validated on the Durable Object, including turn/seat, coordinate, promotion, and expected-version checks.
- A per-room promise queue serializes initialization, moves, voluntary exits, and disconnect checkpoints. It preserves move order without holding Cloudflare's global `blockConcurrencyWhile()` lock across Supabase network calls.
- Live state is carried in hibernation-safe WebSocket attachments.
- The Durable Object checkpoints its SQLite storage every 20 plies. This deliberately avoids a storage write for every move.
- Supabase is synchronized only when a match finishes or the last player disconnects/leaves. One service-role RPC writes the final FEN/version and marks a completed room as finished atomically; routine 20-ply checkpoints do not generate Supabase traffic.
- Ticket authorization uses one authenticated Supabase RPC instead of separate Auth, room, membership, and game-state HTTP requests. Final checkpoints use one service-role RPC instead of separate table updates.
- If a player leaves normally, the existing `leave_game_room` RPC continues to handle room membership and reset behavior. The Durable Object closes the opponent connection so the frontend can leave the same match cleanly.
- If the Durable Object is restarted while clients remain connected, their hibernation attachments restore the latest live state. If all clients disconnect, the last close handler persists the state before the object becomes idle.

## Cloudflare free-tier planning

The estimate below assumes 1,000 players each play 20 games/day, and that both participants are included in those 1,000 players. That is about 10,000 two-player games/day.

At 40–80 total plies per game:

- About 20,000 player WebSocket connections/day.
- About 400,000–800,000 inbound WebSocket move messages/day.
- Cloudflare applies a 20:1 billing ratio to inbound Durable Object WebSocket messages: about 20,000–40,000 request-equivalents/day.
- Add about 20,000 Durable Object WebSocket connection requests: approximately 40,000–60,000 Durable Object requests/day before presence alarms.
- One 20-minute presence alarm per active chess room adds about 5,000 alarm invocations/day at roughly 70 concurrent rooms, or 36,000/day in a sustained 500-room peak.
- That puts Durable Object requests around 45,000–65,000/day in the average scenario, but as high as 76,000–96,000/day in the 500-room peak scenario. The latter is close to the 100,000/day Free limit.
- Durable Object SQLite writes include about 10,000 initial room-state writes, 20,000–40,000 20-ply checkpoints, about 10,000 final checkpoints on disconnect/end, and alarm scheduling/rescheduling writes. That is roughly 45,000–96,000 row writes/day at 70–500 continuously active rooms, before voluntary-leave deletes and retries; a sustained 500-room peak can approach or exceed the 100,000/day limit.
- Supabase sees about 20,000 ticket-authorization RPC calls/day, up to 10,000 final checkpoint RPC calls/day, and roughly 5,000–36,000 presence refreshes/day at 70–500 active rooms. This is a planning estimate, not a fixed quota or guaranteed request count.

These are workload estimates, not a capacity guarantee. Reconnects, unusually long games, other Workers in the account, and real concurrency all matter. Cloudflare Free currently documents 100,000 Worker requests/day, 100,000 Durable Object requests/day, 100,000 SQLite row writes/day, and 5 million SQLite row reads/day. Exceeding a Free limit can cause further operations of that type to fail. The average scenario has room below the limits; a sustained 500-room peak leaves little Durable Object request headroom and may exceed the SQLite write limit. A realistic load test is required before claiming 1,000-player production readiness.

Official references:
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
- [Durable Object WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)

## Apply the Supabase migrations first

In the existing WaifuChess project, open Supabase Dashboard → SQL Editor. Apply these two files from this branch in order, copying each complete SQL file and running it once:

1. `supabase/migrations/202612160008_cloudflare_chess_presence.sql` — gives chess rooms a 25-minute stale timeout while keeping 90 seconds for other game modes.
2. `supabase/migrations/202612160009_chess_rpc_optimization.sql` — adds one authenticated RPC for ticket authorization and one service-role-only RPC for atomic chess checkpoints.

Neither migration deletes player data. Apply both before deploying the Worker. The second migration is required by the current Worker code; without it, ticket requests and checkpoints will fail.

## Deploy from Windows PowerShell

Run these commands from the local WaifuChess repository. They deploy only the Worker; they do not merge the GitHub branch or publish the frontend.

```powershell
cd C:\Users\joeyg\Desktop\dev\waifuChess
git fetch origin
git checkout cloudflare-backend-foundation
git pull
cd cloudflare\worker
npm install
npx wrangler login
```

Before deployment, run the local checks from `cloudflare\worker`:

```powershell
npm run check
npm test
```

The GitHub Actions workflow `.github/workflows/cloudflare-worker-check.yml` runs the same syntax and chess-rule tests on pushes and pull requests.

A browser window opens. Sign in to the Cloudflare account and authorize Wrangler.

### Add the Worker secrets

Run each command separately. Wrangler prompts for the value; paste it into the prompt, not into chat or a source file.

```powershell
npx wrangler secret put SUPABASE_ANON_KEY
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put TICKET_SECRET
```

- `SUPABASE_ANON_KEY`: the existing Supabase publishable/anon key.
- `SUPABASE_SERVICE_ROLE_KEY`: the legacy `service_role` JWT key from Supabase Project Settings → API Keys. It is used only server-side for saving chess checkpoints and refreshing/expiring room presence. It must remain a Cloudflare secret and must never be added to GitHub source code or the browser.
- `TICKET_SECRET`: a new random secret of at least 32 characters. Generate one in PowerShell:

```powershell
$bytes = New-Object byte[] 48
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$ticketSecret = [Convert]::ToBase64String($bytes).Replace('+','-').Replace('/','_').TrimEnd('=')
$ticketSecret
```

Copy the generated value, run `npx wrangler secret put TICKET_SECRET`, and paste it at the Wrangler prompt. Keep it private.

### Deploy and verify

```powershell
npx wrangler deploy
```

Wrangler prints the public Worker URL, similar to:

`https://waifuchess-realtime.YOUR-ACCOUNT.workers.dev`

Test it (replace the example URL with the one Wrangler printed):

```powershell
Invoke-RestMethod "https://waifuchess-realtime.YOUR-ACCOUNT.workers.dev/health"
```

The response should contain `ok = True`.

## Connect the GitHub Pages frontend

After the Worker is deployed:

1. Open `src/services/chess-realtime.js` on the `cloudflare-backend-foundation` branch in GitHub.
2. Replace `https://REPLACE-WITH-YOUR-CLOUDFLARE-WORKER.workers.dev` with the exact URL printed by Wrangler. Keep `https://` and do not add a trailing slash.
3. Commit that one-line change to the same branch.
4. Test with two separate WaifuChess accounts: create a chess room, join from the second account, play moves in both directions, refresh one client, leave from one client, and complete a checkmate/draw.
5. Only after these tests pass, mark PR #3 ready and merge it into `main`. GitHub Pages will then publish the frontend adapter. Until the PR is merged, the live site continues to use the current Supabase chess path.

## Important safety notes

- Do not run the initial database schema again on the existing project.
- Do not paste either Supabase secret key into GitHub, browser code, or this chat.
- Do not delete or pause Supabase. Authentication, rooms, player membership, and non-chess features still depend on it.
- Do not route the live frontend to this Worker until it has been deployed and tested with two accounts.
- If the Cloudflare Free limits are exceeded, real-time chess may stop accepting new requests until the daily quota resets. Monitor Workers and Durable Objects usage in the Cloudflare dashboard.

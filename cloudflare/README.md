# WaifuChess — Cloudflare realtime backend (staged migration)

This backend is deliberately isolated from the live GitHub Pages app. It is not activated until a Cloudflare account, D1 database and Worker have been created and verified.

## Architecture chosen for cost and compatibility

- **GitHub Pages** continues serving the static frontend.
- **Supabase Auth stays** in place. Existing username/password, Discord and GitHub accounts keep working.
- **Supabase Postgres stays** for profiles, banners, avatars, friendships, cosmetic inventory, gems, gacha history and equipment. No account or collection migration is required.
- **Cloudflare Workers + Durable Objects** handle chess room endpoints, WebSocket transport, authoritative chess move validation and live room state.
- **Cloudflare D1** stores the lightweight room directory and player seats. It does not store every chess move.
- **War and Tic-Tac-Toe remain on the existing Supabase path** during this first migration phase. They can be moved after chess is stable.

The key optimization is that chess moves are processed in the room's Durable Object and persisted to its SQLite storage, not written to D1 or Supabase on every move. This removes the per-move Postgres writes and Supabase Realtime broadcasts. D1 is only used for room creation, joining, leaving and lobby listing.

## Why this is not live yet

The Cloudflare account is not connected to the available tools in this workspace. The repository changes can be prepared here, but creating the D1 database, setting Worker secrets and deploying require Cloudflare account authorization.

## Setup after Cloudflare access

From the repository root in PowerShell:

```powershell
cd cloudflare
npm install
npx wrangler login
npx wrangler d1 create waifuchess
```

Copy the returned database ID into `cloudflare/wrangler.toml`, then:

```powershell
npx wrangler d1 execute waifuchess --remote --file=./schema.sql
npx wrangler secret put SUPABASE_ANON_KEY
npm run deploy
```

Set `SUPABASE_ANON_KEY` to the existing public Supabase publishable key (not a service-role key). The Worker validates every request by asking Supabase Auth to validate the bearer token. No privileged Supabase key is used by Cloudflare.

## Important limits and load-testing requirement

Cloudflare's Free plan currently includes 100,000 Workers requests/day, 100,000 Durable Object requests/day, 5 million D1 rows read/day, 100,000 D1 rows written/day, and 5 GB D1 storage. Durable Object WebSocket messages are metered at a 20:1 ratio, and the free tier has daily Durable Object compute/storage limits. See the current official pricing and limits docs before launch.

This is a cost-optimized starting architecture, not a guarantee that 1,000 users playing 20 games each per day will fit every free quota. The decisive measurements are active WebSocket message volume, DO compute duration, number of room API calls, and concurrent connections. Run a staged load test before switching the live site.

## Safety / rollback

- Existing Supabase tables, users, rooms and Edge Functions are untouched.
- The current frontend continues using Supabase until a separately reviewed client integration is committed.
- Do not delete Supabase or its data during the migration.
- Keep this backend behind a feature flag until authentication, room lifecycle, reconnection, simultaneous moves, checkmate/draw and load tests pass.

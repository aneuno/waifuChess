# WaifuChess

A free-to-play waifu collection and chess platform built with static GitHub Pages + Supabase.

## Features
- English responsive interface with a dark violet aesthetic.
- Supabase authentication and persistent player profiles.
- Chess as the main game: play online with server-validated moves or practice locally against a simple bot.
- Multiplayer rooms, plus War and Tic-Tac-Toe.
- Three collectible banners: Waifu Summon, Skin Summon and Card Summon.
- Persistent inventory with duplicate quantities and account-bound gems.
- Summon rarity selection, reward selection and currency deduction are performed by secure PostgreSQL functions, not by browser code.
- Server-validated chess moves through the `chess-action` Supabase Edge Function.
- Existing Supabase accounts, profiles, rooms and memberships are preserved by the upgrade migration.

## Setup

Follow [SUPABASE_SETUP.md](./SUPABASE_SETUP.md). For an existing installation, run the upgrade migration at `supabase/migrations/202612150001_waifuchess_system.sql`; do not rerun the original schema on an existing database.

The collection catalogs are intentionally not populated with invented characters or artwork. Add the characters, skins and cards you have rights to use through Supabase after applying the migration.

## Security
- Never expose the Supabase `service_role` key in browser code or GitHub Pages.
- Keep RLS enabled.
- Do not accept client-supplied FEN strings as authoritative chess positions.
- All summons and gem deductions must go through the database RPC functions.

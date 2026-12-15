# Supabase setup — WaifuChess

This project uses GitHub Pages for the website and Supabase for authentication, multiplayer rooms, persistent collections and secure game actions.

## 1. Keep your existing project

Do not recreate your Supabase project. Existing accounts, profiles, rooms and room memberships are preserved by the upgrade migration.

## 2. Run the upgrade migration

1. Open your existing project in the Supabase Dashboard.
2. Open **SQL Editor** and create a new query.
3. Copy the complete contents of `supabase/migrations/202612150001_waifuchess_system.sql`.
4. Run it once.

Do not rerun `supabase/schema.sql` on an existing database. The migration adds the collection tables, gem balance, secure summon/equip RPCs, non-recursive room membership policy and server-side chess commit function without deleting existing accounts or rooms.

New accounts start with 1,000 gems. Current banner prices are 160 gems for Waifu Summon, 120 for Skin Summon and 100 for Card Summon. The initial rates are R 60%, SR 30%, SSR 9%, UR 1%. The summon functions check these rates and choose rewards on the database; the browser cannot set a reward or edit a gem balance.

## 3. Deploy the chess Edge Function

The browser must never submit a FEN as the source of truth. The Edge Function loads the saved position, checks membership and whose turn it is, validates the requested move with chess.js, then commits the new position through a version-locked SQL function.

Install the Supabase CLI, then run these commands from the repository folder:

```powershell
supabase login
supabase link --project-ref kwwowtxkztgbajprximz
supabase functions deploy chess-action
```

The function uses Supabase's server-side environment variables. Never copy the service-role key into `src/config.js`, GitHub Pages, or any browser code.

## 4. Add collection content

The summon system is intentionally not seeded with invented characters or artwork. Add actual entries to `waifu_catalog`, `skin_catalog` and `card_catalog` from the Supabase SQL Editor. Each item needs a unique text ID, display name, rarity (R, SR, SSR or UR), and optionally an image URL. Skins and cards must reference an existing `waifu_catalog.id`.

A banner will show an error instead of charging gems if its selected rarity has no enabled item. This prevents empty-pool summons from consuming currency.

## 5. Authentication and GitHub Pages

In Supabase **Authentication → URL Configuration**, set the Site URL to your GitHub Pages URL and add the matching redirect URL.

The public publishable/anon key in `src/config.js` is intended for browser use. Never put a `service_role` key there.

## 6. Deploy the website

Push/merge the website changes to the branch configured for GitHub Pages. The current branch is a review branch; the changes are not live until the pull request is merged.

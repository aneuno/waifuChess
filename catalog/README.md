# Cosmetic catalogue

The live cosmetic catalogue is managed here, not in Supabase:

- `cosmetics.json`: chess-piece skins, card appearances, image URLs, rarities, banner prices and drop rates.
- Player-owned items, duplicates, gems and equipped cosmetics remain in Supabase.

## Add a chess skin

Add an object to `banners.skin.items` in `cosmetics.json`:

```json
{
  "id": "unique-skin-id",
  "name": "Skin name",
  "image_url": "https://example.com/image.jpg",
  "piece_type": "q",
  "rarity": "SR",
  "enabled": true
}
```

Allowed `piece_type` values: `all`, `k` (king), `q` (queen), `r` (rook), `b` (bishop), `n` (knight), `p` (pawn).

## Add a card appearance

Add the same fields to `banners.card.items`, except `piece_type` is not needed.

## Rarity and banner settings

Allowed rarities: `R`, `SR`, `SSR`, `UR`.

Each banner has:
- `cost`: gems per pull.
- `rates`: rarity weights.
- `items`: available cosmetics.

The draw uses only rarities that have at least one enabled item. A banner with no enabled items cannot be summoned from. Set `enabled` to `false` to hide an item and remove it from the draw pool without deleting it.

Use unique IDs and direct HTTPS image URLs. After committing changes to `main`, the site reads the updated catalogue automatically; its cache may take up to five minutes to refresh in an already-open page.

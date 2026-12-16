import { supabase } from "../supabase.js";

let catalogCache = null;
let pendingLoad = null;
let cacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000;

export function getCachedCosmetics() {
  return catalogCache;
}

export async function preloadCosmetics(force = false) {
  if (!supabase) return { chessSkins: [], cardAppearances: [] };
  if (!force && catalogCache && Date.now() - cacheTime < CACHE_TTL) return catalogCache;
  if (!force && pendingLoad) return pendingLoad;

  pendingLoad = (async () => {
    const [chess, cards] = await Promise.all([
      supabase.from("chess_piece_skins").select("id,name,image_url,piece_type,created_at").eq("enabled",true).order("created_at",{ascending:true}),
      supabase.from("card_appearances").select("id,name,image_url,created_at").eq("enabled",true).order("created_at",{ascending:true})
    ]);
    if (chess.error) throw chess.error;
    if (cards.error) throw cards.error;
    catalogCache = { chessSkins: chess.data || [], cardAppearances: cards.data || [] };
    cacheTime = Date.now();
    return catalogCache;
  })();

  try { return await pendingLoad; }
  finally { pendingLoad = null; }
}

export async function getCosmeticCatalog() {
  return catalogCache || await preloadCosmetics();
}

export async function getDefaultChessSkin() {
  try {
    const data = await getCosmeticCatalog();
    return data.chessSkins[0] || null;
  } catch (error) {
    console.warn("Unable to load chess piece skin:", error.message);
    return null;
  }
}

export async function getDefaultCardAppearance() {
  try {
    const data = await getCosmeticCatalog();
    return data.cardAppearances[0] || null;
  } catch (error) {
    console.warn("Unable to load card appearance:", error.message);
    return null;
  }
}

import { supabase } from "../supabase.js";

let catalogCache = null;
let pendingLoad = null;
let cacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000;

export function getCachedCosmetics() {
  return catalogCache;
}

export async function preloadCosmetics(force = false) {
  if (!supabase) return { chessSkins: [], cardAppearances: [], rates: [], banners: [] };
  if (!force && catalogCache && Date.now() - cacheTime < CACHE_TTL) return catalogCache;
  if (!force && pendingLoad) return pendingLoad;

  pendingLoad = (async () => {
    const [chess, cards, rates, banners] = await Promise.all([
      supabase.from("chess_piece_skins").select("id,name,image_url,piece_type,rarity,created_at").eq("enabled",true).order("created_at",{ascending:true}),
      supabase.from("card_appearances").select("id,name,image_url,rarity,created_at").eq("enabled",true).order("created_at",{ascending:true}),
      supabase.from("summon_rates").select("banner_type,rarity,rate").in("banner_type",["skin","card"]),
      supabase.from("summon_banners").select("banner_type,cost,enabled").in("banner_type",["skin","card"])
    ]);
    if (chess.error) throw chess.error;
    if (cards.error) throw cards.error;
    if (rates.error) throw rates.error;
    if (banners.error) throw banners.error;
    catalogCache = {
      chessSkins: chess.data || [],
      cardAppearances: cards.data || [],
      rates: rates.data || [],
      banners: banners.data || []
    };
    cacheTime = Date.now();
    return catalogCache;
  })();

  try { return await pendingLoad; }
  finally { pendingLoad = null; }
}

export async function getPlayerCosmetics() {
  if (!supabase) return { signedIn:false, gems:0, inventory:[], equipment:null };
  const { data:{user}, error:userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!user) return { signedIn:false, gems:0, inventory:[], equipment:null };

  const [profile, inventory, equipment] = await Promise.all([
    supabase.from("profiles").select("gems").eq("id",user.id).single(),
    supabase.from("player_inventory").select("item_type,item_id,quantity,acquired_at").eq("user_id",user.id).in("item_type",["skin","card"]),
    supabase.from("player_cosmetic_equipment").select("chess_skin_id,chess_skin_piece_type,card_appearance_id").eq("user_id",user.id).maybeSingle()
  ]);
  if (profile.error) throw profile.error;
  if (inventory.error) throw inventory.error;
  if (equipment.error) throw equipment.error;
  return { signedIn:true, gems:Number(profile.data.gems || 0), inventory:inventory.data || [], equipment:equipment.data || null };
}

export async function performCosmeticSummon(type, count=1) {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase.rpc("perform_cosmetic_summon", {
    p_banner_type:type,
    p_count:count
  });
  if (error) throw error;
  return data;
}

export async function equipCosmetic(type, id, pieceType = "q") {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase.rpc("equip_cosmetic", {
    p_cosmetic_type:type,
    p_cosmetic_id:id,
    p_piece_type:pieceType
  });
  if (error) throw error;
  return data;
}

async function getEquippedCosmetic(type) {
  if (!supabase) return null;
  const { data:{user}, error:userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!user) return null;
  const column = type === "skin" ? "chess_skin_id" : "card_appearance_id";
  const { data, error } = await supabase.from("player_cosmetic_equipment").select(type === "skin" ? "chess_skin_id,chess_skin_piece_type" : column).eq("user_id",user.id).maybeSingle();
  if (error) throw error;
  const id = data?.[column];
  if (!id) return null;
  const catalog = await preloadCosmetics();
  return type === "skin"
    ? (catalog.chessSkins.find(item => item.id === id) ? {...catalog.chessSkins.find(item => item.id === id), equipped_piece_type:data?.chess_skin_piece_type || "q"} : null)
    : catalog.cardAppearances.find(item => item.id === id) || null;
}

export async function getDefaultChessSkin() {
  try { return await getEquippedCosmetic("skin"); }
  catch (error) { console.warn("Unable to load equipped chess skin:",error.message); return null; }
}

export async function getDefaultCardAppearance() {
  try { return await getEquippedCosmetic("card"); }
  catch (error) { console.warn("Unable to load equipped card appearance:",error.message); return null; }
}

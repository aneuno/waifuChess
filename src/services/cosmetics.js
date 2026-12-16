import { supabase } from "../supabase.js";

const CATALOG_URL = "https://raw.githubusercontent.com/aneuno/waifuChess/main/catalog/cosmetics.json?v=remove-first-character";
let catalogCache = null;
let pendingLoad = null;
let cacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000;

export function getCachedCosmetics() {
  return catalogCache;
}

function normalizeCatalog(source) {
  if (!source || source.version !== 1 || !source.banners) {
    throw new Error("The GitHub cosmetic catalogue has an invalid format.");
  }
  const skin = source.banners.skin || {};
  const card = source.banners.card || {};
  const chessSkins = Array.isArray(skin.items) ? skin.items.filter(item => item.enabled !== false) : [];
  const cardAppearances = Array.isArray(card.items) ? card.items.filter(item => item.enabled !== false) : [];
  return {
    chessSkins,
    cardAppearances,
    rates: [
      ...(skin.rates || []).map(row => ({...row,banner_type:"skin"})),
      ...(card.rates || []).map(row => ({...row,banner_type:"card"}))
    ],
    banners: [
      {banner_type:"skin",cost:Number(skin.cost ?? 120),enabled:chessSkins.length>0},
      {banner_type:"card",cost:Number(card.cost ?? 100),enabled:cardAppearances.length>0}
    ]
  };
}

export async function preloadCosmetics(force = false) {
  if (!force && catalogCache && Date.now() - cacheTime < CACHE_TTL) return catalogCache;
  if (!force && pendingLoad) return pendingLoad;

  pendingLoad = (async () => {
    const response = await fetch(CATALOG_URL, {cache:force ? "reload" : "default"});
    if (!response.ok) throw new Error("Unable to load the cosmetic catalogue from GitHub.");
    const source = await response.json();
    catalogCache = normalizeCatalog(source);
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
  const { data, error } = await supabase.functions.invoke("cosmetics", {
    body:{action:"summon",type,count}
  });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}

export async function equipCosmetic(type, id, pieceType = "q") {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase.functions.invoke("cosmetics", {
    body:{action:"equip",type,id,pieceType}
  });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}


export async function unequipChessSkin() {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase.functions.invoke("cosmetics", {
    body:{action:"unequip_skin"}
  });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}

export async function getRoomChessSkins(roomId) {
  if (!supabase || !roomId) return {};
  const { data, error } = await supabase.functions.invoke("cosmetics", {
    body:{action:"room_chess_skins",room_id:roomId}
  });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data?.skins_by_seat || {};
}

async function getEquippedCosmetic(type) {
  if (!supabase) return null;
  const { data:{user}, error:userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!user) return null;
  const column = type === "skin" ? "chess_skin_id" : "card_appearance_id";
  const { data, error } = await supabase.from("player_cosmetic_equipment")
    .select(type === "skin" ? "chess_skin_id,chess_skin_piece_type" : column)
    .eq("user_id",user.id).maybeSingle();
  if (error) throw error;
  const id = data?.[column];
  if (!id) return null;
  const catalog = await preloadCosmetics();
  return type === "skin"
    ? (catalog.chessSkins.find(item => item.id === id)
      ? {...catalog.chessSkins.find(item => item.id === id),equipped_piece_type:data?.chess_skin_piece_type || "q"} : null)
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

import { supabase } from "../supabase.js";

export async function getGachaData() {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error("Please sign in first.");

  const [profile,banners,rates,waifus,skins,cards,inventory,equipment] = await Promise.all([
    supabase.from("profiles").select("gems").eq("id",userData.user.id).single(),
    supabase.from("summon_banners").select("banner_type,cost,enabled").eq("enabled",true),
    supabase.from("summon_rates").select("banner_type,rarity,rate"),
    supabase.from("waifu_catalog").select("id,name,rarity,image_url,description").eq("enabled",true),
    supabase.from("skin_catalog").select("id,character_id,name,rarity,image_url").eq("enabled",true),
    supabase.from("card_catalog").select("id,character_id,name,rarity,image_url").eq("enabled",true),
    supabase.from("player_inventory").select("item_type,item_id,quantity,acquired_at"),
    supabase.from("player_equipment").select("character_id,skin_id")
  ]);
  for (const result of [profile,banners,rates,waifus,skins,cards,inventory,equipment]) if (result.error) throw result.error;
  return { gems:profile.data.gems, banners:banners.data, rates:rates.data, waifus:waifus.data, skins:skins.data, cards:cards.data, inventory:inventory.data, equipment:equipment.data };
}

export async function summon(bannerType) {
  if (!["waifu","skin","card"].includes(bannerType)) throw new Error("Invalid summon banner.");
  const { data, error } = await supabase.rpc("perform_summon",{p_banner_type:bannerType});
  if (error) throw error;
  return data;
}

export async function equipSkin(characterId,skinId) {
  const { data,error } = await supabase.rpc("equip_skin",{p_character_id:characterId,p_skin_id:skinId});
  if (error) throw error;
  return data;
}

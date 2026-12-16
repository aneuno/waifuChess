import { supabase } from "../supabase.js";

async function requireUser() {
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  if (!data.user) throw new Error("Please sign in to view your collection.");
}

export async function getCosmeticCatalog() {
  await requireUser();
  const [chess, cards] = await Promise.all([
    supabase.from("chess_piece_skins").select("id,name,image_url,piece_type,created_at").eq("enabled",true).order("created_at",{ascending:true}),
    supabase.from("card_appearances").select("id,name,image_url,created_at").eq("enabled",true).order("created_at",{ascending:true})
  ]);
  if (chess.error) throw chess.error;
  if (cards.error) throw cards.error;
  return { chessSkins: chess.data || [], cardAppearances: cards.data || [] };
}

export async function getDefaultChessSkin() {
  if (!supabase) return null;
  const { data: user, error: authError } = await supabase.auth.getUser();
  if (authError || !user.user) return null;
  const { data, error } = await supabase.from("chess_piece_skins")
    .select("id,name,image_url,piece_type").eq("enabled",true)
    .order("created_at",{ascending:true}).limit(1).maybeSingle();
  if (error) { console.warn("Unable to load chess piece skin:",error.message); return null; }
  return data;
}

export async function getDefaultCardAppearance() {
  if (!supabase) return null;
  const { data: user, error: authError } = await supabase.auth.getUser();
  if (authError || !user.user) return null;
  const { data, error } = await supabase.from("card_appearances")
    .select("id,name,image_url").eq("enabled",true)
    .order("created_at",{ascending:true}).limit(1).maybeSingle();
  if (error) { console.warn("Unable to load card appearance:",error.message); return null; }
  return data;
}

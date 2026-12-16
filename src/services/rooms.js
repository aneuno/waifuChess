import { supabase } from "../supabase.js";
import { getUser } from "./auth.js";

export async function listRooms(filter = "all") {
  let q = supabase.from("rooms").select("id,name,game_type,is_private,status,max_players,host_id,created_at,profiles:host_id(username,avatar_url,provider_avatar_url),room_players(count)")
    .eq("status", "waiting").eq("is_private", false).order("created_at", { ascending:false }).limit(30);
  if (filter !== "all") q = q.eq("game_type", filter);
  const { data, error } = await q;
  if (error) throw error;
  return (data || []).map(r => ({
    ...r, host_name:r.profiles?.username || "Player",
    player_count:r.room_players?.[0]?.count || 0
  }));
}
export async function createRoom({ name, game_type, is_private }) {
  const user = await getUser();
  if (!user) throw new Error("Sign in to create a room.");
  const max_players = game_type === "war" ? 2 : 2;
  const { data, error } = await supabase.rpc("create_game_room", {
    p_name:name.trim() || "Untitled room", p_game_type:game_type, p_is_private:is_private, p_max_players:max_players
  });
  if (error) throw error;
  return data;
}
export async function joinRoom(roomId) {
  const { data, error } = await supabase.rpc("join_game_room", { p_room_id:roomId });
  if (error) throw error;
  return data;
}
export function subscribeRooms(callback) {
  return supabase.channel("public-rooms")
    .on("postgres_changes", { event:"*", schema:"public", table:"rooms" }, callback)
    .subscribe();
}

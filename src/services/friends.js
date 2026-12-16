import { supabase } from "../supabase.js";

export async function getFriendships() {
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) throw new Error("Sign in to use friends.");
  const { data, error } = await supabase.from("friendships")
    .select("id,user_low,user_high,requested_by,status,created_at")
    .or(`user_low.eq.${userId},user_high.eq.${userId}`)
    .order("created_at", { ascending:false });
  if (error) throw error;
  const ids = [...new Set((data || []).flatMap(row => [row.user_low,row.user_high]).filter(id => id !== userId))];
  let profiles = [];
  if (ids.length) {
    const result = await supabase.from("profiles").select("id,username,avatar_url,provider_avatar_url,banner_url").in("id", ids).order("username");
    if (result.error) throw result.error;
    profiles = result.data || [];
  }
  const byId = new Map(profiles.map(profile => [profile.id,profile]));
  return (data || []).map(row => {
    const otherUserId = row.user_low === userId ? row.user_high : row.user_low;
    return { ...row, otherUserId, profile:byId.get(otherUserId) };
  }).filter(row => row.profile);
}
export async function getFriendRelation(targetUserId) {
  if (!targetUserId) return null;
  return (await getFriendships()).find(row => row.otherUserId === targetUserId) || null;
}
export async function sendFriendRequest(targetUserId) {
  const { error } = await supabase.rpc("send_friend_request", { p_target_user_id:targetUserId });
  if (error) throw error;
}
export async function respondFriendRequest(requestId, accept) {
  const { error } = await supabase.rpc("respond_friend_request", { p_request_id:requestId, p_accept:accept });
  if (error) throw error;
}
export async function cancelFriendRequest(targetUserId) {
  const { error } = await supabase.rpc("cancel_friend_request", { p_target_user_id:targetUserId });
  if (error) throw error;
}
export async function removeFriend(targetUserId) {
  const { error } = await supabase.rpc("remove_friend", { p_target_user_id:targetUserId });
  if (error) throw error;
}
export async function searchPlayers(term) {
  const clean = term.trim().replace(/[%_]/g, "");
  if (clean.length < 2) return [];
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) throw new Error("Sign in to search for players.");
  const { data, error } = await supabase.from("profiles")
    .select("id,username,avatar_url,provider_avatar_url,banner_url")
    .ilike("username", `%${clean}%`).neq("id", userId).order("username").limit(15);
  if (error) throw error;
  const rows = await getFriendships();
  const relations = new Map(rows.map(row => [row.otherUserId,row]));
  return (data || []).map(profile => ({ profile, relation:relations.get(profile.id) || null }));
}

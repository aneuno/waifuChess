import { supabase } from "../supabase.js";
import { getUser } from "./auth.js";
import {
  cloudflareEnabled, listCloudflareRooms, createCloudflareRoom,
  joinCloudflareRoom, leaveCloudflareRoom
} from "./cloudflare.js";

export async function listRooms(filter = "all") {
  const useCloudflare = cloudflareEnabled && (filter === "all" || filter === "chess");
  const useSupabase = Boolean(supabase) && (!cloudflareEnabled || filter !== "chess");

  const [cloudRooms, legacyRooms] = await Promise.all([
    useCloudflare ? listCloudflareRooms(filter) : Promise.resolve([]),
    (async () => {
      if (!useSupabase) return [];
      let q = supabase.from("rooms")
        .select("id,name,game_type,is_private,status,max_players,host_id,created_at,profiles:host_id(username,avatar_url,provider_avatar_url),room_players(count)")
        .eq("status", "waiting")
        .eq("is_private", false)
        .order("created_at", { ascending: false })
        .limit(30);
      if (cloudflareEnabled && filter === "all") q = q.neq("game_type", "chess");
      else if (filter !== "all") q = q.eq("game_type", filter);
      const { data, error } = await q;
      if (error) throw error;
      return (data || []).map(room => ({
        ...room,
        backend: "supabase",
        host_name: room.profiles?.username || "Player",
        player_count: room.room_players?.[0]?.count || 0
      }));
    })()
  ]);

  return [...cloudRooms, ...legacyRooms]
    .sort((a,b) => Number(b.created_at || 0) - Number(a.created_at || 0))
    .slice(0,30);
}

export async function createRoom({ name, game_type, is_private }) {
  const user = await getUser();
  if (!user) throw new Error("Sign in to create a room.");
  if (cloudflareEnabled && game_type === "chess") {
    return createCloudflareRoom({ name, game_type, is_private });
  }
  if (!supabase) throw new Error("Online rooms are not configured.");
  const max_players = 2;
  const { data, error } = await supabase.rpc("create_game_room", {
    p_name: name.trim() || "Untitled room",
    p_game_type: game_type,
    p_is_private: is_private,
    p_max_players: max_players
  });
  if (error) throw error;
  return { ...data, backend: "supabase" };
}

export async function joinRoom(roomId, gameType = "chess", backend = null) {
  if (cloudflareEnabled && (backend === "cloudflare" || gameType === "chess")) {
    try {
      return await joinCloudflareRoom(roomId);
    } catch (error) {
      // A 404 means this is an older Supabase room, not a Cloudflare room.
      if (error.status !== 404) throw error;
    }
  }
  if (!supabase) throw new Error("Online rooms are not configured.");
  const { data, error } = await supabase.rpc("join_game_room", { p_room_id: roomId });
  if (error) throw error;
  return data;
}

export async function leaveRoom(roomId, backend = "supabase") {
  if (backend === "cloudflare") return leaveCloudflareRoom(roomId);
  if (!supabase) return;
  const { error } = await supabase.rpc("leave_game_room", { p_room_id: roomId });
  if (error) throw error;
}

export function subscribeRooms(callback) {
  if (!supabase) return null;
  return supabase.channel("public-rooms")
    .on("postgres_changes", { event: "*", schema: "public", table: "rooms" }, callback)
    .subscribe();
}

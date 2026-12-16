import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { Chess } from "npm:chess.js@1.4.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body, status=200) => new Response(JSON.stringify(body), {
    status, headers: { ...cors, "Content-Type": "application/json" },
  });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anon = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const authorization = req.headers.get("Authorization");
    if (!url || !anon || !serviceKey || !authorization) return json({ error: "Server configuration or authentication missing." }, 500);

    const userClient = createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession:false, autoRefreshToken:false } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Unauthorized." }, 401);
    const userId = userData.user.id;

    const body = await req.json();
    const roomId = String(body.room_id || "");
    const moveInput = body.move || {};
    if (!/^[0-9a-f-]{36}$/i.test(roomId)) return json({ error: "Invalid room id." }, 400);
    if (!/^[a-h][1-8]$/.test(moveInput.from || "") || !/^[a-h][1-8]$/.test(moveInput.to || "")) return json({ error: "Invalid move coordinates." }, 400);
    if (moveInput.promotion && !["q","r","b","n"].includes(moveInput.promotion)) return json({ error: "Invalid promotion." }, 400);

    const admin = createClient(url, serviceKey, { auth: { persistSession:false, autoRefreshToken:false } });
    const [{ data: room, error: roomError }, { data: member, error: memberError }, { data: gameState, error: stateError }] = await Promise.all([
      admin.from("rooms").select("id,game_type,status").eq("id", roomId).maybeSingle(),
      admin.from("room_players").select("seat").eq("room_id", roomId).eq("user_id", userId).maybeSingle(),
      admin.from("game_states").select("state,version").eq("room_id", roomId).maybeSingle(),
    ]);
    if (roomError || memberError || stateError) throw roomError || memberError || stateError;
    if (!room || room.game_type !== "chess" || room.status !== "playing") return json({ error: "Chess room unavailable." }, 404);
    if (!member) return json({ error: "You are not a member of this room." }, 403);
    if (!gameState) return json({ error: "Game state not found." }, 404);

    const chess = new Chess(gameState.state?.fen || undefined);
    const firstHexDigit = Number.parseInt(roomId.replaceAll("-", "").slice(0, 1), 16);
    const whiteSeat = firstHexDigit % 2 === 0 ? 0 : 1;
    const expectedColor = member.seat === whiteSeat ? "w" : "b";
    if (chess.turn() !== expectedColor) return json({ error: "It is not your turn." }, 403);
    let played;
    try {
      played = chess.move({ from: moveInput.from, to: moveInput.to, ...(moveInput.promotion ? { promotion: moveInput.promotion } : {}) });
    } catch {
      return json({ error: "Illegal chess move." }, 400);
    }
    if (!played) return json({ error: "Illegal chess move." }, 400);

    const { data: committed, error: commitError } = await admin.rpc("commit_chess_move", {
      p_user_id: userId,
      p_room_id: roomId,
      p_expected_version: gameState.version,
      p_fen: chess.fen(),
      p_move: { from: played.from, to: played.to, san: played.san, promotion: played.promotion || null },
      p_is_over: chess.isGameOver(),
      p_is_draw: chess.isDraw(),
    });
    if (commitError) return json({ error: commitError.message }, 409);
    return json({ state: committed.state, version: committed.version, move: played.san, game_over: chess.isGameOver() });
  } catch (error) {
    return json({ error: error?.message || "Unexpected server error." }, 500);
  }
});

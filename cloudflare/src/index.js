import { Chess } from "chess.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extra }
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = origin === env.APP_ORIGIN || origin === "https://aneuno.github.io";
  return {
    "Access-Control-Allow-Origin": allowed ? origin : env.APP_ORIGIN,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Authorization,Content-Type",
    "Access-Control-Allow-Credentials": "false",
    "Vary": "Origin"
  };
}

async function authenticate(request, env) {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    throw new Error("Cloudflare authentication is not configured.");
  }

  const response = await fetch(new URL("/auth/v1/user", env.SUPABASE_URL), {
    headers: {
      "apikey": env.SUPABASE_ANON_KEY,
      "Authorization": authorization
    }
  });
  if (!response.ok) return null;
  const user = await response.json();
  return user?.id ? { id: user.id, metadata: user.user_metadata || {} } : null;
}

async function getPlayerName(user, env) {
  const response = await fetch(
    new URL("/rest/v1/profiles?id=eq." + encodeURIComponent(user.id) + "&select=username", env.SUPABASE_URL),
    {
      headers: {
        "apikey": env.SUPABASE_ANON_KEY,
        "Authorization": "Bearer " + env.SUPABASE_ANON_KEY
      }
    }
  );
  if (!response.ok) return "Player";
  const rows = await response.json();
  return String(rows?.[0]?.username || user.metadata?.username || "Player").slice(0, 24);
}

async function listRooms(request, env, user) {
  const url = new URL(request.url);
  const filter = url.searchParams.get("game") || "chess";
  if (filter !== "all" && filter !== "chess") return json({ rooms: [] });

  const result = await env.DB.prepare(
    `SELECT r.id,r.name,r.game_type,r.is_private,r.status,r.max_players,
      r.host_id,r.host_name,r.created_at,COUNT(p.user_id) AS player_count
     FROM rooms r
     LEFT JOIN room_players p ON p.room_id=r.id
     WHERE r.status='waiting' AND r.is_private=0
     GROUP BY r.id
     ORDER BY r.created_at DESC
     LIMIT 30`
  ).all();

  return json({ rooms: (result.results || []).map(room => ({
    ...room,
    is_private: Boolean(room.is_private),
    profiles: { username: room.host_name },
    player_count: Number(room.player_count || 0)
  })) });
}

async function createRoom(request, env, user) {
  const body = await request.json();
  const name = String(body.name || "Untitled room").trim().slice(0, 40) || "Untitled room";
  if (body.game_type !== "chess") return json({ error: "Only chess rooms are handled by Cloudflare in this migration phase." }, 400);
  const isPrivate = body.is_private === true;
  const id = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const hostName = await getPlayerName(user, env);

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO rooms (id,name,game_type,is_private,status,max_players,host_id,host_name,created_at,updated_at) VALUES (?,?, 'chess', ?, 'waiting', 2, ?, ?, ?, ?)"
    ).bind(id, name, isPrivate ? 1 : 0, user.id, hostName, now, now),
    env.DB.prepare(
      "INSERT INTO room_players (room_id,user_id,seat,joined_at) VALUES (?,?,0,?)"
    ).bind(id, user.id, now)
  ]);

  return json({
    id, name, game_type: "chess", is_private: isPrivate, status: "waiting",
    max_players: 2, host_id: user.id, host_name: hostName, player_count: 1,
    local_bot: false, backend: "cloudflare"
  }, 201);
}

async function joinRoom(request, env, user, roomId) {
  if (!UUID_RE.test(roomId)) return json({ error: "Invalid room id." }, 400);
  const room = await env.DB.prepare(
    "SELECT id,status,max_players FROM rooms WHERE id=?"
  ).bind(roomId).first();
  if (!room || room.status !== "waiting") return json({ error: "Room unavailable." }, 404);

  const existing = await env.DB.prepare(
    "SELECT seat FROM room_players WHERE room_id=? AND user_id=?"
  ).bind(roomId, user.id).first();
  if (existing) return json({ room_id: roomId, seat: existing.seat });

  const now = Math.floor(Date.now() / 1000);
  const inserted = await env.DB.prepare(
    `INSERT INTO room_players (room_id,user_id,seat,joined_at)
     SELECT ?,?,CASE WHEN NOT EXISTS (
       SELECT 1 FROM room_players WHERE room_id=? AND seat=0
     ) THEN 0 ELSE 1 END,?
     WHERE (SELECT COUNT(*) FROM room_players WHERE room_id=?) < 2
     ON CONFLICT DO NOTHING`
  ).bind(roomId, user.id, roomId, now, roomId).run();

  const membership = await env.DB.prepare(
    "SELECT seat FROM room_players WHERE room_id=? AND user_id=?"
  ).bind(roomId, user.id).first();
  if (!membership) return json({ error: "This room is full." }, 409);

  await env.DB.prepare(
    "UPDATE rooms SET status='playing',updated_at=? WHERE id=? AND status='waiting'"
  ).bind(now, roomId).run();

  return json({ room_id: roomId, seat: membership.seat, joined: Boolean(inserted.meta?.changes) });
}

async function leaveRoom(env, user, roomId) {
  if (!UUID_RE.test(roomId)) return json({ error: "Invalid room id." }, 400);
  await env.DB.prepare(
    "DELETE FROM room_players WHERE room_id=? AND user_id=?"
  ).bind(roomId, user.id).run();
  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM room_players WHERE room_id=?"
  ).bind(roomId).first();
  if (!Number(count?.count || 0)) {
    await env.DB.prepare("DELETE FROM rooms WHERE id=?").bind(roomId).run();
  } else {
    await env.DB.prepare(
      "UPDATE rooms SET status='waiting',updated_at=? WHERE id=?"
    ).bind(Math.floor(Date.now() / 1000), roomId).run();
  }
  return json({ success: true });
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);

    if (url.pathname === "/health") return json({ ok: true, service: "waifuchess-realtime" }, 200, cors);

    try {
      const user = await authenticate(request, env);
      if (!user) return json({ error: "Authentication required." }, 401, cors);

      if (request.method === "GET" && url.pathname === "/api/rooms") {
        const response = await listRooms(request, env, user);
        return withCors(response, cors);
      }

      if (request.method === "POST" && url.pathname === "/api/rooms") {
        return withCors(await createRoom(request, env, user), cors);
      }

      const match = url.pathname.match(/^\/api\/rooms\/([0-9a-f-]{36})\/(join|leave|connect)$/i);
      if (match) {
        const [, roomId, action] = match;
        if (action === "join" && request.method === "POST") return withCors(await joinRoom(request, env, user, roomId), cors);
        if (action === "leave" && request.method === "POST") return withCors(await leaveRoom(env, user, roomId), cors);
        if (action === "connect" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
          const member = await env.DB.prepare(
            "SELECT seat FROM room_players WHERE room_id=? AND user_id=?"
          ).bind(roomId, user.id).first();
          if (!member) return json({ error: "You are not a member of this room." }, 403, cors);
          const room = await env.DB.prepare(
            "SELECT id,game_type,status FROM rooms WHERE id=?"
          ).bind(roomId).first();
          if (!room || room.game_type !== "chess") return json({ error: "Chess room unavailable." }, 404, cors);
          const id = env.ROOMS.idFromName(roomId);
          const stub = env.ROOMS.get(id);
          const headers = new Headers(request.headers);
          headers.set("X-Waifu-User", user.id);
          headers.set("X-Waifu-Seat", String(member.seat));
          headers.set("X-Waifu-Room", roomId);
          return stub.fetch(new Request("https://room.internal/connect", {
            method: "GET", headers
          }));
        }
      }

      return json({ error: "Not found." }, 404, cors);
    } catch (error) {
      return json({ error: error?.message || "Unexpected server error." }, 500, cors);
    }
  }
};

function withCors(response, cors) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

export class ChessRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS game_state (
        id INTEGER PRIMARY KEY CHECK (id=1),
        fen TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )
    `);
  }

  async ensureState() {
    const current = this.ctx.storage.sql.exec("SELECT fen,version FROM game_state WHERE id=1").toArray()[0];
    if (current) return current;
    const initial = new Chess();
    const now = Math.floor(Date.now() / 1000);
    this.ctx.storage.sql.exec(
      "INSERT INTO game_state (id,fen,version,updated_at) VALUES (1,?,?,?)",
      initial.fen(), 0, now
    );
    return { fen: initial.fen(), version: 0 };
  }

  async fetch(request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("WebSocket upgrade required.", { status: 426 });
    }
    const userId = request.headers.get("X-Waifu-User");
    const seat = Number(request.headers.get("X-Waifu-Seat"));
    if (!userId || ![0,1].includes(seat)) return new Response("Unauthorized.", { status: 401 });

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId, seat });
    const state = await this.ensureState();
    server.send(JSON.stringify({
      type: "snapshot",
      state: { fen: state.fen },
      version: state.version,
      seat
    }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, message) {
    let payload;
    try { payload = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message)); }
    catch { socket.send(JSON.stringify({ type: "error", error: "Invalid message." })); return; }
    if (payload?.type !== "move") return;

    const attachment = socket.deserializeAttachment() || {};
    const state = await this.ensureState();
    const chess = new Chess(state.fen);
    const roomId = attachment.roomId || this.ctx.id.toString();
    const firstDigit = Number.parseInt(roomId.replaceAll("-", "").slice(0,1), 16);
    const whiteSeat = firstDigit % 2 === 0 ? 0 : 1;
    const expectedSeat = chess.turn() === "w" ? whiteSeat : 1 - whiteSeat;

    if (attachment.seat !== expectedSeat) {
      socket.send(JSON.stringify({ type: "error", error: "It is not your turn." }));
      return;
    }
    if (!/^[a-h][1-8]$/.test(payload.from || "") || !/^[a-h][1-8]$/.test(payload.to || "")) {
      socket.send(JSON.stringify({ type: "error", error: "Invalid move coordinates." }));
      return;
    }
    if (payload.promotion && !["q","r","b","n"].includes(payload.promotion)) {
      socket.send(JSON.stringify({ type: "error", error: "Invalid promotion." }));
      return;
    }

    let move;
    try { move = chess.move({ from: payload.from, to: payload.to, ...(payload.promotion ? { promotion: payload.promotion } : {}) }); }
    catch { move = null; }
    if (!move) {
      socket.send(JSON.stringify({ type: "error", error: "Illegal chess move." }));
      return;
    }

    const nextVersion = Number(state.version) + 1;
    const now = Math.floor(Date.now() / 1000);
    this.ctx.storage.sql.exec(
      "UPDATE game_state SET fen=?,version=?,updated_at=? WHERE id=1",
      chess.fen(), nextVersion, now
    );
    const update = JSON.stringify({
      type: "state",
      state: { fen: chess.fen(), last_move: { from: move.from, to: move.to, san: move.san, promotion: move.promotion || null } },
      version: nextVersion,
      move: move.san,
      game_over: chess.isGameOver()
    });
    for (const client of this.ctx.getWebSockets()) {
      try { client.send(update); } catch {}
    }

    if (chess.isGameOver()) {
      const roomIdValue = attachment.roomId;
      if (roomIdValue) {
        await this.env.DB.prepare(
          "UPDATE rooms SET status='finished',updated_at=? WHERE id=?"
        ).bind(now, roomIdValue).run();
      }
    }
  }

  async webSocketClose(socket) {
    try { socket.close(1000, "Disconnected"); } catch {}
  }

  async alarm() {
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }
}

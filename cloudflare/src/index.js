import { Chess } from "chess.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = origin === env.APP_ORIGIN || origin === "https://aneuno.github.io";
  return {
    "Access-Control-Allow-Origin": allowed ? origin : env.APP_ORIGIN,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Authorization,Content-Type",
    "Vary": "Origin"
  };
}
async function authenticateToken(token, env) {
  if (!token || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return null;
  const response = await fetch(new URL("/auth/v1/user", env.SUPABASE_URL), {
    headers: { "apikey": env.SUPABASE_ANON_KEY, "Authorization": "Bearer " + token }
  });
  if (!response.ok) return null;
  const user = await response.json();
  return user?.id ? {
    id: user.id,
    metadata: user.user_metadata || {},
    accessToken: token
  } : null;
}
async function authenticate(request, env) {
  const authorization = request.headers.get("Authorization");
  return authorization?.startsWith("Bearer ")
    ? authenticateToken(authorization.slice(7), env)
    : null;
}
function withCors(response, cors) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}
function displayName(user) {
  const metadata = user.metadata || {};
  return String(metadata.username || metadata.user_name || metadata.preferred_username || metadata.name || "Player").slice(0, 24);
}

async function listRooms(request, env) {
  const url = new URL(request.url);
  const filter = url.searchParams.get("game") || "chess";
  if (filter !== "all" && filter !== "chess") return json({ rooms: [] });
  const result = await env.DB.prepare(
    `SELECT r.id,r.name,r.game_type,r.is_private,r.status,r.max_players,
      r.host_id,r.host_name,r.created_at,COUNT(p.user_id) AS player_count
     FROM rooms r LEFT JOIN room_players p ON p.room_id=r.id
     WHERE r.status='waiting' AND r.is_private=0
     GROUP BY r.id HAVING COUNT(p.user_id)<2
     ORDER BY r.created_at DESC LIMIT 30`
  ).all();
  return json({ rooms: (result.results || []).map(room => ({
    ...room,
    is_private: Boolean(room.is_private),
    profiles: { username: room.host_name },
    player_count: Number(room.player_count || 0),
    backend: "cloudflare"
  })) });
}

async function createRoom(request, env, user) {
  const body = await request.json();
  if (body.game_type !== "chess") return json({ error: "Cloudflare currently handles chess rooms only." }, 400);
  const name = String(body.name || "Untitled room").trim().slice(0, 40) || "Untitled room";
  const isPrivate = body.is_private === true;
  const id = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const hostName = displayName(user);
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

async function joinRoom(env, user, roomId) {
  if (!UUID_RE.test(roomId)) return json({ error: "Invalid room id." }, 400);
  const room = await env.DB.prepare("SELECT id,status FROM rooms WHERE id=?").bind(roomId).first();
  if (!room || !["waiting", "playing"].includes(room.status)) return json({ error: "Room unavailable." }, 404);
  const existing = await env.DB.prepare(
    "SELECT seat FROM room_players WHERE room_id=? AND user_id=?"
  ).bind(roomId, user.id).first();
  if (existing) return json({ room_id: roomId, seat: existing.seat });
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO room_players (room_id,user_id,seat,joined_at)
     SELECT ?,?,CASE WHEN NOT EXISTS (
       SELECT 1 FROM room_players WHERE room_id=? AND seat=0
     ) THEN 0 ELSE 1 END,?
     WHERE (SELECT COUNT(*) FROM room_players WHERE room_id=?)<2
     ON CONFLICT DO NOTHING`
  ).bind(roomId, user.id, roomId, now, roomId).run();
  const member = await env.DB.prepare(
    "SELECT seat FROM room_players WHERE room_id=? AND user_id=?"
  ).bind(roomId, user.id).first();
  if (!member) return json({ error: "This room is full." }, 409);
  await env.DB.prepare(
    "UPDATE rooms SET status=CASE WHEN (SELECT COUNT(*) FROM room_players WHERE room_id=?)=2 THEN 'playing' ELSE 'waiting' END,updated_at=? WHERE id=?"
  ).bind(roomId, now, roomId).run();
  return json({ room_id: roomId, seat: member.seat });
}

async function leaveRoom(env, user, roomId) {
  if (!UUID_RE.test(roomId)) return json({ error: "Invalid room id." }, 400);
  await env.DB.prepare("DELETE FROM room_players WHERE room_id=? AND user_id=?").bind(roomId, user.id).run();
  const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM room_players WHERE room_id=?").bind(roomId).first();
  if (!Number(count?.count || 0)) await env.DB.prepare("DELETE FROM rooms WHERE id=?").bind(roomId).run();
  else await env.DB.prepare("UPDATE rooms SET status='waiting',updated_at=? WHERE id=?").bind(Math.floor(Date.now()/1000), roomId).run();
  return json({ success: true });
}

async function roomDetails(env, user, roomId) {
  if (!UUID_RE.test(roomId)) return json({ error: "Invalid room id." }, 400);
  const room = await env.DB.prepare(
    "SELECT id,name,game_type,is_private,status,max_players,host_id,host_name,created_at FROM rooms WHERE id=?"
  ).bind(roomId).first();
  if (!room) return json({ error: "Room not found." }, 404);
  const members = await env.DB.prepare(
    "SELECT user_id,seat FROM room_players WHERE room_id=? ORDER BY seat"
  ).bind(roomId).all();
  const players = members.results || [];
  if (!players.some(player => player.user_id === user.id)) return json({ error: "You are not a member of this room." }, 403);
  const id = env.ROOMS.idFromName(roomId);
  const stub = env.ROOMS.get(id);
  const stateResponse = await stub.fetch("https://room.internal/state");
  if (!stateResponse.ok) return json({ error: "Unable to load game state." }, 500);
  const state = await stateResponse.json();
  return json({
    room: { ...room, is_private: Boolean(room.is_private), backend: "cloudflare" },
    players,
    state: { state: { fen: state.fen }, version: state.version }
  });
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    if (url.pathname === "/health") return withCors(json({ ok: true, service: "waifuchess-realtime" }), cors);

    try {
      // The browser WebSocket API cannot set Authorization headers. The short
      // protocol list carries the Supabase access token in the handshake header,
      // never in the URL or query string. Only "waifuchess" is negotiated back.
      const connectMatch = url.pathname.match(/^\/api\/rooms\/([0-9a-f-]{36})\/connect$/i);
      if (connectMatch && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
        const protocols = (request.headers.get("Sec-WebSocket-Protocol") || "").split(",").map(value => value.trim()).filter(Boolean);
        if (protocols[0] !== "waifuchess" || !protocols[1]) return json({ error: "Missing WebSocket authentication." }, 401, cors);
        const user = await authenticateToken(protocols[1], env);
        if (!user) return json({ error: "Authentication required." }, 401, cors);
        const roomId = connectMatch[1];
        const member = await env.DB.prepare(
          "SELECT seat FROM room_players WHERE room_id=? AND user_id=?"
        ).bind(roomId, user.id).first();
        if (!member) return json({ error: "You are not a member of this room." }, 403, cors);
        const headers = new Headers();
        headers.set("Upgrade", "websocket");
        headers.set("Sec-WebSocket-Protocol", "waifuchess");
        headers.set("X-Waifu-User", user.id);
        headers.set("X-Waifu-Seat", String(member.seat));
        headers.set("X-Waifu-Room", roomId);
        return env.ROOMS.get(env.ROOMS.idFromName(roomId)).fetch(
          new Request("https://room.internal/connect", { method: "GET", headers })
        );
      }

      const user = await authenticate(request, env);
      if (!user) return withCors(json({ error: "Authentication required." }, 401), cors);

      if (request.method === "GET" && url.pathname === "/api/rooms") {
        return withCors(await listRooms(request, env), cors);
      }
      if (request.method === "POST" && url.pathname === "/api/rooms") {
        return withCors(await createRoom(request, env, user), cors);
      }
      const match = url.pathname.match(/^\/api\/rooms\/([0-9a-f-]{36})(?:\/(join|leave))?$/i);
      if (match) {
        const [, roomId, action] = match;
        if (!action && request.method === "GET") return withCors(await roomDetails(env, user, roomId), cors);
        if (action === "join" && request.method === "POST") return withCors(await joinRoom(env, user, roomId), cors);
        if (action === "leave" && request.method === "POST") return withCors(await leaveRoom(env, user, roomId), cors);
      }
      return withCors(json({ error: "Not found." }, 404), cors);
    } catch (error) {
      return withCors(json({ error: error?.message || "Unexpected server error." }, 500), cors);
    }
  }
};

export class ChessRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.moveQueue = Promise.resolve();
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
    if (new URL(request.url).pathname === "/state" && request.method === "GET") {
      await this.ctx.storage.setAlarm(Date.now() + 120_000);
      const state = await this.ensureState();
      return json({ fen: state.fen, version: state.version });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("WebSocket upgrade required.", { status: 426 });
    }
    const userId = request.headers.get("X-Waifu-User");
    const seat = Number(request.headers.get("X-Waifu-Seat"));
    const roomId = request.headers.get("X-Waifu-Room");
    if (!userId || !roomId || ![0,1].includes(seat)) return new Response("Unauthorized.", { status: 401 });

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId, seat, roomId });
    await this.ctx.storage.put("roomId", roomId);
    await this.ctx.storage.setAlarm(Date.now() + 120_000);
    const state = await this.ensureState();
    server.send(JSON.stringify({ type: "snapshot", state: { fen: state.fen }, version: state.version, seat }));
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "waifuchess" }
    });
  }

  async webSocketMessage(socket, message) {
    this.moveQueue = this.moveQueue
      .then(() => this.processMove(socket, message))
      .catch(error => {
        try { socket.send(JSON.stringify({ type: "error", error: error?.message || "Move processing failed." })); } catch {}
      });
    await this.moveQueue;
  }

  async processMove(socket, message) {
    let payload;
    try { payload = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message)); }
    catch { socket.send(JSON.stringify({ type: "error", error: "Invalid message." })); return; }
    if (payload?.type !== "move") return;
    if (JSON.stringify(payload).length > 2048) {
      socket.send(JSON.stringify({ type: "error", error: "Message too large." }));
      return;
    }

    const attachment = socket.deserializeAttachment() || {};
    const state = await this.ensureState();
    if (payload.expected_version != null && Number(payload.expected_version) !== Number(state.version)) {
      socket.send(JSON.stringify({ type: "error", error: "The board has changed. Synchronizing the latest position." }));
      return;
    }
    const chess = new Chess(state.fen);
    const firstDigit = Number.parseInt(String(attachment.roomId || "").replaceAll("-", "").slice(0,1), 16);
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
    if (chess.isGameOver() && attachment.roomId) {
      await this.env.DB.prepare("UPDATE rooms SET status='finished',updated_at=? WHERE id=?")
        .bind(now, attachment.roomId).run();
    }
  }

  async webSocketClose(socket) {
    // Keep both seats reserved briefly so a dropped connection can reconnect.
    // The alarm removes the whole room only after every socket has left.
    await this.ctx.storage.setAlarm(Date.now() + 30_000);
  }

  async webSocketError(socket) {
    await this.webSocketClose(socket);
  }

  // Durable Objects can outlive their WebSocket connections. Remove the D1
  // room directory entry only after the reconnect grace period has elapsed
  // and every socket is gone. The FK cascade removes its player-seat rows.
  async alarm() {
    const roomId = await this.ctx.storage.get("roomId");
    if (!roomId) return;

    if (this.ctx.getWebSockets().length > 0) {
      // A connected player is still present; keep the room alive.
      return;
    }

    await this.env.DB.prepare("DELETE FROM rooms WHERE id=?")
      .bind(roomId)
      .run();
    await this.ctx.storage.delete("roomId");
    this.ctx.storage.sql.exec("DELETE FROM game_state WHERE id=1");
  }
}

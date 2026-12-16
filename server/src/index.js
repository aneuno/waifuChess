import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import express from "express";
import Database from "better-sqlite3";
import { Chess } from "chess.js";
import { WebSocketServer, WebSocket } from "ws";

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const SUPABASE_URL = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const CATALOG_URL = "https://raw.githubusercontent.com/aneuno/waifuChess/main/catalog/cosmetics.json";
let cosmeticCatalog = null;
let cosmeticCatalogAt = 0;
const APP_ORIGIN = process.env.APP_ORIGIN || "https://aneuno.github.io";
const DATABASE_PATH = process.env.DATABASE_PATH || "/data/waifuchess.sqlite";
const INITIAL_FEN = new Chess().fen();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY are required.");
}

fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
const db = new Database(DATABASE_PATH);
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.pragma("foreign_keys = ON");
db.exec(\`
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    game_type TEXT NOT NULL CHECK (game_type = 'chess'),
    is_private INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'waiting',
    max_players INTEGER NOT NULL DEFAULT 2,
    host_id TEXT NOT NULL,
    host_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_rooms_lobby ON rooms(status,is_private,created_at DESC);
  CREATE TABLE IF NOT EXISTS room_players (
    room_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    seat INTEGER NOT NULL CHECK (seat IN (0,1)),
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (room_id,user_id),
    UNIQUE (room_id,seat),
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_room_players_user ON room_players(user_id,joined_at DESC);
  CREATE TABLE IF NOT EXISTS game_states (
    room_id TEXT PRIMARY KEY,
    fen TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );
\`);

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "16kb" }));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin === APP_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization,Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

async function authenticateToken(token) {
  if (!token) return null;
  const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: "Bearer " + token
    },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) return null;
  const user = await response.json();
  if (!user?.id) return null;
  return { id: user.id, metadata: user.user_metadata || {}, token };
}

async function authenticateRequest(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const user = header.startsWith("Bearer ")
      ? await authenticateToken(header.slice(7))
      : null;
    if (!user) return res.status(401).json({ error: "Authentication required." });
    req.user = user;
    next();
  } catch {
    res.status(503).json({ error: "Authentication service temporarily unavailable." });
  }
}

async function getPlayerName(user) {
  const url = SUPABASE_URL + "/rest/v1/profiles?id=eq." +
    encodeURIComponent(user.id) + "&select=username";
  try {
    const response = await fetch(url, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: "Bearer " + user.token
      },
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return safeName(user.metadata);
    const rows = await response.json();
    return String(rows?.[0]?.username || safeName(user.metadata)).slice(0, 24);
  } catch {
    return safeName(user.metadata);
  }
}

function safeName(metadata = {}) {
  return String(metadata.username || metadata.user_name ||
    metadata.preferred_username || metadata.name || "Player").slice(0, 24);
}

function roomPayload(room, playerCount = 0) {
  return {
    id: room.id, name: room.name, game_type: "chess",
    is_private: Boolean(room.is_private), status: room.status,
    max_players: 2, host_id: room.host_id, host_name: room.host_name,
    profiles: { username: room.host_name },
    player_count: Number(playerCount), created_at: room.created_at,
    backend: "game-server"
  };
}

const createRoomTx = db.transaction((room, user) => {
  db.prepare(
    "INSERT INTO rooms (id,name,game_type,is_private,status,max_players,host_id,host_name,created_at,updated_at) VALUES (?,?, 'chess', ?, 'waiting', 2, ?, ?, ?, ?)"
  ).run(room.id, room.name, room.is_private ? 1 : 0, user.id, room.host_name, room.now, room.now);
  db.prepare("INSERT INTO room_players (room_id,user_id,seat,joined_at) VALUES (?,?,0,?)")
    .run(room.id, user.id, room.now);
  db.prepare("INSERT INTO game_states (room_id,fen,version,updated_at) VALUES (?,?,0,?)")
    .run(room.id, INITIAL_FEN, room.now);
});

const joinRoomTx = db.transaction((roomId, userId, now) => {
  const room = db.prepare("SELECT id,status FROM rooms WHERE id=?").get(roomId);
  if (!room || !["waiting", "playing"].includes(room.status)) return { error: "Room unavailable.", status: 404 };
  const existing = db.prepare("SELECT seat FROM room_players WHERE room_id=? AND user_id=?").get(roomId, userId);
  if (existing) return { room_id: roomId, seat: existing.seat };
  const count = db.prepare("SELECT COUNT(*) AS count FROM room_players WHERE room_id=?").get(roomId).count;
  if (count >= 2) return { error: "This room is full.", status: 409 };
  const seat = db.prepare("SELECT 1 FROM room_players WHERE room_id=? AND seat=0").get(roomId) ? 1 : 0;
  db.prepare("INSERT INTO room_players (room_id,user_id,seat,joined_at) VALUES (?,?,?,?)")
    .run(roomId, userId, seat, now);
  db.prepare("UPDATE rooms SET status=?,updated_at=? WHERE id=?")
    .run(count + 1 === 2 ? "playing" : "waiting", now, roomId);
  return { room_id: roomId, seat };
});

function getMembership(roomId, userId) {
  return db.prepare("SELECT seat FROM room_players WHERE room_id=? AND user_id=?").get(roomId, userId);
}

async function getCosmeticCatalog() {
  if (cosmeticCatalog && Date.now() - cosmeticCatalogAt < 60_000) return cosmeticCatalog;
  const response = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("The cosmetic catalogue is unavailable.");
  cosmeticCatalog = await response.json();
  cosmeticCatalogAt = Date.now();
  return cosmeticCatalog;
}

async function getRoomChessSkins(roomId, userId) {
  if (!SUPABASE_SERVICE_ROLE_KEY) return { skins_by_seat: {} };
  const membership = getMembership(roomId, userId);
  if (!membership) throw new Error("You are not a member of this room.");
  const members = db.prepare("SELECT user_id,seat FROM room_players WHERE room_id=?").all(roomId);
  const ids = members.map(member => member.user_id);
  if (!ids.length) return { skins_by_seat: {} };
  const filter = ids.map(id => encodeURIComponent(id)).join(",");
  const response = await fetch(
    SUPABASE_URL + "/rest/v1/player_cosmetic_equipment?select=user_id,chess_skin_id,chess_skin_piece_type&user_id=in.(" + filter + ")",
    {
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: "Bearer " + SUPABASE_SERVICE_ROLE_KEY
      },
      signal: AbortSignal.timeout(8000)
    }
  );
  if (!response.ok) throw new Error("Unable to load player cosmetic equipment.");
  const equipment = await response.json();
  const catalog = await getCosmeticCatalog();
  const items = Array.isArray(catalog?.banners?.skin?.items) ? catalog.banners.skin.items : [];
  const skins_by_seat = {};
  for (const member of members) {
    const equipped = equipment.find(entry => entry.user_id === member.user_id);
    if (!equipped?.chess_skin_id) continue;
    const item = items.find(entry => entry.id === equipped.chess_skin_id && entry.enabled !== false);
    if (!item || !String(item.image_url || "").startsWith("https://")) continue;
    const pieceType = String(equipped.chess_skin_piece_type || "q");
    if (!["k", "q", "r", "b", "n", "p"].includes(pieceType)) continue;
    if (item.piece_type !== "all" && item.piece_type !== pieceType) continue;
    skins_by_seat[String(member.seat)] = {
      id: item.id,
      image_url: item.image_url,
      piece_type: item.piece_type,
      equipped_piece_type: pieceType
    };
  }
  return { skins_by_seat };
}

function getRoomDetails(roomId, userId) {
  const room = db.prepare(
    "SELECT id,name,game_type,is_private,status,max_players,host_id,host_name,created_at FROM rooms WHERE id=?"
  ).get(roomId);
  if (!room) return { error: "Room not found.", status: 404 };
  const players = db.prepare(
    "SELECT user_id,seat FROM room_players WHERE room_id=? ORDER BY seat"
  ).all(roomId);
  if (!players.some(player => player.user_id === userId)) {
    return { error: "You are not a member of this room.", status: 403 };
  }
  const state = db.prepare("SELECT fen,version FROM game_states WHERE room_id=?").get(roomId);
  return {
    room: { ...room, is_private: Boolean(room.is_private), backend: "game-server" },
    players,
    state: { state: { fen: state?.fen || INITIAL_FEN }, version: Number(state?.version || 0) }
  };
}

const socketsByRoom = new Map();
const disconnectTimers = new Map();

function roomSockets(roomId) {
  if (!socketsByRoom.has(roomId)) socketsByRoom.set(roomId, new Set());
  return socketsByRoom.get(roomId);
}
function sendJson(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}
function broadcast(roomId, payload) {
  const sockets = socketsByRoom.get(roomId);
  if (!sockets) return;
  const message = JSON.stringify(payload);
  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN) socket.send(message);
  }
}
function whiteSeatForRoom(roomId) {
  const digit = Number.parseInt(String(roomId).replaceAll("-", "").slice(0, 1), 16);
  return Number.isFinite(digit) && digit % 2 === 0 ? 0 : 1;
}

const removePlayerTx = db.transaction((roomId, userId, now) => {
  db.prepare("DELETE FROM room_players WHERE room_id=? AND user_id=?").run(roomId, userId);
  const remaining = db.prepare("SELECT COUNT(*) AS count FROM room_players WHERE room_id=?").get(roomId).count;
  if (!remaining) {
    db.prepare("DELETE FROM rooms WHERE id=?").run(roomId);
    return { deleted: true };
  }
  db.prepare("UPDATE rooms SET status='waiting',updated_at=? WHERE id=?").run(now, roomId);
  db.prepare("UPDATE game_states SET fen=?,version=0,updated_at=? WHERE room_id=?")
    .run(INITIAL_FEN, now, roomId);
  return { deleted: false, remaining };
});

function cancelDisconnectTimer(roomId, userId) {
  const key = roomId + ":" + userId;
  const timer = disconnectTimers.get(key);
  if (timer) clearTimeout(timer);
  disconnectTimers.delete(key);
}

function scheduleDisconnectCleanup(roomId, userId) {
  cancelDisconnectTimer(roomId, userId);
  const key = roomId + ":" + userId;
  const timer = setTimeout(() => {
    disconnectTimers.delete(key);
    const sockets = socketsByRoom.get(roomId);
    const stillConnected = sockets && [...sockets].some(socket => socket.userId === userId);
    if (stillConnected) return;
    if (!getMembership(roomId, userId)) return;
    const result = removePlayerTx(roomId, userId, Math.floor(Date.now() / 1000));
    broadcast(roomId, { type: "opponent_left" });
    if (result.deleted) socketsByRoom.delete(roomId);
  }, 45_000);
  disconnectTimers.set(key, timer);
}

const persistMoveTx = db.transaction((roomId, fen, version, now, status) => {
  db.prepare("UPDATE game_states SET fen=?,version=?,updated_at=? WHERE room_id=?")
    .run(fen, version, now, roomId);
  db.prepare("UPDATE rooms SET updated_at=?,status=? WHERE id=?")
    .run(now, status, roomId);
});

function handleMove(socket, rawMessage) {
  let payload;
  try {
    const text = Buffer.isBuffer(rawMessage) ? rawMessage.toString("utf8") : String(rawMessage);
    if (Buffer.byteLength(text) > 2048) throw new Error("Message too large.");
    payload = JSON.parse(text);
  } catch {
    sendJson(socket, { type: "error", error: "Invalid move message." });
    return;
  }
  if (payload?.type !== "move") return;

  const state = db.prepare("SELECT fen,version FROM game_states WHERE room_id=?").get(socket.roomId);
  if (!state) return sendJson(socket, { type: "error", error: "Game state unavailable." });
  if (Number(payload.expected_version) !== Number(state.version)) {
    return sendJson(socket, { type: "error", error: "The board has changed. Synchronizing the latest position." });
  }

  const chess = new Chess(state.fen);
  const whiteSeat = whiteSeatForRoom(socket.roomId);
  const expectedSeat = chess.turn() === "w" ? whiteSeat : 1 - whiteSeat;
  if (socket.seat !== expectedSeat) return sendJson(socket, { type: "error", error: "It is not your turn." });
  if (!/^[a-h][1-8]$/.test(payload.from || "") || !/^[a-h][1-8]$/.test(payload.to || "")) {
    return sendJson(socket, { type: "error", error: "Invalid move coordinates." });
  }
  if (payload.promotion && !["q", "r", "b", "n"].includes(payload.promotion)) {
    return sendJson(socket, { type: "error", error: "Invalid promotion." });
  }

  let move;
  try {
    move = chess.move({
      from: payload.from, to: payload.to,
      ...(payload.promotion ? { promotion: payload.promotion } : {})
    });
  } catch {
    move = null;
  }
  if (!move) return sendJson(socket, { type: "error", error: "Illegal chess move." });

  const nextVersion = Number(state.version) + 1;
  const now = Math.floor(Date.now() / 1000);
  persistMoveTx(
    socket.roomId,
    chess.fen(),
    nextVersion,
    now,
    chess.isGameOver() ? "finished" : "playing"
  );

  broadcast(socket.roomId, {
    type: "state",
    state: {
      fen: chess.fen(),
      last_move: { from: move.from, to: move.to, san: move.san, promotion: move.promotion || null }
    },
    version: nextVersion,
    move: move.san,
    game_over: chess.isGameOver()
  });
}

app.get("/health", (_req, res) => res.json({ ok: true, service: "waifuchess-game-server" }));

app.get("/api/rooms", authenticateRequest, (req, res) => {
  const rows = db.prepare(
    \`SELECT r.*,COUNT(p.user_id) AS player_count
     FROM rooms r LEFT JOIN room_players p ON p.room_id=r.id
     WHERE r.status='waiting' AND r.is_private=0
     GROUP BY r.id HAVING COUNT(p.user_id)<2
     ORDER BY r.created_at DESC LIMIT 30\`
  ).all();
  res.json({ rooms: rows.map(room => roomPayload(room, room.player_count)) });
});

app.post("/api/rooms", authenticateRequest, async (req, res) => {
  if (req.body?.game_type !== "chess") {
    return res.status(400).json({ error: "This server currently handles chess rooms only." });
  }
  const id = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const room = {
    id,
    name: String(req.body.name || "Untitled room").trim().slice(0, 40) || "Untitled room",
    is_private: req.body.is_private === true,
    host_name: await getPlayerName(req.user),
    now
  };
  try {
    createRoomTx(room, req.user);
    res.status(201).json({
      id, name: room.name, game_type: "chess", is_private: room.is_private,
      status: "waiting", max_players: 2, host_id: req.user.id,
      host_name: room.host_name, player_count: 1, backend: "game-server"
    });
  } catch {
    res.status(500).json({ error: "Unable to create the room." });
  }
});

app.post("/api/rooms/:roomId/join", authenticateRequest, (req, res) => {
  if (!UUID_RE.test(req.params.roomId)) return res.status(400).json({ error: "Invalid room id." });
  try {
    const result = joinRoomTx(req.params.roomId, req.user.id, Math.floor(Date.now() / 1000));
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result);
  } catch {
    res.status(409).json({ error: "Unable to join this room." });
  }
});

app.get("/api/rooms/:roomId/skins", authenticateRequest, async (req, res) => {
  if (!UUID_RE.test(req.params.roomId)) return res.status(400).json({ error: "Invalid room id." });
  try {
    res.json(await getRoomChessSkins(req.params.roomId, req.user.id));
  } catch (error) {
    res.status(403).json({ error: error.message || "Unable to load room cosmetics." });
  }
});

app.get("/api/rooms/:roomId", authenticateRequest, (req, res) => {
  if (!UUID_RE.test(req.params.roomId)) return res.status(400).json({ error: "Invalid room id." });
  const result = getRoomDetails(req.params.roomId, req.user.id);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result);
});

app.post("/api/rooms/:roomId/leave", authenticateRequest, (req, res) => {
  if (!UUID_RE.test(req.params.roomId)) return res.status(400).json({ error: "Invalid room id." });
  if (!getMembership(req.params.roomId, req.user.id)) return res.json({ success: true });
  for (const socket of socketsByRoom.get(req.params.roomId) || []) {
    if (socket.userId === req.user.id) {
      socket.intentionalClose = true;
      socket.close(4001, "Player left the room");
    }
  }
  cancelDisconnectTimer(req.params.roomId, req.user.id);
  const result = removePlayerTx(req.params.roomId, req.user.id, Math.floor(Date.now() / 1000));
  broadcast(req.params.roomId, { type: "opponent_left" });
  if (result.deleted) socketsByRoom.delete(req.params.roomId);
  res.json({ success: true });
});

const server = http.createServer(app);
const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 2048,
  handleProtocols(protocols) {
    return protocols.has("waifuchess") ? "waifuchess" : false;
  }
});

server.on("upgrade", async (req, socket, head) => {
  if (req.headers.origin !== APP_ORIGIN) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  const url = new URL(req.url, "http://localhost");
  const match = url.pathname.match(/^\/api\/rooms\/([0-9a-f-]{36})\/connect$/i);
  if (!match) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  const protocols = String(req.headers["sec-websocket-protocol"] || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  if (protocols[0] !== "waifuchess" || !protocols[1]) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }

  try {
    const user = await authenticateToken(protocols[1]);
    if (!user) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    const roomId = match[1];
    const membership = getMembership(roomId, user.id);
    if (!membership) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, ws => {
      ws.isAlive = true;
      ws.on("pong", () => { ws.isAlive = true; });
      ws.userId = user.id;
      ws.seat = membership.seat;
      ws.roomId = roomId;
      cancelDisconnectTimer(roomId, user.id);
      roomSockets(roomId).add(ws);
      const state = db.prepare("SELECT fen,version FROM game_states WHERE room_id=?").get(roomId);
      sendJson(ws, {
        type: "snapshot", state: { fen: state?.fen || INITIAL_FEN },
        version: Number(state?.version || 0), seat: membership.seat
      });
      ws.on("message", message => handleMove(ws, message));
      ws.on("close", () => {
        const sockets = socketsByRoom.get(roomId);
        if (sockets) {
          sockets.delete(ws);
          if (!sockets.size) socketsByRoom.delete(roomId);
        }
        const stillConnected = sockets && [...sockets].some(other => other.userId === user.id);
        if (!stillConnected && !ws.intentionalClose && getMembership(roomId, user.id)) {
          scheduleDisconnectCleanup(roomId, user.id);
        }
      });
      ws.on("error", () => {});
    });
  } catch {
    socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
    socket.destroy();
  }
});

setInterval(() => {
  for (const sockets of socketsByRoom.values()) {
    for (const socket of sockets) {
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }
}, 30_000).unref();

setInterval(() => {
  const cutoff = Math.floor(Date.now() / 1000) - 86_400;
  const stale = db.prepare("SELECT id FROM rooms WHERE updated_at < ?").all(cutoff);
  for (const room of stale) {
    if (!socketsByRoom.get(room.id)?.size) {
      db.prepare("DELETE FROM rooms WHERE id=?").run(room.id);
    }
  }
}, 60 * 60 * 1000).unref();

server.listen(PORT, HOST, () => {
  process.stdout.write("WaifuChess game server listening on " + HOST + ":" + PORT + "\n");
});

function shutdown() {
  server.close(() => {
    try { db.close(); } finally { process.exit(0); }
  });
  for (const sockets of socketsByRoom.values()) {
    for (const socket of sockets) socket.close(1012, "Server restarting");
  }
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

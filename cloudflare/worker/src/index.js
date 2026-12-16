import { DurableObject } from "cloudflare:workers";
import { Chess } from "chess.js";

const json = (value, status = 200, extraHeaders = {}) => new Response(JSON.stringify(value), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders }
});

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function fromBase64Url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}

async function signTicket(payload, secret) {
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded)));
  return encoded + "." + toBase64Url(signature);
}

async function verifyTicket(ticket, secret) {
  try {
    const [encoded, signature, extra] = ticket.split(".");
    if (!encoded || !signature || extra) return null;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("HMAC", key, fromBase64Url(signature), new TextEncoder().encode(encoded));
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(encoded)));
    if (!payload.sub || !payload.room || !Number.isInteger(payload.seat) || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

async function authenticate(request, env) {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) return null;
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, authorization }
  });
  if (!response.ok) return null;
  const user = await response.json();
  return user?.id ? { id: user.id, authorization } : null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin") || "";
    const allowedOrigins = (env.ALLOWED_ORIGINS || "https://aneuno.github.io,http://localhost:5500,http://127.0.0.1:5500").split(",");
    if (origin && !allowedOrigins.includes(origin)) return json({ error: "Origin not allowed" }, 403);
    const cors = origin ? {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-max-age": "86400",
      "vary": "Origin"
    } : {};
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (url.pathname === "/health") return json({ ok: true, service: "waifuchess-realtime" });

    const ticketMatch = url.pathname.match(/^\/ticket\/([0-9a-f-]{36})$/i);
    const socketMatch = url.pathname.match(/^\/ws\/chess\/([0-9a-f-]{36})$/i);
    if (ticketMatch && request.method === "POST") {
      if (!env.SUPABASE_ANON_KEY || !env.TICKET_SECRET || env.TICKET_SECRET.length < 32) return json({ error: "Worker secrets are not configured" }, 503, cors);
      const user = await authenticate(request, env);
      if (!user) return json({ error: "Authentication required" }, 401, cors);
      const roomId = ticketMatch[1].toLowerCase();
      const roomResponse = await fetch(
        `${env.SUPABASE_URL}/rest/v1/rooms?select=game_type&id=eq.${encodeURIComponent(roomId)}&limit=1`,
        { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: user.authorization } }
      );
      if (!roomResponse.ok) return json({ error: "Unable to verify game room" }, 502, cors);
      const roomRows = await roomResponse.json();
      if (!Array.isArray(roomRows) || roomRows[0]?.game_type !== "chess") return json({ error: "This is not a chess room" }, 400, cors);

      const membershipResponse = await fetch(
        `${env.SUPABASE_URL}/rest/v1/room_players?select=seat&room_id=eq.${encodeURIComponent(roomId)}&user_id=eq.${encodeURIComponent(user.id)}`,
        { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: user.authorization } }
      );
      if (!membershipResponse.ok) return json({ error: "Unable to verify room membership" }, 502, cors);
      const memberships = await membershipResponse.json();
      if (!Array.isArray(memberships) || memberships.length !== 1) return json({ error: "You are not a member of this room" }, 403, cors);

      const stateResponse = await fetch(
        `${env.SUPABASE_URL}/rest/v1/game_states?select=state,version&room_id=eq.${encodeURIComponent(roomId)}&limit=1`,
        { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: user.authorization } }
      );
      if (!stateResponse.ok) return json({ error: "Unable to load the current game" }, 502, cors);
      const states = await stateResponse.json();
      if (!Array.isArray(states) || !states[0]) return json({ error: "Game state not found" }, 404, cors);

      const rawFen = states[0].state?.fen;
      let fen;
      try { fen = new Chess(rawFen && rawFen !== "start" ? rawFen : undefined).fen(); }
      catch { return json({ error: "Stored chess position is invalid" }, 409, cors); }

      const ticket = await signTicket({
        sub: user.id,
        room: roomId,
        seat: Number(memberships[0].seat),
        fen,
        version: Number(states[0].version || 0),
        exp: Math.floor(Date.now() / 1000) + 30
      }, env.TICKET_SECRET);
      return json({ ticket, expiresIn: 30 }, 200, cors);
    }

    if (socketMatch && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (!env.TICKET_SECRET || env.TICKET_SECRET.length < 32) return json({ error: "Worker secrets are not configured" }, 503);
      const ticket = url.searchParams.get("ticket");
      if (!ticket || ticket.length > 2048) return json({ error: "A valid connection ticket is required" }, 401);
      const stub = env.CHESS_ROOMS.get(env.CHESS_ROOMS.idFromName(socketMatch[1].toLowerCase()));
      return stub.fetch(request);
    }
    return json({ error: "Not found" }, 404);
  }
};

export class ChessRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return json({ error: "WebSocket upgrade required" }, 426);
    }

    const url = new URL(request.url);
    const roomId = url.pathname.split("/").pop()?.toLowerCase();
    const ticket = url.searchParams.get("ticket");
    const session = await verifyTicket(ticket || "", this.env.TICKET_SECRET);
    if (!session || session.room !== roomId) return json({ error: "Connection ticket is invalid or expired" }, 401);

    let game;
    try {
      await this.ctx.blockConcurrencyWhile(async () => {
        game = this.getLiveGame() || await this.ctx.storage.get("game");
        if (!game) {
          const chess = new Chess(session.fen);
          game = { fen: chess.fen(), version: Number(session.version || 0), roomId };
          await this.ctx.storage.put("game", game);
        }
      });
    } catch {
      return json({ error: "Unable to initialize the current game" }, 409);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId: session.sub, seat: session.seat, game });
    server.send(JSON.stringify({ type: "state", fen: game.fen, version: game.version }));
    return new Response(null, { status: 101, webSocket: client });
  }

  getLiveGame() {
    let latest = null;
    for (const peer of this.ctx.getWebSockets()) {
      try {
        const game = peer.deserializeAttachment()?.game;
        if (game && (!latest || Number(game.version) > Number(latest.version))) latest = game;
      } catch {}
    }
    return latest;
  }

  async webSocketMessage(socket, rawMessage) {
    const attachment = socket.deserializeAttachment();
    if (!attachment?.userId || !Number.isInteger(attachment.seat)) {
      socket.close(1008, "Invalid player session");
      return;
    }

    let message;
    try {
      message = JSON.parse(typeof rawMessage === "string" ? rawMessage : new TextDecoder().decode(rawMessage));
    } catch {
      socket.send(JSON.stringify({ type: "error", error: "Invalid message" }));
      return;
    }
    if (message?.type !== "move" || !message.move) return;

    await this.ctx.blockConcurrencyWhile(async () => {
      const game = this.getLiveGame() || await this.ctx.storage.get("game");
      if (!game) {
        socket.send(JSON.stringify({ type: "error", error: "Game state unavailable" }));
        return;
      }

      try {
        const chess = new Chess(game.fen);
        const whiteSeat = whiteSeatForRoom(game.roomId);
        const expectedSeat = chess.turn() === "w" ? whiteSeat : 1 - whiteSeat;
        if (attachment.seat !== expectedSeat) throw new Error("It is not your turn");

        const move = chess.move({
          from: String(message.move.from || ""),
          to: String(message.move.to || ""),
          promotion: message.move.promotion || "q"
        });
        if (!move) throw new Error("Illegal move");

        const next = { ...game, fen: chess.fen(), version: game.version + 1 };
        for (const peer of this.ctx.getWebSockets()) {
          const prior = peer.deserializeAttachment() || {};
          peer.serializeAttachment({ ...prior, game: next });
        }
        // Persist every 20 plies and at game end. Live state is carried by
        // hibernation-safe WebSocket attachments between checkpoints.
        if (next.version % 20 === 0 || chess.isGameOver()) {
          await this.ctx.storage.put("game", next);
        }
        const payload = JSON.stringify({
          type: "state",
          fen: next.fen,
          version: next.version,
          move: { from: move.from, to: move.to, promotion: move.promotion || null, san: move.san },
          isGameOver: chess.isGameOver(),
          isCheck: chess.isCheck(),
          isCheckmate: chess.isCheckmate(),
          isDraw: chess.isDraw()
        });
        for (const peer of this.ctx.getWebSockets()) {
          if (peer.readyState === WebSocket.OPEN) peer.send(payload);
        }
      } catch (error) {
        socket.send(JSON.stringify({ type: "error", error: error.message || "Move rejected" }));
      }
    });
  }

  async webSocketClose(socket) {
    try {
      const game = socket.deserializeAttachment()?.game;
      const remaining = this.ctx.getWebSockets().filter(peer => peer !== socket && peer.readyState === WebSocket.OPEN);
      if (game && remaining.length === 0) await this.ctx.storage.put("game", game);
    } catch {}
  }

  async webSocketError(socket) {
    try { socket.close(1011, "Connection error"); } catch {}
  }
}

function whiteSeatForRoom(roomId) {
  const digit = Number.parseInt(String(roomId).replaceAll("-", "").slice(0, 1), 16);
  return Number.isFinite(digit) && digit % 2 === 0 ? 0 : 1;
}

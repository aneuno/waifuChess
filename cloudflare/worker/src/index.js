import { DurableObject } from "cloudflare:workers";
import { Chess } from "chess.js";

const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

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
      const user = await authenticate(request, env);
      if (!user) return json({ error: "Authentication required" }, 401);
      const stub = env.CHESS_ROOMS.get(env.CHESS_ROOMS.idFromName(ticketMatch[1].toLowerCase()));
      const internal = new Request("https://room.internal/ticket", {
        method: "POST",
        headers: {
          "x-waifuchess-user-id": user.id,
          "x-waifuchess-room-id": ticketMatch[1].toLowerCase(),
          authorization: user.authorization
        }
      });
      const response = await stub.fetch(internal);\n      const headers = new Headers(response.headers);\n      for (const [key, value] of Object.entries(cors)) headers.set(key, value);\n      return new Response(response.body, { status: response.status, headers });
    }

    if (socketMatch && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const ticket = url.searchParams.get("ticket");
      if (!ticket || ticket.length > 100) return json({ error: "A valid connection ticket is required" }, 401);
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
    const url = new URL(request.url);
    if (url.pathname === "/ticket" && request.method === "POST") {
      const userId = request.headers.get("x-waifuchess-user-id");
      const authorization = request.headers.get("authorization");
      if (!userId || !authorization) return json({ error: "Invalid session" }, 401);

      const membership = await this.supabaseGet(
        `/rest/v1/room_players?select=seat&room_id=eq.${encodeURIComponent(this.roomIdFromRequest(request))}&user_id=eq.${encodeURIComponent(userId)}`,
        authorization
      );
      if (!membership.ok) return json({ error: "Unable to verify room membership" }, 502);
      const rows = await membership.json();
      if (!Array.isArray(rows) || rows.length !== 1) return json({ error: "You are not a member of this room" }, 403);

      const ticket = crypto.randomUUID() + crypto.randomUUID();
      const now = Date.now();
      const existing = await this.ctx.storage.list({ prefix: "ticket:" });
      const stale = [];
      for (const [key, value] of existing) if (!value || now - value.createdAt > 60_000) stale.push(key);
      if (stale.length) await this.ctx.storage.delete(stale);
      await this.ctx.storage.put(`ticket:${ticket}`, {
        userId, seat: Number(rows[0].seat), authorization, createdAt: now
      });
      return json({ ticket, expiresIn: 60 });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return json({ error: "WebSocket upgrade required" }, 426);
    }

    const ticket = url.searchParams.get("ticket");
    if (!ticket) return json({ error: "Connection ticket required" }, 401);
    const ticketKey = `ticket:${ticket}`;
    const session = await this.ctx.storage.get(ticketKey);
    await this.ctx.storage.delete(ticketKey);
    if (!session || Date.now() - session.createdAt > 60_000) return json({ error: "Connection ticket expired" }, 401);

    let game;
    try {
      await this.ctx.blockConcurrencyWhile(async () => {
        game = this.getLiveGame() || await this.ctx.storage.get("game");
        if (!game) {
          const roomId = url.pathname.split("/").pop();
          const initial = await this.supabaseGet(
            `/rest/v1/game_states?select=state,version&room_id=eq.${encodeURIComponent(roomId)}&limit=1`,
            session.authorization
          );
          if (!initial.ok) throw new Error("Unable to load the current game");
          const stateRows = await initial.json();
          const state = stateRows?.[0]?.state;
          const fen = state?.fen && state.fen !== "start" ? state.fen : undefined;
          const chess = new Chess(fen);
          game = { fen: chess.fen(), version: Number(stateRows?.[0]?.version || 0), roomId };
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
    server.serializeAttachment({ userId: session.userId, seat: session.seat, game });
    server.send(JSON.stringify({ type: "state", fen: game.fen, version: game.version }));
    return new Response(null, { status: 101, webSocket: client });
  }

  roomIdFromRequest(request) {
    return request.headers.get("x-waifuchess-room-id") || new URL(request.url).pathname.split("/").pop();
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

  async supabaseGet(path, authorization) {
    return fetch(`${this.env.SUPABASE_URL}${path}`, {
      headers: { apikey: this.env.SUPABASE_ANON_KEY, authorization }
    });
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
      if (game) await this.ctx.storage.put("game", game);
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

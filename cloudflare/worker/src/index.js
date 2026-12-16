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
    if (url.pathname === "/health") return json({ ok: true, service: "waifuchess-realtime" });
    const match = url.pathname.match(/^\/ws\/chess\/([0-9a-f-]{36})$/i);
    if (!match) return json({ error: "Not found" }, 404);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return json({ error: "WebSocket upgrade required" }, 426);
    }

    const user = await authenticate(request, env);
    if (!user) return json({ error: "Authentication required" }, 401);

    const roomId = match[1].toLowerCase();
    const id = env.CHESS_ROOMS.idFromName(roomId);
    const stub = env.CHESS_ROOMS.get(id);
    const forwarded = new Request(request);
    forwarded.headers.set("x-waifuchess-user-id", user.id);
    forwarded.headers.set("x-waifuchess-room-id", roomId);
    return stub.fetch(forwarded);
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

    const userId = request.headers.get("x-waifuchess-user-id");
    const roomId = request.headers.get("x-waifuchess-room-id");
    const authorization = request.headers.get("authorization");
    if (!userId || !roomId || !authorization) return json({ error: "Invalid session" }, 401);

    const membership = await this.supabaseGet(
      `/rest/v1/room_players?select=seat&room_id=eq.${encodeURIComponent(roomId)}&user_id=eq.${encodeURIComponent(userId)}`,
      authorization
    );
    if (!membership.ok) return json({ error: "Unable to verify room membership" }, 502);
    const rows = await membership.json();
    if (!Array.isArray(rows) || rows.length !== 1) return json({ error: "You are not a member of this room" }, 403);

    let game = await this.ctx.storage.get("game");
    if (!game) {
      const initial = await this.supabaseGet(
        `/rest/v1/game_states?select=state,version&room_id=eq.${encodeURIComponent(roomId)}&limit=1`,
        authorization
      );
      if (!initial.ok) return json({ error: "Unable to load the current game" }, 502);
      const stateRows = await initial.json();
      const state = stateRows?.[0]?.state;
      const fen = state?.fen && state.fen !== "start" ? state.fen : undefined;
      try {
        const chess = new Chess(fen);
        game = { fen: chess.fen(), version: Number(stateRows?.[0]?.version || 0), roomId };
        await this.ctx.storage.put("game", game);
      } catch {
        return json({ error: "The stored chess position is invalid" }, 409);
      }
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId, seat: Number(rows[0].seat) });
    server.send(JSON.stringify({ type: "state", fen: game.fen, version: game.version }));
    return new Response(null, { status: 101, webSocket: client });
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

    const game = await this.ctx.storage.get("game");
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
      await this.ctx.storage.put("game", next);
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
  }

  async webSocketClose(socket) {
    try { socket.close(); } catch {}
  }

  async webSocketError(socket) {
    try { socket.close(1011, "Connection error"); } catch {}
  }
}

function whiteSeatForRoom(roomId) {
  const digit = Number.parseInt(String(roomId).replaceAll("-", "").slice(0, 1), 16);
  return Number.isFinite(digit) && digit % 2 === 0 ? 0 : 1;
}

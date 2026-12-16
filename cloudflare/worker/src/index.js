import { DurableObject } from "cloudflare:workers";
import { Chess } from "chess.js";
import { START_FEN, applyChessMove, whiteSeatForRoom } from "./chess-rules.js";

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
    if (!payload.sub || !payload.room || !Number.isInteger(payload.seat) || ![0, 1].includes(payload.seat) ||
        !Number.isFinite(payload.exp) || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin") || "";
    const allowedOrigins = (env.ALLOWED_ORIGINS || "https://aneuno.github.io,http://localhost:5500,http://127.0.0.1:5500")
      .split(",").map(value => value.trim()).filter(Boolean);
    if (origin && !allowedOrigins.includes(origin)) return json({ error: "Origin not allowed" }, 403);

    const cors = origin ? {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-max-age": "86400",
      "vary": "Origin"
    } : {};

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (url.pathname === "/health" && request.method === "GET") return json({ ok: true, service: "waifuchess-realtime" });

    const ticketMatch = url.pathname.match(/^\/ticket\/([0-9a-f-]{36})$/i);
    const socketMatch = url.pathname.match(/^\/ws\/chess\/([0-9a-f-]{36})$/i);

    if (ticketMatch && request.method === "POST") {
      if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY ||
          !env.TICKET_SECRET || env.TICKET_SECRET.length < 32) {
        return json({ error: "Worker secrets are not configured" }, 503, cors);
      }

      const authorization = request.headers.get("authorization") || "";
      if (!authorization.startsWith("Bearer ")) {
        return json({ error: "Authentication required" }, 401, cors);
      }

      const roomId = ticketMatch[1].toLowerCase();
      const contextResponse = await fetch(
        env.SUPABASE_URL + "/rest/v1/rpc/get_chess_connection_context",
        {
          method: "POST",
          headers: {
            apikey: env.SUPABASE_ANON_KEY,
            authorization,
            "content-type": "application/json"
          },
          body: JSON.stringify({ p_room_id: roomId }),
          signal: AbortSignal.timeout(8000)
        }
      );
      if (contextResponse.status === 401) return json({ error: "Authentication required" }, 401, cors);
      if (!contextResponse.ok) return json({ error: "Unable to authorize this chess room" }, 502, cors);
      const contexts = await contextResponse.json();
      const context = Array.isArray(contexts) ? contexts[0] : null;
      if (!context || context.room_id !== roomId || context.game_type !== "chess" ||
          !["waiting", "playing"].includes(context.room_status) ||
          ![0, 1].includes(Number(context.seat)) ||
          ![1, 2].includes(Number(context.player_count)) ||
          (context.room_status === "playing" && Number(context.player_count) !== 2)) {
        return json({ error: "You are not an active player in this room" }, 403, cors);
      }

      const rawFen = context.fen;
      let fen;
      try {
        fen = new Chess(rawFen && rawFen !== "start" ? rawFen : undefined).fen();
      } catch {
        return json({ error: "Stored chess position is invalid" }, 409, cors);
      }

      const ticket = await signTicket({
        sub: context.user_id,
        room: roomId,
        seat: Number(context.seat),
        fen,
        version: Number(context.version || 0),
        updatedAt: context.updated_at || null,
        exp: Math.floor(Date.now() / 1000) + 30
      }, env.TICKET_SECRET);

      return json({ ticket, expiresIn: 30 }, 200, cors);
    }

    if (socketMatch && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (!env.TICKET_SECRET || env.TICKET_SECRET.length < 32) {
        return json({ error: "Worker secrets are not configured" }, 503);
      }
      const ticket = url.searchParams.get("ticket");
      if (!ticket || ticket.length > 2048) return json({ error: "A valid connection ticket is required" }, 401);
      const stub = env.CHESS_ROOMS.get(env.CHESS_ROOMS.idFromName(socketMatch[1].toLowerCase()));
      return stub.fetch(request);
    }

    return json({ error: "Not found" }, 404, cors);
  }
};

export class ChessRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.eventQueue = Promise.resolve();
  }

  runExclusive(operation) {
    const result = this.eventQueue.then(operation, operation);
    this.eventQueue = result.catch(() => {});
    return result;
  }

  async alarm() {
    const peers = this.ctx.getWebSockets().filter(peer => peer.readyState === WebSocket.OPEN);
    if (!peers.length) return;

    let roomId = null;
    const connectedUserIds = new Set();
    for (const peer of peers) {
      try {
        const attachment = peer.deserializeAttachment();
        roomId = attachment?.game?.roomId || roomId;
        if (/^[0-9a-f-]{36}$/i.test(attachment?.userId || "")) {
          connectedUserIds.add(attachment.userId);
        }
      } catch {}
    }
    if (!roomId || !connectedUserIds.size) return;

    const serviceKey = this.env.SUPABASE_SERVICE_ROLE_KEY;
    const filters = new URLSearchParams({
      room_id: "eq." + roomId,
      user_id: "in.(" + [...connectedUserIds].join(",") + ")"
    });
    const response = await fetch(
      this.env.SUPABASE_URL + "/rest/v1/room_players?" + filters.toString(),
      {
        method: "PATCH",
        headers: {
          apikey: serviceKey,
          authorization: "Bearer " + serviceKey,
          "content-type": "application/json",
          prefer: "return=minimal"
        },
        body: JSON.stringify({ last_seen_at: new Date().toISOString() }),
        signal: AbortSignal.timeout(8000)
      }
    );
    if (!response.ok) throw new Error("Room presence alarm failed: " + response.status);
    await this.ctx.storage.setAlarm(Date.now() + 20 * 60 * 1000);
  }

  async fetch(request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return json({ error: "WebSocket upgrade required" }, 426);
    }

    const url = new URL(request.url);
    const roomId = url.pathname.split("/").pop()?.toLowerCase();
    const session = await verifyTicket(url.searchParams.get("ticket") || "", this.env.TICKET_SECRET);
    if (!session || session.room !== roomId) {
      return json({ error: "Connection ticket is invalid or expired" }, 401);
    }

    let game;
    try {
      await this.runExclusive(async () => {
        game = this.getLiveGame() || await this.ctx.storage.get("game");
        const databaseWasReset = game &&
          session.updatedAt && game.dbUpdatedAt &&
          Date.parse(session.updatedAt) > Date.parse(game.dbUpdatedAt) &&
          session.fen === START_FEN && game.fen !== START_FEN;

        if (!game || databaseWasReset) {
          game = {
            roomId,
            fen: session.fen,
            version: Number(session.version || 0),
            dbVersion: Number(session.version || 0),
            lastMove: null,
            dbUpdatedAt: session.updatedAt || null,
            isGameOver: false
          };
          await this.ctx.storage.put("game", game);
        }
      });
    } catch {
      return json({ error: "Unable to initialize the current game" }, 409);
    }

    if (game.isGameOver) return json({ error: "This chess match has finished" }, 409);

    try {
      if (await this.ctx.storage.getAlarm() === null) {
        await this.ctx.storage.setAlarm(Date.now() + 20 * 60 * 1000);
      }
    } catch (error) {
      console.error("Unable to schedule room presence alarm:", error);
      return json({ error: "Room presence could not be initialized. Please reconnect." }, 503);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const connectedPeers = this.ctx.getWebSockets()
      .filter(peer => peer.readyState === WebSocket.OPEN);
    const existingPeers = [];
    for (const peer of connectedPeers) {
      let prior = {};
      try { prior = peer.deserializeAttachment() || {}; } catch {}
      if (prior.userId === session.sub) {
        peer.serializeAttachment({ ...prior, leaving: true });
        try { peer.close(4002, "Replaced by a newer connection"); } catch {}
      } else {
        existingPeers.push({ peer, attachment: prior });
      }
    }

    if (existingPeers.some(({ attachment }) => Number(attachment.seat) === Number(session.seat))) {
      return json({ error: "This chess seat is already connected by another player" }, 409);
    }

    const playerCount = new Set([...existingPeers.map(({ attachment }) => attachment.userId), session.sub]).size;
    this.ctx.acceptWebSocket(server);
    for (const { peer, attachment } of existingPeers) {
      peer.serializeAttachment({ ...attachment, playerCount });
    }
    server.serializeAttachment({
      userId: session.sub,
      seat: session.seat,
      playerCount,
      game,
      leaving: false
    });

    server.send(JSON.stringify({
      type: "state",
      fen: game.fen,
      version: game.version,
      waiting: playerCount < 2
    }));

    if (playerCount >= 2) {
      for (const peer of [...existingPeers.map(entry => entry.peer), server]) {
        if (peer.readyState === WebSocket.OPEN) peer.send(JSON.stringify({ type: "ready" }));
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  getLiveGame() {
    let latest = null;
    for (const peer of this.ctx.getWebSockets()) {
      try {
        const attachment = peer.deserializeAttachment();
        const game = attachment?.game;
        if (game && (!latest || Number(game.version) > Number(latest.version))) latest = game;
      } catch {}
    }
    return latest;
  }

  async markRoomPlayersStale(roomId) {
    if (!roomId) return;
    const serviceKey = this.env.SUPABASE_SERVICE_ROLE_KEY;
    const staleAt = new Date(Date.now() - 26 * 60 * 1000).toISOString();
    const response = await fetch(
      this.env.SUPABASE_URL + "/rest/v1/room_players?room_id=eq." + encodeURIComponent(roomId),
      {
        method: "PATCH",
        headers: {
          apikey: serviceKey,
          authorization: "Bearer " + serviceKey,
          "content-type": "application/json",
          prefer: "return=minimal"
        },
        body: JSON.stringify({ last_seen_at: staleAt }),
        signal: AbortSignal.timeout(8000)
      }
    );
    if (!response.ok) throw new Error("Unable to expire disconnected room players: " + response.status);
  }

  async persistGame(game) {
    if (!this.env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error("Supabase persistence secret is missing");
    }

    const updatedAt = new Date().toISOString();
    const serviceKey = this.env.SUPABASE_SERVICE_ROLE_KEY;
    const response = await fetch(
      this.env.SUPABASE_URL + "/rest/v1/rpc/persist_chess_checkpoint",
      {
        method: "POST",
        headers: {
          apikey: serviceKey,
          authorization: "Bearer " + serviceKey,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          p_room_id: game.roomId,
          p_fen: game.fen,
          p_version: Number(game.version),
          p_last_move: game.lastMove || null,
          p_is_game_over: !!game.isGameOver
        }),
        signal: AbortSignal.timeout(8000)
      }
    );
    if (!response.ok) throw new Error("Supabase chess checkpoint failed: " + response.status);
    return { ...game, dbUpdatedAt: updatedAt, dbVersion: Number(game.version) };
  }

  async webSocketMessage(socket, rawMessage) {
    const attachment = socket.deserializeAttachment();
    if (!attachment?.userId || !Number.isInteger(attachment.seat)) {
      socket.close(1008, "Invalid player session");
      return;
    }
    if (attachment.leaving) return;

    let message;
    try {
      message = JSON.parse(typeof rawMessage === "string" ? rawMessage : new TextDecoder().decode(rawMessage));
    } catch {
      socket.send(JSON.stringify({ type: "error", error: "Invalid message" }));
      return;
    }

    if (message?.type === "leave") {
      await this.runExclusive(async () => {
      const currentAttachment = socket.deserializeAttachment() || attachment;
      const currentGame = this.getLiveGame() || currentAttachment.game || await this.ctx.storage.get("game");
      socket.serializeAttachment({ ...currentAttachment, leaving: true });
      if (currentGame && Number(currentGame.dbVersion || 0) < Number(currentGame.version || 0)) {
        try {
          const saved = await this.persistGame(currentGame);
          await this.ctx.storage.put("game", saved);
        } catch (error) {
          console.error("Chess leave checkpoint failed:", error);
          socket.send(JSON.stringify({ type: "leave_error", error: "The last position could not be saved." }));
        }
      }
      try {
        await this.markRoomPlayersStale(currentGame?.roomId || currentAttachment.roomId);
      } catch (error) {
        console.error("Unable to mark the abandoned chess room stale:", error);
      }
      socket.send(JSON.stringify({ type: "left" }));
      for (const peer of this.ctx.getWebSockets()) {
        if (peer === socket) continue;
        try {
          const prior = peer.deserializeAttachment() || {};
          peer.serializeAttachment({ ...prior, leaving: true });
          peer.send(JSON.stringify({ type: "opponent_left" }));
          peer.close(4001, "Opponent left the match");
        } catch {}
      }
      try { await this.ctx.storage.delete("game"); } catch {}
      });
      return;
    }

    if (message?.type !== "move" || !message.move) return;
    if (Number(attachment.playerCount || 1) < 2) {
      socket.send(JSON.stringify({ type: "error", error: "Waiting for the second player to join." }));
      return;
    }
    try {
      await this.runExclusive(async () => {
        const game = this.getLiveGame() || await this.ctx.storage.get("game");
        if (!game) {
          socket.send(JSON.stringify({ type: "error", error: "Game state unavailable" }));
          return;
        }
        if (game.isGameOver) {
          socket.send(JSON.stringify({ type: "error", error: "This chess match has finished" }));
          return;
        }
        if (!Number.isInteger(message.version) || Number(message.version) !== Number(game.version)) {
          socket.send(JSON.stringify({
            type: "error",
            error: "Position changed. The board has been refreshed.",
            fen: game.fen,
            version: game.version
          }));
          return;
        }

        try {
          let next = applyChessMove({
            game,
            seat: attachment.seat,
            move: message.move,
            expectedVersion: message.version
          });

          const checkpoint = next.version % 20 === 0 || next.isGameOver;
          if (checkpoint) {
            await this.ctx.storage.put("game", next);
          }
          if (next.isGameOver && Number(next.dbVersion || 0) < Number(next.version)) {
            try {
              next = await this.persistGame(next);
              await this.ctx.storage.put("game", next);
            } catch (error) {
              console.error("Final chess result checkpoint failed:", error);
            }
          }

          for (const peer of this.ctx.getWebSockets()) {
            const prior = peer.deserializeAttachment() || {};
            peer.serializeAttachment({ ...prior, game: next });
          }

          const payload = JSON.stringify({
            type: "state",
            fen: next.fen,
            version: next.version,
            move: next.lastMove,
            isGameOver: next.isGameOver,
            isCheck: next.isCheck,
            isCheckmate: next.isCheckmate,
            isDraw: next.isDraw
          });
          for (const peer of this.ctx.getWebSockets()) {
            if (peer.readyState === WebSocket.OPEN) peer.send(payload);
          }
        } catch (error) {
          socket.send(JSON.stringify({ type: "error", error: error.message || "Move rejected" }));
        }
      });
    } catch (error) {
      try { socket.send(JSON.stringify({ type: "error", error: "Unable to process this move. Reconnect and retry." })); } catch {}
    }
  }

  async webSocketClose(socket) {
    await this.runExclusive(async () => {
      let attachment;
      try { attachment = socket.deserializeAttachment(); } catch {}
      if (attachment?.leaving) return;

      const remaining = this.ctx.getWebSockets().filter(peer => peer !== socket && peer.readyState === WebSocket.OPEN);
      const game = this.getLiveGame() || attachment?.game;

      if (game && Number(game.dbVersion || 0) < Number(game.version || 0)) {
        try {
          const saved = await this.persistGame(game);
          await this.ctx.storage.put("game", saved);
        } catch (error) {
          console.error("Final chess checkpoint failed:", error);
          try { await this.ctx.storage.put("game", game); } catch {}
        }
      }
      try {
        await this.markRoomPlayersStale(game?.roomId || attachment?.roomId);
      } catch (error) {
        console.error("Unable to mark disconnected chess room stale:", error);
      }

      if (remaining.length) {
        for (const peer of remaining) {
          try {
            const prior = peer.deserializeAttachment() || {};
            peer.serializeAttachment({ ...prior, leaving: true });
            peer.send(JSON.stringify({ type: "opponent_left" }));
            peer.close(4001, "Opponent disconnected");
          } catch {}
        }
      }
    });
  }

  async webSocketError(socket) {
    try { socket.close(1011, "Connection error"); } catch {}
  }
}


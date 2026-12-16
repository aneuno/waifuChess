import { supabase } from "../supabase.js";
import { GAME_SERVER_URL } from "../config.js";

export const gameServerEnabled = Boolean(GAME_SERVER_URL);

function apiUrl(path) {
  if (!gameServerEnabled) throw new Error("The WaifuChess game server is not configured yet.");
  return GAME_SERVER_URL.replace(/\/$/, "") + path;
}

async function accessToken() {
  if (!supabase) throw new Error("Sign in to play online.");
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  const token = data.session?.access_token;
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  return token;
}

export async function gameServerRequest(path, options = {}) {
  const token = await accessToken();
  const response = await fetch(apiUrl(path), {
    ...options,
    headers: {
      Authorization: "Bearer " + token,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Game server request failed (" + response.status + ").");
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function listGameServerRooms(filter = "all") {
  if (filter !== "all" && filter !== "chess") return [];
  const data = await gameServerRequest("/api/rooms?game=chess");
  return data.rooms || [];
}

export function createGameServerRoom(options) {
  return gameServerRequest("/api/rooms", {
    method: "POST",
    body: JSON.stringify(options)
  });
}

export function joinGameServerRoom(roomId) {
  return gameServerRequest("/api/rooms/" + encodeURIComponent(roomId) + "/join", {
    method: "POST",
    body: "{}"
  });
}

export function leaveGameServerRoom(roomId) {
  return gameServerRequest("/api/rooms/" + encodeURIComponent(roomId) + "/leave", {
    method: "POST",
    body: "{}"
  });
}

export function getGameServerRoom(roomId) {
  return gameServerRequest("/api/rooms/" + encodeURIComponent(roomId));
}

export async function connectGameServerRoom(roomId) {
  const token = await accessToken();
  const base = apiUrl("");
  const socketUrl = base.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(
      socketUrl + "/api/rooms/" + encodeURIComponent(roomId) + "/connect",
      ["waifuchess", token]
    );
    socket.__waifuQueue = [];
    socket.__waifuHandler = null;
    socket.addEventListener("message", event => {
      if (socket.__waifuHandler) socket.__waifuHandler(event);
      else socket.__waifuQueue.push(event);
    });
    socket.onWaifuMessage = callback => {
      socket.__waifuHandler = callback;
      for (const event of socket.__waifuQueue.splice(0)) callback(event);
    };
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("The realtime connection timed out."));
    }, 12000);
    socket.addEventListener("open", () => {
      clearTimeout(timeout);
      resolve(socket);
    }, { once: true });
    socket.addEventListener("error", () => {
      clearTimeout(timeout);
      reject(new Error("Unable to connect to the chess server."));
    }, { once: true });
  });
}

export function getGameServerRoomSkins(roomId) {
  return gameServerRequest("/api/rooms/" + encodeURIComponent(roomId) + "/skins");
}

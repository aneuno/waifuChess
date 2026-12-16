import { supabase } from "../supabase.js";
import { CLOUDFLARE_API_URL } from "../config.js";

export const cloudflareEnabled = Boolean(CLOUDFLARE_API_URL);

function apiUrl(path) {
  if (!cloudflareEnabled) throw new Error("Cloudflare realtime backend is not configured yet.");
  return CLOUDFLARE_API_URL.replace(/\/$/, "") + path;
}

async function accessToken() {
  if (!supabase) throw new Error("Sign in to play online.");
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  const token = data.session?.access_token;
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  return token;
}

export async function cloudflareRequest(path, options = {}) {
  const token = await accessToken();
  const response = await fetch(apiUrl(path), {
    ...options,
    headers: {
      "Authorization": `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Cloudflare request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function listCloudflareRooms(filter = "all") {
  const data = await cloudflareRequest(`/api/rooms?game=${encodeURIComponent(filter)}`);
  return data.rooms || [];
}

export function createCloudflareRoom(options) {
  return cloudflareRequest("/api/rooms", {
    method: "POST",
    body: JSON.stringify(options)
  });
}

export function joinCloudflareRoom(roomId) {
  return cloudflareRequest(`/api/rooms/${encodeURIComponent(roomId)}/join`, {
    method: "POST",
    body: "{}"
  });
}

export function leaveCloudflareRoom(roomId) {
  return cloudflareRequest(`/api/rooms/${encodeURIComponent(roomId)}/leave`, {
    method: "POST",
    body: "{}"
  });
}

export function getCloudflareRoom(roomId) {
  return cloudflareRequest(`/api/rooms/${encodeURIComponent(roomId)}`);
}

export async function connectCloudflareRoom(roomId) {
  const token = await accessToken();
  const base = apiUrl("");
  const socketUrl = base.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(
      `${socketUrl}/api/rooms/${encodeURIComponent(roomId)}/connect`,
      ["waifuchess", token]
    );
    // Buffer the initial snapshot because the server can send it immediately
    // after the handshake, before the game UI attaches its message handler.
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

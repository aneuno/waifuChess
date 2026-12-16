import { supabase } from "../supabase.js";

// Replace this value once the Worker has been deployed.
// Example: https://waifuchess-realtime.your-account.workers.dev
const REALTIME_BASE_URL = "https://REPLACE-WITH-YOUR-CLOUDFLARE-WORKER.workers.dev";

export async function connectChessRoom(roomId, { onMessage, onClose } = {}) {
  const baseUrl = REALTIME_BASE_URL.replace(/\/+$/, "");
  if (!baseUrl || baseUrl.includes("REPLACE-WITH-YOUR-CLOUDFLARE-WORKER")) {
    throw new Error("Cloudflare is deployed, but its URL has not been added to src/services/chess-realtime.js yet.");
  }

  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const accessToken = sessionData?.session?.access_token;
  if (sessionError || !accessToken) throw new Error("Your session expired. Sign in again.");

  const ticketResponse = await fetch(baseUrl + "/ticket/" + encodeURIComponent(roomId), {
    method: "POST",
    headers: { authorization: "Bearer " + accessToken }
  });
  const ticketData = await ticketResponse.json().catch(() => ({}));
  if (!ticketResponse.ok || !ticketData.ticket) {
    throw new Error(ticketData.error || "Unable to authorize the chess connection.");
  }

  const socketBase = baseUrl.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  const socket = new WebSocket(
    socketBase + "/ws/chess/" + encodeURIComponent(roomId) + "?ticket=" + encodeURIComponent(ticketData.ticket)
  );

  socket.addEventListener("message", event => {
    try {
      onMessage?.(JSON.parse(event.data));
    } catch {
      console.warn("Ignored an invalid message from the chess server.");
    }
  });
  socket.addEventListener("close", event => onClose?.(event));

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("The chess server did not respond in time."));
    }, 12000);

    socket.addEventListener("open", () => {
      clearTimeout(timeout);
      resolve();
    }, { once: true });

    socket.addEventListener("error", () => {
      clearTimeout(timeout);
      reject(new Error("Unable to connect to the Cloudflare chess server."));
    }, { once: true });
  });

  return socket;
}

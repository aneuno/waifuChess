import { supabase } from "./supabase.js";
import { initAuth, getUser, openAuthModal, signOut } from "./services/auth.js";
import { listRooms, createRoom, joinRoom, subscribeRooms } from "./services/rooms.js";
import { launchGame } from "./games/launcher.js";
import { openCosmeticsPage, openCollectionPage } from "./cosmetics-ui.js";
import { preloadCosmetics } from "./services/cosmetics.js";
import { getProfile, avatarMarkup, openPlayerProfile } from "./profile-ui.js";
import { renderFriendsPage } from "./friends-ui.js";

// Detect the device layout without changing any game or account behavior.
function updateDeviceLayout() {
  const compact = window.matchMedia("(max-width: 760px)").matches ||
    (window.matchMedia("(pointer: coarse)").matches && window.matchMedia("(max-width: 1024px)").matches);
  document.documentElement.dataset.device = compact ? "mobile" : "desktop";
}
updateDeviceLayout();
const mobileLayoutQuery = window.matchMedia("(max-width: 760px), (pointer: coarse) and (max-width: 1024px)");
if (mobileLayoutQuery.addEventListener) mobileLayoutQuery.addEventListener("change", updateDeviceLayout);
else mobileLayoutQuery.addListener(updateDeviceLayout);

const $ = (id) => document.getElementById(id);
let currentFilter = "all";
let roomsChannel = null;
let activeView = "home";

export function toast(message, type = "") {
  const node = document.createElement("div");
  node.className = `toast ${type}`;
  node.textContent = message;
  $("toastRegion").append(node);
  setTimeout(() => node.remove(), 4200);
}
export function showModal(html, extraClass = "") {
  $("modalContent").innerHTML = html;
  $("modalBackdrop").classList.remove("hidden");
  $("modalBackdrop").querySelector(".modal").className = `modal ${extraClass}`;
}
export function closeModal() {
  const modal = $("modalBackdrop").querySelector(".modal");
  if (modal?.classList.contains("game-modal")) {
    window.dispatchEvent(new Event("waifuchess:exit-game"));
  }
  $("modalBackdrop").classList.add("hidden");
  $("modalBackdrop").classList.remove("profile-page-backdrop");
  $("modalContent").innerHTML = "";
}

const VIEW_SECTIONS = {
  home: ["homeView", "lobbyPreview"],
  games: ["gamesSection"],
  lobby: ["lobbyView"],
  cosmetics: ["cosmeticsView"],
  collection: ["collectionView"],
  friends: ["friendsView"]
};

function showView(view) {
  if (!Object.prototype.hasOwnProperty.call(VIEW_SECTIONS, view)) return;
  activeView = view;

  // Every top-level page is controlled in one place to prevent sections
  // from accidentally remaining visible on the wrong page.
  const visibleSections = new Set(VIEW_SECTIONS[view]);
  for (const sectionId of [
    "homeView", "gamesSection", "lobbyPreview",
    "lobbyView", "cosmeticsView", "collectionView", "friendsView"
  ]) {
    $(sectionId).classList.toggle("hidden", !visibleSections.has(sectionId));
  }

  document.querySelectorAll("[data-view]").forEach(button => {
    const active = button.dataset.view === view;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });

  if (view === "lobby") refreshRooms();
  if (view === "cosmetics") openCosmeticsPage();
  if (view === "collection") openCollectionPage();
  if (view === "friends") renderFriendsPage();
  window.scrollTo(0, 0);
}

async function refreshRooms() {
  if (!supabase) {
    $("roomsList").innerHTML = `<div class="empty-state">Configure Supabase to enable rooms. See <strong>SUPABASE_SETUP.md</strong>.</div>`;
    $("homeRooms").innerHTML = `<div class="empty-state">Le site est prêt. Il manque uniquement la configuration Supabase.</div>`;
    return;
  }
  try {
    const rooms = await listRooms(currentFilter);
    renderRooms(rooms, $("roomsList"));
    renderRooms(rooms.slice(0, 3), $("homeRooms"));
  } catch (e) {
    $("roomsList").innerHTML = `<div class="empty-state">Unable to load rooms: ${escapeHtml(e.message)}</div>`;
  }
}
function escapeHtml(s="") { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function renderRooms(rooms, target) {
  if (!rooms.length) { target.innerHTML = `<div class="empty-state">No open rooms yet. Create the first one!</div>`; return; }
  const icons = { chess:"♞", war:"♥", tictactoe:"×" };
  const names = { chess:"Chess", war:"War", tictactoe:"Tic-Tac-Toe" };
  target.innerHTML = rooms.map(r => `<div class="room-row"><div class="room-icon">${icons[r.game_type] || "🎲"}</div><div class="room-main"><strong>${escapeHtml(r.name)}</strong><small>${names[r.game_type] || r.game_type} · ${r.is_private ? "Private" : "Public"} · Host: <button class="room-host-profile" data-profile-id="${r.host_id}">${avatarMarkup(r.profiles, 22)}<span>${escapeHtml(r.host_name || "Player")}</span></button></small></div><div class="room-meta">${r.player_count}/${r.max_players} players</div><button class="btn btn-primary" data-join="${r.id}">Join</button></div>`).join("");
  target.querySelectorAll("[data-profile-id]").forEach(b => b.addEventListener("click", () => openPlayerProfile(b.dataset.profileId)));
  target.querySelectorAll("[data-join]").forEach(b => b.addEventListener("click", async () => {
    try { const room = rooms.find(x => x.id === b.dataset.join); await joinRoom(b.dataset.join, room?.game_type, room?.backend); launchGame(room); }
    catch(e) { toast(e.message, "error"); }
  }));
}

function renderSignedOutAccount() {
  $("accountArea").innerHTML = `<button class="btn btn-ghost" id="openAuth">Log in</button><button class="btn btn-primary" id="openRegister">Sign up</button>`;
  $("openAuth").onclick = () => openAuthModal("login");
  $("openRegister").onclick = () => openAuthModal("register");
}

async function refreshAccount() {
  let user = null;
  try {
    user = await getUser();
  } catch (error) {
    // Authentication lookup failures must never leave the account buttons inert.
    console.warn("Unable to validate the current account session:", error);
    renderSignedOutAccount();
    return;
  }

  if (!user) {
    renderSignedOutAccount();
  } else {
    const profile = await getProfile(user.id).catch(error => { console.warn("Unable to load player profile:", error.message); return null; });
    const name = profile?.username || user.user_metadata?.username || user.user_metadata?.user_name || user.user_metadata?.preferred_username || user.user_metadata?.full_name || user.user_metadata?.name || (user.email && !user.email.endsWith("@waifuchess.invalid") ? user.email.split("@")[0] : "Player");
    $("accountArea").innerHTML = `<button class="account-profile-trigger" id="openOwnProfile" title="View your profile">${avatarMarkup(profile || { provider_avatar_url: user.user_metadata?.avatar_url || user.user_metadata?.picture }, 34)}<span>${escapeHtml(name)}</span></button><button class="btn btn-ghost" id="logout">Log out</button>`;
    $("openOwnProfile").onclick = () => openPlayerProfile(user.id);
    $("logout").onclick = async () => { await signOut(); toast("You have been signed out."); await refreshAccount(); };
  }
}
async function handleCreateRoom(defaultGame = "chess") {
  if (!supabase) return toast("Configure Supabase to enable online rooms.", "error");
  const user = await getUser();
  if (!user) return openAuthModal("login");
  showModal(`<div class="eyebrow">NEW MATCH</div><h2>Create a room</h2><p>Choose a game and invite your friends to join.</p><form id="createRoomForm" class="form-stack"><div class="field"><label for="roomName">Room name</label><input id="roomName" maxlength="40" placeholder="Friends match" required></div><div class="field"><label for="gameType">Game</label><select id="gameType"><option value="chess" ${defaultGame === "chess" ? "selected" : ""}>Chess (2 players)</option><option value="war" ${defaultGame === "war" ? "selected" : ""}>War (2 players)</option><option value="tictactoe" ${defaultGame === "tictactoe" ? "selected" : ""}>Tic-Tac-Toe (2 players)</option></select></div><div class="field"><label for="roomPrivacy">Visibility</label><select id="roomPrivacy"><option value="false">Public</option><option value="true">Private</option></select></div><button class="btn btn-primary" type="submit">Create match</button></form>`);
  $("createRoomForm").onsubmit = async e => {
    e.preventDefault();
    try { const room = await createRoom({ name:$("roomName").value, game_type:$("gameType").value, is_private:$("roomPrivacy").value === "true" }); closeModal(); launchGame(room); refreshRooms(); }
    catch(err) { toast(err.message, "error"); }
  };
}
window.addEventListener("waifuchess:profile-updated", () => { void refreshAccount(); });

function bindUI() {
  $("year").textContent = new Date().getFullYear();
  $("modalClose").onclick = closeModal;
  $("modalBackdrop").addEventListener("click", e => { if (e.target === $("modalBackdrop")) closeModal(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeModal(); });
  document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => showView(b.dataset.view)));
  $("heroPlay").onclick = () => showView("games");
  $("heroRooms")?.addEventListener("click", () => showView("lobby"));
  $("viewAllRooms").onclick = () => showView("lobby");
  $("createRoom").onclick = handleCreateRoom;
  $("refreshRooms").onclick = refreshRooms;
  document.querySelectorAll(".filter-tab").forEach(b => b.onclick = () => {
    currentFilter = b.dataset.filter;
    document.querySelectorAll(".filter-tab").forEach(x => x.classList.toggle("active", x === b));
    refreshRooms();
  });
  document.querySelectorAll(".game-start").forEach(b => b.onclick = () => {
    if (b.dataset.game === "chess") showModal(`<div class="eyebrow">CHESS</div><h2>How do you want to play?</h2><p>Play against a local bot or create an online room.</p><div class="form-stack"><button class="btn btn-primary" id="chessBot">Play against the bot</button><button class="btn btn-outline" id="chessOnline">Create an online room</button></div>`);
    else if (b.dataset.game === "war" || b.dataset.game === "tictactoe") showModal(`<div class="eyebrow">NEW MATCH</div><h2>${b.dataset.game === "war" ? "War" : "Tic-Tac-Toe"}</h2><p>Choose a game mode.</p><div class="form-stack"><button class="btn btn-primary" id="quickBot">Play against the bot</button><button class="btn btn-outline" id="quickOnline">Create an online room</button></div>`);
    const game = b.dataset.game;
    const bot = $("chessBot") || $("quickBot");
    const online = $("chessOnline") || $("quickOnline");
    if (bot) bot.onclick = () => { closeModal(); launchGame({ game_type:game, local_bot:true, name:"Bot match" }); };
    if (online) online.onclick = async () => { closeModal(); await handleCreateRoom(game); };
  });
  $("mobileMenu").onclick = () => showView(document.querySelector(".lobby-view").classList.contains("hidden") ? "lobby" : "home");
}
bindUI();
showView("home");
preloadCosmetics().catch(error => console.warn("Cosmetics preload failed:", error.message));
if (!supabase) {
  refreshAccount();
  toast("Preview mode: configure Supabase to enable accounts and multiplayer.");
} else {
  await initAuth();
  await refreshAccount();
  supabase.auth.onAuthStateChange(async () => { await refreshAccount(); refreshRooms(); if (activeView === "friends") renderFriendsPage(); });
  roomsChannel = subscribeRooms(refreshRooms);
  refreshRooms();
}

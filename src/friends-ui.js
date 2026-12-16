import { supabase } from "./supabase.js";
import { avatarMarkup, openPlayerProfile } from "./profile-ui.js";
import { getFriendships, searchPlayers, sendFriendRequest, respondFriendRequest, cancelFriendRequest, removeFriend } from "./services/friends.js";
import { toast } from "./main.js";

const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let activeTab = "friends";

function friendRow(profile, controls = "") {
  return `<article class="friend-row"><button class="friend-person" data-open-profile="${profile.id}">${avatarMarkup(profile,42)}<span><strong>${esc(profile.username || "Player")}</strong><small>View player profile</small></span></button><div class="friend-row-actions">${controls}</div></article>`;
}
function relationButton(row, context) {
  if (context === "incoming") return `<button class="btn btn-primary btn-small" data-friend-action="accept" data-request-id="${row.id}">Accept</button><button class="btn btn-outline btn-small" data-friend-action="reject" data-request-id="${row.id}">Decline</button>`;
  if (context === "outgoing") return `<button class="btn btn-outline btn-small" data-friend-action="cancel" data-target-id="${row.otherUserId}">Cancel</button><span class="friend-status pending">Pending</span>`;
  return `<button class="btn btn-outline btn-small" data-friend-action="remove" data-target-id="${row.otherUserId}">Remove</button>`;
}
function bindProfileLinks(root) {
  root.querySelectorAll("[data-open-profile]").forEach(button => button.addEventListener("click", () => openPlayerProfile(button.dataset.openProfile)));
}
function bindFriendActions(root) {
  root.querySelectorAll("[data-friend-action]").forEach(button => button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const action = button.dataset.friendAction;
      if (action === "accept") await respondFriendRequest(button.dataset.requestId, true);
      if (action === "reject") await respondFriendRequest(button.dataset.requestId, false);
      if (action === "cancel") await cancelFriendRequest(button.dataset.targetId);
      if (action === "remove") await removeFriend(button.dataset.targetId);
      toast(action === "accept" ? "Friend request accepted." : action === "remove" ? "Friend removed." : action === "reject" ? "Request declined." : "Request cancelled.");
      await renderFriendsPage();
    } catch (error) {
      button.disabled = false;
      toast(error.message || "Unable to update friends.", "error");
    }
  }));
}
function renderRows(rows, type) {
  if (!rows.length) {
    const messages = { friends:"You haven't added anyone yet. Search for a player above to get started.", incoming:"No incoming friend requests.", outgoing:"No sent friend requests." };
    return `<div class="friends-empty">${messages[type]}</div>`;
  }
  return rows.map(row => friendRow(row.profile,relationButton(row,type))).join("");
}
export async function renderFriendsPage() {
  const host = document.getElementById("friendsContent");
  if (!host) return;
  if (!supabase) { host.innerHTML = '<div class="friends-empty">Connect Supabase to use friends.</div>'; return; }
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) { host.innerHTML = '<div class="friends-empty"><h3>Sign in to build your friends list</h3><p>You can still open any player profile while signed in, even if you are not friends.</p></div>'; return; }
  try {
    const rows = await getFriendships();
    const friends = rows.filter(row => row.status === "accepted");
    const incoming = rows.filter(row => row.status === "pending" && row.requested_by !== auth.user.id);
    const outgoing = rows.filter(row => row.status === "pending" && row.requested_by === auth.user.id);
    host.innerHTML = `
      <div class="friends-toolbar">
        <form id="playerSearchForm" class="player-search-form"><span>⌕</span><input id="playerSearchInput" type="search" minlength="2" maxlength="24" placeholder="Find players by username…" autocomplete="off"><button class="btn btn-primary" type="submit">Search</button></form>
        <div class="friends-tabs">
          <button data-friends-tab="friends" class="${activeTab==="friends"?"active":""}">Friends <span>${friends.length}</span></button>
          <button data-friends-tab="incoming" class="${activeTab==="incoming"?"active":""}">Incoming <span>${incoming.length}</span></button>
          <button data-friends-tab="outgoing" class="${activeTab==="outgoing"?"active":""}">Sent <span>${outgoing.length}</span></button>
        </div>
      </div>
      <div id="playerSearchResults" class="player-search-results hidden"></div>
      <section class="friends-list-panel"><div class="friends-panel-heading"><div><div class="eyebrow">YOUR COMMUNITY</div><h3>${activeTab==="friends"?"Your friends":activeTab==="incoming"?"Friend requests":"Sent requests"}</h3></div><span>${activeTab==="friends"?friends.length:activeTab==="incoming"?incoming.length:outgoing.length} PLAYERS</span></div><div class="friends-list-rows">${renderRows(activeTab==="friends"?friends:activeTab==="incoming"?incoming:outgoing,activeTab)}</div></section>`;
    host.querySelectorAll("[data-friends-tab]").forEach(button => button.addEventListener("click", () => { activeTab=button.dataset.friendsTab; renderFriendsPage(); }));
    document.getElementById("playerSearchForm").addEventListener("submit", async event => {
      event.preventDefault();
      const term = document.getElementById("playerSearchInput").value.trim();
      const results = document.getElementById("playerSearchResults");
      if (term.length < 2) { toast("Enter at least 2 characters.", "error"); return; }
      results.classList.remove("hidden");
      results.innerHTML = '<div class="friends-empty">Searching players…</div>';
      try {
        const matches = await searchPlayers(term);
        results.innerHTML = `<div class="friends-panel-heading"><div><div class="eyebrow">PLAYER DIRECTORY</div><h3>Search results</h3></div><span>${matches.length} FOUND</span></div>` + (matches.length ? matches.map(({profile,relation}) => {
          const action = relation?.status === "accepted" ? '<span class="friend-status accepted">Friends</span>' :
            relation?.status === "pending" ? (relation.requested_by === auth.user.id ? '<span class="friend-status pending">Request sent</span>' : '<span class="friend-status pending">Sent you a request</span>') :
            `<button class="btn btn-primary btn-small" data-friend-action="add" data-target-id="${profile.id}">Add friend</button>`;
          return friendRow(profile,action);
        }).join("") : '<div class="friends-empty">No players found. Check the username and try again.</div>');
        bindProfileLinks(results);
        results.querySelectorAll('[data-friend-action="add"]').forEach(button => button.addEventListener("click", async () => {
          button.disabled = true;
          try { await sendFriendRequest(button.dataset.targetId); toast("Friend request sent."); await renderFriendsPage(); }
          catch(error) { button.disabled=false; toast(error.message,"error"); }
        }));
      } catch(error) { results.innerHTML = `<div class="friends-empty">${esc(error.message)}</div>`; }
    });
    bindProfileLinks(host);
    bindFriendActions(host);
  } catch(error) {
    host.innerHTML = `<div class="friends-empty">Unable to load friends: ${esc(error.message)}</div>`;
  }
}

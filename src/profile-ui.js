import { supabase } from "./supabase.js";
import { showModal, toast } from "./main.js";
import { getFriendRelation, sendFriendRequest, respondFriendRequest, cancelFriendRequest } from "./services/friends.js";

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, char => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  }[char]));
}
export function avatarMarkup(profile = {}, size = 36) {
  const url = profile?.avatar_url || profile?.provider_avatar_url || "";
  return `<span class="user-avatar" style="--avatar-size:${size}px"><span class="avatar-fallback">?</span>${url ? `<img src="${escapeHtml(url)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}</span>`;
}
export async function getProfile(userId) {
  if (!supabase || !userId) return null;
  const { data, error } = await supabase.from("profiles")
    .select("id,username,avatar_url,provider_avatar_url,banner_url,created_at")
    .eq("id", userId).maybeSingle();
  if (error) throw error;
  return data;
}
function validImageUrl(value, label) {
  if (!value) return true;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    return true;
  } catch {
    toast(`${label} must be a valid HTTP or HTTPS image URL.`, "error");
    return false;
  }
}
export async function openPlayerProfile(userId) {
  if (!supabase || !userId) return;
  try {
    const [{ data: authData }, profile] = await Promise.all([supabase.auth.getUser(), getProfile(userId)]);
    if (!profile) throw new Error("This player profile is unavailable.");
    const ownProfile = authData.user?.id === profile.id;
    const friendRelation = ownProfile ? null : await getFriendRelation(userId);
    const [{ data: chessData, error: chessError }, { data: otherStats, error: otherError }] = await Promise.all([
      supabase.from("player_chess_stats").select("games_played,wins,losses,draws,elo").eq("user_id", userId).maybeSingle(),
      supabase.from("player_game_stats").select("game_type,games_played,wins,losses,draws,elo").eq("user_id", userId)
    ]);
    if (chessError) throw chessError;
    if (otherError) throw otherError;
    const emptyStats = { games_played:0, wins:0, losses:0, draws:0, elo:0 };
    const statsByGame = {
      chess: chessData || emptyStats,
      war: otherStats?.find(row => row.game_type === "war") || emptyStats,
      tictactoe: otherStats?.find(row => row.game_type === "tictactoe") || emptyStats
    };
    const banner = profile.banner_url ? `<img class="player-profile-banner-image" src="${escapeHtml(profile.banner_url)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : "";
    const avatar = avatarMarkup(profile, 116).replace('class="user-avatar"', 'class="user-avatar profile-avatar-large"');
    showModal(`
      <div class="player-profile-page">
        <div class="player-profile-cover">${banner}<div class="player-profile-cover-shade"></div></div>
        <div class="player-profile-main">
          <div class="player-profile-identity">
            ${avatar}
            <div class="player-profile-heading"><h1>${escapeHtml(profile.username || "Player")}</h1></div>
          </div>
          ${!ownProfile ? `<div class="profile-friend-actions">${friendRelation?.status === "accepted" ? '<span class="friend-status accepted">FRIENDS ✓</span>' : friendRelation?.status === "pending" ? (friendRelation.requested_by === authData.user?.id ? '<button class="btn btn-outline" id="profileFriendAction">Request sent · Cancel</button>' : '<button class="btn btn-primary" id="profileFriendAction">Accept friend request</button>') : '<button class="btn btn-primary" id="profileFriendAction">＋ Add friend</button>'}</div>` : ""}
          <div class="player-profile-content">
            <section class="player-profile-stats">
              <div class="eyebrow">PLAYER STATISTICS</div><h2 id="profileStatsTitle">Chess record</h2>
              <div class="profile-game-tabs" role="tablist" aria-label="Game statistics">
                <button class="profile-game-tab active" type="button" data-game-stat="chess">Chess</button>
                <button class="profile-game-tab" type="button" data-game-stat="war">War</button>
                <button class="profile-game-tab" type="button" data-game-stat="tictactoe">Tic-Tac-Toe</button>
              </div>
              <div class="profile-stats-grid" id="profileStatsGrid"></div>
            </section>
            ${ownProfile ? `
              <section class="player-profile-editor">
                <div class="eyebrow">PERSONALIZATION</div><h2>Customize your profile</h2>
                <p>Paste direct image links. PNG, JPG, WEBP and animated GIF links are supported.</p>
                <form id="profileMediaForm" class="form-stack">
                  <div class="field"><label for="profileAvatarUrl">Profile picture URL</label><input id="profileAvatarUrl" type="url" maxlength="2048" placeholder="https://example.com/avatar.gif" value="${escapeHtml(profile.avatar_url || "")}"><small class="profile-field-hint">Leave empty to use your Discord/GitHub picture, or the ? icon.</small></div>
                  <div class="field"><label for="profileBannerUrl">Banner URL</label><input id="profileBannerUrl" type="url" maxlength="2048" placeholder="https://example.com/banner.gif" value="${escapeHtml(profile.banner_url || "")}"><small class="profile-field-hint">Animated GIF banners are supported too.</small></div>
                  <div class="profile-edit-actions"><button class="btn btn-primary" type="submit">Save changes</button><button class="btn btn-outline" type="button" id="resetProfileMedia">Reset images</button></div>
                </form>
              </section>` : ""}
          </div>
        </div>
      </div>
    `, "profile-page-modal");
    const statsGrid = document.getElementById("profileStatsGrid");
    const statsTitle = document.getElementById("profileStatsTitle");
    const gameLabels = { chess:"Chess", war:"War", tictactoe:"Tic-Tac-Toe" };
    function renderGameStats(game) {
      const stats = statsByGame[game] || emptyStats;
      const winRate = stats.games_played ? Math.round(stats.wins / stats.games_played * 100) : 0;
      statsTitle.textContent = gameLabels[game] + " record";
      statsGrid.innerHTML = `
        <div class="profile-stat-card profile-stat-elo"><span class="profile-stat-label">ELO RATING</span><strong>${Number(stats.elo || 0).toLocaleString()}</strong><small>Starting rating: 0</small></div>
        <div class="profile-stat-card"><span class="profile-stat-label">GAMES PLAYED</span><strong>${stats.games_played || 0}</strong></div>
        <div class="profile-stat-card"><span class="profile-stat-label">WINS</span><strong>${stats.wins || 0}</strong></div>
        <div class="profile-stat-card"><span class="profile-stat-label">LOSSES</span><strong>${stats.losses || 0}</strong></div>
        <div class="profile-stat-card"><span class="profile-stat-label">DRAWS</span><strong>${stats.draws || 0}</strong></div>
        <div class="profile-stat-card"><span class="profile-stat-label">WIN RATE</span><strong>${winRate}%</strong></div>`;
      document.querySelectorAll("[data-game-stat]").forEach(button => button.classList.toggle("active", button.dataset.gameStat === game));
    }
    document.querySelectorAll("[data-game-stat]").forEach(button => button.addEventListener("click", () => renderGameStats(button.dataset.gameStat)));
    renderGameStats("chess");
    document.getElementById("modalBackdrop").classList.add("profile-page-backdrop");
    if (!ownProfile && friendRelation?.status !== "accepted") {
      const action = document.getElementById("profileFriendAction");
      action?.addEventListener("click", async () => {
        action.disabled = true;
        try {
          if (!friendRelation) await sendFriendRequest(userId);
          else if (friendRelation.requested_by === authData.user?.id) await cancelFriendRequest(userId);
          else await respondFriendRequest(friendRelation.id, true);
          toast(!friendRelation ? "Friend request sent." : friendRelation.requested_by === authData.user?.id ? "Friend request cancelled." : "Friend request accepted.");
          await openPlayerProfile(userId);
        } catch (error) { action.disabled = false; toast(error.message, "error"); }
      });
    }
    if (ownProfile) {
      document.getElementById("profileMediaForm").onsubmit = async event => {
        event.preventDefault();
        const avatarUrl = document.getElementById("profileAvatarUrl").value.trim();
        const bannerUrl = document.getElementById("profileBannerUrl").value.trim();
        if (!validImageUrl(avatarUrl, "Profile picture") || !validImageUrl(bannerUrl, "Banner")) return;
        const submit = event.currentTarget.querySelector('button[type="submit"]');
        submit.disabled = true;
        const { error } = await supabase.rpc("set_profile_media", { p_avatar_url: avatarUrl || null, p_banner_url: bannerUrl || null });
        submit.disabled = false;
        if (error) { toast(error.message, "error"); return; }
        toast("Profile updated.");
        window.dispatchEvent(new Event("waifuchess:profile-updated"));
        await openPlayerProfile(userId);
      };
      document.getElementById("resetProfileMedia").onclick = async () => {
        const { error } = await supabase.rpc("set_profile_media", { p_avatar_url: null, p_banner_url: null });
        if (error) { toast(error.message, "error"); return; }
        toast("Profile images reset.");
        window.dispatchEvent(new Event("waifuchess:profile-updated"));
        await openPlayerProfile(userId);
      };
    }
  } catch (error) {
    toast(error.message || "Unable to load this profile.", "error");
  }
}

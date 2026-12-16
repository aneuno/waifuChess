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
    const date = profile.created_at
      ? new Intl.DateTimeFormat(undefined, { year:"numeric", month:"long" }).format(new Date(profile.created_at))
      : "Unknown";
    const banner = profile.banner_url ? `<img class="player-profile-banner-image" src="${escapeHtml(profile.banner_url)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : "";
    const avatar = avatarMarkup(profile, 116).replace('class="user-avatar"', 'class="user-avatar profile-avatar-large"');
    showModal(`
      <div class="player-profile-page">
        <div class="player-profile-cover">${banner}<div class="player-profile-cover-shade"></div><div class="player-profile-cover-label"><span class="profile-cover-mark">✦</span> WAIFUCHESS / PLAYER PROFILE</div></div>
        <div class="player-profile-main">
          <div class="player-profile-identity">
            ${avatar}
            <div class="player-profile-heading"><div class="eyebrow">PLAYER PROFILE</div><h1>${escapeHtml(profile.username || "Player")}</h1><div class="profile-member-since">Member since ${escapeHtml(date)}</div><div class="profile-identity-tags"><span><i></i> COMMUNITY MEMBER</span><span>✦ PLAYER CARD</span></div></div>
            ${ownProfile ? '<span class="player-profile-owner-tag">YOUR PROFILE</span>' : ""}
          </div>
          ${!ownProfile ? `<div class="profile-friend-actions">${friendRelation?.status === "accepted" ? '<span class="friend-status accepted">FRIENDS ✓</span>' : friendRelation?.status === "pending" ? (friendRelation.requested_by === authData.user?.id ? '<button class="btn btn-outline" id="profileFriendAction">Request sent · Cancel</button>' : '<button class="btn btn-primary" id="profileFriendAction">Accept friend request</button>') : '<button class="btn btn-primary" id="profileFriendAction">＋ Add friend</button>'}</div>` : ""}
          <div class="player-profile-content">
            <section class="player-profile-about"><div class="eyebrow">OVERVIEW</div><h2>${ownProfile ? "Your space" : "Player profile"}</h2><p>${ownProfile ? "Your profile is your personal space in the WaifuChess community. Make it yours with a custom avatar and banner." : "A closer look at this player in the WaifuChess community."}</p><div class="profile-detail-grid"><div class="profile-detail-item"><span class="profile-detail-icon">◷</span><span class="profile-detail-label">MEMBER SINCE</span><strong>${escapeHtml(date)}</strong></div><div class="profile-detail-item"><span class="profile-detail-icon">♟</span><span class="profile-detail-label">PLAYER ID</span><strong>${escapeHtml(profile.id.slice(0, 8).toUpperCase())}</strong></div><div class="profile-detail-item"><span class="profile-detail-icon">✦</span><span class="profile-detail-label">PROFILE</span><strong>${ownProfile ? "PERSONAL" : "PLAYER"}</strong></div></div></section>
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

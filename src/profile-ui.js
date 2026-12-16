import { supabase } from "./supabase.js";
import { showModal, toast } from "./main.js";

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
  const { data, error } = await supabase
    .from("profiles")
    .select("id,username,avatar_url,provider_avatar_url,created_at")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function openPlayerProfile(userId) {
  if (!supabase || !userId) return;
  try {
    const [{ data: authData }, profile] = await Promise.all([
      supabase.auth.getUser(),
      getProfile(userId)
    ]);
    if (!profile) throw new Error("This player profile is unavailable.");
    const ownProfile = authData.user?.id === profile.id;
    const date = profile.created_at
      ? new Intl.DateTimeFormat(undefined, { year:"numeric", month:"long" }).format(new Date(profile.created_at))
      : "Unknown";
    showModal(`
      <div class="eyebrow">PLAYER PROFILE</div>
      <div class="profile-hero">
        ${avatarMarkup(profile, 104).replace('class="user-avatar"', 'class="user-avatar profile-avatar-large"')}
        <div class="profile-hero-copy"><h2>${escapeHtml(profile.username)}</h2><div class="profile-member-since">Member since ${escapeHtml(date)}</div></div>
      </div>
      ${ownProfile ? `<div class="profile-edit-section"><h3>Profile picture</h3><p>Use a direct image link. Leave it empty to use your Discord or GitHub picture, or the default question mark.</p><form id="profileAvatarForm" class="form-stack"><div class="field"><label for="profileAvatarUrl">Image URL</label><input id="profileAvatarUrl" type="url" maxlength="2048" placeholder="https://example.com/image.png" value="${escapeHtml(profile.avatar_url || "")}"></div><div class="profile-edit-actions"><button class="btn btn-primary" type="submit">Save picture</button><button class="btn btn-outline" type="button" id="resetProfileAvatar">Reset</button></div></form></div>` : ""}
    `, "profile-modal");
    if (ownProfile) {
      document.getElementById("profileAvatarForm").onsubmit = async event => {
        event.preventDefault();
        const value = document.getElementById("profileAvatarUrl").value.trim();
        if (value) {
          let parsed;
          try { parsed = new URL(value); } catch { toast("Enter a valid image URL.", "error"); return; }
          if (!["http:", "https:"].includes(parsed.protocol)) { toast("Image links must start with http:// or https://.", "error"); return; }
        }
        const { error } = await supabase.rpc("set_profile_avatar", { p_avatar_url: value || null });
        if (error) { toast(error.message, "error"); return; }
        toast("Profile picture updated.");
        await openPlayerProfile(userId);
        window.dispatchEvent(new Event("waifuchess:profile-updated"));
      };
      document.getElementById("resetProfileAvatar").onclick = async () => {
        const { error } = await supabase.rpc("set_profile_avatar", { p_avatar_url: null });
        if (error) { toast(error.message, "error"); return; }
        toast("Profile picture reset.");
        await openPlayerProfile(userId);
        window.dispatchEvent(new Event("waifuchess:profile-updated"));
      };
    }
  } catch (error) {
    toast(error.message || "Unable to load this profile.", "error");
  }
}

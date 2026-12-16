import { supabase } from "../supabase.js";
import { showModal, closeModal, toast } from "../main.js";

const USERNAME_PATTERN = /^[a-zA-Z0-9_]{3,20}$/;
const INTERNAL_EMAIL_DOMAIN = "waifuchess.invalid";

function emailForUsername(username) {
  return `${username.trim().toLowerCase()}@${INTERNAL_EMAIL_DOMAIN}`;
}

function authRedirectUrl() {
  return window.location.origin + window.location.pathname;
}

async function signInWithProvider(provider) {
  const { error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo: authRedirectUrl() }
  });
  if (error) throw error;
}

export async function getUser() {
  if (!supabase) return null;

  const { data, error } = await supabase.auth.getUser();
  if (!error) return data.user;

  if (error.name === "AuthSessionMissingError") return null;

  // A deleted Supabase user can leave an old JWT in this browser.
  // Clear only this browser's session so it cannot block the app startup.
  const staleDeletedUser =
    error.status === 403 &&
    /user from sub claim in jwt does not exist/i.test(error.message || "");

  if (staleDeletedUser) {
    await supabase.auth.signOut({ scope: "local" }).catch(() => {});
    return null;
  }

  throw error;
}

export async function initAuth() {
  if (!supabase) return;
  await supabase.auth.getSession();
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

export function openAuthModal(mode = "login") {
  const register = mode === "register";
  showModal(`
    <div class="eyebrow">WAIFUCHESS</div>
    <h2>${register ? "Create your account" : "Welcome back"}</h2>
    <p>${register ? "Choose a username and password, or use a social account." : "Choose how you want to sign in."}</p>
    <div class="form-stack auth-providers">
      <button class="btn btn-outline" type="button" id="discordAuth">Continue with Discord</button>
      <button class="btn btn-outline" type="button" id="githubAuth">Continue with GitHub</button>
    </div>
    <div class="auth-divider"><span>OR</span></div>
    <form id="authForm" class="form-stack">
      <div class="field">
        <label for="username">${register ? "Username" : "Username or email"}</label>
        <input id="username" minlength="3" maxlength="80" autocomplete="username" placeholder="${register ? "Your username" : "Your username"}" required>
      </div>
      <div class="field">
        <label for="password">Password</label>
        <input id="password" type="password" minlength="8" autocomplete="${register ? "new-password" : "current-password"}" required>
      </div>
      <button class="btn btn-primary" type="submit">${register ? "Create account" : "Log in"}</button>
    </form>
    <div class="form-switch">${register ? "Already registered?" : "New here?"} <button class="text-button" id="switchAuth">${register ? "Log in" : "Sign up"}</button></div>
  `);

  document.getElementById("switchAuth").onclick = () => openAuthModal(register ? "login" : "register");
  document.getElementById("discordAuth").onclick = async () => {
    try { await signInWithProvider("discord"); }
    catch (error) { toast(error.message, "error"); }
  };
  document.getElementById("githubAuth").onclick = async () => {
    try { await signInWithProvider("github"); }
    catch (error) { toast(error.message, "error"); }
  };

  document.getElementById("authForm").onsubmit = async event => {
    event.preventDefault();
    const enteredUsername = document.getElementById("username").value.trim();
    const password = document.getElementById("password").value;

    try {
      if (register) {
        if (!USERNAME_PATTERN.test(enteredUsername)) {
          throw new Error("Username must contain 3–20 letters, numbers or underscores.");
        }
        const username = enteredUsername.toLowerCase();
        const { data, error } = await supabase.auth.signUp({
          email: emailForUsername(username),
          password,
          options: { data: { username } }
        });
        if (error) throw error;
        if (!data.session) {
          toast("Account created. Email confirmation must be disabled in Supabase before username sign-in can work.", "error");
          return;
        }
        toast("Welcome to WaifuChess!");
      } else {
        const loginEmail = enteredUsername.includes("@")
          ? enteredUsername
          : emailForUsername(enteredUsername);
        const { error } = await supabase.auth.signInWithPassword({
          email: loginEmail,
          password
        });
        if (error) throw error;
        toast("Successfully signed in!");
      }
      closeModal();
    } catch (error) {
      toast(error.message, "error");
    }
  };
}

import { supabase } from "../supabase.js";
import { showModal, closeModal, toast } from "../main.js";

export async function getUser() {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getUser();
  if (error && error.name !== "AuthSessionMissingError") throw error;
  return data.user;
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
  showModal(`<div class="eyebrow">WAIFUCHESS</div><h2>${register ? "Create your account" : "Welcome back"}</h2><p>${register ? "Join players from around the world." : "Sign in to find your games."}</p><form id="authForm" class="form-stack">${register ? `<div class="field"><label for="username">Username</label><input id="username" minlength="3" maxlength="20" autocomplete="nickname" required></div>` : ""}<div class="field"><label for="email">Email address</label><input id="email" type="email" autocomplete="email" required></div><div class="field"><label for="password">Password</label><input id="password" type="password" minlength="8" autocomplete="${register ? "new-password" : "current-password"}" required></div><button class="btn btn-primary" type="submit">${register ? "Create account" : "Log in"}</button></form><div class="form-switch">${register ? "Already registered?" : "New here?"} <button class="text-button" id="switchAuth">${register ? "Log in" : "Sign up"}</button></div>`);
  document.getElementById("switchAuth").onclick = () => openAuthModal(register ? "login" : "register");
  document.getElementById("authForm").onsubmit = async e => {
    e.preventDefault();
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value;
    try {
      if (register) {
        const username = document.getElementById("username").value.trim();
        const { data, error } = await supabase.auth.signUp({ email, password, options:{ data:{ username } } });
        if (error) throw error;
        if (!data.session) toast("Account created. Check your email to confirm your registration.");
        else toast("Welcome to WaifuChess!");
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        toast("Successfully signed in!");
      }
      closeModal();
    } catch (err) { toast(err.message, "error"); }
  };
}

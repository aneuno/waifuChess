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
  showModal(`<div class="eyebrow">TABLETOP WORLD</div><h2>${register ? "Créer ton compte" : "Bon retour parmi nous"}</h2><p>${register ? "Rejoins des joueurs du monde entier." : "Connecte-toi pour retrouver tes parties."}</p><form id="authForm" class="form-stack">${register ? `<div class="field"><label for="username">Pseudo</label><input id="username" minlength="3" maxlength="20" autocomplete="nickname" required></div>` : ""}<div class="field"><label for="email">Adresse e-mail</label><input id="email" type="email" autocomplete="email" required></div><div class="field"><label for="password">Mot de passe</label><input id="password" type="password" minlength="8" autocomplete="${register ? "new-password" : "current-password"}" required></div><button class="btn btn-primary" type="submit">${register ? "Créer mon compte" : "Se connecter"}</button></form><div class="form-switch">${register ? "Déjà inscrit ?" : "Pas encore de compte ?"} <button class="text-button" id="switchAuth">${register ? "Connexion" : "Inscription"}</button></div>`);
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
        if (!data.session) toast("Compte créé. Vérifie ton e-mail pour confirmer l'inscription.");
        else toast("Bienvenue sur Tabletop World !");
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        toast("Connexion réussie !");
      }
      closeModal();
    } catch (err) { toast(err.message, "error"); }
  };
}

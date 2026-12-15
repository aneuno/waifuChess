// Remplace ces deux valeurs après avoir créé ton projet Supabase.
// Ne place JAMAIS la clé service_role ici : seul le publishable/anon key est autorisé côté navigateur.
export const SUPABASE_URL = "https://YOUR_PROJECT_ID.supabase.co";
export const SUPABASE_ANON_KEY = "YOUR_SUPABASE_ANON_OR_PUBLISHABLE_KEY";
export const isConfigured = !SUPABASE_URL.includes("YOUR_PROJECT_ID") &&
  !SUPABASE_ANON_KEY.includes("YOUR_SUPABASE");

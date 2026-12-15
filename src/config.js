// Remplace ces deux valeurs après avoir créé ton projet Supabase.
// Ne place JAMAIS la clé service_role ici : seul le publishable/anon key est autorisé côté navigateur.
export const SUPABASE_URL = "https://kwwowtxkztgbajprximz.supabase.co/rest/v1/";
export const SUPABASE_ANON_KEY = "sb_publishable_jlgya-R1RHzVQ-2Gg85cqQ_QVvSdO__";
export const isConfigured = !SUPABASE_URL.includes("YOUR_PROJECT_ID") &&
  !SUPABASE_ANON_KEY.includes("YOUR_SUPABASE");

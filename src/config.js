// Remplace ces deux valeurs après avoir créé ton projet Supabase.
// Ne place JAMAIS la clé service_role ici : seul le publishable/anon key est autorisé côté navigateur.
export const SUPABASE_URL = "https://kwwowtxkztgbajprximz.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_jlgya-R1RHzVQ-2Gg85cqQ_QVvSdO__";
export const isConfigured = !SUPABASE_URL.includes("YOUR_PROJECT_ID") &&
  !SUPABASE_ANON_KEY.includes("YOUR_SUPABASE");


// Leave empty until the Cloudflare Worker has been deployed and load-tested.
export const CLOUDFLARE_API_URL = "";

// Leave empty until the Oracle VM game server is deployed behind trusted HTTPS.
export const GAME_SERVER_URL = "";

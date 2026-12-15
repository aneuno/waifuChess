# Configuration Supabase — Tabletop World

Cette étape est indispensable avant d'activer les comptes et les salons.

## A. Projet
1. Va sur https://supabase.com/dashboard et crée un projet.
2. Choisis une région proche de tes premiers joueurs (par exemple Europe).
3. Garde le mot de passe de base de données en lieu sûr.
4. Dans Project Settings > API, récupère :
   - Project URL
   - Publishable key (ou anon key)

## B. Clés côté site
Ouvre `src/config.js` et remplace :
- `https://YOUR_PROJECT_ID.supabase.co`
- `YOUR_SUPABASE_ANON_OR_PUBLISHABLE_KEY`

La clé publishable/anon est prévue pour le navigateur. N'utilise jamais `service_role`.

## C. Base de données
Dans SQL Editor > New query, colle et exécute le contenu complet de `supabase/schema.sql`.

## D. Auth
Dans Authentication > URL Configuration :
- Site URL : URL GitHub Pages exacte.
- Redirect URLs : ajoute aussi `https://TON-PSEUDO.github.io/TON-REPO/**` si nécessaire.

Pour le premier test, tu peux désactiver la confirmation e-mail. Avant le lancement public, active-la et configure l'envoi d'e-mails.

## E. Important
Le morpion en ligne a ses coups validés par SQL. Le serveur refuse volontairement les coups d'échecs en ligne tant que la validation côté serveur par Edge Function n'est pas installée. Ne retire pas ce refus et ne fais pas confiance à un FEN fourni par le navigateur : ce serait une faille de triche.

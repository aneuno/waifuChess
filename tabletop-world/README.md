# Tabletop World

Plateforme web statique de jeux de société, conçue pour GitHub Pages + Supabase.

## Inclus
- Interface responsive sombre/violet.
- Inscription / connexion Supabase Auth.
- Profils publics (pseudo).
- Liste des salons publics en temps réel.
- Création et adhésion aux salons.
- Morpion multijoueur avec validation des coups dans PostgreSQL.
- Bataille locale contre un bot simple.
- Échecs avec plateau interactif et bot aléatoire local.
- Base SQL avec RLS activée et écritures de salon via RPC.

## Important : état réel des jeux
Cette archive est une base fonctionnelle de départ, pas une plateforme prête à accueillir une communauté en production.
- Le RPC SQL fourni valide les coups du morpion et les manches de Bataille de manière serveur.
- Les coups d'échecs en ligne sont volontairement refusés tant que l'Edge Function `chess-action` n'est pas déployée. Le navigateur ne doit jamais pouvoir envoyer un FEN arbitraire au serveur.
- Le mode bot des échecs est un bot aléatoire local, uniquement pour tester l'interface. Il ne constitue pas un adversaire stratégique.
- Le mode Bataille multijoueur est un prototype séquentiel ; il faudra améliorer le protocole de tour et la gestion des égalités avant publication publique.
- Les salons privés sont créés mais l'invitation par code n'est pas encore implémentée.
- Les comptes nécessitent la configuration de Supabase décrite ci-dessous.

Ne mets jamais la clé `service_role` dans `src/config.js`, dans GitHub ou dans le navigateur. Seule la clé anon/publishable est publique et protégée par les politiques RLS.

## 1. Créer Supabase
1. Crée un projet sur https://supabase.com/.
2. Dans Project Settings > API, copie Project URL et la clé publishable (ou anon legacy).
3. Remplace les deux valeurs dans `src/config.js`.
4. Dans SQL Editor, exécute entièrement `supabase/schema.sql`.
5. Dans Authentication > URL Configuration, ajoute l'URL de ton site GitHub Pages dans Site URL et Redirect URLs, par exemple `https://TON-PSEUDO.github.io/TON-REPO/`.
6. Pour tester facilement, tu peux désactiver temporairement la confirmation e-mail dans Authentication > Providers > Email. Pour un vrai lancement, garde la confirmation activée et configure un SMTP fiable.

## 2. Déployer GitHub Pages
1. Crée un dépôt GitHub nommé `tabletop-world`.
2. Envoie tous les fichiers de ce dossier à la racine du dépôt.
3. Dans Settings > Pages, choisis Deploy from a branch, branche `main`, dossier `/ (root)`.
4. Attends la publication et ouvre l'URL fournie.
5. Ajoute exactement cette URL dans Supabase > Authentication > URL Configuration.

Le projet utilise des modules ES et des imports CDN : il n'a pas besoin de compilation ni de `npm install`.

## 3. Test local
Un serveur HTTP local est nécessaire (ne pas ouvrir index.html en file://).
Avec Python :
```powershell
cd chemin\vers\tabletop-world
py -m http.server 8080
```
Puis ouvre http://localhost:8080.

## 4. Limites du plan Supabase gratuit
Les quotas, règles de pause, limites Realtime et conditions du plan gratuit peuvent changer. Vérifie les limites actuelles dans https://supabase.com/pricing avant d'ouvrir le site au public. Le plan gratuit peut mettre en pause les projets peu actifs. GitHub Pages héberge le frontend uniquement ; les fonctions serveur doivent être fournies par Supabase Edge Functions ou un serveur externe.

## Sécurité avant lancement public
- Active RLS sur toutes les nouvelles tables.
- Vérifie les fonctions RPC et les droits d'exécution.
- Ajoute une Edge Function pour valider tous les coups d'échecs avec chess.js côté serveur.
- Ajoute une gestion robuste des abandons, reconnexions, égalités et délais.
- Ajoute une politique de confidentialité et des conditions d'utilisation.
- Teste avec plusieurs comptes et navigateurs.

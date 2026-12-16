# WaifuChess persistent game server

## Architecture

- GitHub Pages continues hosting the static frontend.
- Supabase Auth continues handling username/password and OAuth sessions.
- Supabase Postgres continues storing profiles, friendships, cosmetic inventory, gems and gacha history.
- This Node.js server handles chess rooms, WebSocket transport, server-side move validation and room state.
- SQLite runs on the VM's persistent disk in WAL mode. Every accepted move is committed locally, without consuming Supabase, Cloudflare D1 or Durable Objects write quotas.
- The game server validates the Supabase access token once per HTTP request or WebSocket connection. Moves themselves are handled locally and do not call Supabase.

## Capacity target

1,000 players playing 20 games each per day is approximately 10,000 actual two-player games per day. At 40–80 plies per game, that is approximately 400,000–800,000 moves per day.

A persistent VM can handle those writes locally without a 100,000-rows-per-day serverless storage quota. This is an architectural fit, not a performance guarantee: load testing is still required on the actual VM size.

## Local test

From the repository root:

    cd server
    Copy-Item .env.example .env
    notepad .env
    npm install
    npm run check
    npm start

Set SUPABASE_ANON_KEY to the existing public publishable/anon key. Set SUPABASE_SERVICE_ROLE_KEY to the private service-role key only in the VM's server-side .env file; it is used only to read opponents' equipped cosmetic IDs. Never commit it, put it in frontend files, or send it in chat. Without it, chess still works but opponent skins will not load. For a local Windows test, change DATABASE_PATH in .env to ./data/waifuchess.sqlite.

## Oracle Cloud Always Free deployment

Oracle's current Always Free allocation includes up to 2 OCPUs, 12 GB RAM and 10 TB/month outbound transfer in the home region. It is not guaranteed that an A1 host will be available immediately. Oracle may reclaim an Always Free instance if, over a seven-day period, CPU p95, network utilization and (for A1) memory utilization are all below 20%. Review the official policy before relying on it:
https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

Create an Always Free Ampere A1 VM (2 OCPU / 12 GB) with Ubuntu 24.04 or Oracle Linux. Open inbound TCP ports 80 and 443 in both the OCI security list/network security group and the VM firewall. Keep SSH restricted to your own IP.

Install Docker Engine and Docker Compose on the VM, clone this repository, then:

    cd waifuChess/server
    cp .env.example .env
    nano .env
    docker compose up -d --build

The container listens only on 127.0.0.1:3000. Install Nginx and Certbot on the VM. Stop Nginx temporarily and request a trusted IP-address certificate (Certbot 5.4+):

    sudo snap install certbot --classic
    sudo systemctl stop nginx
    sudo certbot certonly --standalone --preferred-profile shortlived --ip-address YOUR_VM_PUBLIC_IP
    sudo systemctl start nginx

Copy server/nginx/waifuchess.conf to /etc/nginx/sites-available/waifuchess, replace YOUR_VM_PUBLIC_IP in the file, enable it, then test and reload:

    sudo ln -s /etc/nginx/sites-available/waifuchess /etc/nginx/sites-enabled/waifuchess
    sudo nginx -t
    sudo systemctl reload nginx

Configure automatic certificate renewal. Create executable scripts in /etc/letsencrypt/renewal-hooks/pre and /etc/letsencrypt/renewal-hooks/post to stop and start Nginx while Certbot's standalone HTTP-01 challenge runs. Add a deploy hook to reload Nginx after renewal. The IP certificates are valid for 160 hours, so automated renewal is essential:
https://letsencrypt.org/2026/01/15/6day-and-ip-address-general-availability
https://letsencrypt.org/2026/03/11/shorter-certs-certbot

After HTTPS is working, set GAME_SERVER_URL in src/config.js to https://YOUR_VM_PUBLIC_IP. The browser adapter automatically uses wss:// for chess sockets.

## Important deployment boundary

The Cloudflare Durable Objects prototype in ../cloudflare is not the selected high-volume backend. Its Free tier has a 100,000 rows-written/day ceiling; persisting every move would exceed that in the 1,000-player example. Do not enable both backends for the same chess rooms.

## Data and rollback

- Existing Supabase accounts, profiles, friendships and cosmetic data are untouched.
- The server's SQLite file is stored in server/data/waifuchess.sqlite; back it up regularly.
- Keep GAME_SERVER_URL empty until the VM is reachable over HTTPS and the health endpoint passes.
- Do not delete Supabase tables or Edge Functions during this migration.

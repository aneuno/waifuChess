-- Replace summon banners with URL-based cosmetic catalogs.
create table if not exists public.chess_piece_skins (
  id text primary key,
  name text not null,
  image_url text not null check (image_url ~ '^https://'),
  piece_type text not null default 'all' check (piece_type in ('all','k','q','r','b','n','p')),
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.card_appearances (
  id text primary key,
  name text not null,
  image_url text not null check (image_url ~ '^https://'),
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.chess_piece_skins enable row level security;
alter table public.card_appearances enable row level security;
drop policy if exists "chess piece skins readable" on public.chess_piece_skins;
create policy "chess piece skins readable" on public.chess_piece_skins for select to anon, authenticated using (enabled);
drop policy if exists "card appearances readable" on public.card_appearances;
create policy "card appearances readable" on public.card_appearances for select to anon, authenticated using (enabled);
revoke insert,update,delete on public.chess_piece_skins,public.card_appearances from anon,authenticated;
grant select on public.chess_piece_skins,public.card_appearances to anon, authenticated;
insert into public.chess_piece_skins(id,name,image_url,piece_type,enabled)
values ('first-character','First Character','https://i.pinimg.com/736x/b8/12/f8/b812f8da4667fbc24235b6e5b73a977b.jpg','all',true)
on conflict(id) do update set name=excluded.name,image_url=excluded.image_url,piece_type=excluded.piece_type,enabled=true;
update public.summon_banners set enabled=false;

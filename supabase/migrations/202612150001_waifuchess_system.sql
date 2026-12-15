-- WaifuChess upgrade: collectible waifus, cosmetics, cards, gems and secure chess commits.
-- Run once in Supabase SQL Editor. Existing profiles, accounts, rooms and room memberships are preserved.

create extension if not exists pgcrypto;

alter table public.profiles
  add column if not exists gems bigint not null default 1000;
alter table public.profiles
  drop constraint if exists profiles_gems_nonnegative;
alter table public.profiles
  add constraint profiles_gems_nonnegative check (gems >= 0);

create table if not exists public.waifu_catalog (
  id text primary key,
  name text not null,
  rarity text not null check (rarity in ('R','SR','SSR','UR')),
  image_url text,
  description text not null default '',
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.waifu_catalog add column if not exists description text not null default '';

create table if not exists public.skin_catalog (
  id text primary key,
  character_id text not null references public.waifu_catalog(id) on delete cascade,
  name text not null,
  rarity text not null check (rarity in ('R','SR','SSR','UR')),
  image_url text,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.card_catalog (
  id text primary key,
  character_id text not null references public.waifu_catalog(id) on delete cascade,
  name text not null,
  rarity text not null check (rarity in ('R','SR','SSR','UR')),
  image_url text,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.player_inventory (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  item_type text not null check (item_type in ('waifu','skin','card')),
  item_id text not null,
  quantity integer not null default 1 check (quantity > 0),
  acquired_at timestamptz not null default now(),
  unique(user_id,item_type,item_id)
);
create table if not exists public.player_equipment (
  user_id uuid not null references auth.users(id) on delete cascade,
  character_id text not null references public.waifu_catalog(id) on delete cascade,
  skin_id text not null references public.skin_catalog(id) on delete cascade,
  equipped_at timestamptz not null default now(),
  primary key(user_id,character_id)
);
create table if not exists public.summon_banners (
  banner_type text primary key check (banner_type in ('waifu','skin','card')),
  cost integer not null check (cost > 0),
  enabled boolean not null default true
);
create table if not exists public.summon_rates (
  banner_type text not null references public.summon_banners(banner_type) on delete cascade,
  rarity text not null check (rarity in ('R','SR','SSR','UR')),
  rate numeric(5,2) not null check (rate >= 0 and rate <= 100),
  primary key(banner_type,rarity)
);
create table if not exists public.summon_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  banner_type text not null check (banner_type in ('waifu','skin','card')),
  item_type text not null check (item_type in ('waifu','skin','card')),
  item_id text not null,
  rarity text not null check (rarity in ('R','SR','SSR','UR')),
  duplicate boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.summon_history add column if not exists duplicate boolean not null default false;

insert into public.summon_banners(banner_type,cost) values
 ('waifu',160),('skin',120),('card',100)
on conflict (banner_type) do nothing;
insert into public.summon_rates(banner_type,rarity,rate)
select b.banner_type,r.rarity,r.rate
from (values ('waifu'),('skin'),('card')) as b(banner_type)
cross join (values ('R',60.00),('SR',30.00),('SSR',9.00),('UR',1.00)) as r(rarity,rate)
on conflict (banner_type,rarity) do nothing;

alter table public.waifu_catalog enable row level security;
alter table public.skin_catalog enable row level security;
alter table public.card_catalog enable row level security;
alter table public.player_inventory enable row level security;
alter table public.player_equipment enable row level security;
alter table public.summon_banners enable row level security;
alter table public.summon_rates enable row level security;
alter table public.summon_history enable row level security;

drop policy if exists "waifu catalog public read" on public.waifu_catalog;
create policy "waifu catalog public read" on public.waifu_catalog for select to authenticated using (enabled);
drop policy if exists "skin catalog public read" on public.skin_catalog;
create policy "skin catalog public read" on public.skin_catalog for select to authenticated using (enabled);
drop policy if exists "card catalog public read" on public.card_catalog;
create policy "card catalog public read" on public.card_catalog for select to authenticated using (enabled);
drop policy if exists "inventory owner read" on public.player_inventory;
create policy "inventory owner read" on public.player_inventory for select to authenticated using (user_id=auth.uid());
drop policy if exists "equipment owner read" on public.player_equipment;
create policy "equipment owner read" on public.player_equipment for select to authenticated using (user_id=auth.uid());
drop policy if exists "summon banners read" on public.summon_banners;
create policy "summon banners read" on public.summon_banners for select to authenticated using (enabled);
drop policy if exists "summon rates read" on public.summon_rates;
create policy "summon rates read" on public.summon_rates for select to authenticated using (true);
drop policy if exists "summon history owner read" on public.summon_history;
create policy "summon history owner read" on public.summon_history for select to authenticated using (user_id=auth.uid());

revoke insert,update,delete on public.player_inventory,public.player_equipment,public.summon_history,public.summon_banners,public.summon_rates from anon,authenticated;
revoke insert,update,delete on public.waifu_catalog,public.skin_catalog,public.card_catalog from anon,authenticated;
grant select on public.waifu_catalog,public.skin_catalog,public.card_catalog,public.player_inventory,public.player_equipment,public.summon_banners,public.summon_rates,public.summon_history to authenticated;

create or replace function public.perform_summon(p_banner_type text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_cost integer;
  v_balance bigint;
  v_roll numeric;
  v_cursor numeric := 0;
  v_rarity text;
  v_item_id text;
  v_item_type text := p_banner_type;
  v_quantity integer;
  v_duplicate boolean;
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  if p_banner_type not in ('waifu','skin','card') then raise exception 'Invalid banner.'; end if;

  select cost into v_cost from public.summon_banners
  where banner_type=p_banner_type and enabled=true;
  if not found then raise exception 'This banner is unavailable.'; end if;

  select gems into v_balance from public.profiles where id=v_uid for update;
  if not found then raise exception 'Player profile not found.'; end if;
  if v_balance < v_cost then raise exception 'Not enough gems.'; end if;

  if (select coalesce(sum(rate),0) from public.summon_rates where banner_type=p_banner_type) <> 100 then
    raise exception 'Summon rates must total exactly 100 percent.';
  end if;

  v_roll := random()*100;
  for v_rarity in
    select rarity from public.summon_rates
    where banner_type=p_banner_type order by case rarity when 'R' then 1 when 'SR' then 2 when 'SSR' then 3 else 4 end
  loop
    select v_cursor + rate into v_cursor
    from public.summon_rates where banner_type=p_banner_type and rarity=v_rarity;
    if v_roll < v_cursor then exit; end if;
    v_rarity := null;
  end loop;
  if v_rarity is null then raise exception 'Could not determine summon rarity.'; end if;

  if p_banner_type='waifu' then
    select id into v_item_id from public.waifu_catalog where enabled and rarity=v_rarity order by random() limit 1;
  elsif p_banner_type='skin' then
    select id into v_item_id from public.skin_catalog where enabled and rarity=v_rarity order by random() limit 1;
  else
    select id into v_item_id from public.card_catalog where enabled and rarity=v_rarity order by random() limit 1;
  end if;
  if v_item_id is null then raise exception 'No enabled item exists for rarity % on this banner yet.',v_rarity; end if;

  insert into public.player_inventory(user_id,item_type,item_id,quantity)
  values(v_uid,v_item_type,v_item_id,1)
  on conflict(user_id,item_type,item_id)
  do update set quantity=public.player_inventory.quantity+1
  returning quantity into v_quantity;
  v_duplicate := v_quantity > 1;

  update public.profiles set gems=gems-v_cost where id=v_uid returning gems into v_balance;
  insert into public.summon_history(user_id,banner_type,item_type,item_id,rarity,duplicate)
  values(v_uid,p_banner_type,v_item_type,v_item_id,v_rarity,v_duplicate);

  return jsonb_build_object('item_type',v_item_type,'item_id',v_item_id,'rarity',v_rarity,
    'duplicate',v_duplicate,'quantity',v_quantity,'gems_remaining',v_balance);
end;
$$;

create or replace function public.equip_skin(p_character_id text,p_skin_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  if not exists(select 1 from public.player_inventory where user_id=v_uid and item_type='waifu' and item_id=p_character_id) then
    raise exception 'You do not own this character.';
  end if;
  if not exists(select 1 from public.player_inventory where user_id=v_uid and item_type='skin' and item_id=p_skin_id) then
    raise exception 'You do not own this skin.';
  end if;
  if not exists(select 1 from public.skin_catalog where id=p_skin_id and character_id=p_character_id and enabled) then
    raise exception 'This skin does not belong to this character.';
  end if;
  insert into public.player_equipment(user_id,character_id,skin_id)
  values(v_uid,p_character_id,p_skin_id)
  on conflict(user_id,character_id) do update set skin_id=excluded.skin_id,equipped_at=now();
  return jsonb_build_object('success',true,'character_id',p_character_id,'skin_id',p_skin_id);
end;
$$;

revoke all on function public.perform_summon(text) from public,anon;
revoke all on function public.equip_skin(text,text) from public,anon;
grant execute on function public.perform_summon(text) to authenticated;
grant execute on function public.equip_skin(text,text) to authenticated;

-- Only the Edge Function service key may commit a chess move after validating it with chess.js.
create or replace function public.commit_chess_move(
  p_user_id uuid,p_room_id uuid,p_expected_version bigint,p_fen text,p_move jsonb,p_is_over boolean
)
returns public.game_states
language plpgsql
security definer
set search_path = ''
as $$
declare r public.rooms; gs public.game_states; v_seat integer; v_turn text;
begin
  if p_user_id is null then raise exception 'Missing player identity.'; end if;
  select * into r from public.rooms where id=p_room_id for update;
  if not found or r.game_type<>'chess' or r.status not in ('waiting','playing') then
    raise exception 'Chess room is unavailable.';
  end if;
  select seat into v_seat from public.room_players where room_id=p_room_id and user_id=p_user_id;
  if v_seat is null then raise exception 'You are not a member of this room.'; end if;
  select * into gs from public.game_states where room_id=p_room_id for update;
  if gs.version<>p_expected_version then raise exception 'Position changed. Refresh the board and retry.'; end if;
  if p_fen !~ '^[rnbqkpRNBQKP1-8/]+ [wb] ' then raise exception 'Invalid chess position.'; end if;
  v_turn := split_part(p_fen,' ',2);
  if (v_turn='b' and v_seat<>0) or (v_turn='w' and v_seat<>1) then
    raise exception 'Move does not match the player turn.';
  end if;
  update public.game_states set state=jsonb_build_object('fen',p_fen,'last_move',p_move),
    version=version+1,updated_at=now()
  where room_id=p_room_id returning * into gs;
  if p_is_over then update public.rooms set status='finished' where id=p_room_id;
  else update public.rooms set status='playing' where id=p_room_id; end if;
  return gs;
end;
$$;
revoke all on function public.commit_chess_move(uuid,uuid,bigint,text,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.commit_chess_move(uuid,uuid,bigint,text,jsonb,boolean) to service_role;


-- Safe room_players RLS helper. This avoids recursive policy evaluation.
create or replace function public.is_room_member(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.room_players rp
    where rp.room_id=p_room_id and rp.user_id=auth.uid()
  );
$$;
revoke all on function public.is_room_member(uuid) from public,anon;
grant execute on function public.is_room_member(uuid) to authenticated;
drop policy if exists "room participants readable" on public.room_players;
drop policy if exists "room_players_select_room_members_safe" on public.room_players;
create policy "room_players_select_room_members_safe"
on public.room_players for select to authenticated
using (user_id=auth.uid() or public.is_room_member(room_id));

-- Gems must never be writable directly from a browser session.
revoke update on public.profiles from anon,authenticated;
grant select on public.profiles to authenticated;

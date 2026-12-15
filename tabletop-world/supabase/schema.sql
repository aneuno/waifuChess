-- TABLETOP WORLD — Supabase schema
-- Execute this entire file in Supabase Dashboard > SQL Editor.
-- IMPORTANT: RLS is enabled. Never expose a service_role key in the browser.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (char_length(username) between 3 and 20),
  created_at timestamptz not null default now()
);

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  game_type text not null check (game_type in ('chess','war','tictactoe')),
  host_id uuid not null references public.profiles(id),
  is_private boolean not null default false,
  status text not null default 'waiting' check (status in ('waiting','playing','finished')),
  max_players int not null default 2 check (max_players = 2),
  created_at timestamptz not null default now()
);

create table if not exists public.room_players (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  seat int not null check (seat in (0,1)),
  joined_at timestamptz not null default now(),
  primary key(room_id,user_id),
  unique(room_id,seat)
);

create table if not exists public.game_states (
  room_id uuid primary key references public.rooms(id) on delete cascade,
  state jsonb not null,
  version bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- Create profile automatically after signup. Username is validated and falls back to email prefix.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$
declare desired text;
begin
  desired := coalesce(new.raw_user_meta_data->>'username', split_part(new.email,'@',1), 'player');
  desired := regexp_replace(lower(desired), '[^a-z0-9_]', '', 'g');
  if char_length(desired) < 3 then desired := 'player_' || substr(new.id::text,1,6); end if;
  desired := substr(desired,1,20);
  if exists(select 1 from public.profiles where username=desired) then
    desired := substr(desired,1,13) || '_' || substr(new.id::text,1,6);
  end if;
  insert into public.profiles(id,username) values(new.id,desired);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.room_players enable row level security;
alter table public.game_states enable row level security;

-- Profiles: authenticated users can read public usernames; only owner can edit own row.
create policy "profiles readable by authenticated" on public.profiles for select to authenticated using (true);
create policy "profile owner update" on public.profiles for update to authenticated using (auth.uid()=id) with check (auth.uid()=id);

-- Public room metadata can be listed by authenticated users; private rooms are hidden from list.
create policy "public waiting rooms readable" on public.rooms for select to authenticated using (is_private=false or host_id=auth.uid() or exists(select 1 from public.room_players rp where rp.room_id=id and rp.user_id=auth.uid()));
create policy "room participants readable" on public.room_players for select to authenticated using (
  user_id=auth.uid() or exists(select 1 from public.room_players mine where mine.room_id=room_id and mine.user_id=auth.uid())
);
create policy "game state participants read" on public.game_states for select to authenticated using (
  exists(select 1 from public.room_players rp where rp.room_id=game_states.room_id and rp.user_id=auth.uid())
);

-- No direct client INSERT/UPDATE/DELETE policies on rooms, players or game_states.
-- All writes go through the security-definer RPC functions below.

create or replace function public.create_game_room(p_name text, p_game_type text, p_is_private boolean default false, p_max_players int default 2)
returns public.rooms language plpgsql security definer set search_path=public
as $$
declare uid uuid := auth.uid(); r public.rooms; initial_state jsonb;
begin
  if uid is null then raise exception 'Connexion requise.'; end if;
  if p_game_type not in ('chess','war','tictactoe') then raise exception 'Jeu invalide.'; end if;
  if p_max_players <> 2 then raise exception 'Nombre de joueurs invalide.'; end if;
  if char_length(trim(p_name)) not between 1 and 40 then raise exception 'Nom de salon invalide.'; end if;
  insert into public.rooms(name,game_type,host_id,is_private,max_players)
  values(trim(p_name),p_game_type,uid,p_is_private,2) returning * into r;
  insert into public.room_players(room_id,user_id,seat) values(r.id,uid,0);
  initial_state := case
    when p_game_type='chess' then jsonb_build_object('fen','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
    when p_game_type='tictactoe' then jsonb_build_object('board',jsonb_build_array(null,null,null,null,null,null,null,null,null),'turn',0)
    else jsonb_build_object('decks',jsonb_build_array(to_jsonb(array(select generate_series(0,25))),to_jsonb(array(select generate_series(26,51)))),'round',0,'last',null)
  end;
  insert into public.game_states(room_id,state) values(r.id,initial_state);
  return r;
end;
$$;

create or replace function public.join_game_room(p_room_id uuid)
returns public.rooms language plpgsql security definer set search_path=public
as $$
declare uid uuid := auth.uid(); r public.rooms; next_seat int;
begin
  if uid is null then raise exception 'Connexion requise.'; end if;
  select * into r from public.rooms where id=p_room_id for update;
  if not found then raise exception 'Salon introuvable.'; end if;
  if r.status <> 'waiting' then raise exception 'Cette partie a déjà commencé.'; end if;
  if r.is_private and not exists(select 1 from public.room_players where room_id=r.id and user_id=uid) then
    raise exception 'Ce salon est privé. Il faut un système de code d’invitation.';
  end if;
  if exists(select 1 from public.room_players where room_id=r.id and user_id=uid) then return r; end if;
  select coalesce(max(seat)+1,0) into next_seat from public.room_players where room_id=r.id;
  if next_seat >= r.max_players then raise exception 'Salon complet.'; end if;
  insert into public.room_players(room_id,user_id,seat) values(r.id,uid,next_seat);
  update public.rooms set status='playing' where id=r.id;
  return r;
end;
$$;

create or replace function public.submit_game_action(p_room_id uuid, p_action jsonb)
returns public.game_states language plpgsql security definer set search_path=public
as $$
declare uid uuid := auth.uid(); r public.rooms; gs public.game_states; seat int; s jsonb; idx int; board jsonb; turn_no int; deck0 int[]; deck1 int[]; a int; b int;
begin
  if uid is null then raise exception 'Connexion requise.'; end if;
  select * into r from public.rooms where id=p_room_id for update;
  if not found or r.status <> 'playing' then raise exception 'Partie indisponible.'; end if;
  select rp.seat into seat from public.room_players rp where rp.room_id=p_room_id and rp.user_id=uid;
  if seat is null then raise exception 'Tu ne participes pas à cette partie.'; end if;
  select * into gs from public.game_states where room_id=p_room_id for update;
  s := gs.state;

  if r.game_type='tictactoe' and p_action->>'type'='tic_move' then
    idx := (p_action->>'index')::int;
    if idx < 0 or idx > 8 then raise exception 'Case invalide.'; end if;
    turn_no := (s->>'turn')::int;
    if seat <> turn_no then raise exception 'Ce n’est pas ton tour.'; end if;
    board := s->'board';
    if board->idx <> 'null'::jsonb then raise exception 'Cette case est occupée.'; end if;
    board := jsonb_set(board,array[idx::text],to_jsonb(case when seat=0 then 'X' else 'O' end));
    s := jsonb_build_object('board',board,'turn',1-turn_no);
  elsif r.game_type='chess' and p_action->>'type'='chess_move' then
    -- Server checks turn and basic piece ownership/geometry in a full deployment via Edge Function.
    -- This RPC deliberately rejects direct FEN writes: do not trust a browser-supplied board state.
    raise exception 'Les coups d’échecs doivent être validés par la fonction Edge Function chess-action. Configure-la avant d’activer les salons d’échecs.';
  elsif r.game_type='war' and p_action->>'type'='war_draw' then
    deck0 := array(select jsonb_array_elements_text(s->'decks'->0)::int);
    deck1 := array(select jsonb_array_elements_text(s->'decks'->1)::int);
    if seat=0 then
      if coalesce(array_length(deck0,1),0)=0 or coalesce(array_length(deck1,1),0)=0 then raise exception 'Partie terminée.'; end if;
      a:=deck0[1]; b:=deck1[1];
      deck0:=deck0[2:array_length(deck0,1)]; deck1:=deck1[2:array_length(deck1,1)];
      if a>b then deck0:=array_append(array_append(deck0,a),b); elsif b>a then deck1:=array_append(array_append(deck1,b),a); end if;
      s:=jsonb_build_object('decks',jsonb_build_array(to_jsonb(deck0),to_jsonb(deck1)),'round',coalesce((s->>'round')::int,0)+1,'last',jsonb_build_array(a,b));
    else
      raise exception 'Seul le joueur actif peut tirer une manche.';
    end if;
  else
    raise exception 'Action non autorisée.';
  end if;
  update public.game_states set state=s,version=version+1,updated_at=now() where room_id=p_room_id returning * into gs;
  return gs;
end;
$$;

grant execute on function public.create_game_room(text,text,boolean,int) to authenticated;
grant execute on function public.join_game_room(uuid) to authenticated;
grant execute on function public.submit_game_action(uuid,jsonb) to authenticated;

-- Enable realtime updates for game states and rooms.
do $$ begin
  alter publication supabase_realtime add table public.rooms;
exception when duplicate_object then null;
when undefined_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.game_states;
exception when duplicate_object then null;
when undefined_object then null;
end $$;

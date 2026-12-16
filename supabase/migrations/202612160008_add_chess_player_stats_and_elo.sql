create table if not exists public.player_chess_stats (
  user_id uuid primary key references auth.users(id) on delete cascade,
  games_played integer not null default 0 check (games_played >= 0),
  wins integer not null default 0 check (wins >= 0),
  losses integer not null default 0 check (losses >= 0),
  draws integer not null default 0 check (draws >= 0),
  elo integer not null default 1200 check (elo >= 0),
  updated_at timestamptz not null default now(),
  constraint player_chess_stats_record_consistent check (games_played = wins + losses + draws)
);

create table if not exists public.chess_match_results (
  room_id uuid primary key,
  white_player_id uuid not null references auth.users(id) on delete cascade,
  black_player_id uuid not null references auth.users(id) on delete cascade,
  winner_id uuid references auth.users(id) on delete cascade,
  is_draw boolean not null,
  finished_at timestamptz not null default now(),
  constraint chess_match_result_outcome check (
    (is_draw and winner_id is null) or
    (not is_draw and winner_id in (white_player_id, black_player_id))
  )
);

alter table public.player_chess_stats enable row level security;
drop policy if exists "Chess stats are publicly readable to players" on public.player_chess_stats;
create policy "Chess stats are publicly readable to players"
  on public.player_chess_stats for select to authenticated using (true);

revoke all on public.player_chess_stats from anon, authenticated;
grant select on public.player_chess_stats to authenticated;
revoke all on public.chess_match_results from anon, authenticated, public;

create or replace function public.commit_chess_move(
  p_user_id uuid, p_room_id uuid, p_expected_version bigint, p_fen text,
  p_move jsonb, p_is_over boolean, p_is_draw boolean
)
returns public.game_states
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.rooms;
  gs public.game_states;
  v_seat integer;
  v_white_seat integer;
  v_turn text;
  v_first_hex text;
  v_white_id uuid;
  v_black_id uuid;
  v_winner_id uuid;
  v_recorded_room uuid;
  v_white_elo integer;
  v_black_elo integer;
  v_white_expected numeric;
  v_white_score numeric;
  v_white_delta integer;
begin
  if p_user_id is null then raise exception 'Missing player identity.'; end if;
  select * into r from public.rooms where id = p_room_id for update;
  if not found or r.game_type <> 'chess' or r.status not in ('waiting','playing') then
    raise exception 'Chess room is unavailable.';
  end if;
  select seat into v_seat from public.room_players
  where room_id = p_room_id and user_id = p_user_id;
  if v_seat is null then raise exception 'You are not a member of this room.'; end if;

  v_first_hex := lower(substr(replace(p_room_id::text, '-', ''), 1, 1));
  v_white_seat := case
    when v_first_hex in ('0','2','4','6','8','a','c','e') then 0
    else 1
  end;

  select * into gs from public.game_states where room_id = p_room_id for update;
  if gs.version <> p_expected_version then
    raise exception 'Position changed. Refresh the board and retry.';
  end if;
  if p_fen !~ '^[rnbqkpRNBQKP1-8/]+ [wb] ' then raise exception 'Invalid chess position.'; end if;

  v_turn := split_part(p_fen, ' ', 2);
  if (v_turn = 'b' and v_seat <> v_white_seat)
     or (v_turn = 'w' and v_seat = v_white_seat) then
    raise exception 'Move does not match the player turn.';
  end if;

  update public.game_states
  set state = jsonb_build_object('fen', p_fen, 'last_move', p_move),
      version = version + 1, updated_at = now()
  where room_id = p_room_id returning * into gs;

  if p_is_over then
    update public.rooms set status = 'finished' where id = p_room_id;
    select user_id into v_white_id from public.room_players
    where room_id = p_room_id and seat = v_white_seat;
    select user_id into v_black_id from public.room_players
    where room_id = p_room_id and seat <> v_white_seat;
    if v_white_id is null or v_black_id is null then
      raise exception 'Both chess players must be present to record the result.';
    end if;
    if not p_is_draw then
      v_winner_id := case when v_turn = 'w' then v_black_id else v_white_id end;
    end if;

    insert into public.chess_match_results(room_id, white_player_id, black_player_id, winner_id, is_draw)
    values (p_room_id, v_white_id, v_black_id, v_winner_id, p_is_draw)
    on conflict (room_id) do nothing returning room_id into v_recorded_room;

    if v_recorded_room is not null then
      insert into public.player_chess_stats(user_id) values (v_white_id), (v_black_id)
      on conflict (user_id) do nothing;
      perform 1 from public.player_chess_stats
      where user_id in (v_white_id, v_black_id) order by user_id for update;
      select elo into v_white_elo from public.player_chess_stats where user_id = v_white_id;
      select elo into v_black_elo from public.player_chess_stats where user_id = v_black_id;

      v_white_expected := 1 / (1 + power(10::numeric, (v_black_elo - v_white_elo)::numeric / 400));
      v_white_score := case when p_is_draw then 0.5 when v_winner_id = v_white_id then 1 else 0 end;
      v_white_delta := round(32 * (v_white_score - v_white_expected))::integer;

      update public.player_chess_stats
      set games_played = games_played + 1,
          wins = wins + case when v_white_score = 1 then 1 else 0 end,
          losses = losses + case when v_white_score = 0 then 1 else 0 end,
          draws = draws + case when p_is_draw then 1 else 0 end,
          elo = greatest(0, elo + v_white_delta), updated_at = now()
      where user_id = v_white_id;

      update public.player_chess_stats
      set games_played = games_played + 1,
          wins = wins + case when v_white_score = 0 then 1 else 0 end,
          losses = losses + case when v_white_score = 1 then 1 else 0 end,
          draws = draws + case when p_is_draw then 1 else 0 end,
          elo = greatest(0, elo - v_white_delta), updated_at = now()
      where user_id = v_black_id;
    end if;
  else
    update public.rooms set status = 'playing' where id = p_room_id;
  end if;
  return gs;
end;
$$;

revoke all on function public.commit_chess_move(uuid,uuid,bigint,text,jsonb,boolean,boolean)
  from public, anon, authenticated;
grant execute on function public.commit_chess_move(uuid,uuid,bigint,text,jsonb,boolean,boolean)
  to service_role;

-- Room presence: normal exits are immediate; crashed/closed tabs expire after 90 seconds.
create extension if not exists pg_cron with schema pg_catalog;

alter table public.room_players
  add column if not exists last_seen_at timestamptz not null default now();

create or replace function public.room_heartbeat(p_room_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  update public.room_players set last_seen_at = now()
  where room_id = p_room_id and user_id = v_uid;
  if not found then raise exception 'You are not a member of this room.'; end if;
end;
$$;

create or replace function public.leave_game_room(p_room_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
  v_status text;
  v_game_type text;
  v_new_host uuid;
  v_initial_state jsonb;
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  delete from public.room_players where room_id = p_room_id and user_id = v_uid;
  if not found then return; end if;

  select count(*) into v_count from public.room_players where room_id = p_room_id;
  if v_count = 0 then
    delete from public.rooms where id = p_room_id;
    return;
  end if;

  select status, game_type into v_status, v_game_type
  from public.rooms where id = p_room_id for update;
  select user_id into v_new_host from public.room_players
  where room_id = p_room_id order by seat limit 1;

  if v_status = 'playing' then
    update public.rooms set status = 'waiting', host_id = v_new_host where id = p_room_id;
    v_initial_state := case
      when v_game_type = 'chess' then jsonb_build_object('fen','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
      when v_game_type = 'tictactoe' then jsonb_build_object('board',jsonb_build_array(null,null,null,null,null,null,null,null,null),'turn',0)
      else jsonb_build_object('decks',jsonb_build_array(to_jsonb(array(select generate_series(0,25))),to_jsonb(array(select generate_series(26,51)))),'round',0,'last',null)
    end;
    update public.game_states set state = v_initial_state, version = version + 1, updated_at = now()
    where room_id = p_room_id;
  else
    update public.rooms set host_id = v_new_host
    where id = p_room_id and host_id = v_uid;
  end if;
end;
$$;

-- Reuse an empty seat when a player leaves; never assume seat 0 is still occupied.
create or replace function public.join_game_room(p_room_id uuid)
returns public.rooms language plpgsql security definer set search_path = ''
as $$
declare v_uid uuid := auth.uid(); r public.rooms; v_seat integer;
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  select * into r from public.rooms where id = p_room_id for update;
  if not found then raise exception 'Room not found.'; end if;
  if r.status <> 'waiting' then raise exception 'This match has already started.'; end if;
  if r.is_private and not exists (
    select 1 from public.room_players where room_id = r.id and user_id = v_uid
  ) then raise exception 'This room is private.'; end if;

  if exists (select 1 from public.room_players where room_id = r.id and user_id = v_uid) then
    update public.room_players set last_seen_at = now()
    where room_id = r.id and user_id = v_uid;
    return r;
  end if;

  select candidate into v_seat
  from generate_series(0, r.max_players - 1) as candidate
  where not exists (select 1 from public.room_players rp where rp.room_id = r.id and rp.seat = candidate)
  order by candidate limit 1;
  if v_seat is null then raise exception 'Room is full.'; end if;

  insert into public.room_players(room_id, user_id, seat, last_seen_at)
  values (r.id, v_uid, v_seat, now());
  update public.rooms set status = 'playing' where id = r.id returning * into r;
  return r;
end;
$$;

-- Called by pg_cron once per minute. Members without a heartbeat for 90 seconds are disconnected.
create or replace function public.cleanup_stale_room_players()
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  v_room_id uuid;
  v_count integer;
  v_status text;
  v_game_type text;
  v_new_host uuid;
  v_initial_state jsonb;
  v_removed integer;
  v_total_removed integer := 0;
begin
  for v_room_id in
    select distinct room_id from public.room_players
    where last_seen_at < now() - interval '90 seconds'
  loop
    delete from public.room_players
    where room_id = v_room_id and last_seen_at < now() - interval '90 seconds';
    get diagnostics v_removed = row_count;
    v_total_removed := v_total_removed + v_removed;

    select count(*) into v_count from public.room_players where room_id = v_room_id;
    if v_count = 0 then
      delete from public.rooms where id = v_room_id;
    else
      select status, game_type into v_status, v_game_type from public.rooms where id = v_room_id;
      select user_id into v_new_host from public.room_players
      where room_id = v_room_id order by seat limit 1;

      if v_status = 'playing' then
        update public.rooms set status = 'waiting', host_id = v_new_host where id = v_room_id;
        v_initial_state := case
          when v_game_type = 'chess' then jsonb_build_object('fen','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
          when v_game_type = 'tictactoe' then jsonb_build_object('board',jsonb_build_array(null,null,null,null,null,null,null,null,null),'turn',0)
          else jsonb_build_object('decks',jsonb_build_array(to_jsonb(array(select generate_series(0,25))),to_jsonb(array(select generate_series(26,51)))),'round',0,'last',null)
        end;
        update public.game_states set state = v_initial_state, version = version + 1, updated_at = now()
        where room_id = v_room_id;
      else
        update public.rooms set host_id = v_new_host
        where id = v_room_id and host_id not in (
          select user_id from public.room_players where room_id = v_room_id
        );
      end if;
    end if;
  end loop;
  return v_total_removed;
end;
$$;

revoke all on function public.room_heartbeat(uuid) from public, anon;
revoke all on function public.leave_game_room(uuid) from public, anon;
revoke all on function public.cleanup_stale_room_players() from public, anon, authenticated;
grant execute on function public.room_heartbeat(uuid) to authenticated;
grant execute on function public.leave_game_room(uuid) to authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'waifuchess-room-presence-cleanup') then
    perform cron.unschedule('waifuchess-room-presence-cleanup');
  end if;
  perform cron.schedule('waifuchess-room-presence-cleanup', '* * * * *',
    'select public.cleanup_stale_room_players();');
end;
$$;

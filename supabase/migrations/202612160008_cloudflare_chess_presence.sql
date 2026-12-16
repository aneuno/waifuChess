-- Chess presence is refreshed once per room by the Cloudflare Durable Object alarm.
-- Other game modes keep their existing 90-second client heartbeat behavior.

create or replace function public.cleanup_stale_room_players()
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_room_id uuid;
  v_count integer;
  v_status text;
  v_game_type text;
  v_new_host uuid;
  v_initial_state jsonb;
  v_removed integer := 0;
  v_batch_removed integer := 0;
begin
  for v_room_id in
    select distinct room_id
    from public.room_players
    where (
      room_id in (select id from public.rooms where game_type = 'chess')
      and last_seen_at < now() - interval '25 minutes'
    ) or (
      room_id not in (select id from public.rooms where game_type = 'chess')
      and last_seen_at < now() - interval '90 seconds'
    )
  loop
    select game_type into v_game_type
    from public.rooms
    where id = v_room_id;

    if v_game_type = 'chess' then
      delete from public.room_players
      where room_id = v_room_id
        and last_seen_at < now() - interval '25 minutes';
    else
      delete from public.room_players
      where room_id = v_room_id
        and last_seen_at < now() - interval '90 seconds';
    end if;
    get diagnostics v_batch_removed = row_count;
    v_removed := v_removed + v_batch_removed;

    select count(*) into v_count
    from public.room_players where room_id = v_room_id;

    if v_count = 0 then
      delete from public.rooms where id = v_room_id;
    else
      select status, game_type into v_status, v_game_type
      from public.rooms where id = v_room_id;

      select user_id into v_new_host
      from public.room_players
      where room_id = v_room_id
      order by seat
      limit 1;

      if v_status = 'playing' then
        update public.rooms
        set status = 'waiting', host_id = v_new_host
        where id = v_room_id;

        v_initial_state := case
          when v_game_type = 'chess' then jsonb_build_object('fen','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
          when v_game_type = 'tictactoe' then jsonb_build_object('board',jsonb_build_array(null,null,null,null,null,null,null,null,null),'turn',0)
          else jsonb_build_object('decks',jsonb_build_array(to_jsonb(array(select generate_series(0,25))),to_jsonb(array(select generate_series(26,51)))),'round',0,'last',null)
        end;

        update public.game_states
        set state = v_initial_state, version = version + 1, updated_at = now()
        where room_id = v_room_id;
      else
        update public.rooms
        set host_id = v_new_host
        where id = v_room_id and host_id not in (
          select user_id from public.room_players where room_id = v_room_id
        );
      end if;
    end if;
  end loop;

  return v_removed;
end;
$function$;

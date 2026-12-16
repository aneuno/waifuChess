-- Reduce chess connection authorization to one authenticated RPC.
-- Keep live move validation in Cloudflare; Supabase remains the identity/membership source.

create or replace function public.get_chess_connection_context(p_room_id uuid)
returns table (
  user_id uuid,
  room_id uuid,
  seat integer,
  player_count integer,
  game_type text,
  room_status text,
  fen text,
  version bigint,
  updated_at timestamptz
)
language sql
stable
security invoker
set search_path to ''
as $function$
  select
    auth.uid(),
    r.id,
    mine.seat,
    counts.player_count,
    r.game_type,
    r.status,
    gs.state ->> 'fen',
    gs.version,
    gs.updated_at
  from public.rooms r
  join public.room_players mine
    on mine.room_id = r.id
   and mine.user_id = auth.uid()
  join public.game_states gs
    on gs.room_id = r.id
  cross join lateral (
    select
      count(*)::integer as player_count,
      count(distinct rp.seat)::integer as distinct_seats,
      count(distinct rp.user_id)::integer as distinct_users,
      bool_and(rp.seat in (0, 1)) as valid_seats
    from public.room_players rp
    where rp.room_id = r.id
  ) counts
  where auth.uid() is not null
    and r.id = p_room_id
    and r.game_type = 'chess'
    and r.status in ('waiting', 'playing')
    and mine.seat in (0, 1)
    and counts.player_count between 1 and 2
    and counts.distinct_seats = counts.player_count
    and counts.distinct_users = counts.player_count
    and counts.valid_seats
    and (r.status <> 'playing' or counts.player_count = 2);
$function$;

revoke all on function public.get_chess_connection_context(uuid) from public, anon;
grant execute on function public.get_chess_connection_context(uuid) to authenticated;

-- One atomic service-role-only call for each durable chess checkpoint.
create or replace function public.persist_chess_checkpoint(
  p_room_id uuid,
  p_fen text,
  p_version bigint,
  p_last_move jsonb,
  p_is_game_over boolean
)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_updated integer;
begin
  if p_room_id is null or p_fen is null or length(p_fen) > 256 or
     p_version is null or p_version < 0 or p_is_game_over is null then
    raise exception 'Invalid chess checkpoint';
  end if;

  update public.game_states
  set state = jsonb_build_object('fen', p_fen, 'last_move', p_last_move),
      version = p_version,
      updated_at = now()
  where room_id = p_room_id
    and version <= p_version;

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'Chess checkpoint is stale or the room state is missing';
  end if;

  if p_is_game_over then
    update public.rooms
    set status = 'finished'
    where id = p_room_id
      and game_type = 'chess'
      and status <> 'finished';
  end if;
end;
$function$;

revoke all on function public.persist_chess_checkpoint(uuid, text, bigint, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.persist_chess_checkpoint(uuid, text, bigint, jsonb, boolean) to service_role;

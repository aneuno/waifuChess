-- Randomize the White/Black assignment per chess room using the random room UUID.
-- Both the Edge Function and frontend derive the same white seat from the first UUID hex digit.
create or replace function public.commit_chess_move(
  p_user_id uuid,
  p_room_id uuid,
  p_expected_version bigint,
  p_fen text,
  p_move jsonb,
  p_is_over boolean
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
begin
  if p_user_id is null then
    raise exception 'Missing player identity.';
  end if;

  select * into r
  from public.rooms
  where id = p_room_id
  for update;

  if not found or r.game_type <> 'chess' or r.status not in ('waiting','playing') then
    raise exception 'Chess room is unavailable.';
  end if;

  select seat into v_seat
  from public.room_players
  where room_id = p_room_id and user_id = p_user_id;

  if v_seat is null then
    raise exception 'You are not a member of this room.';
  end if;

  v_first_hex := lower(substr(replace(p_room_id::text, '-', ''), 1, 1));
  v_white_seat := case
    when v_first_hex in ('0','2','4','6','8','a','c','e') then 0
    else 1
  end;

  select * into gs
  from public.game_states
  where room_id = p_room_id
  for update;

  if gs.version <> p_expected_version then
    raise exception 'Position changed. Refresh the board and retry.';
  end if;

  if p_fen !~ '^[rnbqkpRNBQKP1-8/]+ [wb] ' then
    raise exception 'Invalid chess position.';
  end if;

  v_turn := split_part(p_fen, ' ', 2);
  if (v_turn = 'w' and v_seat <> v_white_seat)
     or (v_turn = 'b' and v_seat = v_white_seat) then
    raise exception 'Move does not match the player turn.';
  end if;

  update public.game_states
  set state = jsonb_build_object('fen', p_fen, 'last_move', p_move),
      version = version + 1,
      updated_at = now()
  where room_id = p_room_id
  returning * into gs;

  if p_is_over then
    update public.rooms set status = 'finished' where id = p_room_id;
  else
    update public.rooms set status = 'playing' where id = p_room_id;
  end if;

  return gs;
end;
$$;

revoke all on function public.commit_chess_move(uuid,uuid,bigint,text,jsonb,boolean)
  from public, anon, authenticated;
grant execute on function public.commit_chess_move(uuid,uuid,bigint,text,jsonb,boolean)
  to service_role;

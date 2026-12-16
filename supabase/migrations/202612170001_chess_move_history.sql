create table if not exists public.chess_move_history (
  room_id uuid not null references public.rooms(id) on delete cascade,
  move_number integer not null check (move_number > 0),
  move jsonb not null,
  notation text not null,
  created_at timestamptz not null default now(),
  primary key (room_id, move_number)
);

alter table public.chess_move_history enable row level security;
drop policy if exists "Room members can read chess move history" on public.chess_move_history;
create policy "Room members can read chess move history"
  on public.chess_move_history for select to authenticated
  using (
    exists (
      select 1 from public.room_players rp
      where rp.room_id = chess_move_history.room_id
        and rp.user_id = (select auth.uid())
    )
  );

revoke all on public.chess_move_history from anon, authenticated;
grant select on public.chess_move_history to authenticated;

create or replace function public.record_chess_move_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_move jsonb;
begin
  if new.version > old.version and new.state ? 'last_move' then
    v_move := new.state->'last_move';
    if v_move is not null and v_move ? 'san' then
      insert into public.chess_move_history(room_id, move_number, move, notation)
      values (new.room_id, new.version, v_move, v_move->>'san')
      on conflict (room_id, move_number) do nothing;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists record_chess_move_history_after_update on public.game_states;
create trigger record_chess_move_history_after_update
after update on public.game_states
for each row execute function public.record_chess_move_history();

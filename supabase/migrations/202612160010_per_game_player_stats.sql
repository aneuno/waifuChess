-- Per-game player statistics. Chess keeps its existing authoritative table;
-- War and Tic-Tac-Toe receive independent records in this table.
alter table public.player_chess_stats
  alter column elo set default 0;

-- All players begin at zero rating, including accounts created before this migration.
update public.player_chess_stats set elo = 0, updated_at = now();

create table if not exists public.player_game_stats (
  user_id uuid not null references auth.users(id) on delete cascade,
  game_type text not null check (game_type in ('war','tictactoe')),
  games_played integer not null default 0 check (games_played >= 0),
  wins integer not null default 0 check (wins >= 0),
  losses integer not null default 0 check (losses >= 0),
  draws integer not null default 0 check (draws >= 0),
  elo integer not null default 0 check (elo >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, game_type),
  constraint player_game_stats_record_consistent
    check (games_played = wins + losses + draws)
);

alter table public.player_game_stats enable row level security;
drop policy if exists "Game stats are publicly readable to players" on public.player_game_stats;
create policy "Game stats are publicly readable to players"
  on public.player_game_stats for select to authenticated using (true);

revoke all on public.player_game_stats from anon, authenticated;
grant select on public.player_game_stats to authenticated;

alter table public.chess_match_results enable row level security;
revoke all on public.chess_match_results from anon, authenticated, public;
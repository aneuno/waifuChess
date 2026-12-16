-- Cloudflare D1 schema for WaifuChess realtime rooms.
-- Supabase remains the identity provider and continues storing profiles,
-- friendships, cosmetics, gems and summon history.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  game_type TEXT NOT NULL CHECK (game_type = 'chess'),
  is_private INTEGER NOT NULL DEFAULT 0 CHECK (is_private IN (0,1)),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','playing','finished')),
  max_players INTEGER NOT NULL DEFAULT 2 CHECK (max_players = 2),
  host_id TEXT NOT NULL,
  host_name TEXT NOT NULL DEFAULT 'Player',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rooms_lobby
  ON rooms(status, is_private, created_at DESC);

CREATE TABLE IF NOT EXISTS room_players (
  room_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  seat INTEGER NOT NULL CHECK (seat IN (0,1)),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id),
  UNIQUE (room_id, seat),
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_room_players_user
  ON room_players(user_id, joined_at DESC);

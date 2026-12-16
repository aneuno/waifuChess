import { Chess } from "chess.js";

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export function whiteSeatForRoom(roomId) {
  const digit = Number.parseInt(String(roomId).replaceAll("-", "").slice(0, 1), 16);
  if (!Number.isFinite(digit)) throw new Error("Invalid chess room identifier");
  return digit % 2 === 0 ? 0 : 1;
}

export function applyChessMove({ game, seat, move, expectedVersion }) {
  if (!game || !game.fen) throw new Error("Game state unavailable");
  if (game.isGameOver) throw new Error("This chess match has finished");
  if (!Number.isInteger(expectedVersion) || Number(expectedVersion) !== Number(game.version)) {
    throw new Error("Position changed. The board has been refreshed.");
  }
  if (![0, 1].includes(Number(seat))) throw new Error("Invalid player seat");
  if (!/^[a-h][1-8]$/.test(String(move?.from || "")) ||
      !/^[a-h][1-8]$/.test(String(move?.to || "")) ||
      (move?.promotion && !["q", "r", "b", "n"].includes(move.promotion))) {
    throw new Error("Invalid move format");
  }

  const chess = new Chess(game.fen);
  const expectedSeat = chess.turn() === "w" ? whiteSeatForRoom(game.roomId) : 1 - whiteSeatForRoom(game.roomId);
  if (Number(seat) !== expectedSeat) throw new Error("It is not your turn");

  let played;
  try {
    played = chess.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {})
    });
  } catch {
    throw new Error("Illegal move");
  }
  if (!played) throw new Error("Illegal move");

  return {
    ...game,
    fen: chess.fen(),
    version: Number(game.version) + 1,
    lastMove: {
      from: played.from,
      to: played.to,
      promotion: played.promotion || null,
      san: played.san
    },
    isGameOver: chess.isGameOver(),
    isCheck: chess.isCheck(),
    isCheckmate: chess.isCheckmate(),
    isDraw: chess.isDraw()
  };
}

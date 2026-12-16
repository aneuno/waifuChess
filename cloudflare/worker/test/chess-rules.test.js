import test from "node:test";
import assert from "node:assert/strict";
import { START_FEN, applyChessMove, whiteSeatForRoom } from "../src/chess-rules.js";

const evenRoom = "0aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const oddRoom = "1aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("white seat matches the existing room UUID assignment", () => {
  assert.equal(whiteSeatForRoom(evenRoom), 0);
  assert.equal(whiteSeatForRoom(oddRoom), 1);
});

test("accepts a legal move from the correct seat and increments the version", () => {
  const next = applyChessMove({
    game: { roomId: evenRoom, fen: START_FEN, version: 4, isGameOver: false },
    seat: 0,
    move: { from: "e2", to: "e4" },
    expectedVersion: 4
  });
  assert.equal(next.version, 5);
  assert.equal(next.fen.split(" ")[1], "b");
  assert.deepEqual(next.lastMove, { from: "e2", to: "e4", promotion: null, san: "e4" });
});

test("rejects a move from the wrong seat", () => {
  assert.throws(() => applyChessMove({
    game: { roomId: evenRoom, fen: START_FEN, version: 0 },
    seat: 1,
    move: { from: "e7", to: "e5" },
    expectedVersion: 0
  }), /not your turn/i);
});

test("rejects stale move versions", () => {
  assert.throws(() => applyChessMove({
    game: { roomId: evenRoom, fen: START_FEN, version: 3 },
    seat: 0,
    move: { from: "e2", to: "e4" },
    expectedVersion: 2
  }), /position changed/i);
});

test("rejects illegal coordinates and illegal chess moves", () => {
  const game = { roomId: evenRoom, fen: START_FEN, version: 0 };
  assert.throws(() => applyChessMove({
    game, seat: 0, move: { from: "z9", to: "e4" }, expectedVersion: 0
  }), /invalid move format/i);
  assert.throws(() => applyChessMove({
    game, seat: 0, move: { from: "e2", to: "e5" }, expectedVersion: 0
  }), /illegal move/i);
});

test("detects checkmate and refuses moves after the match ends", () => {
  let game = { roomId: evenRoom, fen: START_FEN, version: 0, isGameOver: false };
  const moves = [
    [0, "e2", "e4"], [1, "e7", "e5"],
    [0, "d1", "h5"], [1, "b8", "c6"],
    [0, "f1", "c4"], [1, "g8", "f6"],
    [0, "h5", "f7"]
  ];
  for (const [seat, from, to] of moves) {
    game = applyChessMove({
      game, seat, move: { from, to }, expectedVersion: game.version
    });
  }
  assert.equal(game.isGameOver, true);
  assert.equal(game.isCheckmate, true);
  assert.throws(() => applyChessMove({
    game, seat: 1, move: { from: "a7", to: "a6" }, expectedVersion: game.version
  }), /match has finished/i);
});

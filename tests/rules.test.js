import test from 'node:test';
import assert from 'node:assert/strict';

import {
  START_FEN,
  RULE_KING_SLAYER,
  KING_SLAYER_MAX_HP,
  createInitialGame,
  createGameFromFEN,
  toFEN,
  algebraicToSq,
  sqToAlgebraic,
  generateLegalMoves,
  applyMove,
  applyDuelDefeat,
  getGameStatus,
  isInCheck,
  perft
} from '../src/chess/rules.js';
import { chooseBestMove } from '../src/chess/ai.js';

const KIWIPETE_FEN = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';

function findMove(state, fromAlg, toAlg, promo = null) {
  const from = algebraicToSq(fromAlg);
  const to = algebraicToSq(toAlg);
  const moves = generateLegalMoves(state);
  return moves.find((m) => m.from === from && m.to === to && (promo ? m.promotion === promo : true));
}

test('Perft from starting position (depths 1-4)', () => {
  const state = createInitialGame();
  assert.equal(perft(state, 1), 20);
  assert.equal(perft(state, 2), 400);
  assert.equal(perft(state, 3), 8902);
  assert.equal(perft(state, 4), 197281);
  // Ensure perft leaves board state unmodified
  assert.equal(toFEN(state), START_FEN);
});

test('Perft from Kiwipete position (depths 1-3)', () => {
  const state = createGameFromFEN(KIWIPETE_FEN);
  assert.equal(perft(state, 1), 48);
  assert.equal(perft(state, 2), 2039);
  assert.equal(perft(state, 3), 97862);
  assert.equal(toFEN(state), KIWIPETE_FEN);
});

test('Checkmate detection (Fool\'s Mate)', () => {
  let state = createInitialGame();
  for (const [from, to] of [
    ['f2', 'f3'],
    ['e7', 'e5'],
    ['g2', 'g4'],
    ['d8', 'h4']
  ]) {
    const move = findMove(state, from, to);
    assert.ok(move, `Expected move ${from}-${to} to be legal`);
    state = applyMove(state, move);
  }
  const status = getGameStatus(state);
  assert.equal(status.isOver, true);
  assert.equal(status.reason, 'checkmate');
  assert.equal(status.winner, 'b');
  assert.equal(status.inCheck, true);
});

test('Stalemate detection', () => {
  // Black king on a8, White king on c7, White queen on b6 — Black to move is stalemated
  const state = createGameFromFEN('k7/2K5/1Q6/8/8/8/8/8 b - - 0 1');
  const status = getGameStatus(state);
  assert.equal(status.isOver, true);
  assert.equal(status.reason, 'stalemate');
  assert.equal(status.winner, null);
  assert.equal(status.inCheck, false);
});

test('En passant capture and pinned en passant legality', () => {
  // Normal en passant
  let state = createGameFromFEN('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 1');
  const epMove = findMove(state, 'e5', 'd6');
  assert.ok(epMove, 'En passant e5xd6 should be legal');
  assert.equal(epMove.isEnPassant, true);
  assert.equal(sqToAlgebraic(epMove.capturedSq), 'd5');
  state = applyMove(state, epMove);
  assert.equal(state.board[algebraicToSq('d5')], 0, 'Captured pawn on d5 must be removed');
  assert.notEqual(state.board[algebraicToSq('d6')], 0, 'White pawn must occupy d6');

  // Horizontal pin edge case: White King on a5, White Pawn on d5, Black Pawn on e5 (just double-pushed), Black Rook on h5.
  // Capturing en passant d5xe6 would expose White King to Black Rook on h5!
  const pinnedState = createGameFromFEN('8/8/8/K2pP2r/8/8/8/7k w - d6 0 1');
  const illegalEp = findMove(pinnedState, 'e5', 'd6');
  assert.equal(illegalEp, undefined, 'En passant exposing own king horizontally must be illegal');
});

test('Castling rules: legal, blocked, through check, while in check', () => {
  // Both sides legal
  let state = createGameFromFEN('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const wk = findMove(state, 'e1', 'g1');
  const wq = findMove(state, 'e1', 'c1');
  assert.ok(wk && wk.isCastle === 'K', 'White kingside castling should be legal');
  assert.ok(wq && wq.isCastle === 'Q', 'White queenside castling should be legal');

  const afterCastle = applyMove(state, wk);
  assert.equal(afterCastle.board[algebraicToSq('g1')], 6);
  assert.equal(afterCastle.board[algebraicToSq('f1')], 4);
  assert.equal(afterCastle.board[algebraicToSq('h1')], 0);

  // Attacked transit square f1 prevents kingside castling
  const attackedF1 = createGameFromFEN('r3kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  assert.equal(findMove(attackedF1, 'e1', 'g1'), undefined, 'Cannot castle through attacked f1');
  assert.ok(findMove(attackedF1, 'e1', 'c1'), 'Queenside castling should still be legal');

  // In check prevents castling both ways
  const inCheckState = createGameFromFEN('4r3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  assert.equal(isInCheck(inCheckState, 'w'), true);
  assert.equal(findMove(inCheckState, 'e1', 'g1'), undefined);
  assert.equal(findMove(inCheckState, 'e1', 'c1'), undefined);
});

test('Promotion moves generate all 4 piece choices', () => {
  const state = createGameFromFEN('3r4/4P3/8/8/8/8/8/4K2k w - - 0 1');
  const pushPromos = generateLegalMoves(state).filter(
    (m) => m.from === algebraicToSq('e7') && m.to === algebraicToSq('e8')
  );
  const capPromos = generateLegalMoves(state).filter(
    (m) => m.from === algebraicToSq('e7') && m.to === algebraicToSq('d8')
  );
  assert.deepEqual(pushPromos.map((m) => m.promotion).sort(), ['b', 'n', 'q', 'r']);
  assert.deepEqual(capPromos.map((m) => m.promotion).sort(), ['b', 'n', 'q', 'r']);
});

test('Duel defeat rules: defender wins removes attacker, Exposed King, and King Slain', () => {
  // Standard defender win: White bishop on c4 attacks Black pawn on f7 and loses duel
  const normal = createGameFromFEN('rnbqkbnr/pppp1ppp/8/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 0 1');
  const move = findMove(normal, 'c4', 'f7');
  assert.ok(move);
  const afterDefeat = applyDuelDefeat(normal, move);
  assert.equal(afterDefeat.board[algebraicToSq('c4')], 0, 'Attacker bishop must be removed');
  assert.equal(afterDefeat.board[algebraicToSq('f7')], -1, 'Defender pawn must remain on f7');
  assert.equal(afterDefeat.turn, 'b', 'Turn passes to Black');
  assert.equal(getGameStatus(afterDefeat).isOver, false);

  // Exposed King: White knight on e2 shields White King on e1 from Black Rook on e8.
  // Knight tries to capture Black pawn on c3 and loses -> White King is now exposed to e8 rook -> Black wins!
  const exposed = createGameFromFEN('4r2k/8/8/8/8/2p5/4N3/4K3 w - - 0 1');
  // Wait: e2 knight is actually pinned so normal chess rules won't allow e2xc3.
  // What about a discovered-check scenario that IS legal in chess?
  // White Queen on e2 captures Black Rook on e8! That IS a legal chess capture along the pin line.
  // If White Queen loses the duel to Black Rook on e8, Queen is removed from e2, exposing White King on e1 to Black Rook on e8!
  const legalPinCapture = createGameFromFEN('4r2k/8/8/8/8/8/4Q3/4K3 w - - 0 1');
  const qxe8 = findMove(legalPinCapture, 'e2', 'e8');
  assert.ok(qxe8, 'Queen capturing pinning rook is legal');
  const exposedResult = applyDuelDefeat(legalPinCapture, qxe8);
  const exposedStatus = getGameStatus(exposedResult);
  assert.equal(exposedStatus.isOver, true);
  assert.equal(exposedStatus.reason, 'exposed-king');
  assert.equal(exposedStatus.winner, 'b');

  // King Slain: White King captures Black pawn on e2 and loses duel
  const kingAttacks = createGameFromFEN('7k/8/8/8/8/8/4p3/4K3 w - - 0 1');
  const kxe2 = findMove(kingAttacks, 'e1', 'e2');
  assert.ok(kxe2);
  const kingSlainResult = applyDuelDefeat(kingAttacks, kxe2);
  const kingSlainStatus = getGameStatus(kingSlainResult);
  assert.equal(kingSlainStatus.isOver, true);
  assert.equal(kingSlainStatus.reason, 'king-slain');
  assert.equal(kingSlainStatus.winner, 'b');
});

test('Chess AI returns a valid legal move quickly', () => {
  const state = createInitialGame();
  const t0 = performance.now();
  const move = chooseBestMove(state, { maxDepth: 3, timeBudgetMs: 800 });
  const dt = performance.now() - t0;
  assert.ok(move, 'AI must return a legal move');
  assert.ok(dt < 1200, `AI took too long: ${dt.toFixed(1)}ms`);
  const legal = generateLegalMoves(state);
  assert.ok(legal.some((m) => m.from === move.from && m.to === move.to));
});

test('King Slayer mode: no checkmate, direct King fights, persistent King HP, and AI King capture', () => {
  // 1. Fool's Mate position in King Slayer does NOT end by checkmate!
  let ks = createInitialGame({ ruleMode: RULE_KING_SLAYER });
  assert.equal(ks.kingHp.w, KING_SLAYER_MAX_HP);
  assert.equal(ks.kingHp.b, KING_SLAYER_MAX_HP);

  for (const [from, to] of [
    ['f2', 'f3'],
    ['e7', 'e5'],
    ['g2', 'g4'],
    ['d8', 'h4']
  ]) {
    const move = findMove(ks, from, to);
    assert.ok(move, `Expected ${from}-${to} legal in King Slayer`);
    ks = applyMove(ks, move);
  }
  const midStatus = getGameStatus(ks);
  assert.equal(midStatus.isOver, false, 'King Slayer must NOT end by checkmate');
  assert.equal(midStatus.inCheck, true, 'King in danger warning should still show');

  // White can make any move (checks don't restrict movement), e.g., a2-a3
  const a2a3 = findMove(ks, 'a2', 'a3');
  assert.ok(a2a3, 'Pieces move freely even while King is threatened');
  ks = applyMove(ks, a2a3);

  // Now Black Queen on h4 can directly attack White King on e1 to start a King Boss Duel!
  const qxe1 = findMove(ks, 'h4', 'e1');
  assert.ok(qxe1, 'Queen must be able to directly attack enemy King in King Slayer');

  // AI in King Slayer should also immediately choose to attack the exposed King
  const aiMove = chooseBestMove(ks, { maxDepth: 2, timeBudgetMs: 400 });
  assert.ok(aiMove && aiMove.to === algebraicToSq('e1'), 'AI should attack exposed King in King Slayer');

  // 2. If White King wins the duel with 245 HP left, his HP permanently stays 245 (never resets to 400!)
  const afterKingSurvived = applyDuelDefeat(ks, qxe1, { defenderHp: 245 });
  assert.equal(afterKingSurvived.kingHp.w, 245);
  assert.equal(getGameStatus(afterKingSurvived).isOver, false);

  // Even if somehow a higher HP were reported later, King HP can never exceed what he started the duel with
  const kingAttacks = createGameFromFEN('7k/8/8/8/8/8/4p3/4K3 w - - 0 1', {
    ruleMode: RULE_KING_SLAYER,
    kingHp: { w: 245, b: 400 }
  });
  const kxe2 = findMove(kingAttacks, 'e1', 'e2');
  const afterKingWin = applyMove(kingAttacks, kxe2, { isDuel: true, duelWinner: 'attacker', attackerHp: 275 });
  assert.equal(afterKingWin.kingHp.w, 245, 'Persistent King HP must never permanently heal above duel-start HP');

  // 3. Losing a shielding piece in King Slayer does NOT trigger instant Exposed King loss
  const shieldState = createGameFromFEN('4r2k/8/8/8/8/8/4Q3/4K3 w - - 0 1', { ruleMode: RULE_KING_SLAYER });
  const qxe8 = findMove(shieldState, 'e2', 'e8');
  const afterShieldLoss = applyDuelDefeat(shieldState, qxe8);
  assert.equal(getGameStatus(afterShieldLoss).isOver, false, 'Exposed King must not insta-end King Slayer');

  // 4. Defeating the enemy King wins immediately
  const afterKingSlain = applyMove(ks, qxe1, { isDuel: true, duelWinner: 'attacker' });
  const slainStatus = getGameStatus(afterKingSlain);
  assert.equal(slainStatus.isOver, true);
  assert.equal(slainStatus.reason, 'king-slain');
  assert.equal(slainStatus.winner, 'b');
  assert.equal(afterKingSlain.kingHp.w, 0);
});

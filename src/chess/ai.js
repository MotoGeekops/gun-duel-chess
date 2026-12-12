/**
 * Chess AI Opponent
 * Negamax with Alpha-Beta pruning, MVV-LVA move ordering, and piece-square tables.
 * Uses a time budget so it never blocks the UI for long (~150-600ms max).
 */

import {
  PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  RULE_KING_SLAYER,
  opponentColor,
  cloneState,
  generateLegalMoves,
  makeMoveInPlace,
  unmakeMoveInPlace,
  isInCheck
} from './rules.js';

const PIECE_VALUES = [0, 100, 320, 330, 500, 900, 20000];

// Piece-square tables from White's perspective (index 0 = a8, index 63 = h1)
const PST_PAWN = [
   0,  0,  0,  0,  0,  0,  0,  0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
   5,  5, 10, 25, 25, 10,  5,  5,
   0,  0,  0, 20, 20,  0,  0,  0,
   5, -5,-10,  0,  0,-10, -5,  5,
   5, 10, 10,-20,-20, 10, 10,  5,
   0,  0,  0,  0,  0,  0,  0,  0
];

const PST_KNIGHT = [
 -50,-40,-30,-30,-30,-30,-40,-50,
 -40,-20,  0,  0,  0,  0,-20,-40,
 -30,  0, 10, 15, 15, 10,  0,-30,
 -30,  5, 15, 20, 20, 15,  5,-30,
 -30,  0, 15, 20, 20, 15,  0,-30,
 -30,  5, 10, 15, 15, 10,  5,-30,
 -40,-20,  0,  5,  5,  0,-20,-40,
 -50,-40,-30,-30,-30,-30,-40,-50
];

const PST_BISHOP = [
 -20,-10,-10,-10,-10,-10,-10,-20,
 -10,  0,  0,  0,  0,  0,  0,-10,
 -10,  0,  5, 10, 10,  5,  0,-10,
 -10,  5,  5, 10, 10,  5,  5,-10,
 -10,  0, 10, 10, 10, 10,  0,-10,
 -10, 10, 10, 10, 10, 10, 10,-10,
 -10,  5,  0,  0,  0,  0,  5,-10,
 -20,-10,-10,-10,-10,-10,-10,-20
];

const PST_ROOK = [
   0,  0,  0,  0,  0,  0,  0,  0,
   5, 10, 10, 10, 10, 10, 10,  5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
   0,  0,  0,  5,  5,  0,  0,  0
];

const PST_QUEEN = [
 -20,-10,-10, -5, -5,-10,-10,-20,
 -10,  0,  0,  0,  0,  0,  0,-10,
 -10,  0,  5,  5,  5,  5,  0,-10,
  -5,  0,  5,  5,  5,  5,  0, -5,
   0,  0,  5,  5,  5,  5,  0, -5,
 -10,  5,  5,  5,  5,  5,  0,-10,
 -10,  0,  5,  0,  0,  0,  0,-10,
 -20,-10,-10, -5, -5,-10,-10,-20
];

const PST_KING = [
 -30,-40,-40,-50,-50,-40,-40,-30,
 -30,-40,-40,-50,-50,-40,-40,-30,
 -30,-40,-40,-50,-50,-40,-40,-30,
 -30,-40,-40,-50,-50,-40,-40,-30,
 -20,-30,-30,-40,-40,-30,-30,-20,
 -10,-20,-20,-20,-20,-20,-20,-10,
  20, 20,  0,  0,  0,  0, 20, 20,
  20, 30, 10,  0,  0, 10, 30, 20
];

const PSTS = [null, PST_PAWN, PST_KNIGHT, PST_BISHOP, PST_ROOK, PST_QUEEN, PST_KING];

function mirrorSq(sq) {
  const r = 7 - (sq >> 3);
  const c = sq & 7;
  return (r << 3) | c;
}

/**
 * Static board evaluation from the perspective of `state.turn`.
 */
export function evaluatePosition(state) {
  let score = 0;
  const board = state.board;

  for (let sq = 0; sq < 64; sq++) {
    const code = board[sq];
    if (code === 0) continue;
    const abs = Math.abs(code);
    if (code > 0) {
      score += PIECE_VALUES[abs] + PSTS[abs][sq];
    } else {
      score -= PIECE_VALUES[abs] + PSTS[abs][mirrorSq(sq)];
    }
  }

  return state.turn === 'w' ? score : -score;
}

function scoreMove(m) {
  let s = 0;
  if (m.captured !== 0) {
    // MVV-LVA: prioritize high-value victims captured by low-value attackers
    s += 10 * PIECE_VALUES[Math.abs(m.captured)] - PIECE_VALUES[Math.abs(m.piece)];
  }
  if (m.promotion) {
    s += m.promotion === 'q' ? 800 : 300;
  }
  if (m.isCastle) {
    s += 60;
  }
  return s;
}

const INF = 1e9;
const MATE_SCORE = 100000;

/**
 * Choose the best chess move for the current side to move.
 * Uses iterative deepening up to `maxDepth` (default 3) within `timeBudgetMs` (default 650ms).
 */
export function chooseBestMove(gameState, { maxDepth = 3, timeBudgetMs = 650 } = {}) {
  const state = cloneState(gameState);
  const rootMoves = generateLegalMoves(state);
  if (rootMoves.length === 0) return null;
  if (rootMoves.length === 1) return rootMoves[0];

  const startTime = performance.now();
  let timedOut = false;
  let nodes = 0;

  function negamax(depth, alpha, beta, ply) {
    nodes++;
    if ((nodes & 1023) === 0 && performance.now() - startTime > timeBudgetMs) {
      timedOut = true;
      return 0;
    }

    // In King Slayer mode, capturing the enemy King wins immediately
    if (state.kingSq[state.turn] < 0) {
      return -MATE_SCORE + ply;
    }
    if (state.kingSq[opponentColor(state.turn)] < 0) {
      return MATE_SCORE - ply;
    }

    const moves = generateLegalMoves(state);
    if (moves.length === 0) {
      if (state.ruleMode !== RULE_KING_SLAYER && isInCheck(state, state.turn)) {
        return -MATE_SCORE + ply;
      }
      return 0; // Stalemate
    }

    if (depth === 0) {
      return evaluatePosition(state);
    }

    moves.sort((a, b) => scoreMove(b) - scoreMove(a));

    let best = -INF;
    for (let i = 0; i < moves.length; i++) {
      const undo = makeMoveInPlace(state, moves[i]);
      const val = -negamax(depth - 1, -beta, -alpha, ply + 1);
      unmakeMoveInPlace(state, moves[i], undo);

      if (timedOut) return 0;

      if (val > best) best = val;
      if (val > alpha) alpha = val;
      if (alpha >= beta) break;
    }
    return best;
  }

  rootMoves.sort((a, b) => scoreMove(b) - scoreMove(a));
  let bestMove = rootMoves[0];

  for (let depth = 1; depth <= maxDepth; depth++) {
    let iterBestMove = rootMoves[0];
    let iterBestScore = -INF;
    let alpha = -INF;
    const beta = INF;

    for (let i = 0; i < rootMoves.length; i++) {
      const m = rootMoves[i];
      const undo = makeMoveInPlace(state, m);
      // Tiny jitter (0..6 cp) so openings feel varied across games
      const score = -negamax(depth - 1, -beta, -alpha, 1) + (Math.random() * 6 - 3);
      unmakeMoveInPlace(state, m, undo);

      if (timedOut) break;

      if (score > iterBestScore) {
        iterBestScore = score;
        iterBestMove = m;
      }
      if (score > alpha) alpha = score;
    }

    if (!timedOut) {
      bestMove = iterBestMove;
      // Move best move to front for next iteration's move ordering
      const idx = rootMoves.indexOf(bestMove);
      if (idx > 0) {
        rootMoves.splice(idx, 1);
        rootMoves.unshift(bestMove);
      }
    } else {
      break;
    }
  }

  return bestMove;
}

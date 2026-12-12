/**
 * Pure Chess Rules Engine (zero rendering dependencies).
 *
 * Board coordinates:
 *   Index 0..63 in standard FEN order:
 *   row = sq >> 3 (0 = rank 8 / black back rank, 7 = rank 1 / white back rank)
 *   col = sq & 7  (0 = file 'a', 7 = file 'h')
 *
 * Piece encoding (Int8Array):
 *   0 = empty
 *   +1..+6 = White P, N, B, R, Q, K
 *   -1..-6 = Black p, n, b, r, q, k
 */

export const EMPTY = 0;
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

export const CASTLE_WK = 1;
export const CASTLE_WQ = 2;
export const CASTLE_BK = 4;
export const CASTLE_BQ = 8;

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const RULE_KING_SLAYER = 'king-slayer';
export const RULE_CLASSIC = 'classic';
export const KING_SLAYER_MAX_HP = 400;

const TYPE_CHARS = ['', 'p', 'n', 'b', 'r', 'q', 'k'];
const CHAR_TO_TYPE = { p: PAWN, n: KNIGHT, b: BISHOP, r: ROOK, q: QUEEN, k: KING };
const PIECE_NAMES = {
  p: 'Pawn',
  n: 'Knight',
  b: 'Bishop',
  r: 'Rook',
  q: 'Queen',
  k: 'King'
};

const FILES = 'abcdefgh';

// Precomputed castling rights mask cleared when a square is vacated or captured on
const CASTLING_MASK = new Uint8Array(64).fill(15);
CASTLING_MASK[0] = ~CASTLE_BQ & 15;  // a8
CASTLING_MASK[4] = ~(CASTLE_BK | CASTLE_BQ) & 15; // e8
CASTLING_MASK[7] = ~CASTLE_BK & 15;  // h8
CASTLING_MASK[56] = ~CASTLE_WQ & 15; // a1
CASTLING_MASK[60] = ~(CASTLE_WK | CASTLE_WQ) & 15; // e1
CASTLING_MASK[63] = ~CASTLE_WK & 15; // h1

const KNIGHT_DELTAS = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1]
];
const KING_DELTAS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1],           [0, 1],
  [1, -1],  [1, 0],  [1, 1]
];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

export function rcToSq(row, col) {
  return (row << 3) | col;
}

export function sqToRC(sq) {
  return { row: sq >> 3, col: sq & 7 };
}

export function sqToAlgebraic(sq) {
  if (sq < 0 || sq > 63) return '-';
  const row = sq >> 3;
  const col = sq & 7;
  return FILES[col] + String(8 - row);
}

export function algebraicToSq(str) {
  if (!str || str === '-' || str.length !== 2) return -1;
  const col = FILES.indexOf(str[0]);
  const rank = parseInt(str[1], 10);
  if (col < 0 || Number.isNaN(rank) || rank < 1 || rank > 8) return -1;
  return ((8 - rank) << 3) | col;
}

export function pieceCodeToInfo(code) {
  if (!code) return null;
  return {
    color: code > 0 ? 'w' : 'b',
    type: TYPE_CHARS[Math.abs(code)],
    code
  };
}

export function pieceTypeName(type) {
  return PIECE_NAMES[type] || 'Piece';
}

export function opponentColor(color) {
  return color === 'w' ? 'b' : 'w';
}

/**
 * Parse a FEN string into a game state object.
 */
export function createGameFromFEN(fen = START_FEN, options = {}) {
  const parts = fen.trim().split(/\s+/);
  const rows = parts[0].split('/');
  if (rows.length !== 8) {
    throw new Error(`Invalid FEN board: ${fen}`);
  }

  const board = new Int8Array(64);
  const kingSq = { w: -1, b: -1 };

  for (let r = 0; r < 8; r++) {
    let c = 0;
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '8') {
        c += parseInt(ch, 10);
      } else {
        const lower = ch.toLowerCase();
        const type = CHAR_TO_TYPE[lower];
        if (!type) throw new Error(`Invalid FEN piece '${ch}' in ${fen}`);
        const isWhite = ch === ch.toUpperCase();
        const code = isWhite ? type : -type;
        const sq = (r << 3) | c;
        board[sq] = code;
        if (type === KING) {
          kingSq[isWhite ? 'w' : 'b'] = sq;
        }
        c++;
      }
    }
    if (c !== 8) throw new Error(`Invalid FEN row ${r}: ${rows[r]}`);
  }

  const turn = parts[1] === 'b' ? 'b' : 'w';
  let castling = 0;
  const castleStr = parts[2] || '-';
  if (castleStr.includes('K')) castling |= CASTLE_WK;
  if (castleStr.includes('Q')) castling |= CASTLE_WQ;
  if (castleStr.includes('k')) castling |= CASTLE_BK;
  if (castleStr.includes('q')) castling |= CASTLE_BQ;

  const epSquare = algebraicToSq(parts[3] || '-');
  const halfmove = parseInt(parts[4] || '0', 10) || 0;
  const fullmove = parseInt(parts[5] || '1', 10) || 1;
  const ruleMode = options.ruleMode === RULE_KING_SLAYER ? RULE_KING_SLAYER : RULE_CLASSIC;
  const kingMaxHp = options.kingMaxHp ?? KING_SLAYER_MAX_HP;

  return {
    board,
    turn,
    castling,
    epSquare,
    halfmove,
    fullmove,
    kingSq,
    ruleMode,
    kingMaxHp,
    kingHp: {
      w: options.kingHp?.w ?? kingMaxHp,
      b: options.kingHp?.b ?? kingMaxHp
    },
    captured: { w: [], b: [] }, // pieces captured BY white / BY black
    history: [],
    lastMove: null,
    duelOutcomeGameOver: null
  };
}

export function createInitialGame(options = {}) {
  return createGameFromFEN(START_FEN, options);
}

/**
 * Serialize state back to a FEN string.
 */
export function toFEN(state) {
  const rows = [];
  for (let r = 0; r < 8; r++) {
    let empty = 0;
    let rowStr = '';
    for (let c = 0; c < 8; c++) {
      const code = state.board[(r << 3) | c];
      if (code === 0) {
        empty++;
      } else {
        if (empty > 0) {
          rowStr += String(empty);
          empty = 0;
        }
        const ch = TYPE_CHARS[Math.abs(code)];
        rowStr += code > 0 ? ch.toUpperCase() : ch;
      }
    }
    if (empty > 0) rowStr += String(empty);
    rows.push(rowStr);
  }

  let castleStr = '';
  if (state.castling & CASTLE_WK) castleStr += 'K';
  if (state.castling & CASTLE_WQ) castleStr += 'Q';
  if (state.castling & CASTLE_BK) castleStr += 'k';
  if (state.castling & CASTLE_BQ) castleStr += 'q';
  if (!castleStr) castleStr = '-';

  return [
    rows.join('/'),
    state.turn,
    castleStr,
    sqToAlgebraic(state.epSquare),
    String(state.halfmove),
    String(state.fullmove)
  ].join(' ');
}

export function cloneState(state) {
  return {
    board: new Int8Array(state.board),
    turn: state.turn,
    castling: state.castling,
    epSquare: state.epSquare,
    halfmove: state.halfmove,
    fullmove: state.fullmove,
    kingSq: { w: state.kingSq.w, b: state.kingSq.b },
    ruleMode: state.ruleMode || RULE_CLASSIC,
    kingMaxHp: state.kingMaxHp ?? KING_SLAYER_MAX_HP,
    kingHp: {
      w: state.kingHp?.w ?? KING_SLAYER_MAX_HP,
      b: state.kingHp?.b ?? KING_SLAYER_MAX_HP
    },
    captured: {
      w: state.captured.w.slice(),
      b: state.captured.b.slice()
    },
    history: state.history.slice(),
    lastMove: state.lastMove ? { ...state.lastMove } : null,
    duelOutcomeGameOver: state.duelOutcomeGameOver ? { ...state.duelOutcomeGameOver } : null
  };
}

export function getPieceAt(state, sq) {
  if (sq < 0 || sq > 63) return null;
  return pieceCodeToInfo(state.board[sq]);
}

/**
 * Returns true if `sq` is attacked by any piece of `byColor` ('w' or 'b').
 */
export function isSquareAttacked(board, sq, byColor) {
  const r = sq >> 3;
  const c = sq & 7;
  const sign = byColor === 'w' ? 1 : -1;

  // Pawn attacks: white pawns attack upward (from r+1), black pawns attack downward (from r-1)
  const pawnRow = byColor === 'w' ? r + 1 : r - 1;
  if (pawnRow >= 0 && pawnRow < 8) {
    const pawnCode = sign * PAWN;
    if (c > 0 && board[(pawnRow << 3) | (c - 1)] === pawnCode) return true;
    if (c < 7 && board[(pawnRow << 3) | (c + 1)] === pawnCode) return true;
  }

  // Knight attacks
  const knightCode = sign * KNIGHT;
  for (let i = 0; i < 8; i++) {
    const nr = r + KNIGHT_DELTAS[i][0];
    const nc = c + KNIGHT_DELTAS[i][1];
    if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
      if (board[(nr << 3) | nc] === knightCode) return true;
    }
  }

  // King attacks
  const kingCode = sign * KING;
  for (let i = 0; i < 8; i++) {
    const kr = r + KING_DELTAS[i][0];
    const kc = c + KING_DELTAS[i][1];
    if (kr >= 0 && kr < 8 && kc >= 0 && kc < 8) {
      if (board[(kr << 3) | kc] === kingCode) return true;
    }
  }

  // Diagonal sliders (Bishop / Queen)
  const bishopCode = sign * BISHOP;
  const queenCode = sign * QUEEN;
  for (let i = 0; i < 4; i++) {
    const dr = BISHOP_DIRS[i][0];
    const dc = BISHOP_DIRS[i][1];
    let nr = r + dr;
    let nc = c + dc;
    while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
      const p = board[(nr << 3) | nc];
      if (p !== 0) {
        if (p === bishopCode || p === queenCode) return true;
        break;
      }
      nr += dr;
      nc += dc;
    }
  }

  // Orthogonal sliders (Rook / Queen)
  const rookCode = sign * ROOK;
  for (let i = 0; i < 4; i++) {
    const dr = ROOK_DIRS[i][0];
    const dc = ROOK_DIRS[i][1];
    let nr = r + dr;
    let nc = c + dc;
    while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
      const p = board[(nr << 3) | nc];
      if (p !== 0) {
        if (p === rookCode || p === queenCode) return true;
        break;
      }
      nr += dr;
      nc += dc;
    }
  }

  return false;
}

export function isInCheck(state, color = state.turn) {
  const ksq = state.kingSq[color];
  if (ksq < 0) return false;
  return isSquareAttacked(state.board, ksq, opponentColor(color));
}

/**
 * Generates pseudo-legal moves for the current side to move.
 * Castling moves already check emptiness and attack rules on traversed squares.
 */
export function generatePseudoLegalMoves(state) {
  const moves = [];
  const board = state.board;
  const turn = state.turn;
  const sign = turn === 'w' ? 1 : -1;
  const enemy = opponentColor(turn);

  for (let sq = 0; sq < 64; sq++) {
    const code = board[sq];
    if (code === 0 || (code > 0) !== (turn === 'w')) continue;

    const abs = Math.abs(code);
    const r = sq >> 3;
    const c = sq & 7;

    if (abs === PAWN) {
      const dir = turn === 'w' ? -1 : 1;
      const startRow = turn === 'w' ? 6 : 1;
      const promoRow = turn === 'w' ? 0 : 7;
      const nr = r + dir;

      if (nr >= 0 && nr < 8) {
        const fwdSq = (nr << 3) | c;
        // Single step forward
        if (board[fwdSq] === 0) {
          if (nr === promoRow) {
            for (const promo of ['q', 'r', 'b', 'n']) {
              moves.push({
                from: sq, to: fwdSq, piece: code,
                captured: 0, capturedSq: -1,
                promotion: promo, isEnPassant: false, isCastle: null
              });
            }
          } else {
            moves.push({
              from: sq, to: fwdSq, piece: code,
              captured: 0, capturedSq: -1,
              promotion: null, isEnPassant: false, isCastle: null
            });
            // Double step from starting rank
            if (r === startRow) {
              const dblSq = ((r + dir * 2) << 3) | c;
              if (board[dblSq] === 0) {
                moves.push({
                  from: sq, to: dblSq, piece: code,
                  captured: 0, capturedSq: -1,
                  promotion: null, isEnPassant: false, isCastle: null
                });
              }
            }
          }
        }

        // Diagonal captures & en passant
        for (const dc of [-1, 1]) {
          const nc = c + dc;
          if (nc < 0 || nc > 7) continue;
          const targetSq = (nr << 3) | nc;
          const targetCode = board[targetSq];

          if (targetCode !== 0 && (targetCode > 0) !== (turn === 'w')) {
            if (nr === promoRow) {
              for (const promo of ['q', 'r', 'b', 'n']) {
                moves.push({
                  from: sq, to: targetSq, piece: code,
                  captured: targetCode, capturedSq: targetSq,
                  promotion: promo, isEnPassant: false, isCastle: null
                });
              }
            } else {
              moves.push({
                from: sq, to: targetSq, piece: code,
                captured: targetCode, capturedSq: targetSq,
                promotion: null, isEnPassant: false, isCastle: null
              });
            }
          } else if (targetSq === state.epSquare) {
            const capSq = (r << 3) | nc;
            const capCode = board[capSq];
            if (capCode === -sign * PAWN) {
              moves.push({
                from: sq, to: targetSq, piece: code,
                captured: capCode, capturedSq: capSq,
                promotion: null, isEnPassant: true, isCastle: null
              });
            }
          }
        }
      }
    } else if (abs === KNIGHT) {
      for (let i = 0; i < 8; i++) {
        const nr = r + KNIGHT_DELTAS[i][0];
        const nc = c + KNIGHT_DELTAS[i][1];
        if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
        const to = (nr << 3) | nc;
        const target = board[to];
        if (target === 0 || (target > 0) !== (turn === 'w')) {
          moves.push({
            from: sq, to, piece: code,
            captured: target, capturedSq: target !== 0 ? to : -1,
            promotion: null, isEnPassant: false, isCastle: null
          });
        }
      }
    } else if (abs === BISHOP || abs === ROOK || abs === QUEEN) {
      const dirs = abs === BISHOP ? BISHOP_DIRS : abs === ROOK ? ROOK_DIRS : [...BISHOP_DIRS, ...ROOK_DIRS];
      for (let i = 0; i < dirs.length; i++) {
        const dr = dirs[i][0];
        const dc = dirs[i][1];
        let nr = r + dr;
        let nc = c + dc;
        while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
          const to = (nr << 3) | nc;
          const target = board[to];
          if (target === 0) {
            moves.push({
              from: sq, to, piece: code,
              captured: 0, capturedSq: -1,
              promotion: null, isEnPassant: false, isCastle: null
            });
          } else {
            if ((target > 0) !== (turn === 'w')) {
              moves.push({
                from: sq, to, piece: code,
                captured: target, capturedSq: to,
                promotion: null, isEnPassant: false, isCastle: null
              });
            }
            break;
          }
          nr += dr;
          nc += dc;
        }
      }
    } else if (abs === KING) {
      for (let i = 0; i < 8; i++) {
        const nr = r + KING_DELTAS[i][0];
        const nc = c + KING_DELTAS[i][1];
        if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
        const to = (nr << 3) | nc;
        const target = board[to];
        if (target === 0 || (target > 0) !== (turn === 'w')) {
          moves.push({
            from: sq, to, piece: code,
            captured: target, capturedSq: target !== 0 ? to : -1,
            promotion: null, isEnPassant: false, isCastle: null
          });
        }
      }

      // Castling
      const checkCastleSafety = state.ruleMode !== RULE_KING_SLAYER;
      if (turn === 'w' && sq === 60) {
        if (
          (state.castling & CASTLE_WK) &&
          board[61] === 0 && board[62] === 0 && board[63] === ROOK &&
          (!checkCastleSafety || (
            !isSquareAttacked(board, 60, enemy) &&
            !isSquareAttacked(board, 61, enemy) &&
            !isSquareAttacked(board, 62, enemy)
          ))
        ) {
          moves.push({
            from: 60, to: 62, piece: code,
            captured: 0, capturedSq: -1,
            promotion: null, isEnPassant: false, isCastle: 'K'
          });
        }
        if (
          (state.castling & CASTLE_WQ) &&
          board[59] === 0 && board[58] === 0 && board[57] === 0 && board[56] === ROOK &&
          (!checkCastleSafety || (
            !isSquareAttacked(board, 60, enemy) &&
            !isSquareAttacked(board, 59, enemy) &&
            !isSquareAttacked(board, 58, enemy)
          ))
        ) {
          moves.push({
            from: 60, to: 58, piece: code,
            captured: 0, capturedSq: -1,
            promotion: null, isEnPassant: false, isCastle: 'Q'
          });
        }
      } else if (turn === 'b' && sq === 4) {
        if (
          (state.castling & CASTLE_BK) &&
          board[5] === 0 && board[6] === 0 && board[7] === -ROOK &&
          (!checkCastleSafety || (
            !isSquareAttacked(board, 4, enemy) &&
            !isSquareAttacked(board, 5, enemy) &&
            !isSquareAttacked(board, 6, enemy)
          ))
        ) {
          moves.push({
            from: 4, to: 6, piece: code,
            captured: 0, capturedSq: -1,
            promotion: null, isEnPassant: false, isCastle: 'k'
          });
        }
        if (
          (state.castling & CASTLE_BQ) &&
          board[3] === 0 && board[2] === 0 && board[1] === 0 && board[0] === -ROOK &&
          (!checkCastleSafety || (
            !isSquareAttacked(board, 4, enemy) &&
            !isSquareAttacked(board, 3, enemy) &&
            !isSquareAttacked(board, 2, enemy)
          ))
        ) {
          moves.push({
            from: 4, to: 2, piece: code,
            captured: 0, capturedSq: -1,
            promotion: null, isEnPassant: false, isCastle: 'q'
          });
        }
      }
    }
  }

  return moves;
}

/**
 * Fast in-place move execution for perft and AI search.
 * Returns an undo record for `unmakeMoveInPlace`.
 */
export function makeMoveInPlace(state, move) {
  const board = state.board;
  const undo = {
    castling: state.castling,
    epSquare: state.epSquare,
    halfmove: state.halfmove,
    fullmove: state.fullmove,
    kingSqW: state.kingSq.w,
    kingSqB: state.kingSq.b,
    captured: move.captured
  };

  const turn = state.turn;
  const sign = turn === 'w' ? 1 : -1;

  board[move.from] = 0;

  if (move.isEnPassant) {
    board[move.capturedSq] = 0;
  }

  const placedPiece = move.promotion ? sign * CHAR_TO_TYPE[move.promotion] : move.piece;
  board[move.to] = placedPiece;

  // Move castling rook
  if (move.isCastle === 'K') {
    board[63] = 0;
    board[61] = ROOK;
  } else if (move.isCastle === 'Q') {
    board[56] = 0;
    board[59] = ROOK;
  } else if (move.isCastle === 'k') {
    board[7] = 0;
    board[5] = -ROOK;
  } else if (move.isCastle === 'q') {
    board[0] = 0;
    board[3] = -ROOK;
  }

  // Update king square tracker
  if (Math.abs(move.piece) === KING) {
    state.kingSq[turn] = move.to;
  }
  if (Math.abs(move.captured) === KING) {
    state.kingSq[opponentColor(turn)] = -1;
  }

  // Update castling rights
  state.castling &= CASTLING_MASK[move.from] & CASTLING_MASK[move.to];

  // Update en passant target square
  if (Math.abs(move.piece) === PAWN && Math.abs(move.to - move.from) === 16) {
    state.epSquare = (move.from + move.to) >> 1;
  } else {
    state.epSquare = -1;
  }

  // Clocks
  if (Math.abs(move.piece) === PAWN || move.captured !== 0) {
    state.halfmove = 0;
  } else {
    state.halfmove++;
  }
  if (turn === 'b') {
    state.fullmove++;
  }

  state.turn = opponentColor(turn);
  return undo;
}

export function unmakeMoveInPlace(state, move, undo) {
  const board = state.board;
  state.turn = opponentColor(state.turn);
  state.castling = undo.castling;
  state.epSquare = undo.epSquare;
  state.halfmove = undo.halfmove;
  state.fullmove = undo.fullmove;
  state.kingSq.w = undo.kingSqW;
  state.kingSq.b = undo.kingSqB;

  board[move.from] = move.piece;
  if (move.isEnPassant) {
    board[move.to] = 0;
    board[move.capturedSq] = undo.captured;
  } else {
    board[move.to] = undo.captured;
  }

  if (move.isCastle === 'K') {
    board[61] = 0;
    board[63] = ROOK;
  } else if (move.isCastle === 'Q') {
    board[59] = 0;
    board[56] = ROOK;
  } else if (move.isCastle === 'k') {
    board[5] = 0;
    board[7] = -ROOK;
  } else if (move.isCastle === 'q') {
    board[3] = 0;
    board[0] = -ROOK;
  }
}

/**
 * Generates all strictly legal moves for the current side to move.
 * In King Slayer mode, checks do not restrict movement and pieces can directly attack the enemy King.
 */
export function generateLegalMoves(state) {
  if (state.duelOutcomeGameOver) return [];
  if (state.kingSq.w < 0 || state.kingSq.b < 0) return [];
  const pseudo = generatePseudoLegalMoves(state);
  if (state.ruleMode === RULE_KING_SLAYER) {
    return pseudo;
  }

  const legal = [];
  const mover = state.turn;
  const enemy = opponentColor(mover);

  for (let i = 0; i < pseudo.length; i++) {
    const m = pseudo[i];
    const undo = makeMoveInPlace(state, m);
    const ksq = state.kingSq[mover];
    const safe = ksq >= 0 && !isSquareAttacked(state.board, ksq, enemy);
    unmakeMoveInPlace(state, m, undo);
    if (safe) legal.push(m);
  }
  return legal;
}

export function getLegalMovesFrom(state, sq) {
  return generateLegalMoves(state).filter((m) => m.from === sq);
}

/**
 * Format a move in Standard Algebraic Notation (SAN) given the state BEFORE the move.
 */
export function formatSAN(state, move, allLegalMoves = null) {
  if (move.isCastle === 'K' || move.isCastle === 'k') return 'O-O';
  if (move.isCastle === 'Q' || move.isCastle === 'q') return 'O-O-O';

  const abs = Math.abs(move.piece);
  const isCapture = move.captured !== 0;
  let san = '';

  if (abs === PAWN) {
    if (isCapture) {
      san += FILES[move.from & 7] + 'x';
    }
    san += sqToAlgebraic(move.to);
    if (move.promotion) {
      san += '=' + move.promotion.toUpperCase();
    }
  } else {
    san += TYPE_CHARS[abs].toUpperCase();
    const legal = allLegalMoves || generateLegalMoves(state);
    const ambiguous = legal.filter(
      (m) => m.from !== move.from && m.to === move.to && m.piece === move.piece
    );
    if (ambiguous.length > 0) {
      const sameFile = ambiguous.some((m) => (m.from & 7) === (move.from & 7));
      const sameRank = ambiguous.some((m) => (m.from >> 3) === (move.from >> 3));
      if (!sameFile) {
        san += FILES[move.from & 7];
      } else if (!sameRank) {
        san += String(8 - (move.from >> 3));
      } else {
        san += sqToAlgebraic(move.from);
      }
    }
    if (isCapture) san += 'x';
    san += sqToAlgebraic(move.to);
  }

  // Append check / checkmate suffix
  const next = cloneState(state);
  makeMoveInPlace(next, move);
  if (Math.abs(move.captured) === KING) {
    san += '#';
  } else if (isInCheck(next, next.turn)) {
    if (next.ruleMode === RULE_KING_SLAYER) {
      san += '+';
    } else {
      const replies = generateLegalMoves(next);
      san += replies.length === 0 ? '#' : '+';
    }
  }

  return san;
}

/**
 * Apply a normal chess move (or attacker-won capture) immutably, updating history, captured trays & persistent King HP.
 */
export function applyMove(state, move, options = {}) {
  const san = formatSAN(state, move);
  const next = cloneState(state);
  const mover = state.turn;
  const enemy = opponentColor(mover);

  makeMoveInPlace(next, move);

  if (move.captured !== 0) {
    next.captured[mover].push(pieceCodeToInfo(move.captured));
  }

  // Persist attacking King's remaining HP across rounds in King Slayer mode (never increases above duel-start HP)
  if (next.ruleMode === RULE_KING_SLAYER && Math.abs(move.piece) === KING && options.attackerHp != null) {
    next.kingHp[mover] = Math.max(1, Math.min(state.kingHp[mover], Math.ceil(options.attackerHp)));
  }

  // Slaying the enemy King wins the game immediately!
  if (Math.abs(move.captured) === KING) {
    next.kingSq[enemy] = -1;
    next.kingHp[enemy] = 0;
    const atkInfo = pieceCodeToInfo(move.piece);
    next.duelOutcomeGameOver = {
      winner: mover,
      reason: 'king-slain',
      label: 'King Slain',
      message: `${mover === 'w' ? 'White' : 'Black'}'s ${pieceTypeName(atkInfo?.type)} defeated ${enemy === 'w' ? 'White' : 'Black'}'s King in combat!`
    };
  }

  next.lastMove = {
    from: move.from,
    to: move.to,
    capturedSq: move.capturedSq,
    isDuel: Boolean(options.isDuel),
    duelWinner: options.duelWinner || null
  };

  next.history.push({
    moveNumber: state.fullmove,
    color: mover,
    san: options.isDuel ? `${san} [WIN]` : san,
    from: move.from,
    to: move.to,
    isDuel: Boolean(options.isDuel),
    duelWinner: options.duelWinner || null
  });

  return next;
}

/**
 * Apply the outcome when the DEFENDER wins a capture duel:
 * - Attacker piece is removed from its origin square.
 * - Defender stays on its square (if defender is a King in King Slayer mode, its remaining HP persists!).
 * - Turn passes to the defending side as if a move had been made.
 * - If attacker was the King, defending side wins immediately ("King Slain").
 * - In Classic mode only: if removing the attacker exposes the attacker's own King to check, defending side wins ("Exposed King").
 */
export function applyDuelDefeat(state, move, options = {}) {
  const next = cloneState(state);
  const attackerColor = state.turn;
  const defenderColor = opponentColor(attackerColor);
  const attackerCode = next.board[move.from];
  const attackerInfo = pieceCodeToInfo(attackerCode);
  const defenderInfo = pieceCodeToInfo(move.captured);

  // Remove attacker from board; defender remains in place
  next.board[move.from] = 0;

  // Update castling rights if attacker was a king or rook on its home square
  next.castling &= CASTLING_MASK[move.from];

  // Clear en passant square
  next.epSquare = -1;

  // Reset halfmove clock because a piece was eliminated; increment fullmove if Black acted
  next.halfmove = 0;
  if (attackerColor === 'b') {
    next.fullmove++;
  }

  // Defender gets credit for eliminating the attacker
  if (attackerInfo) {
    next.captured[defenderColor].push(attackerInfo);
  }

  // Persist defending King's remaining HP after winning a fight in King Slayer mode
  if (next.ruleMode === RULE_KING_SLAYER && Math.abs(move.captured) === KING && options.defenderHp != null) {
    next.kingHp[defenderColor] = Math.max(1, Math.min(state.kingHp[defenderColor], Math.ceil(options.defenderHp)));
  }

  // Pass turn to defender
  next.turn = defenderColor;

  // Check special duel-loss game-ending rules
  if (Math.abs(attackerCode) === KING) {
    next.kingSq[attackerColor] = -1;
    next.kingHp[attackerColor] = 0;
    next.duelOutcomeGameOver = {
      winner: defenderColor,
      reason: 'king-slain',
      label: 'King Slain',
      message: `${attackerColor === 'w' ? 'White' : 'Black'}'s King fell in combat!`
    };
  } else if (next.ruleMode !== RULE_KING_SLAYER) {
    const ksq = next.kingSq[attackerColor];
    if (ksq >= 0 && isSquareAttacked(next.board, ksq, defenderColor)) {
      next.duelOutcomeGameOver = {
        winner: defenderColor,
        reason: 'exposed-king',
        label: 'Exposed King',
        message: `Losing the ${pieceTypeName(attackerInfo?.type)} exposed ${attackerColor === 'w' ? 'White' : 'Black'}'s King to check!`
      };
    }
  }

  const atkSym = attackerInfo ? (attackerInfo.type === 'p' ? '' : attackerInfo.type.toUpperCase()) : '';
  const defSq = sqToAlgebraic(move.to);
  const notation = `${atkSym}${sqToAlgebraic(move.from)}x${defSq} [DEF]`;

  next.lastMove = {
    from: move.from,
    to: move.to,
    capturedSq: move.capturedSq,
    isDuel: true,
    duelWinner: 'defender'
  };

  next.history.push({
    moveNumber: state.fullmove,
    color: attackerColor,
    san: notation,
    from: move.from,
    to: move.to,
    isDuel: true,
    duelWinner: 'defender',
    defenderType: defenderInfo?.type || null
  });

  return next;
}

/**
 * Checks for insufficient mating material (K vs K, K+B vs K, K+N vs K).
 */
export function isInsufficientMaterial(state) {
  const pieces = [];
  for (let sq = 0; sq < 64; sq++) {
    const code = state.board[sq];
    if (code === 0) continue;
    const abs = Math.abs(code);
    if (abs === KING) continue;
    if (abs === PAWN || abs === ROOK || abs === QUEEN) return false;
    pieces.push({ code, abs, sq });
  }
  if (pieces.length <= 1) return true; // K vs K, K+N vs K, K+B vs K
  if (pieces.length === 2 && pieces[0].abs === BISHOP && pieces[1].abs === BISHOP) {
    // Same-colored bishops
    const c0 = ((pieces[0].sq >> 3) + (pieces[0].sq & 7)) & 1;
    const c1 = ((pieces[1].sq >> 3) + (pieces[1].sq & 7)) & 1;
    if (c0 === c1) return true;
  }
  return false;
}

/**
 * Evaluate the current game status (ongoing, checkmate, stalemate, draw, or duel-induced game over).
 */
export function getGameStatus(state) {
  if (state.duelOutcomeGameOver) {
    return {
      isOver: true,
      winner: state.duelOutcomeGameOver.winner,
      reason: state.duelOutcomeGameOver.reason,
      label: state.duelOutcomeGameOver.label,
      message: state.duelOutcomeGameOver.message,
      inCheck: false
    };
  }

  // Direct King elimination check (King Slayer primary win condition)
  if (state.kingSq.w < 0) {
    return {
      isOver: true,
      winner: 'b',
      reason: 'king-slain',
      label: 'King Slain',
      message: "White's King fell in combat!",
      inCheck: false
    };
  }
  if (state.kingSq.b < 0) {
    return {
      isOver: true,
      winner: 'w',
      reason: 'king-slain',
      label: 'King Slain',
      message: "Black's King fell in combat!",
      inCheck: false
    };
  }

  const inCheck = isInCheck(state, state.turn);
  const legalMoves = generateLegalMoves(state);

  if (legalMoves.length === 0) {
    if (state.ruleMode !== RULE_KING_SLAYER && inCheck) {
      const winner = opponentColor(state.turn);
      return {
        isOver: true,
        winner,
        reason: 'checkmate',
        label: 'Checkmate',
        message: `${winner === 'w' ? 'White' : 'Black'} wins by checkmate!`,
        inCheck: true
      };
    }
    return {
      isOver: true,
      winner: null,
      reason: 'stalemate',
      label: 'Stalemate',
      message: 'Draw by stalemate.',
      inCheck: false
    };
  }

  if (state.halfmove >= 100) {
    return {
      isOver: true,
      winner: null,
      reason: 'fifty-move',
      label: '50-Move Draw',
      message: 'Draw by 50-move rule.',
      inCheck
    };
  }

  // In King Slayer mode, even K vs K can duel to the death — only Classic calls insufficient material
  if (state.ruleMode !== RULE_KING_SLAYER && isInsufficientMaterial(state)) {
    return {
      isOver: true,
      winner: null,
      reason: 'insufficient-material',
      label: 'Draw',
      message: 'Draw by insufficient material.',
      inCheck
    };
  }

  return {
    isOver: false,
    winner: null,
    reason: null,
    label: inCheck ? (state.ruleMode === RULE_KING_SLAYER ? 'King Threatened' : 'Check') : 'Playing',
    message: '',
    inCheck
  };
}

/**
 * Perft (performance / move-generation verification test).
 * Counts leaf nodes at `depth` plies from `state`.
 */
export function perft(state, depth) {
  if (depth === 0) return 1;
  const moves = generateLegalMoves(state);
  if (depth === 1) return moves.length;

  let nodes = 0;
  for (let i = 0; i < moves.length; i++) {
    const undo = makeMoveInPlace(state, moves[i]);
    nodes += perft(state, depth - 1);
    unmakeMoveInPlace(state, moves[i], undo);
  }
  return nodes;
}

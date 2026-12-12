import test from 'node:test';
import assert from 'node:assert/strict';
import { LINES, LinePicker } from '../src/ui/trashTalk.js';

test('Trash talk: every event key used by the game has lines', () => {
  const required = [
    'intro', 'hit', 'big_hit', 'streak', 'got_hit', 'got_big_hit', 'tilt', 'dodge',
    'enemy_low', 'self_low', 'enemy_reload', 'self_reload', 'enemy_ability', 'clock', 'idle',
    'win_ko', 'win_timeout', 'lose_ko', 'lose_timeout',
    'chess_start', 'chess_move', 'chess_check_give', 'chess_check_take', 'chess_human_move',
    'chess_capture_threat', 'chess_castle', 'chess_promote', 'chess_duel_won', 'chess_duel_lost',
    'chess_idle', 'chess_game_win', 'chess_game_lose'
  ];
  for (const t of ['p', 'n', 'b', 'r', 'q', 'k']) required.push(`intro_${t}`, `ability_${t}`);
  for (const key of required) {
    assert.ok(Array.isArray(LINES[key]) && LINES[key].length > 0, `missing lines for ${key}`);
  }
  const total = Object.values(LINES).reduce((n, l) => n + l.length, 0);
  assert.ok(total >= 250, `expected a big dialogue bank, got ${total}`);
});

test('Trash talk: picker fills tokens and avoids immediate repeats', () => {
  const picker = new LinePicker({ a: ['{me} vs {you}', 'two', 'three', 'four'] });
  let seeded = 0.1;
  const p2 = new LinePicker({ a: ['x', 'y', 'z'] }, () => (seeded = (seeded + 0.37) % 1));
  const seen = [];
  for (let i = 0; i < 30; i++) seen.push(p2.pick('a'));
  for (let i = 1; i < seen.length; i++) assert.notEqual(seen[i], seen[i - 1]);
  const line = new LinePicker({ a: ['{me} vs {you}'] }).pick('a', { me: 'Rook', you: 'Pawn' });
  assert.equal(line, 'Rook vs Pawn');
  assert.equal(picker.pick('missing'), null);
});

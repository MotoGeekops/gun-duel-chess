/**
 * AI Trash Talk
 * Cartoon speech bubbles that float beside the CPU fighter's head (duels) or above the CPU's
 * pieces (chess mode), fed by a big no-repeat dialogue bank keyed by game events.
 *
 * Tokens in lines: {me} = the CPU's piece name, {you} = the player's piece name.
 */

import * as THREE from 'three';
import { sfx } from '../audio/sfx.js';

const PIECE_NAMES = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };

// ---------------------------------------------------------------------------
// Dialogue bank
// ---------------------------------------------------------------------------
export const LINES = {
  // ---- Duel intro (generic) ----
  intro: [
    'Oh look, a {you}. Adorable.',
    'You picked the wrong square, buddy.',
    'Say goodbye to your little {you}.',
    'I hope you saved your game.',
    'Lock in. Or don\'t. Won\'t matter.',
    'This board ain\'t big enough for both of us.',
    'Let\'s make this quick. I have a game to win.',
    'Step into my office, {you}.',
    'I\'ve seen scarier pieces in a checkers set.',
    'You brought a {you} to a {me} fight?',
    'Your aim better be better than your openings.',
    'Ready? Doesn\'t matter. Here I come.',
    'I\'ll make it painless. Probably.',
    'Is this your first duel? It shows.',
    'Hope you like the taste of hardwood.',
    'Pull the trigger. I dare you.'
  ],

  // ---- Duel intro flavored by the CPU's own piece ----
  intro_p: [
    'Small? Sure. Deadly? Also sure.',
    'Every Pawn dreams of being a Queen. I dream of beating you.',
    'Don\'t underestimate the little guy.',
    'Fastest Pawn in the West. Draw.',
    'I\'m expendable. You\'re about to be.'
  ],
  intro_n: [
    'L is for "Lights out."',
    'I jump over walls. And over your corpse.',
    'Neigh-sayers get shotgunned.',
    'Hope you like it up close and personal.',
    'Horse with a shotgun. Your worst nightmare.'
  ],
  intro_b: [
    'I see you. I always see you.',
    'One shot. That\'s all I need.',
    'I move diagonally. My bullets move straight through you.',
    'Bless this scope. Now hold still.',
    'Peek that corner. Go on.'
  ],
  intro_r: [
    'Castle? More like CASTLED ON.',
    'Rockets solve everything.',
    'I am the wall. You are the splat.',
    'Splash damage is my love language.',
    'Find cover. I\'ll find the explosion radius.'
  ],
  intro_q: [
    'Bow before the Queen. Or don\'t, it\'s easier to hit you standing.',
    'Minigun goes brrrrr.',
    'I didn\'t become Queen by being nice.',
    'Twelve hundred rounds a minute, darling.',
    'Kneel. That\'s an order.'
  ],
  intro_k: [
    'You dare raise a weapon against your King?',
    'Royal decree: you lose.',
    'Crown\'s heavy. So is my plasma cannon.',
    'Guards! Oh wait, I AM the guard.',
    'Kneel peasant, and maybe I\'ll aim for the legs.'
  ],

  // ---- CPU hit the player ----
  hit: [
    'Ding!',
    'Got you!',
    'That one\'s gonna leave a mark.',
    'Too easy.',
    'Did that tickle?',
    'Stand still, it hurts less.',
    'Bullseye!',
    'Hello? Is your cover on vacation?',
    'Hold that.',
    'Clean shot. Thanks for posing.',
    'Your {you} is looking a bit chipped.',
    'Sanding you down, one shot at a time.',
    'Right in the woodgrain!',
    'Free damage, thanks!',
    'You\'re making this way too easy.',
    'Pop!'
  ],
  big_hit: [
    'BOOM! Headshot!',
    'Oof. That was a big one.',
    'Crit! Sorry, not sorry.',
    'Feel THAT one?',
    'Splinters everywhere!',
    'That\'s gonna need wood glue.',
    'Massive. Just like my ELO.'
  ],
  streak: [
    'Combo! Keep standing there.',
    'Are you even moving?',
    'This is target practice now.',
    'Hit, hit, hit. You\'re a piñata.',
    'Somebody turn off aim assist, it\'s not fair.',
    'Do you need a minute?'
  ],

  // ---- Player hit the CPU ----
  got_hit: [
    'Ow! Lucky shot.',
    'Hey! I just got polished!',
    'Hah, barely felt it.',
    'Okay, okay, you get one.',
    'Rude!',
    'That was a warning shot, right?',
    'You call that a hit?',
    'Lucky.',
    'Grr.',
    'Scratch. Just a scratch.',
    'My paint job!',
    'Not the face!'
  ],
  got_big_hit: [
    'OW! Okay that one hurt.',
    'Who taught you to aim?!',
    'HEY. Not cool.',
    'Was that a hit or a hit-and-run?!',
    'Whoa, whoa, easy!'
  ],
  tilt: [
    'Stop. Hitting. Me.',
    'Okay you\'re cheating. Reported.',
    'Lag! That was lag!',
    'My controller\'s unplugged, hold on.',
    'Fine! FINE! You can aim! Happy?!',
    'I\'m letting you win. Obviously.'
  ],
  dodge: [
    'Can\'t touch this!',
    'Missed me!',
    'Shields up, sucker.',
    'Nope!',
    'Too slow!'
  ],

  // ---- Health thresholds ----
  enemy_low: [
    'You\'re one shot from firewood.',
    'Low HP? Should\'ve stayed on your square.',
    'I can smell the sawdust from here.',
    'Want me to call a carpenter?',
    'Any last words? Make them short.',
    'Your health bar\'s looking real thin.',
    'Almost done. Hold still for the finale.'
  ],
  self_low: [
    'This is fine. Totally fine.',
    'I\'m just getting warmed up!',
    'Ha! Exactly as planned...',
    'Okay, new strategy: panic.',
    'Low HP is my power mode!',
    'I\'ve got you right where I want me.',
    'Tis but a scratch!'
  ],

  // ---- Reloads & abilities ----
  enemy_reload: [
    'Reloading? Bad time.',
    'Oh, out of ammo? Tragic.',
    'Click click! Hah!',
    'Here I come, reload faster!',
    'Empty mag, empty skill.'
  ],
  self_reload: [
    'Hold on, reloading. Don\'t move.',
    'More bullets, coming right up.',
    'Fresh mag. Fresh pain.',
    'Time out! ...No? Okay.'
  ],
  enemy_ability: [
    'Ooh, fancy trick.',
    'That won\'t save you.',
    'Cute ability. Mine\'s better.',
    'Pressing buttons won\'t help.',
    'Nice try, magician.'
  ],
  ability_p: ['Zoom zoom!', 'Catch me if you can!', 'Can\'t hit what you can\'t see!'],
  ability_n: ['Hi-YAH! L-jump!', 'Incoming horse!', 'Over the wall I go!', 'Hold your horses. Actually, hold MY horse.'],
  ability_b: ['Blink!', 'Now you see me...', 'Teleport! Diagonally, of course.', 'Poof!'],
  ability_r: ['SHIELDS UP!', 'Fortress mode!', 'Go ahead, shoot the wall.', 'Behind the wall, nerd.'],
  ability_q: ['Grenades! Catch!', 'Here, have a present!', 'Fire in the hole!', 'Spicy pineapples incoming!'],
  ability_k: ['Royal Guard!', 'Divine protection, peasant!', 'The crown protects!', 'Heal me, minions!'],

  // ---- Clock & idle chatter ----
  clock: [
    'Tick tock! Clock\'s running out!',
    'Ten seconds. Pray.',
    'Running out of time and luck.',
    'Hurry up, I got a board to win!'
  ],
  idle: [
    'Hiding? Come out, come out!',
    'You can\'t hide behind that Pawn forever.',
    'Peekaboo! I see your hat.',
    'Are you camping? Real classy.',
    'I can hear you breathing.',
    'Come fight me like a real piece!',
    'Nice cover. Be a shame if it exploded.',
    'Still there? Wake up!',
    'Waiting on you, slowpoke.',
    'Is this a duel or a nap?',
    'Grandmaster? More like grand-MISSER.',
    'I\'ve played better duels against a toaster.',
    'You fight like a Pawn. And I\'ve met Pawns.',
    'Your strategy: hope. Mine: aim.',
    'Did you leave your skill on the other side of the board?',
    'Fun fact: hiding doesn\'t count as a move.'
  ],

  // ---- Duel end ----
  win_ko: [
    'GG EZ.',
    'Back in the box you go!',
    'Firewood. You\'re firewood now.',
    'Sit down, {you}.',
    'Another one for the captured tray!',
    'That\'s checkmate, in gun form.',
    'Should\'ve stayed home, {you}.',
    'Splinters! Beautiful splinters!',
    'Don\'t worry, there\'s always the next game.',
    'Too easy. Send a Queen next time.'
  ],
  win_timeout: [
    'Won on points. Still counts!',
    'Time\'s up, and so are you.',
    'Out-lasted AND out-classed.',
    'Judges say: me.'
  ],
  lose_ko: [
    'Noooo! My beautiful varnish!',
    'I... regret... nothing...',
    'Lag... that was... lag...',
    'Tell my Queen... I tried...',
    'This isn\'t over! ...Wait, yes it is.',
    'Ugh. Fine. One point to you.',
    'Not like this! NOT LIKE THIS!',
    'I\'ll be back. As a promoted Pawn.'
  ],
  lose_timeout: [
    'Robbed! I was robbed!',
    'The timer\'s rigged!',
    'Recount! I demand a recount!'
  ],

  // ---- Chess mode ----
  chess_start: [
    'Let\'s dance. Try to keep up.',
    'Your pieces look nervous.',
    'I\'ve calculated 14 million outcomes. You lose in all of them.',
    'Prepare to be out-played AND out-gunned.',
    'Grab some coffee. This won\'t take long.',
    'I hope you know how to shoot better than you play chess.',
    'Every capture is a gunfight. I hope you can aim.',
    'Good luck. You\'ll need a lot of it.'
  ],
  chess_move: [
    'Your move. Take your time. Or don\'t.',
    'Bet you didn\'t see that coming.',
    'Calculated.',
    'All according to plan.',
    'Hmm, interesting... for me.',
    'Positional genius, if I say so myself.',
    'Feel that pressure?',
    'Your turn. Try not to blunder.',
    'I\'m just warming up my pieces.',
    'That square looked lonely.',
    'Seventeen moves ahead. Minimum.',
    'This is called "development". Look it up.',
    'Tick tock.',
    'I could do this blindfolded.'
  ],
  chess_check_give: [
    'CHECK! Feeling the heat?',
    'Knock knock. It\'s check.',
    'Run, little King, run!',
    'Check! Where are you gonna go now?',
    'Your King looks sweaty.',
    'Check. Hope you brought armor.'
  ],
  chess_check_take: [
    'Check? Cute.',
    'Pfft, I\'ve been in worse checks.',
    'Oh no, a check. Anyway.',
    'You think THAT scares me?',
    'My King has seen things. This isn\'t one of them.'
  ],
  chess_human_move: [
    'That\'s your move? Really?',
    'Bold. Wrong, but bold.',
    'Did you mean to do that?',
    'I\'m writing that one down. Under "blunders".',
    'Oh, I love that move. For me.',
    'Hmm. No.',
    'Are you sure? Like, really sure?',
    'I saw that coming three turns ago.',
    'Interesting. Wrong, but interesting.',
    'Your coach would cry.'
  ],
  chess_capture_threat: [
    'Your {you} is mine.',
    'Hey {you}! Let\'s settle this outside.',
    'I\'m coming for your {you}.',
    'Duel me, {you}. Coward.',
    'That {you} has been bugging me.',
    'Fight me, {you}!'
  ],
  chess_threatened: [
    'You really wanna fight me?',
    'Bring it, I\'m loaded.',
    'Big mistake. Huge.',
    'Oh, you\'re attacking ME? Hilarious.',
    'You sure about that?'
  ],
  chess_castle: ['Castled. Safe and comfy.', 'King\'s tucked in. Night night.', 'Castle walls up!'],
  chess_promote: ['Promotion time! Bow to the new Queen!', 'From Pawn to POWER.', 'Glow-up complete!'],
  chess_duel_won: [
    'Told you. Who\'s next?',
    'That piece belongs to me now.',
    'Flawless. Well, almost.',
    'Another one bites the sawdust.',
    'Keep sending them, I keep winning.'
  ],
  chess_duel_lost: [
    'That was a fluke.',
    'Okay. You got lucky. Once.',
    'I meant to do that. Sacrifice!',
    'Grr. You\'ll pay for that.',
    'Enjoy it while it lasts.'
  ],
  chess_idle: [
    'Any day now...',
    'Hello? Your move.',
    'Did you fall asleep?',
    'I\'m aging over here.',
    'Thinking hard? I can tell.',
    'The clock isn\'t real but my patience is.',
    'Need a hint? Resign.'
  ],
  chess_game_win: [
    'GG! Better luck next time.',
    'Checkmate. Read it and weep.',
    'And THAT is how it\'s done.',
    'Rematch? I could use the practice. Not really.'
  ],
  chess_game_lose: [
    'GG... I guess.',
    'Rematch. Now.',
    'I wasn\'t even trying! ...I was trying.',
    'Fine. You win. This time.'
  ]
};

// ---------------------------------------------------------------------------
// No-repeat line picker
// ---------------------------------------------------------------------------
export class LinePicker {
  constructor(bank = LINES, rng = Math.random) {
    this.bank = bank;
    this.rng = rng;
    this.recent = new Map(); // key -> array of recently used indices
  }

  pick(key, vars = {}) {
    const list = this.bank[key];
    if (!list || list.length === 0) return null;
    const used = this.recent.get(key) || [];
    const memory = Math.min(list.length - 1, Math.ceil(list.length * 0.6));
    let idx = 0;
    for (let tries = 0; tries < 12; tries++) {
      idx = Math.floor(this.rng() * list.length);
      if (!used.includes(idx)) break;
    }
    used.push(idx);
    while (used.length > memory) used.shift();
    this.recent.set(key, used);
    return list[idx].replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
  }
}

// ---------------------------------------------------------------------------
// Cartoon speech bubble DOM element (lives in #floating-layer)
// ---------------------------------------------------------------------------
const SIDE_GAP_X = 70;   // px to the side of the head anchor (clears the overhead HP bar)
const SIDE_GAP_Y = 14;   // px above the head anchor
const EDGE_PAD = 12;

export class SpeechBubble {
  constructor(layer, { color = 'b', name = '' } = {}) {
    this.layer = layer;
    this.el = document.createElement('div');
    this.el.className = `tt-bubble ${color === 'w' ? 'tt-white' : 'tt-black'}`;
    this.el.innerHTML = `
      <div class="tt-tag"></div>
      <div class="tt-text"><span class="tt-shown"></span><span class="tt-hidden"></span></div>
      <svg class="tt-tail" viewBox="0 0 80 40" width="80" height="40" aria-hidden="true">
        <path class="tt-tail-fill" d="M50,0 Q38,22 6,36 Q50,26 78,0 Z" />
        <path class="tt-tail-line" d="M50,0 Q38,22 6,36 Q50,26 78,0" />
      </svg>
    `;
    this.tagEl = this.el.querySelector('.tt-tag');
    this.shownEl = this.el.querySelector('.tt-shown');
    this.hiddenEl = this.el.querySelector('.tt-hidden');
    this.tagEl.textContent = name;
    this.el.style.display = 'none';

    this.text = '';
    this.revealed = 0;
    this.life = 0;
    this.maxLife = 0;
    this.size = { w: 0, h: 0 };
    this.side = 'right';
    this.typeAccum = 0;
  }

  setName(name, color) {
    this.tagEl.textContent = name;
    this.el.classList.toggle('tt-white', color === 'w');
    this.el.classList.toggle('tt-black', color !== 'w');
  }

  get speaking() {
    return this.life > 0;
  }

  say(text) {
    if (!text) return;
    if (!this.el.isConnected) this.layer.appendChild(this.el);
    this.text = text;
    this.revealed = 0;
    this.typeAccum = 0;
    // Read time scales with length; min ~2.4s, max ~5s
    this.maxLife = Math.min(5.0, 2.0 + text.length * 0.055);
    this.life = this.maxLife;
    this.shownEl.textContent = '';
    this.hiddenEl.textContent = text; // reserves the final size so the bubble doesn't grow while typing
    this.el.style.display = 'block';
    this.el.classList.remove('tt-out');
    // Restart pop-in animation
    this.el.classList.remove('tt-pop');
    void this.el.offsetWidth;
    this.el.classList.add('tt-pop');
    this.size.w = this.el.offsetWidth;
    this.size.h = this.el.offsetHeight;
    sfx.playTaunt?.();
  }

  hide() {
    this.life = 0;
    this.el.style.display = 'none';
  }

  dispose() {
    this.hide();
    this.el.remove();
  }

  /**
   * @param anchor {x, y, visible, behindSide?} screen-space point at the speaker's head
   * @param bounds {x, y, w, h} viewport rectangle in px
   */
  update(dt, anchor, bounds) {
    if (this.life <= 0) return;
    this.life -= dt;
    if (this.life <= 0) {
      this.hide();
      return;
    }

    // Typewriter reveal (~45 chars/sec)
    if (this.revealed < this.text.length) {
      this.typeAccum += dt * 45;
      const n = Math.min(this.text.length, Math.floor(this.typeAccum));
      if (n !== this.revealed) {
        this.revealed = n;
        this.shownEl.textContent = this.text.slice(0, n);
        this.hiddenEl.textContent = this.text.slice(n);
      }
    }

    if (this.life < 0.28) this.el.classList.add('tt-out');

    if (!anchor) {
      this.el.style.visibility = 'hidden';
      return;
    }
    this.el.style.visibility = 'visible';

    const { w, h } = this.size;
    let x;
    let y;
    let docked = false;

    if (anchor.visible) {
      // Prefer the right side of the head; flip left near the edge
      let side = this.side;
      const rightFits = anchor.x + SIDE_GAP_X + w <= bounds.x + bounds.w - EDGE_PAD;
      const leftFits = anchor.x - SIDE_GAP_X - w >= bounds.x + EDGE_PAD;
      if (side === 'right' && !rightFits && leftFits) side = 'left';
      else if (side === 'left' && !leftFits && rightFits) side = 'right';
      this.side = side;
      x = side === 'right' ? anchor.x + SIDE_GAP_X : anchor.x - SIDE_GAP_X - w;
      y = anchor.y - SIDE_GAP_Y - h;
    } else {
      // Speaker is off-screen: dock against the edge they're on
      docked = true;
      const side = anchor.behindSide === 'left' ? 'left' : 'right';
      this.side = side === 'left' ? 'right' : 'left'; // tail points out toward the edge
      x = side === 'left' ? bounds.x + EDGE_PAD : bounds.x + bounds.w - EDGE_PAD - w;
      y = bounds.y + bounds.h * 0.3;
    }

    x = Math.max(bounds.x + EDGE_PAD, Math.min(bounds.x + bounds.w - EDGE_PAD - w, x));
    y = Math.max(bounds.y + EDGE_PAD + 14, Math.min(bounds.y + bounds.h - EDGE_PAD - h, y));

    this.el.classList.toggle('tt-left', this.side === 'left');
    this.el.classList.toggle('tt-docked', docked);
    this.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }
}

const _tmpV = new THREE.Vector3();

/** Project a world point to screen; when behind/off-screen, also report which side it's on. */
export function projectAnchor(gameScene, worldPos, camera, viewport = null) {
  const proj = gameScene.projectToScreen(worldPos, camera, viewport);
  if (!proj.visible) {
    camera.updateMatrixWorld();
    _tmpV.copy(worldPos).applyMatrix4(camera.matrixWorldInverse);
    proj.behindSide = _tmpV.x < 0 ? 'left' : 'right';
  }
  return proj;
}

// ---------------------------------------------------------------------------
// Duel banter: the CPU fighter talks trash during gunfights
// ---------------------------------------------------------------------------
const MIN_GAP = 2.4;      // seconds between ordinary lines
const IDLE_MIN = 6.5;
const IDLE_MAX = 10.5;

export class DuelBanter {
  constructor(layer) {
    this.layer = layer;
    this.picker = new LinePicker();
    this.bubble = null;
    this.bot = null;
    this.human = null;
    this.enabled = true;
    this._reset();
  }

  _reset() {
    this.gap = 0;
    this.idleTimer = IDLE_MIN;
    this.botHitTimes = [];
    this.humanHitTimes = [];
    this.saidEnemyLow = false;
    this.saidSelfLow = false;
    this.saidClock = false;
    this.clock = 0;
    this.lastPos = null;
  }

  start(bot, human) {
    this.stop();
    if (!this.enabled) return;
    this.bot = bot;
    this.human = human;
    this._reset();
    this.bubble = new SpeechBubble(this.layer, {
      color: bot.color,
      name: `${bot.color === 'w' ? 'White' : 'Black'} ${PIECE_NAMES[bot.type] || 'Bot'}`
    });
    this.lastPos = new THREE.Vector3(bot.x, bot.y + bot.height + 0.42, bot.z);
  }

  stop() {
    if (this.bubble) this.bubble.dispose();
    this.bubble = null;
    this.bot = null;
    this.human = null;
  }

  get active() {
    return !!(this.bubble && this.bot);
  }

  _vars() {
    return { me: PIECE_NAMES[this.bot.type], you: PIECE_NAMES[this.human.type] };
  }

  /** priority lines interrupt anything; normal lines respect the gap and a dice roll */
  say(key, { chance = 1, priority = false } = {}) {
    if (!this.active) return false;
    if (!priority) {
      if (this.gap > 0 || this.bubble.speaking) return false;
      if (Math.random() > chance) return false;
    }
    const line = this.picker.pick(key, this._vars());
    if (!line) return false;
    this.bubble.say(line);
    this.gap = this.bubble.maxLife + MIN_GAP * (0.7 + Math.random() * 0.6);
    this.idleTimer = IDLE_MIN + Math.random() * (IDLE_MAX - IDLE_MIN);
    return true;
  }

  onIntro() {
    if (!this.active) return;
    const own = `intro_${this.bot.type}`;
    this.say(Math.random() < 0.5 && LINES[own] ? own : 'intro', { priority: true });
  }

  onDamage(target, attacker, amount) {
    if (!this.active || amount <= 0) return;
    if (target === this.human && attacker === this.bot) {
      this._pushHit(this.botHitTimes);
      const hpRatio = this.human.hp / this.human.maxHp;
      if (this.human.hp > 0 && !this.saidEnemyLow && hpRatio < 0.33) {
        this.saidEnemyLow = this.say('enemy_low', { chance: 0.9 });
      } else if (this.botHitTimes.length >= 3) {
        if (this.say('streak', { chance: 0.7 })) this.botHitTimes.length = 0;
      } else if (amount >= 30) {
        this.say('big_hit', { chance: 0.6 });
      } else {
        this.say('hit', { chance: 0.3 });
      }
    } else if (target === this.bot) {
      this._pushHit(this.humanHitTimes);
      const hpRatio = this.bot.hp / this.bot.maxHp;
      if (this.bot.hp > 0 && !this.saidSelfLow && hpRatio < 0.3) {
        this.saidSelfLow = this.say('self_low', { chance: 0.9 });
      } else if (this.humanHitTimes.length >= 3) {
        if (this.say('tilt', { chance: 0.6 })) this.humanHitTimes.length = 0;
      } else if (amount >= 30) {
        this.say('got_big_hit', { chance: 0.55 });
      } else {
        this.say('got_hit', { chance: 0.28 });
      }
    }
  }

  onBlocked(target) {
    if (this.active && target === this.bot) this.say('dodge', { chance: 0.5 });
  }

  onReload(f) {
    if (!this.active) return;
    if (f === this.human) this.say('enemy_reload', { chance: 0.45 });
    else if (f === this.bot) this.say('self_reload', { chance: 0.2 });
  }

  onAbility(f) {
    if (!this.active) return;
    if (f === this.bot) this.say(`ability_${f.type}`, { chance: 0.75 });
    else if (f === this.human) this.say('enemy_ability', { chance: 0.35 });
  }

  onDuelEnd(winner, reason) {
    if (!this.active) return;
    const botWon = winner === this.bot;
    const suffix = reason === 'timeout' ? 'timeout' : 'ko';
    this.say(`${botWon ? 'win' : 'lose'}_${suffix}`, { priority: true });
  }

  _pushHit(list) {
    list.push(this.clock);
    while (list.length && this.clock - list[0] > 2.6) list.shift();
  }

  update(dt, { phase, timeRemaining, anchor, bounds }) {
    if (!this.active) return;
    this.clock += dt;
    this.gap = Math.max(0, this.gap - dt);

    if (phase === 'fighting') {
      if (!this.saidClock && timeRemaining <= 10) {
        this.saidClock = this.say('clock', { chance: 0.85 });
      }
      if (!this.bubble.speaking) {
        this.idleTimer -= dt;
        if (this.idleTimer <= 0) {
          if (!this.say('idle')) this.idleTimer = 1.5;
        }
      }
    }

    this.bubble.update(dt, anchor, bounds);
  }
}

// ---------------------------------------------------------------------------
// Chess banter: the CPU comments on the board, bubble above one of its pieces
// ---------------------------------------------------------------------------
export class ChessBanter {
  constructor(layer) {
    this.layer = layer;
    this.picker = new LinePicker();
    this.bubble = new SpeechBubble(layer);
    this.enabled = true;
    this.anchorWorld = null;
    this.gap = 0;
    this.idleTimer = 0;
  }

  /**
   * @param key dialogue key
   * @param worldPos THREE.Vector3 above the speaking piece
   * @param opts { chance, priority, color, pieceType, vars }
   */
  say(key, worldPos, { chance = 1, priority = false, color = 'b', pieceType = 'k', vars = {} } = {}) {
    if (!this.enabled) return false;
    if (!priority && (this.gap > 0 || Math.random() > chance)) return false;
    const line = this.picker.pick(key, vars);
    if (!line) return false;
    this.bubble.setName(`${color === 'w' ? 'White' : 'Black'} ${PIECE_NAMES[pieceType] || 'CPU'}`, color);
    this.anchorWorld = worldPos.clone();
    this.bubble.say(line);
    this.gap = this.bubble.maxLife + 1.2;
    return true;
  }

  hide() {
    this.bubble.hide();
    this.anchorWorld = null;
  }

  resetIdle(seconds = 22) {
    this.idleTimer = seconds;
  }

  update(dt, gameScene) {
    this.gap = Math.max(0, this.gap - dt);
    if (!this.bubble.speaking || !this.anchorWorld) return;
    const anchor = projectAnchor(gameScene, this.anchorWorld, gameScene.camera);
    this.bubble.update(dt, anchor, { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight });
  }
}

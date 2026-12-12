/**
 * Main Entry Point & Game Controller
 * Coordinates Chess Mode, CPU Opponent, Cinematic Camera Swoops,
 * Real-Time 1v1 Capture Duels, Promotion, and Game Over States.
 */

import * as THREE from 'three';
import './style.css';

import {
  createInitialGame,
  createGameFromFEN,
  getPieceAt,
  getLegalMovesFrom,
  applyMove,
  applyDuelDefeat,
  getGameStatus,
  pieceCodeToInfo,
  pieceTypeName,
  sqToAlgebraic,
  KING,
  RULE_KING_SLAYER,
  RULE_CLASSIC
} from './chess/rules.js';
import { chooseBestMove } from './chess/ai.js';
import { GameScene } from './render/scene.js';
import { BoardView, sqToWorld } from './render/board.js';
import { getPieceHeight } from './battle/physics.js';
import { ChessBanter } from './ui/trashTalk.js';
import { PieceManager } from './render/boardPieces.js';
import { CameraController } from './render/camera.js';
import { DuelArena } from './battle/arena.js';
import { UIOverlay } from './ui/overlay.js';
import { sfx } from './audio/sfx.js';
import {
  loadSettings,
  saveSettings,
  getDefaultSettings,
  VALID_CROSSHAIR_COLORS
} from './settings.js';

class GunDuelChessApp {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.floatingLayer = document.getElementById('floating-layer');
    this.uiLayer = document.getElementById('ui-layer');
    this.fpsCounterEl = document.getElementById('fps-counter');

    this.gameScene = new GameScene(this.canvas);
    this.boardView = new BoardView(this.gameScene.scene);
    this.pieceManager = new PieceManager(this.gameScene.scene);
    this.cameraCtrl = new CameraController(this.gameScene.camera, this.canvas);
    this.duelArena = new DuelArena(this.gameScene, this.cameraCtrl, this.floatingLayer);
    this.ui = new UIOverlay(this.uiLayer);
    this.banter = new ChessBanter(this.floatingLayer); // CPU trash talk on the board

    // Load & apply persisted FPS/graphics/gameplay/audio settings
    this.settings = loadSettings();
    this._applyAllSettings(this.settings);

    // FPS counter tracking
    this._fpsFrames = 0;
    this._fpsAccumMs = 0;
    this._lastRenderTime = performance.now();

    this.raycaster = new THREE.Raycaster();
    this.pointerNDC = new THREE.Vector2();

    // App state
    this.screen = 'menu'; // 'menu' | 'chess' | 'animating' | 'duel' | 'gameover'
    this.mode = 'cpu';    // 'cpu' | 'local'
    this.ruleMode = RULE_KING_SLAYER; // 'king-slayer' (default) | 'classic'
    this.humanColor = 'w';
    this.viewSide = 'w';

    this.state = createInitialGame({ ruleMode: this.ruleMode });
    this.selectedSq = -1;
    this.selectedMoves = [];
    this.cpuThinking = false;
    this.cpuTimer = null;

    // Render initial board behind main menu
    this.pieceManager.syncFromState(this.state);
    // Compile all shaders once up front so the first move / camera swoop doesn't hitch
    if (this.gameScene.prewarm) this.gameScene.prewarm();
    this.cameraCtrl.setMenuMode();

    this._bindChessClicks();
    this._showMenu();

    // Expose lightweight hook for verification & debugging
    window.__GUN_DUEL_CHESS__ = this;

    // Main render/simulation loop
    this.lastFrameTime = performance.now();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  _bindChessClicks() {
    this.canvas.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (this.screen !== 'chess' || this.cpuThinking) return;
      if (this.cameraCtrl.wasDragged()) return;

      // Ensure WebAudio wakes up on first user gesture and warm-cache real weapon SFX
      sfx.ensureContext();
      sfx.preloadWeaponSfx();

      // In vs CPU mode, block clicks when it's CPU's turn
      if (this.mode === 'cpu' && this.state.turn !== this.humanColor) return;

      const rect = this.canvas.getBoundingClientRect();
      this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      this.raycaster.setFromCamera(this.pointerNDC, this.gameScene.camera);

      // Raycast both squares and piece meshes
      const squareHits = this.raycaster.intersectObjects(this.boardView.getPickTargets(), false);
      const pieceHits = this.raycaster.intersectObjects(this.pieceManager.group.children, true);

      let clickedSq = -1;
      if (pieceHits.length > 0) {
        let obj = pieceHits[0].object;
        while (obj && obj.userData.square === undefined) {
          obj = obj.parent;
        }
        if (obj && obj.userData.square !== undefined) {
          clickedSq = obj.userData.square;
        }
      }
      if (clickedSq < 0 && squareHits.length > 0) {
        clickedSq = squareHits[0].object.userData.square;
      }

      if (clickedSq >= 0) {
        this._handleSquareClick(clickedSq);
      }
    });
  }

  _showMenu() {
    if (this.cpuTimer) {
      clearTimeout(this.cpuTimer);
      this.cpuTimer = null;
    }
    this.cpuThinking = false;
    this.duelArena.cleanup();
    this.banter.hide();
    this.boardView.setDuelMode(false);
    this.boardView.clearHighlights();
    this.screen = 'menu';
    this.state = createInitialGame({ ruleMode: this.ruleMode });
    this.pieceManager.clear(); // cancels any in-flight move callbacks from the old game
    this.pieceManager.syncFromState(this.state);
    this.cameraCtrl.setMenuMode();

    this.ui.showMainMenu({
      onStartCpu: (color, ruleMode) => this.startNewGame('cpu', color, null, ruleMode),
      onStartLocal: (ruleMode) => this.startNewGame('local', 'w', null, ruleMode),
      onOpenSettings: () => this._openSettingsModal(),
      muted: sfx.muted,
      touchMode: this.duelArena.isTouchMode(),
      onToggleMute: () => {
        const nextMuted = sfx.toggleMute();
        this._updateSettings({ muted: nextMuted });
        return nextMuted;
      }
    });
  }

  _applyAllSettings(settings) {
    this.gameScene.applyGraphicsSettings(settings);
    this.duelArena.applyGameplaySettings(settings);
    this.banter.enabled = settings.trashTalk !== false;
    if (!this.banter.enabled) this.banter.hide();
    sfx.setMuted(settings.muted);
    sfx.setVolume(settings.masterVolume);

    const xhairHex = VALID_CROSSHAIR_COLORS[settings.crosshairColor] || VALID_CROSSHAIR_COLORS.white;
    document.documentElement.style.setProperty('--xhair-color', xhairHex);

    if (this.fpsCounterEl) {
      this.fpsCounterEl.style.display = settings.showFps ? 'block' : 'none';
    }
    this.ui.setDuelTouchMode(this.duelArena.isTouchMode());
  }

  _updateSettings(patch) {
    this.settings = saveSettings({ ...this.settings, ...patch });
    this._applyAllSettings(this.settings);
    // Keep mute button label synced across both Chess HUD and Main Menu
    if ('muted' in patch) {
      const muteBtn = document.getElementById('btn-mute') || document.getElementById('menu-btn-mute');
      if (muteBtn) muteBtn.textContent = this.settings.muted ? 'Muted' : 'Sound';
    }
    return this.settings;
  }

  _resetSettings() {
    this.settings = saveSettings(getDefaultSettings());
    this._applyAllSettings(this.settings);
    const muteBtn = document.getElementById('btn-mute') || document.getElementById('menu-btn-mute');
    if (muteBtn) muteBtn.textContent = this.settings.muted ? 'Muted' : 'Sound';
    return this.settings;
  }

  _openSettingsModal() {
    this.ui.showSettingsModal({
      settings: this.settings,
      onChange: (patch) => this._updateSettings(patch),
      onReset: () => this._resetSettings()
    });
  }

  startNewGame(mode, humanColor = 'w', customFen = null, ruleMode = this.ruleMode) {
    if (this.cpuTimer) {
      clearTimeout(this.cpuTimer);
      this.cpuTimer = null;
    }
    this.duelArena.cleanup();
    this.boardView.setDuelMode(false);

    this.mode = mode;
    this.ruleMode = ruleMode === RULE_CLASSIC ? RULE_CLASSIC : RULE_KING_SLAYER;
    this.humanColor = humanColor;
    this.viewSide = mode === 'cpu' ? humanColor : 'w';
    this.state = customFen
      ? createGameFromFEN(customFen, { ruleMode: this.ruleMode })
      : createInitialGame({ ruleMode: this.ruleMode });
    this.selectedSq = -1;
    this.selectedMoves = [];
    this.cpuThinking = false;
    this.screen = 'chess';

    this.pieceManager.clear(); // fresh game: cancel in-flight move callbacks, rebuild meshes
    this.pieceManager.syncFromState(this.state);
    this.cameraCtrl.setChessMode(this.viewSide, false);
    this.banter.hide();
    this._cpuSay('chess_start', -1, { priority: true });
    this._refreshChessView();
    this._maybeTriggerCpuMove();
  }

  _cpuColor() {
    return this.humanColor === 'w' ? 'b' : 'w';
  }

  /**
   * CPU speaks from the piece on `sq` (falls back to its King if that square isn't a CPU piece).
   */
  _cpuSay(key, sq, opts = {}) {
    if (this.mode !== 'cpu') return false;
    const cpuColor = this._cpuColor();
    let piece = sq >= 0 ? getPieceAt(this.state, sq) : null;
    if (!piece || piece.color !== cpuColor) {
      sq = this.state.kingSq[cpuColor];
      piece = getPieceAt(this.state, sq);
    }
    if (!piece) return false;
    const pos = sqToWorld(sq, getPieceHeight(piece.type) + 0.3);
    return this.banter.say(key, pos, { ...opts, color: cpuColor, pieceType: piece.type });
  }

  /** The CPU piece closest to `sq` (so a nearby piece "reacts" to the player's move). */
  _nearestCpuPieceSq(sq) {
    const cpuColor = this._cpuColor();
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < 64; i++) {
      const p = getPieceAt(this.state, i);
      if (!p || p.color !== cpuColor) continue;
      const d = Math.max(Math.abs((i >> 3) - (sq >> 3)), Math.abs((i & 7) - (sq & 7)));
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  _banterAfterMove(move, status) {
    if (this.mode !== 'cpu') return;
    const moverColor = move.piece > 0 ? 'w' : 'b';
    if (moverColor === this._cpuColor()) {
      const isCastle = Math.abs(move.piece) === 6 && Math.abs((move.to & 7) - (move.from & 7)) === 2;
      if (status.inCheck) this._cpuSay('chess_check_give', move.to, { chance: 0.9 });
      else if (move.promotion) this._cpuSay('chess_promote', move.to, { priority: true });
      else if (isCastle) this._cpuSay('chess_castle', move.to, { chance: 0.7 });
      else this._cpuSay('chess_move', move.to, { chance: 0.3 });
    } else if (status.inCheck) {
      this._cpuSay('chess_check_take', -1, { chance: 0.85 });
    } else {
      this._cpuSay('chess_human_move', this._nearestCpuPieceSq(move.to), { chance: 0.22 });
    }
  }

  _refreshChessView() {
    const status = getGameStatus(this.state);
    const checkKingSq = status.inCheck ? this.state.kingSq[this.state.turn] : -1;

    this.boardView.updateHighlights({
      selectedSq: this.selectedSq,
      legalMoves: this.selectedMoves,
      lastMove: this.state.lastMove,
      checkKingSq
    });
    this.pieceManager.setSelectedSquare(this.selectedSq);

    this.ui.renderChessHUD({
      state: this.state,
      status,
      mode: this.mode,
      humanColor: this.humanColor,
      cpuThinking: this.cpuThinking,
      muted: sfx.muted,
      touchMode: this.duelArena.isTouchMode(),
      onToggleMute: () => {
        const nextMuted = sfx.toggleMute();
        this._updateSettings({ muted: nextMuted });
        this._refreshChessView();
      },
      onFlipView: () => {
        this.viewSide = this.viewSide === 'w' ? 'b' : 'w';
        this.cameraCtrl.setChessMode(this.viewSide, false);
      },
      onOpenSettings: () => this._openSettingsModal(),
      onRestart: () => this.startNewGame(this.mode, this.humanColor),
      onMenu: () => this._showMenu()
    });

    if (status.isOver) {
      if (this.screen !== 'gameover' && status.winner) {
        this._cpuSay(status.winner === this._cpuColor() ? 'chess_game_win' : 'chess_game_lose', -1, { priority: true });
      }
      this.screen = 'gameover';
      if (this.mode === 'cpu') {
        if (status.winner === this.humanColor) sfx.playVictory();
        else sfx.playDefeat();
      } else {
        sfx.playVictory();
      }
      this.ui.showGameOverModal(status, {
        onRestart: () => this.startNewGame(this.mode, this.humanColor),
        onMenu: () => this._showMenu()
      });
    }
  }

  _handleSquareClick(sq) {
    // Check if clicking a legal destination for the currently selected piece
    const matching = this.selectedMoves.filter((m) => m.to === sq);
    if (matching.length > 0) {
      this.selectedSq = -1;
      this.selectedMoves = [];
      this.pieceManager.setSelectedSquare(-1);

      // Capture move -> trigger 1v1 Gun Duel FIRST (promotion happens after duel if Pawn wins!)
      if (matching[0].captured !== 0) {
        this._startCaptureDuel(matching);
        return;
      }

      // Non-capture promotion -> ask human which piece to promote to
      if (matching.length > 1 && matching[0].promotion) {
        const moverColor = this.state.turn;
        this.screen = 'animating';
        this.ui.showPromotionModal(moverColor, (promoType) => {
          const chosen = matching.find((m) => m.promotion === promoType) || matching[0];
          this._executeNormalMove(chosen);
        });
        return;
      }

      this._executeNormalMove(matching[0]);
      return;
    }

    // Otherwise try selecting a friendly piece
    const piece = getPieceAt(this.state, sq);
    if (piece && piece.color === this.state.turn) {
      if (this.selectedSq === sq) {
        this.selectedSq = -1;
        this.selectedMoves = [];
      } else {
        this.selectedSq = sq;
        this.selectedMoves = getLegalMovesFrom(this.state, sq);
        sfx.playSelect();
      }
      this._refreshChessView();
    } else if (this.selectedSq >= 0) {
      this.selectedSq = -1;
      this.selectedMoves = [];
      this._refreshChessView();
    }
  }

  _executeNormalMove(move) {
    this.screen = 'animating';
    this.boardView.clearHighlights();

    const isKnight = Math.abs(move.piece) === 2;
    const duration = this.pieceManager.getMoveDuration(move.from, move.to, isKnight);

    // Castling: glide the rook in tandem with the King instead of teleporting it
    const isCastle = Math.abs(move.piece) === 6 && Math.abs((move.to & 7) - (move.from & 7)) === 2;
    if (isCastle) {
      const rankBase = move.from & ~7;
      const kingside = (move.to & 7) > (move.from & 7);
      const rookFrom = rankBase + (kingside ? 7 : 0);
      const rookTo = rankBase + (kingside ? 5 : 3);
      this.pieceManager.animateMove(rookFrom, rookTo, { isKnight: false, duration });
    }

    this.pieceManager.animateMove(move.from, move.to, {
      isKnight,
      duration,
      onComplete: () => {
        this.state = applyMove(this.state, move);
        this.pieceManager.syncFromState(this.state);
        sfx.playMove();

        const status = getGameStatus(this.state);
        if (status.inCheck && !status.isOver) {
          sfx.playCheck();
        }

        if (!status.isOver) {
          this.screen = 'chess';
          this._banterAfterMove(move, status);
        }
        this._refreshChessView();
        this._maybeTriggerCpuMove();
      }
    });
  }

  _maybeTriggerCpuMove() {
    if (this.screen !== 'chess') return;
    if (this.mode !== 'cpu') return;
    if (this.state.turn === this.humanColor) return;

    this.cpuThinking = true;
    this._refreshChessView();

    this.cpuTimer = setTimeout(() => {
      this.cpuTimer = null;
      if (this.screen !== 'chess') return;

      const best = chooseBestMove(this.state, { maxDepth: 3, timeBudgetMs: 650 });
      this.cpuThinking = false;
      if (!best) {
        this._refreshChessView();
        return;
      }

      if (best.captured !== 0) {
        const victim = pieceCodeToInfo(best.captured);
        const taunted = this._cpuSay('chess_capture_threat', best.from, {
          chance: 0.75,
          vars: { you: pieceTypeName(victim.type) }
        });
        if (!taunted) {
          this._startCaptureDuel([best]);
          return;
        }
        this.screen = 'animating';
        this._refreshChessView();
        this.cpuTimer = setTimeout(() => {
          this.cpuTimer = null;
          if (this.screen !== 'animating') return;
          this._startCaptureDuel([best]);
        }, 1300);
      } else {
        this._executeNormalMove(best);
      }
    }, 360);
  }

  /**
   * Launch a real-time 1v1 gunfight for a capture move!
   * `candidateMoves` has 1 move normally, or 4 promotion variants if a Pawn captures onto the last rank.
   */
  _startCaptureDuel(candidateMoves) {
    const move = candidateMoves[0];
    this.screen = 'duel';
    this.banter.hide();
    this.selectedSq = -1;
    this.selectedMoves = [];
    this.boardView.setDuelMode(true);
    sfx.playDuelStart();

    const attackerInfo = pieceCodeToInfo(move.piece);
    const defenderInfo = pieceCodeToInfo(move.captured);
    const attackerSq = move.from;
    const defenderSq = move.capturedSq;

    // All remaining pieces on the board become static cover obstacles
    const obstacles = this.pieceManager.getStaticObstacles(attackerSq, defenderSq);
    this.pieceManager.setSquaresVisible([attackerSq, defenderSq], false);

    const isKingSlayer = this.state.ruleMode === RULE_KING_SLAYER;
    const attackerStartingHp = isKingSlayer && attackerInfo.type === 'k'
      ? this.state.kingHp[attackerInfo.color]
      : null;
    const defenderStartingHp = isKingSlayer && defenderInfo.type === 'k'
      ? this.state.kingHp[defenderInfo.color]
      : null;

    // Spawn armed fighters on the board first so camera swoops behind the human fighter and pushes into its eyes
    const swoopInfo = this.duelArena.prepareSwoop({
      attackerInfo,
      defenderInfo,
      attackerSq,
      defenderSq,
      attackerStartingHp,
      defenderStartingHp,
      obstacles,
      mode: this.mode,
      humanColor: this.humanColor,
      onCountdownTick: (txt) => this.ui.updateDuelCountdown(txt),
      onHudUpdate: (snap) => this.ui.updateDuelHUD(snap),
      onDuelEnd: (result) => this._resolveDuelOutcome(candidateMoves, result),
      onPauseChange: (paused, sens) => this.ui.setDuelPaused(paused, sens)
    });

    // Show Duel HUD & VS Card immediately while camera swoops down
    this.ui.showDuelUI({
      attackerInfo,
      defenderInfo,
      attackerStartingHp,
      defenderStartingHp,
      mode: this.mode,
      humanColor: this.humanColor,
      sensitivity: this.duelArena.getSensitivity(),
      touchMode: this.duelArena.isTouchMode(),
      fpsCtrl: this.duelArena.fpsCtrl,
      onPause: () => this.duelArena.setPaused(true),
      onResume: () => {
        this.ui.closeSettingsModal();
        this.duelArena.resumeFromPause();
      },
      onSensitivityChange: (val) => this._updateSettings({ sensitivity: val }),
      onOpenSettings: () => this._openSettingsModal()
    });

    this.cameraCtrl.swoopToFirstPerson(
      swoopInfo.primaryPos,
      swoopInfo.enemyPos,
      swoopInfo.eyeHeight,
      1.15,
      () => {
        if (this.screen !== 'duel') return;
        this.duelArena.beginIntro();
      }
    );
  }

  _resolveDuelOutcome(candidateMoves, result) {
    const baseMove = candidateMoves[0];
    const attackerInfo = pieceCodeToInfo(baseMove.piece);
    const defenderInfo = pieceCodeToInfo(baseMove.captured);
    const attackerColor = attackerInfo.color;

    this.duelArena.cleanup();
    this.boardView.setDuelMode(false);
    this.screen = 'animating';

    const finishReturnToChess = (nextState, bannerTitle, bannerSub, bannerColor) => {
      this.state = nextState;
      this.pieceManager.syncFromState(this.state);

      const status = getGameStatus(this.state);
      this.cameraCtrl.swoopToChess(this.viewSide, 0.85, () => {
        if (this.screen === 'menu') return;
        if (!status.isOver) {
          this.screen = 'chess';
        }
        this._refreshChessView();

        if (!status.isOver) {
          this.ui.showResultBanner(bannerTitle, bannerSub, bannerColor);
          if (status.inCheck) sfx.playCheck();
          if (this.mode === 'cpu') {
            const cpuWon = (result.winner === 'attacker') === (attackerColor === this._cpuColor());
            const survivorSq = result.winner === 'attacker' ? baseMove.to : baseMove.capturedSq;
            this._cpuSay(cpuWon ? 'chess_duel_won' : 'chess_duel_lost', cpuWon ? survivorSq : -1, { chance: 0.55 });
          }
          this._maybeTriggerCpuMove();
        }
      });
    };

    const timeoutNote = result.reason === 'timeout' ? ' (Time Up — Higher HP%)' : '';
    const isKingSlayer = this.state.ruleMode === RULE_KING_SLAYER;

    if (result.winner === 'attacker') {
      const title = defenderInfo.type === 'k' ? 'KING SLAIN!' : 'ATTACKER VICTORY!';

      // Check if a pawn captured onto the promotion rank and needs a choice UI
      if (candidateMoves.length > 1 && baseMove.promotion && defenderInfo.type !== 'k') {
        const isHuman = this.mode === 'local' || attackerColor === this.humanColor;
        if (isHuman) {
          const sub = `${pieceTypeName(attackerInfo.type)} captured ${pieceTypeName(defenderInfo.type)} on ${sqToAlgebraic(baseMove.to)}${timeoutNote}`;
          this.cameraCtrl.swoopToChess(this.viewSide, 0.8, () => {
            this.ui.showPromotionModal(attackerColor, (promoType) => {
              const chosen = candidateMoves.find((m) => m.promotion === promoType) || baseMove;
              const nextState = applyMove(this.state, chosen, {
                isDuel: true,
                duelWinner: 'attacker',
                attackerHp: result.attackerHp
              });
              this.state = nextState;
              this.pieceManager.syncFromState(this.state);
              const status = getGameStatus(this.state);
              if (!status.isOver) this.screen = 'chess';
              this._refreshChessView();
              if (!status.isOver) {
                this.ui.showResultBanner(title, sub, '#e6b85c');
                this._maybeTriggerCpuMove();
              }
            });
          });
          return;
        }
      }

      const chosenMove = baseMove.promotion
        ? (candidateMoves.find((m) => m.promotion === 'q') || baseMove)
        : baseMove;
      const nextState = applyMove(this.state, chosenMove, {
        isDuel: true,
        duelWinner: 'attacker',
        attackerHp: result.attackerHp
      });
      const kingHpNote = isKingSlayer && attackerInfo.type === 'k'
        ? ` (${nextState.kingHp[attackerInfo.color]}/${nextState.kingMaxHp} King HP left)`
        : '';
      const sub = `${pieceTypeName(attackerInfo.type)} captured ${pieceTypeName(defenderInfo.type)} on ${sqToAlgebraic(baseMove.to)}${kingHpNote}${timeoutNote}`;
      finishReturnToChess(nextState, title, sub, '#e6b85c');
    } else {
      // Defender wins: attacker piece is removed, defender stays (King keeps remaining HP!), turn passes
      const nextState = applyDuelDefeat(this.state, baseMove, {
        defenderHp: result.defenderHp
      });
      const title = attackerInfo.type === 'k' ? 'KING SLAIN!' : 'DEFENDER VICTORY!';
      const kingHpNote = isKingSlayer && defenderInfo.type === 'k'
        ? ` (${nextState.kingHp[defenderInfo.color]}/${nextState.kingMaxHp} King HP left)`
        : '';
      const sub = `${pieceTypeName(defenderInfo.type)} held ${sqToAlgebraic(baseMove.capturedSq)}${kingHpNote} and eliminated ${pieceTypeName(attackerInfo.type)}${timeoutNote}`;
      finishReturnToChess(nextState, title, sub, '#ff3b5c');
    }
  }

  _loop(now) {
    requestAnimationFrame(this._loop);

    // Optional FPS cap pacing
    const fpsCap = this.settings.fpsCap || 0;
    const rawElapsedMs = now - this._lastRenderTime;
    if (fpsCap > 0 && rawElapsedMs < (1000 / fpsCap) - 0.6) {
      return;
    }
    this._lastRenderTime = now;

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    const frameMs = Math.max(0.1, now - this.lastFrameTime);
    this.lastFrameTime = now;

    this.pieceManager.update(dt);
    this.duelArena.update(dt);
    // Refresh the shadow map only when shadow casters actually move/change (skips redundant
    // 2048x2048 shadow passes during idle menu/chess frames). Sync contact
    // shadows even on the frame that fighters replace their board pieces.
    if (this.pieceManager.consumeShadowUpdate(this.duelArena.active)) {
      this.gameScene.requestShadowUpdate();
    }
    if (this.screen === 'chess' && this.mode === 'cpu' && this.state.turn === this.humanColor) {
      this.banter.idleTimer -= dt;
      if (this.banter.idleTimer <= 0) {
        this._cpuSay('chess_idle', -1);
        this.banter.resetIdle(26);
      }
    } else {
      this.banter.resetIdle(22);
    }
    this.cameraCtrl.update(dt);
    this.gameScene.update(dt);
    this.gameScene.render();
    if (this.screen !== 'duel') this.banter.update(dt, this.gameScene);

    if (this.settings.showFps && this.fpsCounterEl) {
      this._fpsFrames++;
      this._fpsAccumMs += frameMs;
      if (this._fpsAccumMs >= 250) {
        const avgMs = this._fpsAccumMs / this._fpsFrames;
        const fps = Math.round(1000 / avgMs);
        this.fpsCounterEl.textContent = `${fps} FPS • ${avgMs.toFixed(1)} ms`;
        this._fpsFrames = 0;
        this._fpsAccumMs = 0;
      }
    }
  }
}

new GunDuelChessApp();

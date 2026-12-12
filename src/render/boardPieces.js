/**
 * Manages all 3D chess piece meshes on the board, smooth piece movement animations,
 * and synchronization with the pure chess state.
 *
 * Meshes are diffed against the chess state (never rebuilt wholesale on a move), so the
 * exact mesh that flew across the board keeps its post-landing settle running untouched.
 */

import * as THREE from 'three';
import { pieceCodeToInfo } from '../chess/rules.js';
import { getPieceHeight } from '../battle/physics.js';
import { sqToWorld } from './board.js';
import { createPieceMesh, FOOT_R } from './pieces.js';

const UP = new THREE.Vector3(0, 1, 0);
const _yawQuat = new THREE.Quaternion();
const _tiltQuat = new THREE.Quaternion();
const _tiltAxis = new THREE.Vector3();

const SLIDE_ARC = 0.45;
const KNIGHT_ARC = 2.7;
const SLIDE_LEAN = 0.11;
const KNIGHT_LEAN = 0.14;
const SETTLE_DURATION = 0.12;
const HOVER_DAMP = 14;

// A pair of falloffs under the felt foot gives a tight contact edge and a
// broader ambient shadow. All pieces share one draw, independent of shadow
// map quality. Keep it outside the pickable piece hierarchy.
function createContacts() {
  const quad = new THREE.PlaneGeometry(2, 2);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.attributes.position);
  geometry.setAttribute('foot', new THREE.InstancedBufferAttribute(new Float32Array(64 * 4), 4)
    .setUsage(THREE.DynamicDrawUsage));
  geometry.instanceCount = 0;
  const material = new THREE.ShaderMaterial({
    depthWrite: false,
    transparent: true,
    polygonOffset: true,
    polygonOffsetUnits: -2,
    vertexShader: /* glsl */ `
      attribute vec4 foot;
      varying vec2 offset;
      varying float strength;
      void main() {
        offset = position.xy * 2.45;
        strength = exp(-3.4 * foot.y);
        vec2 center = foot.xz + vec2(offset.x, -offset.y) * (foot.w + 0.36 * foot.y);
        vec2 clipped = clamp(center, -8.0, 8.0);
        offset = (clipped - foot.xz) / (foot.w + 0.36 * foot.y);
        gl_Position = projectionMatrix * viewMatrix * vec4(clipped.x, 0.001, clipped.y, 1.);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 offset;
      varying float strength;
      void main() {
        float d = length(offset);
        float contact = 1.0 - smoothstep(0.78, 1.18, d);
        float ambient = 1.0 - smoothstep(0.48, 2.45, d);
        gl_FragColor = vec4(0.0, 0.0, 0.0, strength * (0.53 * contact + 0.4 * ambient));
      }
    `
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  mesh.raycast = () => {};
  return mesh;
}

// C2-continuous: zero velocity AND zero acceleration at both ends.
function smootherstep(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function restYaw(color) {
  // White faces -Z (toward rank 8), Black faces +Z (toward rank 1)
  return color === 'w' ? Math.PI : 0;
}

export class PieceManager {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.contacts = createContacts();
    this.scene.add(this.contacts);

    // Map from square index (0..63) to THREE.Group
    this.meshesBySq = new Map();
    this.animations = [];
    this.selectedSq = -1;
    this.hoverTime = 0;
    this.needsShadowUpdate = true;
  }

  /**
   * Diff the 3D piece meshes against a chess state. Meshes whose square still holds the
   * same (type, color) are reused untouched; only vacated/captured squares lose their mesh
   * and only newly appearing/promoted pieces get a fresh mesh.
   */
  syncFromState(state) {
    // 1) Drop meshes that no longer match the state
    for (const [sq, mesh] of this.meshesBySq) {
      const code = state.board[sq];
      const info = code !== 0 ? pieceCodeToInfo(code) : null;
      if (!info || mesh.userData.pieceType !== info.type || mesh.userData.pieceColor !== info.color) {
        this._removeMesh(sq, mesh);
      }
    }

    // 2) Reuse matching meshes, create missing ones
    for (let sq = 0; sq < 64; sq++) {
      const code = state.board[sq];
      if (code === 0) continue;
      const existing = this.meshesBySq.get(sq);
      if (existing) {
        if (!existing.visible) this.needsShadowUpdate = true;
        existing.visible = true;
        existing.userData.square = sq;
        if (!this._isAnimating(existing)) {
          // Restore rest pose on x/z/rotation/scale; y is damped smoothly in update()
          const rest = sqToWorld(sq, 0);
          existing.position.x = rest.x;
          existing.position.z = rest.z;
          existing.quaternion.setFromAxisAngle(UP, restYaw(existing.userData.pieceColor));
          existing.scale.setScalar(1);
        }
        continue;
      }
      const info = pieceCodeToInfo(code);
      const mesh = createPieceMesh(info.type, info.color);
      mesh.position.copy(sqToWorld(sq, 0));
      mesh.rotation.y = restYaw(info.color);
      mesh.userData.square = sq;
      mesh.userData.pieceType = mesh.userData.pieceType || info.type;
      mesh.userData.pieceColor = mesh.userData.pieceColor || info.color;
      this.group.add(mesh);
      this.meshesBySq.set(sq, mesh);
      this.needsShadowUpdate = true;
    }
  }

  clear() {
    for (const mesh of this.meshesBySq.values()) {
      this.group.remove(mesh);
    }
    this.meshesBySq.clear();
    this.animations = [];
    this.selectedSq = -1;
    this.needsShadowUpdate = true;
  }

  _removeMesh(sq, mesh) {
    this.group.remove(mesh);
    this.meshesBySq.delete(sq);
    this.animations = this.animations.filter((a) => a.mesh !== mesh);
    this.needsShadowUpdate = true;
  }

  /**
   * Re-key the mesh on `fromSq` to `toSq` so it survives the next syncFromState.
   */
  commitMove(fromSq, toSq) {
    if (fromSq === toSq) return this.meshesBySq.get(fromSq) || null;
    const mesh = this.meshesBySq.get(fromSq);
    if (!mesh) return null;
    const occupant = this.meshesBySq.get(toSq);
    if (occupant && occupant !== mesh) this._removeMesh(toSq, occupant);
    this.meshesBySq.delete(fromSq);
    this.meshesBySq.set(toSq, mesh);
    mesh.userData.square = toSq;
    if (this.selectedSq === fromSq) this.selectedSq = -1;
    return mesh;
  }

  setSelectedSquare(sq) {
    // Previous selection glides back down in update() — no snap.
    this.selectedSq = sq;
  }

  _isAnimating(mesh) {
    return this.animations.some((a) => a.mesh === mesh);
  }

  getMeshAt(sq) {
    return this.meshesBySq.get(sq) || null;
  }

  /**
   * Graceful distance-aware travel time for a move.
   */
  getMoveDuration(fromSq, toSq, isKnight = false) {
    if (isKnight) return 0.48;
    const df = (toSq & 7) - (fromSq & 7);
    const dr = (toSq >> 3) - (fromSq >> 3);
    const dist = Math.hypot(df, dr);
    const k = Math.min(1, Math.max(0, (dist - 1) / 6));
    return 0.36 + 0.16 * Math.sqrt(k);
  }

  /**
   * Smoothly animate a piece: lift off the felt, glide (smootherstep), cushion down, settle.
   * `onComplete` fires at touchdown; the brief settle keeps running on the same mesh.
   */
  animateMove(fromSq, toSq, { isKnight = false, duration = null, onComplete = null } = {}) {
    const mesh = this.meshesBySq.get(fromSq);
    if (!mesh) {
      if (onComplete) onComplete();
      return;
    }
    // Any leftover settle/flight on this mesh is superseded
    this.animations = this.animations.filter((a) => a.mesh !== mesh);

    const start = sqToWorld(fromSq, 0);
    const end = sqToWorld(toSq, 0);
    // Start from the current height (e.g. hovering selected piece) for a seamless pick-up
    const startY = mesh.position.y;
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const len = Math.hypot(dx, dz) || 1;

    // Re-key immediately so a syncFromState at touchdown reuses this exact mesh
    this.commitMove(fromSq, toSq);

    this.animations.push({
      mesh,
      start,
      end,
      startY,
      arcHeight: isKnight ? KNIGHT_ARC : SLIDE_ARC,
      maxLean: isKnight ? KNIGHT_LEAN : SLIDE_LEAN,
      dirX: dx / len,
      dirZ: dz / len,
      yaw: restYaw(mesh.userData.pieceColor),
      elapsed: 0,
      duration: duration > 0 ? duration : this.getMoveDuration(fromSq, toSq, isKnight),
      phase: 'flight',
      settleElapsed: 0,
      onComplete
    });
  }

  _applyPose(a, lean, squash) {
    const mesh = a.mesh;
    _yawQuat.setFromAxisAngle(UP, a.yaw);
    if (lean !== 0) {
      // Axis = up × travelDir → tips the top of the piece toward the direction of travel
      _tiltAxis.set(a.dirZ, 0, -a.dirX);
      _tiltQuat.setFromAxisAngle(_tiltAxis, lean);
      mesh.quaternion.multiplyQuaternions(_tiltQuat, _yawQuat);
    } else {
      mesh.quaternion.copy(_yawQuat);
    }
    if (squash !== 0) {
      mesh.scale.set(1 + squash * 0.5, 1 - squash, 1 + squash * 0.5);
    } else {
      mesh.scale.setScalar(1);
    }
  }

  /**
   * Return all static cover obstacles (every piece except the two dueling squares).
   */
  getStaticObstacles(excludeSqA, excludeSqB) {
    const obstacles = [];
    for (const [sq, mesh] of this.meshesBySq.entries()) {
      if (sq === excludeSqA || sq === excludeSqB) continue;
      const pos = sqToWorld(sq, 0);
      const pieceType = mesh.userData.pieceType || 'p';
      obstacles.push({
        sq,
        x: pos.x,
        z: pos.z,
        radius: 0.56,
        height: getPieceHeight(pieceType),
        type: pieceType,
        color: mesh.userData.pieceColor || 'w',
        mesh
      });
    }
    return obstacles;
  }

  /**
   * Temporarily hide the two dueling chess meshes while the Arena uses its armed fighters.
   */
  setSquaresVisible(sqList, visible) {
    for (const sq of sqList) {
      const m = this.meshesBySq.get(sq);
      if (m && m.visible !== visible) {
        m.visible = visible;
        this.needsShadowUpdate = true;
      }
    }
  }

  consumeShadowUpdate(duelActive = false) {
    // The arena moves and hides damaged cover directly on the piece meshes.
    const dirty = duelActive || this.needsShadowUpdate;
    if (dirty) this._updateContacts();
    this.needsShadowUpdate = false;
    return dirty;
  }

  _updateContacts() {
    const geometry = this.contacts.geometry;
    const foot = geometry.attributes.foot;
    let count = 0;
    for (const mesh of this.meshesBySq.values()) {
      if (!mesh.visible || mesh.position.y > 1.3) continue;
      const { x, y, z } = mesh.position;
      foot.setXYZW(count++, x, y, z, FOOT_R[mesh.userData.pieceType] * mesh.scale.x);
    }
    geometry.instanceCount = count;
    foot.needsUpdate = true;
  }

  update(dt) {
    this.hoverTime += dt;

    // Frame-rate-independent hover damping for every resting piece (no snaps on select/deselect)
    const k = 1 - Math.exp(-HOVER_DAMP * dt);
    const hasAnims = this.animations.length > 0;
    for (const [sq, mesh] of this.meshesBySq) {
      if (hasAnims && this._isAnimating(mesh)) continue;
      const target = sq === this.selectedSq
        ? 0.22 + Math.sin(this.hoverTime * 5.2) * 0.045
        : 0;
      const y = mesh.position.y;
      if (y === target) continue;
      const next = y + (target - y) * k;
      mesh.position.y = Math.abs(next - target) < 1e-4 ? target : next;
      this.needsShadowUpdate = true;
    }

    if (!hasAnims) return;
    this.needsShadowUpdate = true;

    // Step active animations
    // Iterate a snapshot: onComplete callbacks may sync/clear/start new animations
    const active = this.animations.slice();
    for (const a of active) {
      if (!this.animations.includes(a)) continue;

      if (a.phase === 'flight') {
        a.elapsed += dt;
        const rawT = Math.min(1, a.elapsed / a.duration);
        const t = smootherstep(rawT);

        a.mesh.position.x = a.start.x + (a.end.x - a.start.x) * t;
        a.mesh.position.z = a.start.z + (a.end.z - a.start.z) * t;
        // Zero-slope bell: soft lift-off and cushioned touchdown (no vertical slam)
        const bell = Math.pow(Math.sin(rawT * Math.PI), 1.65);
        a.mesh.position.y = bell * a.arcHeight + a.startY * (1 - t);

        // Lean into travel, peaking mid-glide and leveling upright before touchdown
        const s = Math.min(1, rawT * 1.12);
        const lean = a.maxLean * 16 * s * s * (1 - s) * (1 - s);
        this._applyPose(a, lean, 0);

        if (rawT >= 1) {
          a.mesh.position.set(a.end.x, 0, a.end.z);
          a.phase = 'settle';
          a.settleElapsed = 0;
          const cb = a.onComplete;
          a.onComplete = null;
          if (cb) cb();
        }
      } else {
        a.settleElapsed += dt;
        const u = Math.min(1, a.settleElapsed / SETTLE_DURATION);
        // Felt-pad cushion: tiny squash + forward follow-through, damped to exact rest
        const env = Math.sin(u * Math.PI) * (1 - u);
        a.mesh.position.y = 0;
        this._applyPose(a, a.maxLean * 0.2 * env, 0.045 * env);
        if (u >= 1) {
          this._applyPose(a, 0, 0);
          const idx = this.animations.indexOf(a);
          if (idx >= 0) this.animations.splice(idx, 1);
        }
      }
    }
  }
}

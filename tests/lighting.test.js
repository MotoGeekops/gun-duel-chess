import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createInitialGame } from '../src/chess/rules.js';
import { PieceManager } from '../src/render/boardPieces.js';
import { applyWindowLight } from '../src/render/lighting.js';

test('contact shadows follow moves, lift away on a jump and skip duel participants', () => {
  const pieces = new PieceManager(new THREE.Scene());
  pieces.syncFromState(createInitialGame());
  const geometry = pieces.contacts.geometry;
  const feet = geometry.attributes.foot;
  function sync(count) {
    assert.equal(pieces.consumeShadowUpdate(), true);
    assert.equal(geometry.instanceCount, count);
    assert.equal(pieces.consumeShadowUpdate(), false);
  }
  sync(32);
  pieces.setSquaresVisible([8, 48], false);
  sync(30);
  pieces.getMeshAt(9).visible = false;
  pieces.consumeShadowUpdate(true);
  assert.equal(geometry.instanceCount, 29);
  pieces.getMeshAt(9).visible = true;
  pieces.setSquaresVisible([8, 48], true);
  sync(32);
  pieces.animateMove(57, 42, { isKnight: true, duration: 0.48 });
  pieces.update(0.24);
  sync(31);
  pieces.update(0.24);
  sync(32);
  const landed = pieces.getMeshAt(42).position;
  const positions = Array.from({ length: geometry.instanceCount }, (_, i) =>
    [feet.getX(i), feet.getY(i), feet.getZ(i)]);
  assert.ok(positions.some(([x, y, z]) => x === landed.x && y === 0 && z === landed.z));
  pieces.clear();
  sync(0);
});

test('window lighting hooks match the installed Three.js shader chunks', () => {
  const material = new THREE.MeshPhysicalMaterial();
  material.userData.satin = true;
  material.userData.contactMap = new THREE.Texture();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material);
  applyWindowLight(mesh, true);
  const shader = { fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
  material.onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /directLight\.color \*= windowLight/);
  assert.match(shader.fragmentShader, /sunShadow\( directionalShadowMap/);
  assert.match(shader.fragmentShader, /outgoingLight \+= sunHaze/);
  assert.equal(shader.uniforms.contactMap.value, material.userData.contactMap);
  const key = material.customProgramCacheKey();
  delete material.userData.contactMap;
  assert.notEqual(material.customProgramCacheKey(), key);
});

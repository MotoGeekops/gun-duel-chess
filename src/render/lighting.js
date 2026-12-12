import * as THREE from 'three';
import { ROOM_HALF_X } from '../battle/roomCollision.js';

// Slopes of the sun ray toward the rear bay. The shadow camera, projected
// window frames and shafts of illuminated dust share this direction.
export const SUN = new THREE.Vector3(1, 0.46, -0.29);
export const SASH_X = ROOM_HALF_X + 3.6;
export const BAY_OFFSET = 27;

// A reflection probe built once, with the same two tall windows as the room.
// Narrow, bright panels give polished wood and metal distinct highlights
// without the high diffuse irradiance of a white studio enclosure.
export function createRoomProbe(renderer) {
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(0x47495d);
  const plane = new THREE.PlaneGeometry();
  function panel(x, y, z, width, height, color, intensity) {
    const material = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    material.color.multiplyScalar(intensity);
    const mesh = new THREE.Mesh(plane, material);
    mesh.scale.set(width, height, 1);
    mesh.position.set(x, y, z);
    mesh.lookAt(0, y, 0);
    studio.add(mesh);
    return mesh;
  }
  for (const side of [-1, 1]) {
    const window = panel(SASH_X, 23.5, side * BAY_OFFSET, 31, 50, 0xffeed4, 6);
    window.rotation.set(0, -Math.PI / 2, 0);
    panel(-38, 12, side * 34, 9, 34, 0xaccfff, 6);
    panel(18, 14, side * 41, 12, 27, 0xffedd5, 3.5);
  }
  panel(0, -8, 0, 180, 180, 0xb0754b, 0.24).rotation.x = -Math.PI / 2;
  panel(0, 35, 0, 22, 12, 0xffe2bb, 2.7).rotation.x = Math.PI / 2;
  panel(8, 4, -45, 4, 17, 0xff974d, 4);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(studio, 0.025, 0.1, 200);
  pmrem.dispose();
  plane.dispose();
  for (const mesh of studio.children) mesh.material.dispose();
  return target;
}

// Trace the parallel sunlight back to the glass. A soft penumbra grows with
// distance from the windows, so the muntins don't draw hard lines over tiles.
const windowGLSL = /* glsl */ `
  float windowLight(vec3 p) {
    float travel = max(0.0, ${SASH_X.toFixed(2)} - p.x);
    vec2 hit = p.yz + travel * vec2(${SUN.y}, ${SUN.z});
    float y = hit.x - 23.5;
    float z = abs(hit.y) - ${BAY_OFFSET.toFixed(1)};
    float blur = 0.32 + travel * 0.021;
    vec2 border = vec2(25.1, 15.6) - abs(vec2(y,z));
    float bay = smoothstep(-blur, blur, min(border.x, border.y));
    float bar = min(abs(abs(z) - 5.3), abs(abs(y) - 12.75));
    float panes = smoothstep(0.0, blur + 0.35, min(bar, abs(y)*0.65));
    float direct = bay * mix(1.0 - 0.82 / (1.0 + blur), 1.0, panes);
    return 0.025 + 0.975 * direct;
  }
`;

// Clip a camera-to-surface segment against the two extruded window bays.
// Integrate the illuminated length analytically instead of ray marching.
// The forward lobe is strongest when looking towards the sun.
const airGLSL = /* glsl */ `
  vec2 projectToGlass(vec3 p) {
    return p.yz + (${SASH_X.toFixed(2)} - p.x) * vec2(${SUN.y}, ${SUN.z});
  }
  float litFraction(vec2 origin, vec2 invDelta, float centerZ) {
    vec2 mid = (vec2(23.5, centerZ) - origin) * invDelta;
    vec2 halfSize = vec2(25.1, 15.6) * abs(invDelta);
    vec2 enter = mid - halfSize;
    vec2 leave = mid + halfSize;
    return max(0.0, min(1.0, min(leave.x, leave.y)) - max(0.0, max(enter.x, enter.y)));
  }
  vec3 sunHaze(vec3 eye, vec3 ray) {
    vec2 origin = projectToGlass(eye);
    vec2 delta = projectToGlass(eye + ray) - origin;
    vec2 invDelta = 1.0 / mix(min(delta, vec2(-0.001)), max(delta, vec2(0.001)), step(vec2(0.0), delta));
    float lengthLit = length(ray) * (litFraction(origin, invDelta, -${BAY_OFFSET.toFixed(1)})
                                    + litFraction(origin, invDelta, ${BAY_OFFSET.toFixed(1)}));
    float facing = max(0.0, dot(normalize(ray), normalize(vec3(1.0, ${SUN.y}, ${SUN.z}))));
    float scatter = 0.00032 + 0.0032 * pow(facing, 6.0);
    return vec3(1.0, 0.68, 0.34) * lengthLit * scatter;
  }
`;

// Only modulate the first directional light (the sun). Sky bounce, the
// fireplace, local effects and reflected light remain visible in shade.
const windowLights = THREE.ShaderChunk.lights_fragment_begin.replace(
  'getDirectionalLightInfo( directionalLight, directLight );',
  `$&
  #if UNROLLED_LOOP_INDEX == 0
    directLight.color *= windowLight(cameraPosition - vViewPosition * mat3(viewMatrix));
  #endif`
);

// Contact-hardening shadows on the flat playing surfaces. Estimate the
// caster distance from four nearby depth samples, then widen the filter
// towards the tips of long shadows. The fixed disk stays still in world
// space while the player orbits the board.
const sunShadowGLSL = /* glsl */ `
  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
  float sunShadow(sampler2D depths, vec2 size, float intensity, float bias, float radius, vec4 coord) {
    vec3 p = coord.xyz / coord.w;
    float visibility = 1.0;
    if (size.x < 2048.0) {
      visibility = getShadow(depths, size, intensity, bias, radius, coord);
    } else if (all(lessThanEqual(abs(p - 0.5), vec3(0.5)))) {
      p.z += bias;
      vec2 delta = 3.4 / size;
      float gap = 0.0;
      for (int tap = 0; tap < 4; tap++) {
        vec2 offset = vec2(tap < 2 ? -1.0 : 1.0, tap % 2 == 0 ? -1.0 : 1.0);
        gap = max(gap, p.z - unpackRGBAToDepth(textureLod(depths, p.xy + offset * delta, 0.0)));
      }
      vec2 spread = (1.15 + 2.25 * smoothstep(0.0, 0.052, gap)) / size;
      vec2 direction = vec2(1.0, 0.0);
      float sum = 0.0;
      for (int tap = 0; tap < 16; tap++) {
        vec2 offset = direction * sqrt((float(tap) + 0.5) / 16.0);
        sum += step(p.z, unpackRGBAToDepth(textureLod(depths, p.xy + spread * offset, 0.0)));
        direction = mat2(-0.73737, 0.67549, -0.67549, -0.73737) * direction;
      }
      visibility = mix(1.0, sum / 16.0, intensity);
    }
    return visibility;
  }
  #endif
`;

function shadeFromWindows(shader) {
  shader.fragmentShader = windowGLSL + shader.fragmentShader
    .replace('#include <lights_fragment_begin>', windowLights);
  // Limit specular glare on horizontal playing surfaces at grazing angles.
  // Preserve the contrast between dark and light tiles in first person.
  if (this.userData.satin) {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <shadowmap_pars_fragment>', '$&\n' + sunShadowGLSL)
      .replace('getShadow( directionalShadowMap', 'sunShadow( directionalShadowMap');
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `
      #include <lights_fragment_end>
      reflectedLight.directSpecular /= 1.0 + 3.2 * max3(reflectedLight.directSpecular);
      #ifdef USE_CLEARCOAT
        clearcoatSpecularDirect /= 1.0 + 2.2 * max3(clearcoatSpecularDirect);
      #endif
    `);
  }
  // Project in world space so the multi-material floor and rug line up.
  const contact = this.userData.contactMap;
  if (contact) {
    shader.uniforms.contactMap = { value: contact };
    shader.uniforms.contactSize = { value: contact.userData.worldSize };
    shader.fragmentShader = 'uniform sampler2D contactMap; uniform vec2 contactSize;\n' +
      shader.fragmentShader.replace('#include <aomap_fragment>', `
        #include <aomap_fragment>
        vec3 world = cameraPosition - vViewPosition * mat3(viewMatrix);
        float up = smoothstep(0.2, 0.85, (normal * mat3(viewMatrix)).y);
        float ao = mix(1.0, texture2D(contactMap, world.xz / contactSize + 0.5).r, up);
        reflectedLight.indirectDiffuse *= ao;
        reflectedLight.indirectSpecular *= ao;
        #ifdef USE_CLEARCOAT
          clearcoatSpecularIndirect *= ao;
        #endif
      `);
  }
  if (this.userData.roomAir) {
    shader.fragmentShader = airGLSL + shader.fragmentShader.replace('#include <opaque_fragment>', `
      outgoingLight += sunHaze(cameraPosition, -vViewPosition * mat3(viewMatrix));
      #include <opaque_fragment>
    `);
  }
}

function lightingKey() {
  const { contactMap, satin, roomAir } = this.userData;
  return `bay-${!!contactMap}-${!!satin}-${!!roomAir}`;
}

export function applyWindowLight(root, roomAir = false) {
  root.traverse(({ material }) => {
    if (!material?.isMeshStandardMaterial) return;
    material.userData.roomAir = roomAir && !material.transparent;
    material.onBeforeCompile = shadeFromWindows;
    material.customProgramCacheKey = lightingKey;
  });
}

export function createDust() {
  const positions = [];
  for (let i = 0; i < 520; i++) {
    positions.push(Math.random() * 102 - 24, Math.random() * 42 - 12, Math.random() * 80 - 40);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { time: { value: 0 }, scale: { value: 1 } },
    vertexShader: /* glsl */ `
      ${windowGLSL}
      uniform float time;
      uniform float scale;
      varying float light;
      void main() {
        vec3 p = position + vec3(sin(position.y + time*0.23), cos(position.x + time*0.31), sin(position.z + time*0.17));
        vec4 view = viewMatrix * vec4(p, 1.0);
        light = windowLight(p) * smoothstep(1.0, 7.0, -view.z);
        gl_PointSize = scale * clamp(72.0 / max(1.0, -view.z), 1.5, 5.0);
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float light;
      void main() {
        float falloff = 1.0 - smoothstep(0.04, 0.5, length(gl_PointCoord - 0.5));
        gl_FragColor = vec4(1.0, 0.8, 0.54, falloff * light * 0.42);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });
  return new THREE.Points(geometry, material);
}

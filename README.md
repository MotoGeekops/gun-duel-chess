<div align="center">

# ♛ Gun Duel Chess

**Chess, settled by gunfire.**  
A 3D browser chess & first-person shooter game built with **Three.js** and **Vite** where every capture triggers a real-time **1v1 FPS gunfight** directly across the chessboard — with every remaining chess piece standing as destructible cover inside a full-scale sunlit living room.

[![License: MIT](https://img.shields.io/badge/License-MIT-d4af37.svg?style=for-the-badge)](LICENSE)
[![Three.js](https://img.shields.io/badge/Three.js-0.170-111111?style=for-the-badge&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Vite](https://img.shields.io/badge/Vite-5.4-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vitejs.dev/)
[![Tests](https://img.shields.io/badge/Tests-46%20Passing-2ea043?style=for-the-badge)](#development--testing)

<br />

<img src="docs/screenshots/title-screen.png" alt="Gun Duel Chess — Main Menu & 3D Living Room Chessboard" width="100%" />

</div>

---

## 📸 Screenshots & UI Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/king-laser-duel.png" alt="First-Person King Golden Plasma Cannon Laser Blaster Duel" />
      <br />
      <strong>First-Person Gun Duels &amp; Real Weapon Audio</strong><br />
      <sub>Wield the King's Golden Plasma Cannon (real sci-fi laser blaster) against the Black Queen's Rotary Minigun across destructible wooden cover.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/split-screen-2p.png" alt="Local 2-Player Vertical Split-Screen Gun Duel" />
      <br />
      <strong>Vertical Split-Screen Local 2P</strong><br />
      <sub>Rook's Rocket Launcher vs. Knight's Combat Shotgun side-by-side on one screen, complete with dual viewmodels, ability HUDs, and aim assist.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/chess-board.png" alt="3D Tabletop Chess Mode with Capture Duel Highlights and CPU Trash Talk" />
      <br />
      <strong>Tabletop 3D Chess &amp; CPU Trash Talk</strong><br />
      <sub>Glowing crimson rings mark contested captures that launch a 1v1 duel, backed by 250+ reactive cartoon trash-talk lines from the CPU.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/sniper-scope.png" alt="Bishop Scoped Sniper Rifle Aiming Across the Chessboard" />
      <br />
      <strong>Precision Scoped Sniping</strong><br />
      <sub>Hold right-click as the Bishop to zoom into a pinpoint sniper optic with live-fire bolt-action rifle acoustics.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/settings-ui.png" alt="Gun Duel Chess — Configuration & Graphics Settings UI" width="76%" />
      <br />
      <strong>Polished Editorial UI &amp; Settings</strong><br />
      <sub>Configure shadows, resolution scale, bloom/post-FX, room detail, FPS cap, crosshair color, sensitivity, touch controls, and master audio.</sub>
    </td>
  </tr>
</table>

---

## ✨ Key Features

- **Full 3D Chess on a Living-Room Coffee Table**: Turned-lathe Ivory/Gold vs. Obsidian/Crimson pieces, carved walnut chessboard, smooth orbit camera, legal move highlights, castling, en passant, promotion selection, move history, and both **King Slayer** (400 HP persistent King battles) and **Classic** (check/checkmate/stalemate) rulesets.
- **Capture = Real-Time 1v1 Gun Duel**:
  - **Attacker wins** → capture completes normally (pawns capturing onto the final rank promote).
  - **Defender wins** → attacker is eliminated and the turn passes (exposing your own King or losing a King duel ends the match immediately).
  - **Full-Room 3D Traversal**: Leap off the chessboard onto the coffee table or living-room floor and bounce back up using glowing electric launch pads, while remaining chess pieces shatter under gunfire as destructible cover.
- **6 Distinct Weapon Classes & Multi-Ability Kits**:
  - Procedural 3D FPS viewmodels with recoil, reload animations, spinning minigun barrels, charging plasma coils, muzzle flash lighting, and Bishop sniper scope zoom.
  - Every non-Pawn piece packs a signature tactical ability (`E`), secondary tactical ability (`Q`), and mid-duel **Ultimate** (`F`) with kinetic anime cut-in banners and VFX.
- **Real Weapon Audio, Laser Blaster & Anime Ultimates**:
  - **12 real-world & studio-mastered weapon SFX** (`public/audio/weapons/*.mp3`): real tactical pistol, 12-gauge combat shotgun with steel pump rack, live-fire bolt-action Mosin-Nagant sniper rifle, shoulder-fired rocket launcher, battlefield explosions, rapid-fire rotary minigun, **King's sci-fi laser blaster** (capacitor charge, heavy blaster discharge, energy-cell reload), and per-weapon mechanical reloads.
  - **26 modern-anime ability SFX** (`public/audio/abilities/*.mp3`) and **10 Japanese anime Ultimate voice-overs** (`public/audio/ult/*.mp3`) routed through dedicated mastering buses with arena room reverb.
- **Play Solo vs. CPU or Local 2P Split-Screen**:
  - Environment-aware combat bot that uses cover, launch pads, abilities, and Ultimates — plus vertical split-screen local versus mode on a single keyboard/mouse (and mobile touch controls).

---

## 🔫 Arsenal & Ability Kits

| Piece | HP | Weapon (Real Audio) | Slot 1 (`E`) | Slot 2 (`Q`) | Ultimate (`F`) |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **Pawn** | `100` | **Tactical Pistol** — hitscan semi-auto sidearm (`8 rd`) | **Dash** — speed burst + brief invulnerability | **Promotion Surge** — instant reload + overcharged fire | — |
| **Knight** | `150` | **Combat Shotgun** — 8-pellet blast + pump rack (`5 rd`) | **Leap Slam** — soaring L-arc leap with AoE landing | **Iron Joust** — armored lance-rush smashing cover | **Stampede Cataclysm** — 3 spectral cavalry shockwaves |
| **Bishop** | `135` | **Sniper Rifle** — scoped precision bolt-action (`3 rd`) | **Blink** — diagonal teleport dodge | **Prism Snare** — arcane crystal snare totem | **Astral Rail** — full-range cover-piercing beam |
| **Rook** | `220` | **Rocket Launcher** — explosive splash warheads (`3 rd`) | **Fortify** — hex-grid energy shield wall | **Siege Mortar** — high-arc cover-clearing shell | **Bastion Overdrive** — armor + 5 artillery strikes |
| **Queen** | `240` | **Rotary Minigun** — spin-up hitscan bullet hail (`40 rd`) | **Grenade Barrage** — 3 bouncing grenades in a fan | **Omni-Step** — combat vault + 3-round fan sweep | **Monarch Overdrive** — bottomless explosive bullet hell |
| **King** | `400` | **Golden Plasma Cannon** — charged sci-fi laser blaster (`4 rd`) | **Royal Guard** — 75 HP shield dome + 30 temp HP | **Royal Decree** — shockwave vaporizing projectiles | **Checkmate Supernova** — solar singularity detonation |

---

## 🚀 Quick Start

### Prerequisites
- [Node.js](https://nodejs.org/) **v18+**

### Run Locally
```bash
git clone https://github.com/MotoGeekops/gun-duel-chess.git
cd gun-duel-chess
npm install
npm run dev
```
Open the URL printed in your terminal (default `http://localhost:5173`).

> **Windows shortcut:** Double-click [`start.bat`](start.bat) to auto-install dependencies (if needed) and launch directly in your browser.

---

## 🎮 Controls

### Chess Board Mode
| Input | Action |
| :--- | :--- |
| **Left Click** | Select piece / move to highlighted square (red ring = capture duel) |
| **Click & Drag** | Orbit 3D camera around the coffee table |
| **Scroll Wheel** | Zoom in / out |

### First-Person Gun Duel (vs. CPU)
| Input | Action |
| :--- | :--- |
| **Click Canvas** | Lock pointer & aim |
| **W / A / S / D** | Move relative to camera |
| **Shift** | Sprint |
| **Left Click** | Shoot (hold for Minigun / King Laser Blaster charge) |
| **Right Click** | Sniper Scope (**Bishop**) / Signature Ability (all other pieces) |
| **E** or **Space** | Signature Ability (Slot 1) |
| **Q** | Tactical Ability (Slot 2) |
| **F** or **X** | Ultimate Ability (Slot 3) |
| **R** | Reload |
| **Esc** | Unlock pointer & pause menu |

### Local 2-Player Split-Screen
- **Player 1 (Left • White):** `W A S D` Move · `L-Shift` Sprint · **Mouse** Aim · **LMB** Shoot · **RMB** Scope (Bishop) · `E / Q / F` Abilities & Ult · `R` Reload
- **Player 2 (Right • Black):** `I J K L` Move · **Arrow Keys** Turn & Pitch · `Enter` Shoot · `R-Shift / U / O` Abilities & Ult · `Backspace` Reload *(includes soft aim assist)*

---

## 🧪 Development & Testing

```bash
npm test        # Run all 46 unit tests (chess rules, perft, balance, physics, AI, audio catalogs)
npm run build   # Build optimized production bundle to dist/
npm run preview # Preview the production build locally
```

### Project Structure
```text
gun-duel-chess/
├── public/audio/
│   ├── weapons/          # 12 mastered real firearm & King laser blaster MP3s
│   ├── abilities/        # 26 modern-anime ability SFX MP3s
│   └── ult/              # 10 Japanese Ultimate voice-over MP3s
├── src/
│   ├── audio/            # SoundEngine mastering buses, weaponSfx, abilitySfx, ultVoices
│   ├── battle/           # 1v1 FPS arena, weapon balance, ability kits, AI bot, 3D physics, VFX
│   ├── chess/            # Complete chess rules engine & minimax AI
│   ├── render/           # Procedural 3D living room, chessboard, pieces, PBR weapon models
│   ├── ui/               # Main menu, HUD, settings modal, anime cut-ins, CPU trash talk
│   └── main.js           # Top-level game coordinator
├── tests/                # Node test runner suite (rules, duel, lighting, trash talk)
└── docs/screenshots/     # Game & UI screenshots
```

---

## 🎧 Audio Credits

- **Real Weapon Shots, Chaingun & Rocket Launch**: [Michel Baradari](https://opengameart.org/users/michel-baradari) (`apollo-music.de`) via OpenGameArt ([CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/)).
- **Live-Fire Bolt-Action Sniper Rifle**: Vincent Sevedge via OpenGameArt ([CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/)).
- **Real Mechanical Weapon Reloads**: OpenGameArt community contributors ([CC0 Public Domain](https://creativecommons.org/publicdomain/zero/1.0/)).
- **King Laser Blaster (Charge, Fire, Energy Reload), Shotgun Pump & Battlefield Explosion**: [Mixkit](https://mixkit.co/free-sound-effects/) (Mixkit Free Sound Effects License).
- **Modern Anime Ability SFX & Japanese Ultimate Voice-Overs**: [SoundEffect-Lab / 効果音ラボ](https://soundeffect-lab.info/) and [YouFulca](https://youfulca.com/) (free game audio material).

---

## 📄 License

This project's source code is released under the **[MIT License](LICENSE)** — see [LICENSE](LICENSE) for details. Third-party audio assets retain their respective permissive licenses credited above.

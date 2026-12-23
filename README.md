# MazeSim v5 Studio

**Live Demo:** [maze-quest-sim.vercel.app](https://maze-quest-sim.vercel.app)

Browser-based 2D autonomous maze-solving robot simulator built with TypeScript, React, Vite, and Web Workers. Designed for prototyping, debugging, and comparing 2WD and 4WD differential-drive control algorithms before testing on physical hardware.

## Key Features

- **240 Hz Rigid-Body Physics:** Body-frame Newton-Euler dynamics modeling mass, inertia, tire grip and slip, caster drag, battery voltage sag, motor driver voltage drop (L298N / MOSFET), deadband, and adaptive substepping (up to 8 substeps) to prevent high-speed wall tunneling.
- **Multi-Sensor Suite:** Configurable Time-of-Flight (ToF), Ultrasonic, and IR sensors with cone raycasting, noise, dropout, per-ray ultrasonic specular bounce, optional acoustic cross-talk, concave-corner multipath, and non-overlapping interleaved scheduling.
- **Dual Controller Modes:** Supports JavaScript `step(sensors, info)` controllers and Arduino/ESP32-style `setup()` / `loop()` sketches with an editable virtual GPIO Pin Map (`Auto-Fill from Sketch`), persistent `static` locals, C integer division truncation, and cooperative generator-backed `delay()`.
- **Track & Competition Tools:** Interactive wall and checkpoint editor with `Ctrl+Z` / `Ctrl+Y` Undo/Redo, off-thread procedural grid maze generation, configurable checkpoint counts and wall-contact disqualification limits, live oscilloscope telemetry, real-world clock, and `localStorage` run history.
- **Portable Configuration:** Size-bounded JSON export/import and shareable `?cfg=` URLs with automatic schema migration.

## Quick Start

Requires **Node.js 20+** and `npm`.

```bash
npm install
npm run dev
```

### Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start the local Vite development server |
| `npm run build` | Run TypeScript type-check (`tsc --noEmit`) and build `dist/` |
| `npm run preview` | Serve the compiled production bundle locally |
| `npm test` | Run all 6 Vitest unit, firmware, sandbox, and stress-matrix suites |
| `npm run verify` | Run the 17-gate verification pipeline (TypeScript, Vitest, Vite build, and 14 headless Chrome E2E checks against `dist/`) |

## Project Structure

```text
src/
  sim/        Physics engine, spatial grid, multi-sensor suite, tracks, rules, config sharing, tests
  sandbox/    Web Worker runner, JS/Arduino compiler, GPIO firmware adapter, templates, tests
  ui/         Canvas renderer, telemetry oscilloscope, chassis/sensor/maze/code/run panels
scripts/
  verify-all.mjs  Automated CLI + headless Chrome production verification suite
public/
  _headers    CSP and security headers for Cloudflare Pages / Netlify
```

## Notes & Scope

- **Client-Side Execution:** Controller code runs locally inside a dedicated Web Worker with constructor/prototype lockdown, compile-time `import()` / `eval()` rejection, per-worker channel-token validation, CPU watchdog timeouts, and payload limits. The app has no backend or user accounts, and shared `?cfg=` links carry configuration only (they never auto-execute code). Because browser Web Workers cannot enforce hard per-worker RAM quotas, this is designed as client-side containment for a static app rather than an adversarial multi-tenant sandbox.
- **Hardware Calibration:** Sensor noise, dropout, acoustic cross-talk, and multipath parameters are approximate heuristic models until calibrated against measurements from your physical chassis, floor surface, and battery pack.
- **Arduino Adapter:** Cooperative `delay()` suspends `loop()` and helper functions in simulated time (`delay()` inside `setup()` does not suspend). C++ classes, templates, raw pointers, and hardware interrupts are not simulated.

## License

Released under the [MIT License](LICENSE).
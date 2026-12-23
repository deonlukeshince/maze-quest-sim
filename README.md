# MazeSim v5 Studio

[Live deployment](#live-deployment): _Add the deployed URL here._

MazeSim v5 Studio is a browser-based robot maze simulator for prototyping and comparing control logic for 2WD and 4WD maze-solving robots. It runs controller code locally in the browser and combines robot dynamics, sensor readings, maze editing, and run telemetry in one workspace.

## Features

- 240 Hz robot physics with motor, traction, chassis, and collision modeling.
- ToF, ultrasonic, and IR sensor models with noise, dropout, ultrasonic cross-talk, and corner multipath options.
- JavaScript `step(sensors, info)` controllers and Arduino/ESP32-style `setup()` / `loop()` sketches.
- Editable virtual GPIO Pin Map and cooperative, resumable `delay()` in `loop()` and helper functions. `delay()` in `setup()` does not suspend.
- Configurable checkpoints, wall-contact disqualification limits, and custom maze editing.
- Real-world clock, run history, and multi-run time comparison.
- JSON configuration export/import and shareable `?cfg=` links. Shared links load configuration only; they do not auto-execute controller code.

## Setup

Requires Node.js 20 or later and npm.

```sh
npm install
npm run dev
```

## Commands

```sh
npm run build   # Type-check and create the production bundle
npm test        # Run Vitest suites
npm run verify  # Type-check, tests, build, and headless browser checks
```

## Project structure

- `src/sim/` - physics, sensors, engine, tracks, config sharing, and simulation tests
- `src/sandbox/` - controller worker, JavaScript/Arduino adapter, templates, and tests
- `src/ui/` - simulator panels and canvas interface
- `scripts/` - release verification pipeline

## Notes & Scope

Controller execution runs locally in client-side browser containment. The app has no backend or accounts. Shared links contain configuration and never auto-execute controller code. Sensor noise and acoustic effects are heuristic approximations until bench-calibrated against physical hardware. Arduino `delay()` suspends cooperatively in `loop()` and helper functions; it does not suspend `setup()`.

MazeSim is intended for controller prototyping and comparison. Physical robot behavior depends on hardware and conditions that the simulator may not model exactly.
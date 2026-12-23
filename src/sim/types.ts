export const CONFIG_SCHEMA_VERSION = 5;

export type SensorType = 'tof' | 'ultrasonic' | 'ir';
export type SensorStatus = 'VALID' | 'OPEN' | 'INVALID';
export type TrackPresetId = 'mixed' | 'chained90' | 'curves';
export type MazeMode = 'corridor' | 'grid' | 'custom';
export type BrakeMode = 'coast' | 'brake';
export type DriveType = '2wd' | '4wd';
export type MotorPreset = 'n20_100' | 'n20_200' | 'n20_300' | 'n20_500' | 'bo_150' | 'custom';
export type DriverPreset = 'l298n' | 'tb6612' | 'drv8833' | 'custom';
export type BoardPreset = 'esp32' | 'arduino_uno' | 'arduino_nano';
export type ChassisPreset = 'chamfered' | 'rect' | 'hex' | 'circle';
export type RigPreset = 'tof5' | 'ultrasonic3' | 'mixed5' | 'skid4wd';
export type FloorPreset = 'matte_track' | 'wood' | 'polished_tile' | 'high_grip' | 'custom';
export type FinishReason = 'none' | 'finished' | 'timeout' | 'disqualified' | 'error';

export interface Vec2 {
  x: number;
  y: number;
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  reflectivity: number;
}

export interface Checkpoint {
  id: number;
  x: number;
  y: number;
  radiusMm: number;
}

export interface FirmwarePinMap {
  ENA: number;
  IN1: number;
  IN2: number;
  ENB: number;
  IN3: number;
  IN4: number;
  sensorEchoPins: Record<number, string>;
  sensorTrigPins: Record<number, string>;
}

export const DEFAULT_PIN_MAP: FirmwarePinMap = {
  ENA: 25,
  IN1: 26,
  IN2: 27,
  ENB: 14,
  IN3: 12,
  IN4: 13,
  sensorEchoPins: {
    18: 'F',
    21: 'L',
    23: 'R',
    33: 'DL',
    15: 'DR',
  },
  sensorTrigPins: {
    5: 'F',
    19: 'L',
    22: 'R',
    32: 'DL',
    4: 'DR',
  },
};
export interface RunRulesConfig {
  checkpointCount: number; // 0..30 (default 9)
  maxWallContacts: number; // 0 = no disqualification, 1..99 = DQ limit (default 6)
}

export interface GridMazeConfig {
  rows: number;
  cols: number;
  cellWidthMm: number;
  cellHeightMm: number;
  wallThicknessMm: number;
  loopPct: number;
  seed: number;
}

export interface GridWallMeta {
  rows: number;
  cols: number;
  cellWidthMm: number;
  cellHeightMm: number;
  hWalls: boolean[][];
  vWalls: boolean[][];
}

export interface TrackData {
  mode: MazeMode;
  preset: TrackPresetId;
  corridorWidthMm: number;
  wallThicknessMm: number;
  segments: Segment[];
  centerline: Vec2[];
  checkpoints: Checkpoint[];
  startPose: RobotPose;
  finishPos: Vec2;
  finishRadiusMm: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  gridMeta?: GridWallMeta;
}

export interface SensorConfig {
  id: string;
  type: SensorType;
  xMm: number;
  yMm: number;
  angleDeg: number;
  fovDeg: number;
  coneRays: number;
  maxRangeMm: number;
  minRangeMm: number;
  noiseMm: number;
  offsetMm: number;
  timingBudgetMs: number;
  dropoutProb: number;
}

export interface ControlLoopConfig {
  periodMs: number;
  actuationDelayTicks: number;
  jitterMs: number;
  blockingSensorReads: boolean;
  tofBlockingMs: number;
  ultrasonicBlockingMs: number;
  irBlockingMs: number;
}

export interface PolygonBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  lengthMm: number;
  widthMm: number;
}

export interface RobotConfig {
  chassisPolygon: Vec2[];
  lengthMm: number;
  widthMm: number;
  frontOverhangMm: number;
  rearOverhangMm: number;
  driveType: DriveType;
  motorPreset: MotorPreset;
  driverPreset: DriverPreset;
  boardPreset: BoardPreset;
  wheelAxleXMm: number;
  axleHalfSpanMm: number;
  wheelbaseMm: number;
  wheelDiameterMm: number;
  wheelWidthMm: number;
  casterXMm: number;
  loadedRpmAt6V: number;
  motorStallTorqueNm: number;
  driverDropV: number;
  deadbandPwm: number;
  motorMismatchPct: number;
  batteryStartV: number;
  batterySagOhm: number;
  batteryCapacityMah: number;
  fastDrain: boolean;
  massKg: number;
  floorPreset: FloorPreset;
  floorFriction: number;
  wallRestitution: number;
  wallFriction: number;
  casterDrag: number;
}

export interface SimConfig {
  version: number;
  seed: number;
  mazeMode: MazeMode;
  trackPreset: TrackPresetId;
  corridorWidthMm: number;
  gridMaze: GridMazeConfig;
  customSegments: Segment[];
  customStartPose?: RobotPose;
  customFinishPos?: Vec2;
  customCheckpoints?: Checkpoint[];
  robot: RobotConfig;
  sensors: SensorConfig[];
  sensorInterleaved: boolean;
  ultrasonicCrosstalk: boolean;
  ultrasonicMultipath: boolean;
  control: ControlLoopConfig;
  rules: RunRulesConfig;
  firmwarePins: FirmwarePinMap;
}

export interface RobotPose {
  x: number;
  y: number;
  theta: number;
}

export interface RobotDynamics {
  pose: RobotPose;
  vLeftMmS: number;
  vRightMmS: number;
  vMmS: number;
  vLatMmS: number;
  omegaRadS: number;
  wheelAngleL: number;
  wheelAngleR: number;
  casterAngleRad: number;
  currentA: number;
  slipRatio: number;
  driverTempC: number;
  batteryOpenV: number;
  batteryLoadedV: number;
  batteryMahUsed: number;
  lastOmegaSign: number;
  lastContactPoint: Vec2 | null;
  lastContactNormal: Vec2 | null;
}

export interface SensorReading {
  id: string;
  type: SensorType;
  distMm: number;
  status: SensorStatus;
  timestampMs: number;
  seq: number;
  origin: Vec2;
  worldAngleRad: number;
  fovDeg: number;
  maxRangeMm: number;
  timingBudgetMs: number;
  hitPoint: Vec2 | null;
  artifact?: 'none' | 'crosstalk' | 'multipath';
}

export interface ControlCommand {
  pwmL: number;
  pwmR: number;
  brakeMode?: BrakeMode;
  debugState?: string;
  debugMetrics?: Record<string, number | string>;
  delayMs?: number;
}

export interface RunStats {
  simTimeMs: number;
  wallTimeMs: number;
  checkpointsReached: number;
  totalCheckpoints: number;
  wallContacts: number;
  maxWallContacts: number;
  score: number;
  status: 'IDLE' | 'RUNNING' | 'FINISHED' | 'TIMEOUT' | 'DISQUALIFIED' | 'ERROR';
  finishReason: FinishReason;
  minClearanceMm: number;
  errorMessage: string | null;
}

export const MOTOR_PRESETS: Record<Exclude<MotorPreset, 'custom'>, { label: string; rpmAt6V: number; stallTorqueNm: number }> = {
  n20_100: { label: 'N20 100 RPM (High Torque)', rpmAt6V: 100, stallTorqueNm: 0.16 },
  n20_200: { label: 'N20 220 RPM (Balanced)', rpmAt6V: 220, stallTorqueNm: 0.085 },
  n20_300: { label: 'N20 300 RPM (Fast)', rpmAt6V: 300, stallTorqueNm: 0.06 },
  n20_500: { label: 'N20 500 RPM (Sprint)', rpmAt6V: 500, stallTorqueNm: 0.04 },
  bo_150:  { label: 'BO Dual-Shaft 150 RPM', rpmAt6V: 150, stallTorqueNm: 0.11 },
};

export const DRIVER_PRESETS: Record<Exclude<DriverPreset, 'custom'>, { label: string; dropV: number; deadbandPwm: number }> = {
  l298n:   { label: 'L298N (1.8V BJT drop, 45 deadband)', dropV: 1.8, deadbandPwm: 45 },
  tb6612:  { label: 'TB6612FNG (0.35V MOSFET, 24 deadband)', dropV: 0.35, deadbandPwm: 24 },
  drv8833: { label: 'DRV8833 (0.30V MOSFET, 22 deadband)', dropV: 0.3, deadbandPwm: 22 },
};

export const FLOOR_PRESETS: Record<Exclude<FloorPreset, 'custom'>, { label: string; mu: number }> = {
  matte_track:   { label: 'Matte Vinyl / Competition Track (μ=0.78)', mu: 0.78 },
  high_grip:     { label: 'High-Grip Rubber Mat (μ=0.98)', mu: 0.98 },
  wood:          { label: 'Painted Wood / Plywood (μ=0.55)', mu: 0.55 },
  polished_tile: { label: 'Polished Ceramic Tile (μ=0.30)', mu: 0.30 },
};

export const SENSOR_TYPE_DEFAULTS: Record<
  SensorType,
  Pick<SensorConfig, 'fovDeg' | 'coneRays' | 'maxRangeMm' | 'minRangeMm' | 'noiseMm' | 'timingBudgetMs' | 'dropoutProb'>
> = {
  tof: {
    fovDeg: 4,
    coneRays: 1,
    maxRangeMm: 1200,
    minRangeMm: 25,
    noiseMm: 3,
    timingBudgetMs: 20,
    dropoutProb: 0.005,
  },
  ultrasonic: {
    fovDeg: 32,
    coneRays: 7,
    maxRangeMm: 2500,
    minRangeMm: 30,
    noiseMm: 6,
    timingBudgetMs: 45,
    dropoutProb: 0.008,
  },
  ir: {
    fovDeg: 6,
    coneRays: 1,
    maxRangeMm: 350,
    minRangeMm: 20,
    noiseMm: 5,
    timingBudgetMs: 15,
    dropoutProb: 0.01,
  },
};

export function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function makePresetPolygon(preset: ChassisPreset, lengthMm = 130, widthMm = 120): Vec2[] {
  const hl = lengthMm / 2;
  const hw = widthMm / 2;
  if (preset === 'rect') {
    return [
      { x: hl, y: hw },
      { x: hl, y: -hw },
      { x: -hl, y: -hw },
      { x: -hl, y: hw },
    ];
  }
  if (preset === 'chamfered') {
    const ch = Math.min(hl, hw) * 0.28;
    return [
      { x: hl, y: hw - ch },
      { x: hl, y: -(hw - ch) },
      { x: hl - ch, y: -hw },
      { x: -hl, y: -hw },
      { x: -hl, y: hw },
      { x: hl - ch, y: hw },
    ];
  }
  if (preset === 'hex') {
    return [
      { x: hl, y: hw * 0.45 },
      { x: hl, y: -hw * 0.45 },
      { x: 0, y: -hw },
      { x: -hl, y: -hw * 0.7 },
      { x: -hl, y: hw * 0.7 },
      { x: 0, y: hw },
    ];
  }
  const pts: Vec2[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    pts.push({ x: Math.round(Math.cos(a) * hl), y: Math.round(Math.sin(a) * hw) });
  }
  return pts;
}

export function computePolygonBounds(poly: Vec2[]): PolygonBounds {
  if (!poly || poly.length < 3) {
    return { minX: -65, maxX: 65, minY: -60, maxY: 60, lengthMm: 130, widthMm: 120 };
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    lengthMm: Math.max(20, maxX - minX),
    widthMm: Math.max(20, maxY - minY),
  };
}

export function makeSensor(
  id: string,
  type: SensorType,
  xMm: number,
  yMm: number,
  angleDeg: number,
  overrides: Partial<SensorConfig> = {}
): SensorConfig {
  return {
    id,
    type,
    xMm,
    yMm,
    angleDeg,
    offsetMm: 0,
    ...SENSOR_TYPE_DEFAULTS[type],
    ...overrides,
  };
}

export function createRigSensors(preset: RigPreset): SensorConfig[] {
  if (preset === 'ultrasonic3') {
    return [
      makeSensor('F', 'ultrasonic', 63, 0, 0),
      makeSensor('L', 'ultrasonic', 18, 58, 90),
      makeSensor('R', 'ultrasonic', 18, -58, -90),
    ];
  }
  if (preset === 'mixed5') {
    return [
      makeSensor('F', 'ultrasonic', 63, 0, 0),
      makeSensor('DL', 'tof', 53, 52, 45),
      makeSensor('DR', 'tof', 53, -52, -45),
      makeSensor('L', 'tof', 15, 58, 90),
      makeSensor('R', 'tof', 15, -58, -90),
    ];
  }
  return [
    makeSensor('F', 'tof', 63, 0, 0),
    makeSensor('DL', 'tof', 53, 52, 45),
    makeSensor('DR', 'tof', 53, -52, -45),
    makeSensor('L', 'tof', 15, 58, 90),
    makeSensor('R', 'tof', 15, -58, -90),
  ];
}

export function createDefaultConfig(): SimConfig {
  const poly = makePresetPolygon('chamfered', 130, 120);
  const bounds = computePolygonBounds(poly);
  const wheelAxleXMm = -25;
  return {
    version: CONFIG_SCHEMA_VERSION,
    seed: 42,
    mazeMode: 'corridor',
    trackPreset: 'mixed',
    corridorWidthMm: 250,
    gridMaze: {
      rows: 7,
      cols: 7,
      cellWidthMm: 250,
      cellHeightMm: 250,
      wallThicknessMm: 10,
      loopPct: 12,
      seed: 42,
    },
    customSegments: [],
    robot: {
      chassisPolygon: poly,
      lengthMm: bounds.lengthMm,
      widthMm: bounds.widthMm,
      frontOverhangMm: bounds.maxX - wheelAxleXMm,
      rearOverhangMm: wheelAxleXMm - bounds.minX,
      driveType: '2wd',
      motorPreset: 'n20_200',
      driverPreset: 'l298n',
      boardPreset: 'esp32',
      wheelAxleXMm,
      axleHalfSpanMm: 34,
      wheelbaseMm: 104,
      wheelDiameterMm: 44,
      wheelWidthMm: 16,
      casterXMm: 46,
      loadedRpmAt6V: 220,
      motorStallTorqueNm: 0.085,
      driverDropV: 1.8,
      deadbandPwm: 45,
      motorMismatchPct: -4,
      batteryStartV: 8.2,
      batterySagOhm: 0.25,
      batteryCapacityMah: 2200,
      fastDrain: false,
      massKg: 0.35,
      floorPreset: 'matte_track',
      floorFriction: 0.78,
      wallRestitution: 0.18,
      wallFriction: 0.35,
      casterDrag: 0.12,
    },
    sensors: createRigSensors('tof5'),
    sensorInterleaved: true,
    ultrasonicCrosstalk: false,
    ultrasonicMultipath: false,
    control: {
      periodMs: 10,
      actuationDelayTicks: 0,
      jitterMs: 0,
      blockingSensorReads: false,
      tofBlockingMs: 2.5,
      ultrasonicBlockingMs: 4.0,
      irBlockingMs: 0.3,
    },
    rules: {
      checkpointCount: 9,
      maxWallContacts: 6,
    },
    firmwarePins: {
      ...DEFAULT_PIN_MAP,
      sensorEchoPins: { ...DEFAULT_PIN_MAP.sensorEchoPins },
      sensorTrigPins: { ...DEFAULT_PIN_MAP.sensorTrigPins },
    },
  };
}

export function sanitizeSensorId(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '')
    .slice(0, 16);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizeConfig(raw: Partial<SimConfig>): SimConfig {
  const def = createDefaultConfig();
  const r = (raw.robot ?? def.robot) as Partial<RobotConfig>;
  const gm = (raw.gridMaze ?? def.gridMaze) as Partial<GridMazeConfig>;
  const ctrl = (raw.control ?? def.control) as Partial<ControlLoopConfig>;
  const rules = (raw.rules ?? def.rules) as Partial<RunRulesConfig>;

  const poly: Vec2[] =
    Array.isArray(r.chassisPolygon) && r.chassisPolygon.length >= 3
      ? r.chassisPolygon.slice(0, 24).map((p) => ({
          x: clampNum(p?.x, -120, 120, 0),
          y: clampNum(p?.y, -120, 120, 0),
        }))
      : def.robot.chassisPolygon.map((p) => ({ ...p }));

  const bounds = computePolygonBounds(poly);
  const wheelAxleXMm = clampNum(r.wheelAxleXMm, bounds.minX + 5, bounds.maxX - 5, def.robot.wheelAxleXMm);
  const maxHalfSpan = Math.max(15, Math.min(bounds.maxX - wheelAxleXMm, wheelAxleXMm - bounds.minX, bounds.lengthMm * 0.42));
  const axleHalfSpanMm = clampNum(r.axleHalfSpanMm, 15, Math.max(15, maxHalfSpan), Math.min(34, maxHalfSpan));
  const wheelWidthMm = clampNum(r.wheelWidthMm, 6, 36, def.robot.wheelWidthMm);
  const wheelbaseMm = clampNum(r.wheelbaseMm, 40, Math.max(40, bounds.widthMm + wheelWidthMm), Math.min(def.robot.wheelbaseMm, bounds.widthMm));
  const casterXMm = clampNum(r.casterXMm, bounds.minX + 8, bounds.maxX - 8, Math.min(46, bounds.maxX - 10));

  const driveType: DriveType = r.driveType === '4wd' ? '4wd' : '2wd';
  const motorPreset: MotorPreset =
    r.motorPreset && ['n20_100', 'n20_200', 'n20_300', 'n20_500', 'bo_150', 'custom'].includes(r.motorPreset)
      ? r.motorPreset
      : def.robot.motorPreset;
  const driverPreset: DriverPreset =
    r.driverPreset && ['l298n', 'tb6612', 'drv8833', 'custom'].includes(r.driverPreset)
      ? r.driverPreset
      : def.robot.driverPreset;
  const boardPreset: BoardPreset =
    r.boardPreset && ['esp32', 'arduino_uno', 'arduino_nano'].includes(r.boardPreset)
      ? r.boardPreset
      : def.robot.boardPreset;
  const floorPreset: FloorPreset =
    r.floorPreset && ['matte_track', 'wood', 'polished_tile', 'high_grip', 'custom'].includes(r.floorPreset)
      ? r.floorPreset
      : def.robot.floorPreset;

  const mazeMode: MazeMode =
    raw.mazeMode === 'grid' || raw.mazeMode === 'custom' || raw.mazeMode === 'corridor'
      ? raw.mazeMode
      : def.mazeMode;

  const trackPreset: TrackPresetId =
    raw.trackPreset === 'mixed' || raw.trackPreset === 'chained90' || raw.trackPreset === 'curves'
      ? raw.trackPreset
      : def.trackPreset;

  const cellWidthMm = clampNum(gm.cellWidthMm, 180, 500, def.gridMaze.cellWidthMm);
  const cellHeightMm = clampNum(gm.cellHeightMm, 180, 500, def.gridMaze.cellHeightMm);
  const wallThicknessMm = clampNum(gm.wallThicknessMm, 4, Math.min(40, cellWidthMm * 0.2), def.gridMaze.wallThicknessMm);

  const rawSensors = Array.isArray(raw.sensors) && raw.sensors.length > 0 ? raw.sensors.slice(0, 12) : def.sensors;
  const seenIds = new Set<string>();
  const sensors: SensorConfig[] = rawSensors.map((s, idx) => {
    const type: SensorType = s?.type === 'ultrasonic' || s?.type === 'ir' || s?.type === 'tof' ? s.type : 'tof';
    const d = SENSOR_TYPE_DEFAULTS[type];
    let id = sanitizeSensorId(s?.id ?? '', `S${idx + 1}`);
    while (seenIds.has(id)) id = `${id}_${idx + 1}`;
    seenIds.add(id);

    const raysRaw = Math.round(clampNum(s?.coneRays, 1, 11, d.coneRays));
    const coneRays = Math.max(1, Math.min(11, raysRaw % 2 === 0 ? raysRaw + 1 : raysRaw));

    return {
      id,
      type,
      xMm: clampNum(s?.xMm, bounds.minX - 15, bounds.maxX + 15, 0),
      yMm: clampNum(s?.yMm, bounds.minY - 15, bounds.maxY + 15, 0),
      angleDeg: clampNum(s?.angleDeg, -180, 180, 0),
      fovDeg: clampNum(s?.fovDeg, 1, 65, d.fovDeg),
      coneRays,
      maxRangeMm: clampNum(s?.maxRangeMm, 100, 4000, d.maxRangeMm),
      minRangeMm: clampNum(s?.minRangeMm, 5, 100, d.minRangeMm),
      noiseMm: clampNum(s?.noiseMm, 0, 30, d.noiseMm),
      offsetMm: clampNum(s?.offsetMm, -30, 30, 0),
      timingBudgetMs: clampNum(s?.timingBudgetMs, 5, 120, d.timingBudgetMs),
      dropoutProb: clampNum(s?.dropoutProb, 0, 0.25, d.dropoutProb),
    };
  });

  const customSegments: Segment[] = Array.isArray(raw.customSegments)
    ? raw.customSegments.slice(0, 400).map((seg) => ({
        x1: clampNum(seg?.x1, -10000, 10000, 0),
        y1: clampNum(seg?.y1, -10000, 10000, 0),
        x2: clampNum(seg?.x2, -10000, 10000, 100),
        y2: clampNum(seg?.y2, -10000, 10000, 0),
        reflectivity: clampNum(seg?.reflectivity, 0.1, 1.0, 0.92),
      }))
    : [];

  const customCheckpoints: Checkpoint[] | undefined = Array.isArray(raw.customCheckpoints)
    ? raw.customCheckpoints.slice(0, 30).map((cp, idx) => ({
        id: idx + 1,
        x: clampNum(cp?.x, -10000, 10000, 200),
        y: clampNum(cp?.y, -10000, 10000, 200),
        radiusMm: clampNum(cp?.radiusMm, 20, 300, 110),
      }))
    : undefined;

  return {
    version: CONFIG_SCHEMA_VERSION,
    seed: Math.floor(clampNum(raw.seed, 1, 999999, def.seed)),
    mazeMode,
    trackPreset,
    corridorWidthMm: clampNum(raw.corridorWidthMm, 180, 450, def.corridorWidthMm),
    gridMaze: {
      rows: Math.floor(clampNum(gm.rows, 3, 25, def.gridMaze.rows)),
      cols: Math.floor(clampNum(gm.cols, 3, 25, def.gridMaze.cols)),
      cellWidthMm,
      cellHeightMm,
      wallThicknessMm,
      loopPct: clampNum(gm.loopPct, 0, 50, def.gridMaze.loopPct),
      seed: Math.floor(clampNum(gm.seed, 1, 999999, def.gridMaze.seed)),
    },
    customSegments,
    customStartPose: raw.customStartPose
      ? {
          x: clampNum(raw.customStartPose.x, -10000, 10000, 150),
          y: clampNum(raw.customStartPose.y, -10000, 10000, 150),
          theta: clampNum(raw.customStartPose.theta, -Math.PI * 2, Math.PI * 2, 0),
        }
      : undefined,
    customFinishPos: raw.customFinishPos
      ? {
          x: clampNum(raw.customFinishPos.x, -10000, 10000, 1200),
          y: clampNum(raw.customFinishPos.y, -10000, 10000, 1200),
        }
      : undefined,
    customCheckpoints,
    robot: {
      chassisPolygon: poly,
      lengthMm: bounds.lengthMm,
      widthMm: bounds.widthMm,
      frontOverhangMm: Math.max(10, bounds.maxX - wheelAxleXMm),
      rearOverhangMm: Math.max(10, wheelAxleXMm - bounds.minX),
      driveType,
      motorPreset,
      driverPreset,
      boardPreset,
      wheelAxleXMm,
      axleHalfSpanMm,
      wheelbaseMm,
      wheelDiameterMm: clampNum(r.wheelDiameterMm, 20, 90, def.robot.wheelDiameterMm),
      wheelWidthMm,
      casterXMm,
      loadedRpmAt6V: clampNum(r.loadedRpmAt6V, 40, 900, def.robot.loadedRpmAt6V),
      motorStallTorqueNm: clampNum(r.motorStallTorqueNm, 0.02, 0.8, def.robot.motorStallTorqueNm),
      driverDropV: clampNum(r.driverDropV, 0, 4.0, def.robot.driverDropV),
      deadbandPwm: clampNum(r.deadbandPwm, 0, 140, def.robot.deadbandPwm),
      motorMismatchPct: clampNum(r.motorMismatchPct, -25, 25, def.robot.motorMismatchPct),
      batteryStartV: clampNum(r.batteryStartV, 6.2, 12.6, def.robot.batteryStartV),
      batterySagOhm: clampNum(r.batterySagOhm, 0, 1.5, def.robot.batterySagOhm),
      batteryCapacityMah: clampNum(r.batteryCapacityMah, 300, 10000, def.robot.batteryCapacityMah),
      fastDrain: Boolean(r.fastDrain),
      massKg: clampNum(r.massKg, 0.1, 3.0, def.robot.massKg),
      floorPreset,
      floorFriction: clampNum(r.floorFriction, 0.15, 1.2, def.robot.floorFriction),
      wallRestitution: clampNum(r.wallRestitution, 0, 0.7, def.robot.wallRestitution),
      wallFriction: clampNum(r.wallFriction, 0, 1.0, def.robot.wallFriction),
      casterDrag: clampNum(r.casterDrag, 0, 0.4, def.robot.casterDrag),
    },
    sensors,
    sensorInterleaved: raw.sensorInterleaved !== undefined ? Boolean(raw.sensorInterleaved) : def.sensorInterleaved,
    ultrasonicCrosstalk: Boolean(raw.ultrasonicCrosstalk),
    ultrasonicMultipath: Boolean(raw.ultrasonicMultipath),
    control: {
      periodMs: clampNum(ctrl.periodMs, 4, 50, def.control.periodMs),
      actuationDelayTicks: Math.round(clampNum(ctrl.actuationDelayTicks, 0, 3, def.control.actuationDelayTicks)),
      jitterMs: clampNum(ctrl.jitterMs, 0, 5, def.control.jitterMs),
      blockingSensorReads: Boolean(ctrl.blockingSensorReads),
      tofBlockingMs: clampNum(ctrl.tofBlockingMs, 0, 15, def.control.tofBlockingMs),
      ultrasonicBlockingMs: clampNum(ctrl.ultrasonicBlockingMs, 0, 20, def.control.ultrasonicBlockingMs),
      irBlockingMs: clampNum(ctrl.irBlockingMs, 0, 5, def.control.irBlockingMs),
    },
    rules: {
      checkpointCount: Math.round(clampNum(rules.checkpointCount, 0, 30, def.rules.checkpointCount)),
      maxWallContacts: Math.round(clampNum(rules.maxWallContacts, 0, 99, def.rules.maxWallContacts)),
    },
    firmwarePins: (() => {
      const fp = raw.firmwarePins as Partial<FirmwarePinMap> | undefined;
      const cleanRecord = (rec: unknown, fallback: Record<number, string>): Record<number, string> => {
        if (!rec || typeof rec !== 'object') return { ...fallback };
        const out: Record<number, string> = {};
        for (const [k, v] of Object.entries(rec as Record<string, unknown>)) {
          const pin = Math.round(Number(k));
          if (Number.isFinite(pin) && pin >= 0 && pin <= 99 && typeof v === 'string' && v.trim()) {
            out[pin] = sanitizeSensorId(v, 'S');
          }
        }
        return out;
      };
      return {
        ENA: Math.round(clampNum(fp?.ENA, 0, 99, DEFAULT_PIN_MAP.ENA)),
        IN1: Math.round(clampNum(fp?.IN1, 0, 99, DEFAULT_PIN_MAP.IN1)),
        IN2: Math.round(clampNum(fp?.IN2, 0, 99, DEFAULT_PIN_MAP.IN2)),
        ENB: Math.round(clampNum(fp?.ENB, 0, 99, DEFAULT_PIN_MAP.ENB)),
        IN3: Math.round(clampNum(fp?.IN3, 0, 99, DEFAULT_PIN_MAP.IN3)),
        IN4: Math.round(clampNum(fp?.IN4, 0, 99, DEFAULT_PIN_MAP.IN4)),
        sensorEchoPins: cleanRecord(fp?.sensorEchoPins, DEFAULT_PIN_MAP.sensorEchoPins),
        sensorTrigPins: cleanRecord(fp?.sensorTrigPins, DEFAULT_PIN_MAP.sensorTrigPins),
      };
    })(),
  };
}
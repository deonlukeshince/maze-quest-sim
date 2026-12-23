import { SpatialGrid } from './spatialGrid';
import { BrakeMode, RobotConfig, RobotDynamics, RobotPose, Segment, Vec2 } from './types';

const GRAVITY_MS2 = 9.81;
const AMBIENT_TEMP_C = 28;

export function localToWorld(pose: RobotPose, lx: number, ly: number): Vec2 {
  const c = Math.cos(pose.theta);
  const s = Math.sin(pose.theta);
  return {
    x: pose.x + lx * c - ly * s,
    y: pose.y + lx * s + ly * c,
  };
}

export function getWorldPolygon(pose: RobotPose, poly: Vec2[]): Vec2[] {
  const c = Math.cos(pose.theta);
  const s = Math.sin(pose.theta);
  return poly.map((p) => ({
    x: pose.x + p.x * c - p.y * s,
    y: pose.y + p.x * s + p.y * c,
  }));
}

export interface WheelSpec {
  id: string;
  side: 'L' | 'R';
  center: Vec2;
  corners: [Vec2, Vec2, Vec2, Vec2];
}

export function getWorldWheels(pose: RobotPose, cfg: RobotConfig): WheelSpec[] {
  const halfB = cfg.wheelbaseMm * 0.5;
  const hl = cfg.wheelDiameterMm * 0.5;
  const hw = cfg.wheelWidthMm * 0.5;

  const defs: { id: string; side: 'L' | 'R'; cx: number; cy: number }[] =
    cfg.driveType === '4wd'
      ? [
          { id: 'FL', side: 'L', cx: cfg.wheelAxleXMm + cfg.axleHalfSpanMm, cy: halfB },
          { id: 'FR', side: 'R', cx: cfg.wheelAxleXMm + cfg.axleHalfSpanMm, cy: -halfB },
          { id: 'RL', side: 'L', cx: cfg.wheelAxleXMm - cfg.axleHalfSpanMm, cy: halfB },
          { id: 'RR', side: 'R', cx: cfg.wheelAxleXMm - cfg.axleHalfSpanMm, cy: -halfB },
        ]
      : [
          { id: 'L', side: 'L', cx: cfg.wheelAxleXMm, cy: halfB },
          { id: 'R', side: 'R', cx: cfg.wheelAxleXMm, cy: -halfB },
        ];

  return defs.map((d) => ({
    id: d.id,
    side: d.side,
    center: localToWorld(pose, d.cx, d.cy),
    corners: [
      localToWorld(pose, d.cx + hl, d.cy + hw),
      localToWorld(pose, d.cx + hl, d.cy - hw),
      localToWorld(pose, d.cx - hl, d.cy - hw),
      localToWorld(pose, d.cx - hl, d.cy + hw),
    ],
  }));
}

function segmentsIntersect(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number
): boolean {
  const ccw = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (ry - py) * (qx - px) - (qy - py) * (rx - px);
  const d1 = ccw(cx, cy, dx, dy, ax, ay);
  const d2 = ccw(cx, cy, dx, dy, bx, by);
  const d3 = ccw(ax, ay, bx, by, cx, cy);
  const d4 = ccw(ax, ay, bx, by, dx, dy);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function pointToSegmentDist(px: number, py: number, s: Segment): number {
  const vx = s.x2 - s.x1;
  const vy = s.y2 - s.y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-9) return Math.hypot(px - s.x1, py - s.y1);
  const t = Math.max(0, Math.min(1, ((px - s.x1) * vx + (py - s.y1) * vy) / lenSq));
  return Math.hypot(px - (s.x1 + t * vx), py - (s.y1 + t * vy));
}

export function pointInPolygon(px: number, py: number, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export interface ContactManifold {
  hit: boolean;
  minClearanceMm: number;
  normal: Vec2;
  contactPoint: Vec2;
  penetrationMm: number;
}

export function checkFootprintCollision(
  pose: RobotPose,
  cfg: RobotConfig,
  grid: SpatialGrid,
  refPose?: RobotPose
): ContactManifold {
  const chassisWorld = getWorldPolygon(pose, cfg.chassisPolygon);
  const wheels = getWorldWheels(pose, cfg);
  const shapes: Vec2[][] = [chassisWorld, ...wheels.map((w) => w.corners)];

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of shapes) {
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  const margin = 50;
  const candidates = grid.queryAABB(minX - margin, minY - margin, maxX + margin, maxY + margin);
  let minClearanceMm = Infinity;
  let hit = false;
  let bestDepth = 0;
  let bestNormal: Vec2 = { x: 0, y: 1 };
  let bestPoint: Vec2 = { x: pose.x, y: pose.y };

  const ref = refPose ?? pose;

  for (let i = 0; i < candidates.length; i++) {
    const seg = candidates[i];
    const ex = seg.x2 - seg.x1;
    const ey = seg.y2 - seg.y1;
    const segLen = Math.hypot(ex, ey);
    if (segLen < 1e-6) continue;
    const tx = ex / segLen;
    const ty = ey / segLen;
    let nx = -ty;
    let ny = tx;
    // Orient normal toward previous safe robot center so separation always pushes back into corridor
    if ((ref.x - seg.x1) * nx + (ref.y - seg.y1) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }

    let segHit = false;
    for (let sIdx = 0; sIdx < shapes.length; sIdx++) {
      const poly = shapes[sIdx];
      const ep1In = pointInPolygon(seg.x1, seg.y1, poly);
      const ep2In = pointInPolygon(seg.x2, seg.y2, poly);

      if (ep1In || ep2In) {
        segHit = true;
        const ep = ep1In ? { x: seg.x1, y: seg.y1 } : { x: seg.x2, y: seg.y2 };
        let dx = ref.x - ep.x;
        let dy = ref.y - ep.y;
        const dl = Math.hypot(dx, dy) || 1;
        dx /= dl;
        dy /= dl;
        // Distance from endpoint to nearest polygon edge
        let edgeMin = Infinity;
        for (let e = 0; e < poly.length; e++) {
          const a = poly[e];
          const b = poly[(e + 1) % poly.length];
          const d = pointToSegmentDist(ep.x, ep.y, { x1: a.x, y1: a.y, x2: b.x, y2: b.y, reflectivity: 1 });
          if (d < edgeMin) edgeMin = d;
        }
        const depth = Math.max(0.5, edgeMin);
        if (depth > bestDepth) {
          bestDepth = depth;
          bestNormal = { x: dx, y: dy };
          bestPoint = ep;
        }
      }

      const n = poly.length;
      for (let e = 0; e < n; e++) {
        const a = poly[e];
        const b = poly[(e + 1) % n];
        if (segmentsIntersect(a.x, a.y, b.x, b.y, seg.x1, seg.y1, seg.x2, seg.y2)) {
          segHit = true;
        }
        const d = pointToSegmentDist(a.x, a.y, seg);
        if (d < minClearanceMm) minClearanceMm = d;

        // Check vertex penetration across the segment line
        const proj = (a.x - seg.x1) * tx + (a.y - seg.y1) * ty;
        if (proj >= -8 && proj <= segLen + 8) {
          const signed = (a.x - seg.x1) * nx + (a.y - seg.y1) * ny;
          if (signed < 0) {
            const depth = -signed;
            if (depth > bestDepth && segHit) {
              bestDepth = depth;
              bestNormal = { x: nx, y: ny };
              bestPoint = a;
            }
          }
        }
      }
    }

    if (segHit) {
      hit = true;
      minClearanceMm = 0;
      if (bestDepth < 0.2) {
        bestDepth = 1.0;
        bestNormal = { x: nx, y: ny };
        bestPoint = { x: (seg.x1 + seg.x2) * 0.5, y: (seg.y1 + seg.y2) * 0.5 };
      }
    }
  }

  return {
    hit,
    minClearanceMm,
    normal: bestNormal,
    contactPoint: bestPoint,
    penetrationMm: bestDepth,
  };
}

export function createInitialDynamics(startPose: RobotPose, cfg: RobotConfig): RobotDynamics {
  return {
    pose: { ...startPose },
    vLeftMmS: 0,
    vRightMmS: 0,
    vMmS: 0,
    vLatMmS: 0,
    omegaRadS: 0,
    wheelAngleL: 0,
    wheelAngleR: 0,
    casterAngleRad: Math.PI, // trailing straight behind when moving forward (+x)
    currentA: 0.12,
    slipRatio: 0,
    driverTempC: AMBIENT_TEMP_C,
    batteryOpenV: cfg.batteryStartV,
    batteryLoadedV: cfg.batteryStartV,
    batteryMahUsed: 0,
    lastOmegaSign: 0,
    lastContactPoint: null,
    lastContactNormal: null,
  };
}

function wrapPi(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

/**
 * Full 2D SI Rigid-Body + DC Motor Electromechanical + Tire Friction Circle +
 * Swivel Caster + Rigid-Body Wall Impulse & Sliding Physics Engine (240 Hz).
 */
export function stepPhysics(
  dyn: RobotDynamics,
  pwmL: number,
  pwmR: number,
  brakeMode: BrakeMode,
  cfg: RobotConfig,
  grid: SpatialGrid,
  dt: number
): ContactManifold {
  const cL = Math.max(-255, Math.min(255, pwmL));
  const cR = Math.max(-255, Math.min(255, pwmR));

  // SI physical constants
  const m = Math.max(0.1, cfg.massKg);
  const L_m = cfg.lengthMm / 1000;
  const W_m = cfg.widthMm / 1000;
  const B_m = Math.max(0.04, cfg.wheelbaseMm / 1000);
  const r_w = Math.max(0.01, (cfg.wheelDiameterMm * 0.5) / 1000);
  const axleX_m = cfg.wheelAxleXMm / 1000;
  const casterX_m = cfg.casterXMm / 1000;

  // Rigid-body yaw inertia about the drive axle via Parallel Axis Theorem
  const I_cm = (m * (L_m * L_m + W_m * W_m)) / 12;
  const I_axle = I_cm + m * axleX_m * axleX_m;

  // Normal weight distribution between drive axle and caster
  let nDriveFrac = 1.0;
  if (cfg.driveType === '2wd') {
    const span = Math.abs(casterX_m - axleX_m);
    if (span > 0.01) {
      // Center of mass near chassis origin (x=0)
      nDriveFrac = Math.max(0.45, Math.min(0.85, Math.abs(casterX_m) / span));
    } else {
      nDriveFrac = 0.72;
    }
  }
  const N_total = m * GRAVITY_MS2;
  const N_drive = N_total * nDriveFrac;
  const N_caster = N_total - N_drive;

  // DC Motor electromechanical parameters calibrated to loadedRpmAt6V & motorStallTorqueNm
  const motorCountPerSide = cfg.driveType === '4wd' ? 2 : 1;
  const vDbNom = (cfg.deadbandPwm / 255) * 6.0;
  const omegaLoaded6V = (cfg.loadedRpmAt6V * 2 * Math.PI) / 60;
  const keBase = Math.max(0.02, (6.0 - vDbNom) / Math.max(1, omegaLoaded6V));
  // Stall current scales smoothly with stall torque (typical N20 ~0.8A at 0.085 N*m)
  const iStall6V = Math.max(0.35, Math.min(3.5, cfg.motorStallTorqueNm * 9.5));
  const Ra = 6.0 / iStall6V;
  const ktBase = cfg.motorStallTorqueNm / iStall6V;

  // Current-dependent H-bridge voltage drop (BJT L298N rises with load current; MOSFET is low R_ds)
  const prevMotorI = Math.max(0, dyn.currentA - 0.14);
  const isBjt = cfg.driverDropV >= 1.0;
  const effDropV = isBjt
    ? cfg.driverDropV + Math.min(1.4, prevMotorI * 0.28)
    : cfg.driverDropV * (0.5 + Math.min(1.5, prevMotorI * 0.5));

  const vAvail = Math.max(0, dyn.batteryLoadedV - effDropV);

  const v_curr = dyn.vMmS / 1000;
  const vLat_curr = dyn.vLatMmS / 1000;
  const omega_curr = dyn.omegaRadS;

  const vWheelL_ground = v_curr - omega_curr * (B_m * 0.5);
  const vWheelR_ground = v_curr + omega_curr * (B_m * 0.5);

  const evaluateSide = (
    pwm: number,
    vGround: number,
    speedGain: number
  ): { forceN: number; currentA: number; slipRatio: number; vWheelEff: number } => {
    const ke = keBase / Math.max(0.5, speedGain);
    const kt = ktBase;
    const duty = Math.abs(pwm) / 255;
    const dir = Math.sign(pwm);
    const omegaW = vGround / r_w;

    const cEmf = (motorCountPerSide * kt * ke) / (r_w * r_w * Ra);
    const fCoulomb = (motorCountPerSide * kt * vDbNom) / (r_w * Ra);
    const fGrip = cfg.floorFriction * (N_drive * 0.5);

    // Open-circuit coasting when PWM == 0 and brakeMode == 'coast'
    if (Math.abs(pwm) < 0.5 && brakeMode === 'coast') {
      const fRoll = 0.03 * (N_drive * 0.5) + fCoulomb * 0.22;
      let fNet = 0;
      if (Math.abs(vGround) > 0.002) {
        const maxDecelF = (Math.abs(vGround) * (m * 0.5)) / dt;
        fNet = -Math.sign(vGround) * Math.min(fRoll, maxDecelF, fGrip);
      }
      return { forceN: fNet, currentA: 0, slipRatio: 0, vWheelEff: vGround };
    }

    // Active slow-decay PWM driving or active electromagnetic braking (PWM == 0, brakeMode == 'brake')
    const vTerm = dir * duty * vAvail;
    const fDrive = (motorCountPerSide * kt * vTerm) / (r_w * Ra);

    // Static stiction check when stationary and PWM is inside deadband
    if (Math.abs(vGround) < 0.003 && Math.abs(fDrive) <= fCoulomb * 1.02) {
      const stallI = Math.abs(vTerm) / Ra * motorCountPerSide;
      return { forceN: 0, currentA: stallI, slipRatio: 0, vWheelEff: 0 };
    }

    // Semi-implicit linear back-EMF force to guarantee unconditional stability at 240 Hz
    const mEff = m * 0.5;
    const dampingDenom = 1 + (cEmf / mEff) * dt;
    const fBackEmf = -cEmf * vGround;
    const fEmRaw = (fDrive + fBackEmf) / dampingDenom;

    // Gearbox + rolling Coulomb drag opposing motion (or opposing drive when starting)
    const motionDir = Math.abs(vGround) > 0.003 ? Math.sign(vGround) : Math.sign(fDrive);
    let fNet = fEmRaw - motionDir * fCoulomb;
    // Prevent Coulomb friction from reversing an already-stopping wheel in one tick
    if (Math.abs(vGround) > 0.001 && Math.abs(pwm) < 0.5) {
      const maxStopF = (Math.abs(vGround) * mEff) / dt;
      if (Math.abs(fNet) > maxStopF) fNet = -Math.sign(vGround) * maxStopF;
    }

    // Tire Traction Friction Circle clamp -> real longitudinal slip!
    let slipRatio = 0;
    let fDelivered = fNet;
    let vWheelEff = vGround;
    if (Math.abs(fNet) > fGrip) {
      slipRatio = Math.min(1, (Math.abs(fNet) - fGrip) / Math.max(0.05, fGrip));
      fDelivered = Math.sign(fNet) * fGrip;
      // Spinning wheel rotates faster than ground contact patch during slip
      vWheelEff = vGround + Math.sign(fNet) * slipRatio * 0.18;
    }

    const backEmfV = ke * omegaW;
    const iSide = (Math.abs(vTerm - backEmfV) / Ra) * motorCountPerSide;
    return { forceN: fDelivered, currentA: Math.min(4.5, iSide), slipRatio, vWheelEff };
  };

  const rightGain = 1 + cfg.motorMismatchPct / 100;
  const sideL = evaluateSide(cL, vWheelL_ground, 1.0);
  const sideR = evaluateSide(cR, vWheelR_ground, rightGain);

  // Electrical battery sag, Coulomb-counting discharge & driver thermal model
  const totalCurrentA = 0.14 + sideL.currentA + sideR.currentA;
  dyn.currentA = totalCurrentA;
  const mahDelta = (totalCurrentA * 1000 * dt) / 3600;
  dyn.batteryMahUsed += mahDelta * (cfg.fastDrain ? 120 : 1);
  const socDropV = (dyn.batteryMahUsed / Math.max(300, cfg.batteryCapacityMah)) * 1.65;
  dyn.batteryOpenV = Math.max(6.2, cfg.batteryStartV - socDropV);
  dyn.batteryLoadedV = Math.max(5.2, dyn.batteryOpenV - totalCurrentA * cfg.batterySagOhm);

  // Driver thermal dissipation: P = V_drop * I_motor; C_th * dT/dt = P - (T - T_amb)/R_th
  const motorI = sideL.currentA + sideR.currentA;
  const pDriverW = effDropV * motorI;
  const rTh = isBjt ? 18.0 : 12.0;
  const cTh = 38.0;
  dyn.driverTempC += ((pDriverW - (dyn.driverTempC - AMBIENT_TEMP_C) / rTh) / cTh) * dt;

  // Caster wheel swivel fork kinematics (2WD) OR 4WD skid-steer lateral scrub
  let tauResist = 0;
  let fCasterDrag = 0;
  if (cfg.driveType === '2wd') {
    const lever_m = casterX_m - axleX_m;
    const vcx = v_curr;
    const vcy = vLat_curr + omega_curr * lever_m;
    const vCaster = Math.hypot(vcx, vcy);
    if (vCaster > 0.008) {
      // Fork trails opposite the caster kingpin velocity vector
      const targetPhi = Math.atan2(-vcy, -vcx);
      const errPhi = wrapPi(targetPhi - dyn.casterAngleRad);
      const trail_m = 0.014; // 14 mm caster trail offset
      const maxSwivelRate = Math.min(28, vCaster / trail_m);
      dyn.casterAngleRad = wrapPi(dyn.casterAngleRad + Math.sin(errPhi) * maxSwivelRate * dt);

      // Misaligned caster fork creates genuine lateral scrub force -> yaw resistance torque
      const muCaster = Math.min(0.45, cfg.casterDrag * 1.4);
      const fScrub = muCaster * N_caster * Math.sin(errPhi);
      tauResist = -Math.sign(omega_curr) * Math.abs(fScrub * lever_m);
      fCasterDrag = 0.025 * N_caster * Math.sign(v_curr);
    }
  } else {
    // 4WD skid-steer scrub resistance proportional to axle span & floor friction
    if (Math.abs(omega_curr) > 0.02) {
      const halfSpan_m = cfg.axleHalfSpanMm / 1000;
      const tauSkidMax = 0.42 * cfg.floorFriction * N_drive * halfSpan_m;
      const maxOmegaStop = (Math.abs(omega_curr) * I_axle) / dt;
      tauResist = -Math.sign(omega_curr) * Math.min(tauSkidMax, maxOmegaStop * 0.65);
    }
  }

  // Integrate rigid-body longitudinal & angular velocities
  const fTotalX = sideL.forceN + sideR.forceN - fCasterDrag;
  const tauTotalZ = (sideR.forceN - sideL.forceN) * (B_m * 0.5) + tauResist;

  // Complete 2D body-frame Newton-Euler equation: dv_x/dt = F_x/m + omega * v_y
  let nextV = v_curr + (fTotalX / m + omega_curr * vLat_curr) * dt;
  let nextOmega = omega_curr + (tauTotalZ / I_axle) * dt;

  // Clean zero-snap when motors are off and velocity is negligible
  if (Math.abs(cL) < 0.5 && Math.abs(cR) < 0.5) {
    if (Math.abs(nextV) < 0.002) nextV = 0;
    if (Math.abs(nextOmega) < 0.01) nextOmega = 0;
  }

  // Lateral centrifugal force vs. lateral tire traction (understeer / drift on low-grip floors)
  const fCentrifugal = m * nextV * nextOmega;
  const fLatMax = cfg.floorFriction * N_drive * 0.92;
  let nextVLat = vLat_curr;
  let latSlip = 0;

  if (Math.abs(vLat_curr) > 0.002 || Math.abs(fCentrifugal) > fLatMax) {
    // Net outward lateral force minus tire lateral friction opposing lateral slip
    const slipDir = Math.abs(vLat_curr) > 0.002 ? Math.sign(vLat_curr) : -Math.sign(fCentrifugal);
    const fTireLat = -slipDir * fLatMax;
    const fNetLat = -fCentrifugal + fTireLat;
    nextVLat = vLat_curr + (fNetLat / m) * dt;
    // Stop cleanly at zero lateral slip if centrifugal force is now within grip
    if (Math.abs(fCentrifugal) <= fLatMax && Math.sign(nextVLat) !== Math.sign(vLat_curr)) {
      nextVLat = 0;
    }
    latSlip = Math.min(1, Math.abs(nextVLat) / 0.25);
  } else {
    nextVLat = 0;
  }

  dyn.slipRatio = Math.max(sideL.slipRatio, sideR.slipRatio, latSlip);

  // Exact wheel-axis-offset RK2 midpoint pose integration (with lateral drift vector)
  const a_mm = cfg.wheelAxleXMm;
  const c0 = Math.cos(dyn.pose.theta);
  const s0 = Math.sin(dyn.pose.theta);
  const axleX = dyn.pose.x + a_mm * c0;
  const axleY = dyn.pose.y + a_mm * s0;

  const midTheta = dyn.pose.theta + nextOmega * dt * 0.5;
  const cm = Math.cos(midTheta);
  const sm = Math.sin(midTheta);
  const nextTheta = dyn.pose.theta + nextOmega * dt;

  const vxWorldMm = (nextV * cm - nextVLat * sm) * 1000;
  const vyWorldMm = (nextV * sm + nextVLat * cm) * 1000;

  const nextAxleX = axleX + vxWorldMm * dt;
  const nextAxleY = axleY + vyWorldMm * dt;

  const candidatePose: RobotPose = {
    x: nextAxleX - a_mm * Math.cos(nextTheta),
    y: nextAxleY - a_mm * Math.sin(nextTheta),
    theta: nextTheta,
  };

  // Collision check & 2D Rigid-Body Wall Impulse / Sliding Resolution
  const col = checkFootprintCollision(candidatePose, cfg, grid, dyn.pose);
  if (col.hit) {
    // 1. Position separation along contact normal (with anti-tunneling safety check)
    const sepDist = col.penetrationMm + 0.6;
    const separatedPose: RobotPose = {
      x: candidatePose.x + col.normal.x * sepDist,
      y: candidatePose.y + col.normal.y * sepDist,
      theta: candidatePose.theta,
    };
    const stillHit = checkFootprintCollision(separatedPose, cfg, grid, dyn.pose).hit;
    const resolvedPose = stillHit ? { ...dyn.pose } : separatedPose;

    // 2. Compute rigid-body collision impulse at contact point relative to drive axle
    const curAxleX = resolvedPose.x + a_mm * Math.cos(resolvedPose.theta);
    const curAxleY = resolvedPose.y + a_mm * Math.sin(resolvedPose.theta);
    const rx = (col.contactPoint.x - curAxleX) / 1000;
    const ry = (col.contactPoint.y - curAxleY) / 1000;

    const cRTheta = Math.cos(resolvedPose.theta);
    const sRTheta = Math.sin(resolvedPose.theta);
    let vxW = nextV * cRTheta - nextVLat * sRTheta;
    let vyW = nextV * sRTheta + nextVLat * cRTheta;

    // Contact point velocity v_c = v + omega x r
    const vcx = vxW - nextOmega * ry;
    const vcy = vyW + nextOmega * rx;
    const vn = vcx * col.normal.x + vcy * col.normal.y;

    if (vn < 0) {
      const rCrossN = rx * col.normal.y - ry * col.normal.x;
      const denomN = 1 / m + (rCrossN * rCrossN) / I_axle;
      const jn = (-(1 + cfg.wallRestitution) * vn) / denomN;

      // Tangential wall friction slows scraping along the wall
      const txW = -col.normal.y;
      const tyW = col.normal.x;
      const vt = vcx * txW + vcy * tyW;
      const rCrossT = rx * tyW - ry * txW;
      const denomT = 1 / m + (rCrossT * rCrossT) / I_axle;
      const jtRaw = -vt / denomT;
      const jt = Math.max(-cfg.wallFriction * jn, Math.min(cfg.wallFriction * jn, jtRaw));

      const jx = jn * col.normal.x + jt * txW;
      const jy = jn * col.normal.y + jt * tyW;

      vxW += jx / m;
      vyW += jy / m;
      nextOmega = Math.max(-10, Math.min(10, nextOmega + (rx * jy - ry * jx) / I_axle));

      // Project back to body-frame longitudinal & lateral velocity
      nextV = vxW * cRTheta + vyW * sRTheta;
      nextVLat = -vxW * sRTheta + vyW * cRTheta;
    } else if (stillHit) {
      nextV *= 0.25;
      nextVLat *= 0.25;
      nextOmega *= 0.25;
    }

    dyn.pose = resolvedPose;
    dyn.vMmS = nextV * 1000;
    dyn.vLatMmS = nextVLat * 1000;
    dyn.omegaRadS = nextOmega;
    dyn.vLeftMmS = (nextV - nextOmega * B_m * 0.5) * 1000;
    dyn.vRightMmS = (nextV + nextOmega * B_m * 0.5) * 1000;
    dyn.lastContactPoint = col.contactPoint;
    dyn.lastContactNormal = col.normal;
    return col;
  }

  dyn.pose = candidatePose;
  dyn.vMmS = nextV * 1000;
  dyn.vLatMmS = nextVLat * 1000;
  dyn.omegaRadS = nextOmega;
  dyn.vLeftMmS = (nextV - nextOmega * B_m * 0.5) * 1000;
  dyn.vRightMmS = (nextV + nextOmega * B_m * 0.5) * 1000;
  dyn.wheelAngleL += (sideL.vWheelEff / r_w) * dt;
  dyn.wheelAngleR += (sideR.vWheelEff / r_w) * dt;
  dyn.lastOmegaSign = Math.abs(nextOmega) > 0.15 ? Math.sign(nextOmega) : dyn.lastOmegaSign;
  dyn.lastContactPoint = null;
  dyn.lastContactNormal = null;
  return col;
}
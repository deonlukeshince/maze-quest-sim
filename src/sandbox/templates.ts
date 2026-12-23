import { RigPreset } from '../sim/types';

export type TemplateId = 'phase1to7' | 'dualWallPd' | 'ultrasonic3Wall' | 'arduinoGpio' | 'leftHandNaive';

export interface ControllerTemplate {
  id: TemplateId;
  name: string;
  recommendedRig: RigPreset;
  description: string;
  code: string;
}

const PHASE_1_TO_7_CODE = `// Phase 1-7 Revised 5-ToF Hybrid Controller (FOV-aware for 4 deg laser & 25 deg cone ToF)
let state = 'STARTUP';
let subTimerMs = 0;

const IDS = ['F', 'DL', 'DR', 'L', 'R'];
const FALLBACK = { status: 'INVALID', distMm: -1, seq: -1, timestampMs: -1, fovDeg: 4 };
let lastSeq  = { F: -1, DL: -1, DR: -1, L: -1, R: -1 };
let lastTs   = { F: 0,  DL: 0,  DR: 0,  L: 0,  R: 0  };
let buf      = { F: [], DL: [], DR: [], L: [], R: [] };
let rawLast  = { F: 600, DL: 100, DR: 100, L: 67, R: 67 };
let filt     = { F: 600, DL: 100, DR: 100, L: 67, R: 67 };
let prevFilt = { F: 600, DL: 100, DR: 100, L: 67, R: 67 };

let vEst = 0, vKnown = false, trim = 0, prevErr = 0, deriv = 0, tightness = 0;
let refMode = 'BOTH', prevRefMode = 'BOTH', blendMs = 0;
let dropoutCount = { L: 0, R: 0 }, bothValidCount = 0;
let armedDir = 0, armedAtMs = -9999, stepCand = { L: 0, R: 0 };
let pivotD0 = 44, pivotHandoff = false, pivotPrevF = 44;
let stuckMs = 0, stuckRetries = 0, okTrackMs = 0, revStartF = -1, revBiasDir = 0, lastKnownWallSide = 1;

function reset() {
  state = 'STARTUP'; subTimerMs = 0;
  lastSeq  = { F: -1, DL: -1, DR: -1, L: -1, R: -1 };
  lastTs   = { F: 0,  DL: 0,  DR: 0,  L: 0,  R: 0  };
  buf      = { F: [], DL: [], DR: [], L: [], R: [] };
  rawLast  = { F: 600, DL: 100, DR: 100, L: 67, R: 67 };
  filt     = { F: 600, DL: 100, DR: 100, L: 67, R: 67 };
  prevFilt = { F: 600, DL: 100, DR: 100, L: 67, R: 67 };
  vEst = 0; vKnown = false; trim = 0; prevErr = 0; deriv = 0; tightness = 0;
  refMode = 'BOTH'; prevRefMode = 'BOTH'; blendMs = 0;
  dropoutCount = { L: 0, R: 0 }; bothValidCount = 0;
  armedDir = 0; armedAtMs = -9999; stepCand = { L: 0, R: 0 };
  pivotD0 = 44; pivotHandoff = false; pivotPrevF = 44;
  stuckMs = 0; stuckRetries = 0; okTrackMs = 0; revStartF = -1; revBiasDir = 0; lastKnownWallSide = 1;
}

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function median3(arr) {
  if (arr.length === 0) return 600;
  if (arr.length === 1) return arr[0];
  if (arr.length === 2) return 0.5 * (arr[0] + arr[1]);
  return arr[0] + arr[1] + arr[2] - Math.min(arr[0], arr[1], arr[2]) - Math.max(arr[0], arr[1], arr[2]);
}
function compPwm(basePwm, info) {
  if (Math.abs(basePwm) < 1) return 0;
  const vRefEff = Math.max(3.5, 7.6 - info.driverDropV);
  const vNowEff = Math.max(3.0, info.batteryV - info.driverDropV);
  return clamp(basePwm * clamp(vRefEff / vNowEff, 0.85, 1.32), -230, 230);
}
function brakingTableMm(pwmMag) {
  return 44 + Math.max(0, pwmMag - 45) * 0.52;
}

function step(sensors, info) {
  const dtS = info.dtMs / 1000;
  const now = info.simTimeMs;
  const targetSide = info.corridorWidthMm * 0.5 - info.sideSensorYMm;
  const offF = info.frontSensorXMm;
  const pivotTargetF = Math.max(36, info.corridorWidthMm * 0.5 - offF + 7);
  subTimerMs += info.dtMs;

  const getS = (id) => sensors[id] || FALLBACK;
  const fresh = { F: false, DL: false, DR: false, L: false, R: false };

  for (let i = 0; i < IDS.length; i++) {
    const id = IDS[i];
    const s = getS(id);
    if (s.seq !== lastSeq[id] && s.timestampMs >= 0) {
      const sDtS = (s.timestampMs - lastTs[id]) / 1000;
      lastSeq[id] = s.seq;
      lastTs[id] = s.timestampMs;
      fresh[id] = true;
      if (s.status === 'VALID' || s.status === 'OPEN') {
        const val = s.status === 'OPEN' ? 1200 : s.distMm;
        rawLast[id] = val;
        prevFilt[id] = filt[id];
        if (id === 'F') {
          const rawPrev = filt.F;
          filt.F = val;
          if (s.status === 'VALID' && val > 35 && val < 750 && sDtS > 0.005 && sDtS < 0.25) {
            const rawV = -(val - rawPrev) / sDtS;
            vEst = vKnown ? vEst * 0.72 + rawV * 0.28 : rawV;
            vKnown = true;
          } else vKnown = false;
        } else {
          const b = buf[id];
          b.push(val);
          if (b.length > 3) b.shift();
          const med = median3(b);
          if (Math.abs(val - filt[id]) > 90 && (id === 'L' || id === 'R')) {
            stepCand[id] = Math.min(2, stepCand[id] + 1);
            filt[id] = stepCand[id] >= 2 ? val : med;
          } else {
            if (id === 'L' || id === 'R') stepCand[id] = 0;
            filt[id] = med;
          }
        }
      }
    }
  }

  const sF = getS('F'), sL = getS('L'), sR = getS('R');
  const fVal = filt.F;
  const fValid = sF.status === 'VALID';
  const fClear = sF.status === 'OPEN' || fVal > 240;
  const lWall = sL.status === 'VALID' && filt.L < 165;
  const rWall = sR.status === 'VALID' && filt.R < 165;
  const lOpen = sL.status === 'OPEN' || (sL.status === 'VALID' && filt.L > 190);
  const rOpen = sR.status === 'OPEN' || (sR.status === 'VALID' && filt.R > 190);

  if (lWall) lastKnownWallSide = 1;
  else if (rWall) lastKnownWallSide = -1;

  if (state === 'STARTUP') {
    if (subTimerMs < 140) return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'STARTUP' };
    state = 'TRACK'; subTimerMs = 0;
  }

  const lStepJump = fresh.L && (rawLast.L - prevFilt.L > 85 || (prevFilt.L < 130 && lOpen));
  const rStepJump = fresh.R && (rawLast.R - prevFilt.R > 85 || (prevFilt.R < 130 && rOpen));

  if (state === 'TRACK' || state === 'EXIT_ALIGN') {
    if (lStepJump && rStepJump && fVal < 300) { armedDir = rawLast.DL >= rawLast.DR ? 1 : -1; armedAtMs = now; }
    else if (lStepJump && fVal < 280) { armedDir = 1; armedAtMs = now; }
    else if (rStepJump && fVal < 280) { armedDir = -1; armedAtMs = now; }
  }
  const armedValid = armedDir !== 0 && (now - armedAtMs) < 1600;

  // Curve-safe stuck detection
  if (state === 'TRACK' || state === 'EXIT_ALIGN') {
    const curving = Math.abs(Math.min(filt.DL, 340) - Math.min(filt.DR, 340)) > 24;
    if (vKnown && Math.abs(vEst) < 15 && (!curving || fVal < 115)) stuckMs += info.dtMs;
    else stuckMs = 0;
    if (stuckMs > 750) {
      state = 'STUCK_RECOVERY'; subTimerMs = 0; stuckRetries += 1;
      revStartF = fValid ? fVal : -1;
      revBiasDir = lWall && !rWall ? -1 : rWall && !lWall ? 1 : (filt.L < filt.R ? -1 : 1);
      stuckMs = 0;
    }
  } else stuckMs = 0;

  if (state === 'STUCK_RECOVERY') {
    const revDist = revStartF > 0 && fValid ? (fVal - revStartF) : 0;
    const targetRev = 80 + Math.min(2, stuckRetries - 1) * 25;
    if (revDist >= targetRev || subTimerMs > 550) {
      state = 'TRACK'; subTimerMs = 0; prevErr = 0; deriv = 0; armedDir = 0;
      return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'STUCK_EXIT' };
    }
    const bias = stuckRetries >= 2 ? revBiasDir * 20 : 0;
    return {
      pwmL: compPwm(-95 - bias, info),
      pwmR: compPwm(-95 + bias, info),
      brakeMode: 'coast',
      debugState: 'STUCK_REV',
      debugMetrics: { retries: stuckRetries, revDist: Math.round(revDist) },
    };
  }

  if (state === 'LOST_WALLS') {
    if (lWall || rWall) { state = 'TRACK'; subTimerMs = 0; }
    else if (subTimerMs < 380) {
      const base = compPwm(95, info);
      return { pwmL: base - trim, pwmR: base + trim, brakeMode: 'coast', debugState: 'LOST_HOLD' };
    } else if (subTimerMs < 900) {
      const arc = lastKnownWallSide * 22, base = compPwm(85, info);
      return { pwmL: base - arc, pwmR: base + arc, brakeMode: 'coast', debugState: 'LOST_SEARCH' };
    } else {
      state = 'STUCK_RECOVERY'; subTimerMs = 0; revStartF = fValid ? fVal : -1;
      return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'LOST_TO_STUCK' };
    }
  }

  if (state === 'BRAKE') {
    if (fVal <= pivotTargetF + 26 || (vKnown && vEst <= 75) || subTimerMs > 260) {
      state = 'CREEP'; subTimerMs = 0;
    } else {
      return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'BRAKE', debugMetrics: { F: Math.round(fVal) } };
    }
  }

  if (state === 'CREEP') {
    const innerStillOpen = armedDir > 0 ? (rawLast.L > 155 || sL.status === 'OPEN') : (rawLast.R > 155 || sR.status === 'OPEN');
    if (fVal <= pivotTargetF) {
      state = 'PIVOT'; subTimerMs = 0;
      pivotD0 = fValid ? Math.max(30, fVal) : pivotTargetF;
      pivotPrevF = pivotD0; pivotHandoff = false;
    } else if (!innerStillOpen && fVal > 140 && subTimerMs > 220) {
      state = 'TRACK'; subTimerMs = 0; armedDir = 0;
    } else if (subTimerMs > 1600) {
      state = 'STUCK_RECOVERY'; subTimerMs = 0; revStartF = fValid ? fVal : -1;
    } else {
      const outerErr = armedDir > 0 ? (rWall ? (targetSide - rawLast.R) : 0) : (lWall ? (rawLast.L - targetSide) : 0);
      const steer = clamp(outerErr * 0.65 + trim, -18, 18);
      const creep = compPwm(80, info);
      return { pwmL: creep - steer, pwmR: creep + steer, brakeMode: 'coast', debugState: 'CREEP', debugMetrics: { F: Math.round(fVal) } };
    }
  }

  if (state === 'PIVOT') {
    let thetaEstDeg = 0;
    if (fValid && !pivotHandoff) {
      const ratio = clamp((pivotD0 + offF) / (fVal + offF), -1, 1);
      thetaEstDeg = Math.acos(ratio) * (180 / Math.PI);
      const fJump = Math.abs(fVal - pivotPrevF);
      pivotPrevF = fVal;
      if (thetaEstDeg >= 36 || fJump > 90 || fVal > 220) pivotHandoff = true;
    } else if (sF.status === 'OPEN' || subTimerMs > 380) {
      pivotHandoff = true;
    }

    // FOV-aware position-invariant outer-wall parallelism exit:
    // Adapts automatically between 4 deg laser ToF (sec 45 = 1.414) and 25 deg cone (sec 32.5 = 1.186)
    const outerSideId = armedDir > 0 ? 'R' : 'L';
    const outerDiagId = armedDir > 0 ? 'DR' : 'DL';
    const sOutSide = getS(outerSideId);
    const sOutDiag = getS(outerDiagId);
    const diagFov = sOutDiag.fovDeg || 4;
    const halfFovEff = diagFov <= 8 ? 0 : Math.min(18, diagFov * 0.5);
    const targetOutRatio = 1 / Math.cos(((45 - halfFovEff) * Math.PI) / 180) - 0.06;

    const outerSideValid = sOutSide.status === 'VALID' && rawLast[outerSideId] < 165;
    const outerDiagValid = sOutDiag.status === 'VALID' && rawLast[outerDiagId] < 245;
    const outerParallelRatio = outerSideValid && outerDiagValid ? rawLast[outerDiagId] / (rawLast[outerSideId] + 6) : 0;

    if (pivotHandoff && subTimerMs > 420 && fClear && outerSideValid && outerDiagValid && outerParallelRatio >= targetOutRatio) {
      buf.DL = [rawLast.DL]; buf.DR = [rawLast.DR]; buf.L = [rawLast.L]; buf.R = [rawLast.R];
      filt.DL = rawLast.DL; filt.DR = rawLast.DR; filt.L = rawLast.L; filt.R = rawLast.R;
      state = 'EXIT_ALIGN'; subTimerMs = 0; prevErr = 0; deriv = 0; armedDir = 0;
      return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'PIVOT_DONE' };
    }

    if (subTimerMs > 2400) {
      state = 'STUCK_RECOVERY'; subTimerMs = 0; revStartF = fValid ? fVal : -1;
      return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'PIVOT_TIMEOUT' };
    }

    const spinMag = subTimerMs < 45 ? compPwm(118, info) : compPwm(86, info);
    return {
      pwmL: -armedDir * spinMag,
      pwmR: armedDir * spinMag,
      brakeMode: 'coast',
      debugState: pivotHandoff ? 'PIVOT_ALIGN' : 'PIVOT_ACOS',
      debugMetrics: {
        thetaEst: Math.round(thetaEstDeg),
        outRatio: Number(outerParallelRatio.toFixed(2)),
        targetR: Number(targetOutRatio.toFixed(2)),
      },
    };
  }

  const baseCruise = 148;
  const dStop = brakingTableMm(baseCruise);

  if (armedValid && fVal <= dStop + 14) {
    state = 'BRAKE'; subTimerMs = 0;
    return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'ARMED_BRAKE' };
  }
  if (fVal <= 105 && (lOpen || rOpen)) {
    armedDir = (lOpen && !rOpen) ? 1 : (rOpen && !lOpen) ? -1 : (rawLast.DL >= rawLast.DR ? 1 : -1);
    armedAtMs = now; state = 'BRAKE'; subTimerMs = 0;
    return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'GUARD_BRAKE' };
  }
  if (fVal <= 72 && lWall && rWall) {
    state = 'STUCK_RECOVERY'; subTimerMs = 0; revStartF = fValid ? fVal : -1;
    return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'BLOCKED_WEDGE' };
  }
  if (!lWall && !rWall && state === 'TRACK' && subTimerMs > 160) {
    state = 'LOST_WALLS'; subTimerMs = 0;
  }

  if (fresh.L) dropoutCount.L = lWall ? 0 : dropoutCount.L + 1;
  if (fresh.R) dropoutCount.R = rWall ? 0 : dropoutCount.R + 1;
  if (fresh.L || fresh.R) bothValidCount = (lWall && rWall) ? bothValidCount + 1 : 0;

  let nextRef = refMode;
  if (lWall && rWall) { if (refMode === 'BOTH' || bothValidCount >= 3) nextRef = 'BOTH'; }
  else if (lWall && !rWall && dropoutCount.R >= 1) nextRef = 'LEFT';
  else if (rWall && !lWall && dropoutCount.L >= 1) nextRef = 'RIGHT';

  if (nextRef !== refMode) { prevRefMode = refMode; refMode = nextRef; blendMs = 140; deriv = 0; }

  const computeErr = (m) => m === 'BOTH' ? (filt.L - filt.R) * 0.5 : m === 'LEFT' ? (filt.L - targetSide) : m === 'RIGHT' ? (targetSide - filt.R) : 0;
  let err = computeErr(refMode);
  if (blendMs > 0) {
    blendMs = Math.max(0, blendMs - info.dtMs);
    const w = 1 - blendMs / 140;
    err = computeErr(prevRefMode) * (1 - w) + err * w;
  }

  if (fresh.L || fresh.R) {
    const rawD = (err - prevErr) / Math.max(0.02, dtS * 4);
    deriv = deriv * 0.65 + clamp(rawD, -600, 600) * 0.35;
    prevErr = err;
  }

  // Signed curvature feed-forward: suppress on sharp 90-deg corner approach (both side walls intact + F short + diagonal jumps)
  const dlClamped = Math.min(filt.DL, 340), drClamped = Math.min(filt.DR, 340);
  const diagDiff = dlClamped - drClamped;
  const diagDead = Math.abs(diagDiff) < 10 ? 0 : diagDiff - Math.sign(diagDiff) * 10;
  const sharpCornerApproach = lWall && rWall && fVal < 260 && (rawLast.DL > 220 || rawLast.DR > 220);
  const suppressFf = armedValid || sharpCornerApproach || ((lOpen || rOpen) && fVal < 250);
  const ffGain = suppressFf ? 0 : (fVal < 360 ? 0.34 : 0.16);
  const ff = clamp(diagDead * ffGain, -42, 42);

  const isExitAlign = state === 'EXIT_ALIGN';
  if (isExitAlign && subTimerMs > 280) { state = 'TRACK'; subTimerMs = 0; }

  const kp = 1.35, kd = isExitAlign ? 0 : 0.14;
  const steerRaw = kp * err + kd * deriv + ff + trim;
  const steer = clamp(steerRaw, -75, 75);

  if (state === 'TRACK' && refMode === 'BOTH' && fVal > 320 && Math.abs(diagDiff) < 14 && Math.abs(err) < 8 && stuckRetries === 0) {
    trim = clamp(trim + 0.008 * (steerRaw - trim), -18, 18);
  }
  if (state === 'TRACK') { okTrackMs += info.dtMs; if (okTrackMs > 3000) stuckRetries = 0; } else okTrackMs = 0;

  const fTight = fVal < 380 ? clamp((380 - fVal) / 260, 0, 1) : 0;
  const dTight = clamp(Math.abs(diagDiff) / 170, 0, 1);
  tightness += clamp(clamp(fTight * 0.65 + dTight * 0.55, 0, 1) - tightness, -0.05, 0.08);

  const exitRamp = isExitAlign ? 0.72 + 0.28 * clamp(subTimerMs / 280, 0, 1) : 1.0;
  const base = compPwm((baseCruise - tightness * 58) * exitRamp, info);

  return {
    pwmL: base - steer,
    pwmR: base + steer,
    brakeMode: 'coast',
    debugState: isExitAlign ? 'EXIT_ALIGN' : ('TRACK_' + refMode),
    debugMetrics: { vEst: vKnown ? Math.round(vEst) : 'UNK', trim: Number(trim.toFixed(1)), err: Math.round(err) },
  };
}
`;

const DUAL_WALL_PD_CODE = `// Rank 2 Baseline: Dual-Wall PD + FOV-Aware Corner State Machine (3 or 5 sensors)
let mode = 'TRACK', turnDir = 1, turnMs = 0, prevErr = 0, lastSideSeq = -1;

function reset() { mode = 'TRACK'; turnDir = 1; turnMs = 0; prevErr = 0; lastSideSeq = -1; }

function step(sensors, info) {
  const rd = (id) => (sensors[id] && sensors[id].status === 'VALID') ? sensors[id].distMm : 1200;
  const targetSide = info.corridorWidthMm * 0.5 - info.sideSensorYMm;
  const pivotF = Math.max(36, info.corridorWidthMm * 0.5 - info.frontSensorXMm + 7);
  const f = rd('F'), l = rd('L'), r = rd('R'), dl = rd('DL'), dr = rd('DR');

  if (mode === 'TURN') {
    turnMs += info.dtMs;
    const hasDiags = Boolean(sensors.DL && sensors.DR);
    const outerSide = turnDir > 0 ? r : l;
    const outerDiag = turnDir > 0 ? dr : dl;
    const outerDiagSensor = turnDir > 0 ? sensors.DR : sensors.DL;
    const diagFov = outerDiagSensor ? (outerDiagSensor.fovDeg || 4) : 4;
    const halfFovEff = diagFov <= 8 ? 0 : Math.min(18, diagFov * 0.5);
    const targetOutRatio = 1 / Math.cos(((45 - halfFovEff) * Math.PI) / 180) - 0.06;

    const aligned = hasDiags
      ? (outerSide < 165 && outerDiag < 245 && outerDiag / (outerSide + 6) >= targetOutRatio)
      : (outerSide < 145 && turnMs > 560);
    if (f > 240 && turnMs > 420 && aligned) {
      mode = 'TRACK'; turnMs = 0; prevErr = 0;
      return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'TURN_EXIT' };
    }
    return { pwmL: -turnDir * 86, pwmR: turnDir * 86, brakeMode: 'coast', debugState: turnDir > 0 ? 'TURN_L' : 'TURN_R' };
  }

  if (f <= pivotF) {
    mode = 'TURN'; turnMs = 0;
    turnDir = (l + (sensors.DL ? dl : 0)) >= (r + (sensors.DR ? dr : 0)) ? 1 : -1;
    return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'CORNER_BRAKE' };
  }

  let err = 0;
  if (l < 160 && r < 160) err = (l - r) * 0.5;
  else if (l < 160) err = l - targetSide;
  else if (r < 160) err = targetSide - r;

  let dTerm = 0;
  const seqSum = (sensors.L?.seq ?? 0) + (sensors.R?.seq ?? 0);
  if (seqSum !== lastSideSeq) { dTerm = (err - prevErr) * 1.6; prevErr = err; lastSideSeq = seqSum; }

  const steer = Math.max(-65, Math.min(65, err * 1.4 + dTerm));
  const base = f < 160 ? 78 : f < 260 ? 102 : 128;
  return { pwmL: base - steer, pwmR: base + steer, brakeMode: 'coast', debugState: 'PD_TRACK', debugMetrics: { err: Math.round(err), F: Math.round(f) } };
}
`;

const ULTRASONIC_3_WALL_CODE = `// 3-Sensor Ultrasonic Left-Wall Follower with Smooth PD Centering (F, L, R)
let state = 'FOLLOW', turnDir = 1, turnMs = 0, prevErr = 0;

function reset() { state = 'FOLLOW'; turnDir = 1; turnMs = 0; prevErr = 0; }

function step(sensors, info) {
  const rd = (id) => (sensors[id] && sensors[id].status === 'VALID') ? sensors[id].distMm : 2000;
  const f = rd('F'), l = rd('L'), r = rd('R');
  const targetSide = info.corridorWidthMm * 0.5 - info.sideSensorYMm;
  const stopF = Math.max(45, info.corridorWidthMm * 0.5 - info.frontSensorXMm + 12);

  if (state === 'TURN') {
    turnMs += info.dtMs;
    const done = (f > 220 && turnMs > 460) || turnMs > 1100;
    if (done) {
      state = 'FOLLOW'; turnMs = 0; prevErr = 0;
      return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'US_EXIT' };
    }
    return { pwmL: -turnDir * 92, pwmR: turnDir * 92, brakeMode: 'coast', debugState: turnDir > 0 ? 'US_LEFT' : 'US_RIGHT' };
  }

  if (f < stopF) {
    state = 'TURN'; turnMs = 0;
    turnDir = l >= r ? 1 : -1;
    return { pwmL: 0, pwmR: 0, brakeMode: 'brake', debugState: 'US_BRAKE' };
  }

  let err = 0;
  if (l < 170 && r < 170) err = (l - r) * 0.5;
  else if (l < 170) err = l - targetSide;
  else if (r < 170) err = targetSide - r;

  const d = (err - prevErr) * 0.8;
  prevErr = err;
  const steer = Math.max(-60, Math.min(60, err * 1.25 + d));
  const base = f < 220 ? 85 : 122;
  return { pwmL: base - steer, pwmR: base + steer, brakeMode: 'coast', debugState: 'US_FOLLOW', debugMetrics: { F: Math.round(f), L: Math.round(l), R: Math.round(r) } };
}
`;

const LEFT_HAND_NAIVE_CODE = `// Reactive 3-Sensor Left-Hand Rule (Blind 400ms timer demo)
let turnTimer = 0, turnDir = 0;
function reset() { turnTimer = 0; turnDir = 0; }

function step(sensors, info) {
  const rd = (id) => (sensors[id] && sensors[id].status === 'VALID') ? sensors[id].distMm : 1200;
  const f = rd('F'), l = rd('L'), r = rd('R');
  if (turnTimer > 0) {
    turnTimer -= info.dtMs;
    return { pwmL: -turnDir * 130, pwmR: turnDir * 130, brakeMode: 'coast', debugState: 'BLIND_TURN' };
  }
  if (l >= 150) { turnDir = 1; turnTimer = 400; return { pwmL: -130, pwmR: 130, debugState: 'LHR_LEFT' }; }
  if (f >= 150) return { pwmL: 145, pwmR: 145, debugState: 'LHR_FWD' };
  if (r >= 150) { turnDir = -1; turnTimer = 400; return { pwmL: 130, pwmR: -130, debugState: 'LHR_RIGHT' }; }
  turnDir = 1; turnTimer = 800;
  return { pwmL: -130, pwmR: 130, debugState: 'LHR_UTURN' };
}
`;


const ARDUINO_GPIO_CODE = `// Arduino / ESP32 Firmware-Style Sketch (Virtual GPIO + pulseIn + millis)
// Uses pinMode, digitalWrite, analogWrite, pulseIn, millis(), and L298N pin constants.
// Note: use millis() non-blocking state machines instead of blocking delay().

#define TARGET_SIDE_MM 67
#define STOP_FRONT_MM 52

int mode = 0; // 0 = TRACK, 1 = TURN
int turnDir = 1;
unsigned long turnStartMs = 0;
float prevErr = 0;

void driveMotors(int pwmL, int pwmR, bool brake) {
  if (brake) {
    digitalWrite(PIN_IN1, HIGH); digitalWrite(PIN_IN2, HIGH); analogWrite(PIN_ENA, 0);
    digitalWrite(PIN_IN3, HIGH); digitalWrite(PIN_IN4, HIGH); analogWrite(PIN_ENB, 0);
    return;
  }
  digitalWrite(PIN_IN1, pwmL >= 0 ? HIGH : LOW);
  digitalWrite(PIN_IN2, pwmL >= 0 ? LOW : HIGH);
  analogWrite(PIN_ENA, constrain(abs(pwmL), 0, 255));

  digitalWrite(PIN_IN3, pwmR >= 0 ? HIGH : LOW);
  digitalWrite(PIN_IN4, pwmR >= 0 ? LOW : HIGH);
  analogWrite(PIN_ENB, constrain(abs(pwmR), 0, 255));
}

float pingMm(int echoPin) {
  unsigned long us = pulseIn(echoPin, HIGH, 20000);
  if (us == 0) return 2000;
  return (us * 0.343) * 0.5;
}

void setup() {
  pinMode(PIN_ENA, OUTPUT); pinMode(PIN_IN1, OUTPUT); pinMode(PIN_IN2, OUTPUT);
  pinMode(PIN_ENB, OUTPUT); pinMode(PIN_IN3, OUTPUT); pinMode(PIN_IN4, OUTPUT);
  pinMode(PIN_ECHO_F, INPUT); pinMode(PIN_ECHO_L, INPUT); pinMode(PIN_ECHO_R, INPUT);
  Serial.println("ESP32 GPIO firmware initialized");
}

void loop() {
  float f = pingMm(PIN_ECHO_F);
  float l = pingMm(PIN_ECHO_L);
  float r = pingMm(PIN_ECHO_R);

  if (mode == 1) {
    unsigned long elapsed = millis() - turnStartMs;
    if ((f > 220 && elapsed > 460) || elapsed > 1100) {
      mode = 0;
      prevErr = 0;
      setDebugState("GPIO_EXIT");
      driveMotors(0, 0, true);
      return;
    }
    setDebugState(turnDir > 0 ? "GPIO_TURN_L" : "GPIO_TURN_R");
    driveMotors(-turnDir * 92, turnDir * 92, false);
    return;
  }

  if (f < STOP_FRONT_MM) {
    mode = 1;
    turnStartMs = millis();
    turnDir = (l >= r) ? 1 : -1;
    setDebugState("GPIO_BRAKE");
    driveMotors(0, 0, true);
    return;
  }

  float err = 0;
  if (l < 170 && r < 170) err = (l - r) * 0.5;
  else if (l < 170) err = l - TARGET_SIDE_MM;
  else if (r < 170) err = TARGET_SIDE_MM - r;

  float d = (err - prevErr) * 0.8;
  prevErr = err;
  float steer = constrain(err * 1.25 + d, -60, 60);
  int base = (f < 220) ? 85 : 122;
  setDebugState("GPIO_TRACK");
  driveMotors(base - steer, base + steer, false);
}
`;
export const TEMPLATES: ControllerTemplate[] = [
  {
    id: 'phase1to7',
    name: 'Phase 1–7 Hybrid 5-ToF (Recommended)',
    recommendedRig: 'tof5',
    description: 'Voltage-compensated PWM, optical speed, learned trim, STEP/RAMP discriminator, acos pivot, and FOV-aware outer-wall exit.',
    code: PHASE_1_TO_7_CODE,
  },
  {
    id: 'dualWallPd',
    name: 'Dual-Wall PD + States (Baseline)',
    recommendedRig: 'tof5',
    description: 'Clean Rank-2 centering baseline compatible with 3-sensor or 5-sensor rigs.',
    code: DUAL_WALL_PD_CODE,
  },
  {
    id: 'ultrasonic3Wall',
    name: '3-Sensor Ultrasonic Wall Follower',
    recommendedRig: 'ultrasonic3',
    description: 'Designed for 3 HC-SR04 Ultrasonic sensors (F, L, R) with wide acoustic cones.',
    code: ULTRASONIC_3_WALL_CODE,
  },
  {
    id: 'arduinoGpio',
    name: 'Arduino / ESP32 GPIO Sketch (setup/loop)',
    recommendedRig: 'ultrasonic3',
    description: 'Uses pinMode, digitalWrite, analogWrite, pulseIn, and simulated millis() via the firmware adapter.',
    code: ARDUINO_GPIO_CODE,
  },
  {
    id: 'leftHandNaive',
    name: '3-Sensor Left-Hand Rule (Failure Demo)',
    recommendedRig: 'ultrasonic3',
    description: 'Fixed 150 mm threshold and blind 400 ms turns—shows why naive grid logic hits walls.',
    code: LEFT_HAND_NAIVE_CODE,
  },
];
import { ATLAS_HARDWARE, DEFAULT_ATLAS_CONFIG } from './atlasSpecs.ts';
import type {
  AtlasConfig,
  ControlStateLabel,
  EepromPositionSample,
  SimEnvironment,
  SimulationFrame,
  SimulationRunSummary,
  TraceAnalysisResult,
  TracePeak,
  TraceSample,
  TrackDefinition,
} from './types.ts';

interface Segment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  dx: number;
  dy: number;
  lenSq: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

class TrackSpatialIndex {
  private segments: Segment[] = [];
  private halfLineW: number;
  private cellSize = 120; // mm
  private grid = new Map<string, Segment[]>();

  constructor(track: TrackDefinition) {
    this.halfLineW = track.lineWidthMm / 2;
    for (const pl of track.polylines) {
      for (let i = 0; i < pl.length - 1; i++) {
        const [x0, y0] = pl[i];
        const [x1, y1] = pl[i + 1];
        const dx = x1 - x0;
        const dy = y1 - y0;
        const lenSq = dx * dx + dy * dy;
        if (lenSq < 1e-4) continue;
        const seg: Segment = {
          x0,
          y0,
          x1,
          y1,
          dx,
          dy,
          lenSq,
          minX: Math.min(x0, x1) - 35,
          maxX: Math.max(x0, x1) + 35,
          minY: Math.min(y0, y1) - 35,
          maxY: Math.max(y0, y1) + 35,
        };
        this.segments.push(seg);
        const gx0 = Math.floor(seg.minX / this.cellSize);
        const gx1 = Math.floor(seg.maxX / this.cellSize);
        const gy0 = Math.floor(seg.minY / this.cellSize);
        const gy1 = Math.floor(seg.maxY / this.cellSize);
        for (let gx = gx0; gx <= gx1; gx++) {
          for (let gy = gy0; gy <= gy1; gy++) {
            const key = `${gx},${gy}`;
            let list = this.grid.get(key);
            if (!list) {
              list = [];
              this.grid.set(key, list);
            }
            list.push(seg);
          }
        }
      }
    }
  }

  /**
   * Returns calibrated QRE1113GR sensor reading (0..255) at world point (x, y).
   * Models a 20 mm black line viewed through a ~11 mm optical FOV spot.
   */
  sampleSensor(x: number, y: number, noise: number, prng: () => number): number {
    const gx = Math.floor(x / this.cellSize);
    const gy = Math.floor(y / this.cellSize);
    const list = this.grid.get(`${gx},${gy}`);
    if (!list || list.length === 0) return 0;

    let minDistSq = 1e9;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (x < s.minX || x > s.maxX || y < s.minY || y > s.maxY) continue;
      let t = ((x - s.x0) * s.dx + (y - s.y0) * s.dy) / s.lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = s.x0 + t * s.dx;
      const py = s.y0 + t * s.dy;
      const dSq = (x - px) * (x - px) + (y - py) * (y - py);
      if (dSq < minDistSq) minDistSq = dSq;
    }

    const d = Math.sqrt(minDistSq);
    // Inside line core (d <= halfLineW - 2): full 255; smooth optical rolloff across edge
    const edgeDist = Math.max(0, d - (this.halfLineW - 2.5));
    if (edgeDist > 13.5) return 0;

    let raw = 255 * Math.exp(-(edgeDist * edgeDist) / 26.0);
    if (noise > 0) {
      raw += (prng() - 0.5) * 2 * noise;
    }
    if (raw < 22) return 0;
    return Math.min(255, Math.round(raw));
  }
}

function createPrng(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

/**
 * Runs a full physics + exact ATLAS_Takim/RunControl.ino simulation on any TrackDefinition!
 */
export function runAtlasSimulation(
  track: TrackDefinition,
  configInput: Partial<AtlasConfig> = {},
  envInput: Partial<SimEnvironment> = {},
  meta: { label?: string; color?: string } = {}
): SimulationRunSummary {
  const cfg: AtlasConfig = { ...DEFAULT_ATLAS_CONFIG, ...configInput };
  const env: SimEnvironment = {
    batteryVoltage: 8.2,
    surfaceGrip: 1.0,
    sensorNoise: 4,
    maxSimTimeMs: 26000,
    stepUs: cfg.CONTROL_LOOP_PERIOD_US || 750,
    ...envInput,
  };

  const velocityPWM = env.startVelocityPwm ?? cfg.BASE_VELOCITY_PWM;
  const spatial = new TrackSpatialIndex(track);
  const prng = createPrng(20260927);

  // Robot pose (rear axle center)
  let x = track.startPose.x;
  let y = track.startPose.y;
  let heading = (track.startPose.headingDeg * Math.PI) / 180;
  const startX = x;
  const startY = y;

  // Physical wheel velocities (mm/s) with motor first-order inertia
  let vWheelL = 0;
  let vWheelR = 0;
  let lateralSlip = 0;
  let distanceMm = 0;

  // Exact ATLAS_Takim/RunControl.ino state variables
  let previousError = 0;
  let lastDetectedSide: 0 | 1 = 0; // 0 = LEFT, 1 = RIGHT
  let offlineStartTime = 0;
  let offlineEpisodeActive = false;
  let offlineIsDash = false;
  let offlineSearchSide: 0 | 1 = 0;
  let lastOnLinePosition = 0;
  let posSmooth = 7500;
  let steerSmooth = 0;
  let reacquireCount = 0;
  let sideSinceMs = 0;
  let sideSignRight = false;
  let dampUntil = 0;

  let inIntersection = false;
  let intersectionStartTime = 0;
  let intersectionEnterMs = 0;

  let stopBrakeFlag = false;
  let stopBrakeStartTime = 0;
  let brakeFromPwmL = 0;
  let brakeFromPwmR = 0;
  let isRunning = true;
  let failsafeTriggered = false;
  let failsafeReason: string | undefined;

  let outputPWML = 0;
  let outputPWMR = 0;
  let outputPWMImp = 0;

  // Metrics
  let onLineSteps = 0;
  let totalSteps = 0;
  let offLineEvents = 0;
  let intersectionsDetected = 0;
  let dashBridgesCompleted = 0;
  let maxSpeedMs = 0;
  let speedSumMs = 0;
  let completedLap = false;
  let lapTimeMs: number | null = null;
  let leftStartZone = false;

  const frames: SimulationFrame[] = [];
  const dtSec = env.stepUs / 1_000_000;
  const dtMs = env.stepUs / 1000;
  const maxSteps = Math.floor((env.maxSimTimeMs * 1000) / env.stepUs);
  const recordEvery = Math.max(1, Math.round(10 / dtMs)); // ~10 ms (100 Hz) frame history

  const voltageFactor = env.batteryVoltage / 8.2; // normalized to healthy 2S LiPo
  // Empirical Coreless 1023 7.4V max linear speed calibration:
  // PWM 100 -> ~0.95 m/s, PWM 160 -> ~1.65 m/s, PWM 200 -> ~2.15 m/s on 2S
  const pwmToMmPerSec = (pwm: number) => {
    if (Math.abs(pwm) < 12) return 0;
    const sign = Math.sign(pwm);
    const mag = Math.abs(pwm);
    return sign * (mag * 10.6 - 75) * voltageFactor;
  };

  const startBrake = (currentTime: number, reason: string) => {
    if (stopBrakeFlag) return;
    brakeFromPwmL = outputPWML;
    brakeFromPwmR = outputPWMR;
    stopBrakeStartTime = currentTime;
    stopBrakeFlag = true;
    failsafeTriggered = true;
    failsafeReason = reason;
  };

  const sensors = new Array<number>(16).fill(0);

  for (let step = 0; step < maxSteps && isRunning; step++) {
    const currentTime = step * dtMs;
    const elapsedTime = currentTime;
    totalSteps++;

    // 1. Update ramps (exact RunControl.ino)
    if (stopBrakeFlag) {
      if (currentTime - stopBrakeStartTime >= cfg.STOP_BRAKE_TIME_MS) {
        isRunning = false;
      }
    }

    let velPWMDecrement = 0;
    if (!stopBrakeFlag && elapsedTime < cfg.RUN_VELOCITY_RAMP_TIME_MS) {
      velPWMDecrement =
        velocityPWM - Math.floor((velocityPWM * elapsedTime) / cfg.RUN_VELOCITY_RAMP_TIME_MS);
    }

    let impPWMDecrement = 0;
    if (elapsedTime < cfg.RUN_IMPELLER_RAMP_TIME_MS) {
      impPWMDecrement =
        cfg.IMPELLER_PWM -
        Math.floor((cfg.IMPELLER_PWM * elapsedTime) / cfg.RUN_IMPELLER_RAMP_TIME_MS);
    }
    outputPWMImp = cfg.IMPELLER_PWM - impPWMDecrement;

    // 2. Sample 16 virtual QRE1113GR sensors ahead of rear axle
    const cosH = Math.cos(heading);
    const sinH = Math.sin(heading);
    const barCenterX = x + cosH * ATLAS_HARDWARE.sensorForwardOffsetMm;
    const barCenterY = y + sinH * ATLAS_HARDWARE.sensorForwardOffsetMm;
    // Right perpendicular vector: (-sinH, cosH) in screen coords (y-down!)
    // Wait: with y-down and heading = -pi/2 (UP: cos=0, sin=-1):
    // Right of robot is +x -> (-sinH, cosH) = (1, 0)! Left is (-1, 0)!
    const rightX = -sinH;
    const rightY = cosH;

    let wtd = 0;
    let sum = 0;
    let activeSensorsCount = 0;
    let isOnLine = false;

    for (let i = 0; i < 16; i++) {
      // i=0 is leftmost sensor (-7.5 * pitch), i=15 is rightmost (+7.5 * pitch)
      const lateralOffset = (i - 7.5) * ATLAS_HARDWARE.sensorPitchMm;
      const sx = barCenterX + rightX * lateralOffset;
      const sy = barCenterY + rightY * lateralOffset;
      const val = spatial.sampleSensor(sx, sy, env.sensorNoise, prng);
      sensors[i] = val;
      if (val > 0) {
        isOnLine = true;
        activeSensorsCount++;
        wtd += val * i * 1000;
        sum += val;
      }
    }

    const position = sum > 0 ? Math.floor(wtd / sum) : 0;

    // 3. Intersection detection (exact RunControl.ino lines 280-324)
    let minActiveIdx = -1;
    let maxActiveIdx = -1;
    for (let i = 0; i < 16; i++) {
      if (sensors[i] > 0) {
        if (minActiveIdx === -1) minActiveIdx = i;
        maxActiveIdx = i;
      }
    }

    const leftWing = sensors[0] > 0 || sensors[1] > 0 || sensors[2] > 0;
    const rightWing = sensors[13] > 0 || sensors[14] > 0 || sensors[15] > 0;
    const centerOnLine =
      sensors[6] > 0 || sensors[7] > 0 || sensors[8] > 0 || sensors[9] > 0;

    const bothWings = leftWing && rightWing && activeSensorsCount >= 4;
    const wideSpan =
      minActiveIdx !== -1 &&
      minActiveIdx <= 3 &&
      maxActiveIdx >= 12 &&
      activeSensorsCount >= 5;
    const leftCrossTouch =
      leftWing && centerOnLine && !sensors[3] && !sensors[4] && activeSensorsCount >= 4;
    const rightCrossTouch =
      rightWing && centerOnLine && !sensors[11] && !sensors[12] && activeSensorsCount >= 4;

    const isIntersectionRaw =
      bothWings || wideSpan || leftCrossTouch || rightCrossTouch;

    if (isIntersectionRaw) {
      if (!inIntersection) {
        intersectionEnterMs = currentTime;
        intersectionsDetected++;
      }
      inIntersection = true;
      intersectionStartTime = currentTime;
    } else if (inIntersection) {
      if (currentTime - intersectionStartTime >= cfg.INTERSECTION_HOLD_TIME_MS) {
        inIntersection = false;
      }
    }

    if (inIntersection && currentTime - intersectionEnterMs >= cfg.INTERSECTION_MAX_MS) {
      inIntersection = false;
      if (!stopBrakeFlag) startBrake(currentTime, 'Kesişim/Tam-Siyah üst sınırı (INTERSECTION_MAX_MS)');
    }

    // 4. Reacquire gates (exact RunControl.ino lines 333-376)
    const lineFound = isOnLine && position > 0 && position !== 15000;
    let lineAccepted = false;

    if (lineFound) {
      if (!offlineEpisodeActive) {
        lineAccepted = true;
      } else if (offlineIsDash) {
        const posErrAbs = Math.abs(position - 7500);
        if (posErrAbs <= cfg.OFFLINE_DASH_REACQUIRE_BAND) {
          sideSinceMs = 0;
          if (reacquireCount < 255) reacquireCount++;
          if (reacquireCount >= cfg.OFFLINE_MIN_CONFIRM_LOOPS) lineAccepted = true;
        } else {
          reacquireCount = 0;
          const sideRight = position > 7500;
          if (sideSinceMs === 0 || sideRight !== sideSignRight) {
            sideSinceMs = currentTime;
            sideSignRight = sideRight;
          } else if (currentTime - sideSinceMs >= cfg.OFFLINE_DASH_SIDE_CONFIRM_MS) {
            lineAccepted = true;
          }
        }
      } else {
        if (sideSinceMs === 0) sideSinceMs = currentTime;
        else if (currentTime - sideSinceMs >= cfg.OFFLINE_SEARCH_TRACK_MS) {
          lineAccepted = true;
        }
      }
    } else {
      reacquireCount = 0;
      sideSinceMs = 0;
    }

    let state: ControlStateLabel = 'PID';
    let pdOutput = 0;
    let error = lineFound ? position - 7500 : 0;

    // 5. Control branch execution (exact RunControl.ino lines 378-569)
    if (stopBrakeFlag) {
      state = isRunning ? 'BRAKE' : 'LOCKED';
      const brakeElapsed = currentTime - stopBrakeStartTime;
      const remain = cfg.STOP_BRAKE_TIME_MS - brakeElapsed;
      if (remain > 0) {
        outputPWML = Math.trunc((brakeFromPwmL * remain) / cfg.STOP_BRAKE_TIME_MS);
        outputPWMR = Math.trunc((brakeFromPwmR * remain) / cfg.STOP_BRAKE_TIME_MS);
      } else {
        outputPWML = 0;
        outputPWMR = 0;
      }
    } else if (inIntersection) {
      state = 'INTERSECTION';
      onLineSteps++;
      outputPWML = velocityPWM - velPWMDecrement;
      outputPWMR = velocityPWM - velPWMDecrement;
      previousError = 0;
      offlineStartTime = currentTime;
      offlineEpisodeActive = false;
      reacquireCount = 0;
      sideSinceMs = 0;
      steerSmooth = 0;
      posSmooth = position || 7500;
      lastOnLinePosition = position || 7500;
    } else if (lineAccepted) {
      onLineSteps++;
      const leftActive = sensors[0] > 0 || sensors[1] > 0;
      const rightActive = sensors[14] > 0 || sensors[15] > 0;
      if (leftActive && !rightActive) lastDetectedSide = 0;
      else if (rightActive && !leftActive) lastDetectedSide = 1;

      error = position - 7500;
      let deltaError = 0;
      if (offlineEpisodeActive) {
        if (offlineIsDash) dashBridgesCompleted++;
        offlineEpisodeActive = false;
        reacquireCount = 0;
        sideSinceMs = 0;
        dampUntil = currentTime + cfg.REACQUIRE_DAMP_MS;
      } else {
        deltaError = error - previousError;
      }
      previousError = error;

      let linePWM = Math.trunc(error * cfg.KP + deltaError * cfg.KD);
      if (linePWM > 1000) linePWM = 1000;
      else if (linePWM < -1000) linePWM = -1000;

      if (currentTime < dampUntil) {
        state = 'DAMPING';
        if (linePWM > cfg.REACQUIRE_STEER_CLAMP) linePWM = cfg.REACQUIRE_STEER_CLAMP;
        else if (linePWM < -cfg.REACQUIRE_STEER_CLAMP) linePWM = -cfg.REACQUIRE_STEER_CLAMP;
      } else {
        state = 'PID';
      }

      pdOutput = linePWM;
      outputPWML = velocityPWM - velPWMDecrement + linePWM;
      outputPWMR = velocityPWM - velPWMDecrement - linePWM;

      let steerIn = linePWM;
      if (steerIn > 400) steerIn = 400;
      else if (steerIn < -400) steerIn = -400;
      steerSmooth += Math.trunc((steerIn - steerSmooth) / 4);
      posSmooth += Math.trunc((position - posSmooth) / 8);
      lastOnLinePosition = position;
      offlineStartTime = currentTime;
    } else {
      const offlineElapsedTime = currentTime - offlineStartTime;

      if (!offlineEpisodeActive) {
        offlineEpisodeActive = true;
        offLineEvents++;
        reacquireCount = 0;
        sideSinceMs = 0;
        offlineSearchSide = lastDetectedSide;

        const posErr = posSmooth - 7500;
        offlineIsDash =
          lastOnLinePosition !== 0 &&
          Math.abs(posErr) <= cfg.OFFLINE_DASH_CENTER_BAND &&
          Math.abs(steerSmooth) <= cfg.OFFLINE_DASH_STEER_MAX;
      }

      if (offlineElapsedTime >= cfg.OFFLINE_FAILSAFE_MS && !stopBrakeFlag) {
        startBrake(currentTime, 'Çizgi kaybı failsafe (OFFLINE_FAILSAFE_MS)');
      }

      if (stopBrakeFlag) {
        state = 'BRAKE';
        const brakeElapsed = currentTime - stopBrakeStartTime;
        const remain = cfg.STOP_BRAKE_TIME_MS - brakeElapsed;
        outputPWML =
          remain > 0 ? Math.trunc((brakeFromPwmL * remain) / cfg.STOP_BRAKE_TIME_MS) : 0;
        outputPWMR =
          remain > 0 ? Math.trunc((brakeFromPwmR * remain) / cfg.STOP_BRAKE_TIME_MS) : 0;
      } else if (offlineIsDash) {
        state = 'DASH_COAST';
        const base = velocityPWM - velPWMDecrement;
        outputPWML = base;
        outputPWMR = base;
        if (offlineElapsedTime >= cfg.OFFLINE_DASH_COAST_MS) {
          startBrake(currentTime, 'Kesikli çizgi kör devam süresi doldu (OFFLINE_DASH_COAST_MS)');
        }
      } else if (offlineElapsedTime <= cfg.OFFLINE_GAP_BRIDGE_MS) {
        state = 'TURN_BRIDGE';
        const base = velocityPWM - velPWMDecrement;
        outputPWML = base;
        outputPWMR = base;
      } else {
        const searchElapsed = offlineElapsedTime - cfg.OFFLINE_GAP_BRIDGE_MS;
        const base = velocityPWM - velPWMDecrement;
        if (lineFound) {
          state = 'SEARCH_TRACK';
          let steer = Math.trunc((position - 7500) * cfg.KP);
          if (steer > cfg.REACQUIRE_STEER_CLAMP) steer = cfg.REACQUIRE_STEER_CLAMP;
          else if (steer < -cfg.REACQUIRE_STEER_CLAMP) steer = -cfg.REACQUIRE_STEER_CLAMP;
          pdOutput = steer;
          outputPWML = base + steer;
          outputPWMR = base - steer;
        } else if (searchElapsed >= cfg.OFFLINE_SEARCH_MAX_MS) {
          state = 'BRAKE';
          startBrake(currentTime, 'Sınırlı dönüş arama bütçesi doldu (OFFLINE_SEARCH_MAX_MS)');
          outputPWML = brakeFromPwmL;
          outputPWMR = brakeFromPwmR;
        } else {
          state = 'SEARCH';
          const searchDir =
            searchElapsed < cfg.OFFLINE_SEARCH_FIRST_MS
              ? offlineSearchSide
              : offlineSearchSide === 0
                ? 1
                : 0;
          if (searchDir === 0) {
            outputPWML = -cfg.OFFLINE_SEARCH_PWM;
            outputPWMR = cfg.OFFLINE_SEARCH_PWM;
          } else {
            outputPWML = cfg.OFFLINE_SEARCH_PWM;
            outputPWMR = -cfg.OFFLINE_SEARCH_PWM;
          }
        }
      }
    }

    // Motor clamps
    outputPWML = Math.max(
      cfg.CONTROL_MAX_PWM_BACKWARD,
      Math.min(cfg.CONTROL_MAX_PWM_FORWARD, outputPWML)
    );
    outputPWMR = Math.max(
      cfg.CONTROL_MAX_PWM_BACKWARD,
      Math.min(cfg.CONTROL_MAX_PWM_FORWARD, outputPWMR)
    );

    // 6. Differential-drive physical integration with motor lag + suction grip
    const targetVL = pwmToMmPerSec(outputPWML);
    const targetVR = pwmToMmPerSec(outputPWMR);
    const motorTau = 0.024; // 24 ms electromechanical response
    const alpha = Math.min(1, dtSec / motorTau);
    vWheelL += (targetVL - vWheelL) * alpha;
    vWheelR += (targetVR - vWheelR) * alpha;

    const vLinear = (vWheelL + vWheelR) * 0.5; // mm/s
    // Note: in y-down screen coordinates, turning right (outputPWML > outputPWMR) increases heading angle!
    let omega = (vWheelL - vWheelR) / ATLAS_HARDWARE.wheelbaseMm; // rad/s

    // Impeller downforce increases cornering grip limit (a_lat_max)
    const suctionMultiplier = 1.0 + (outputPWMImp / 200) * 1.45;
    const maxLatAccelMm = 4200 * env.surfaceGrip * suctionMultiplier; // mm/s^2
    const reqLatAccel = Math.abs(vLinear * omega);
    if (reqLatAccel > maxLatAccelMm && Math.abs(vLinear) > 100) {
      const gripRatio = maxLatAccelMm / reqLatAccel;
      lateralSlip = Math.min(1, 1 - gripRatio);
      omega *= 0.35 + 0.65 * gripRatio;
    } else {
      lateralSlip *= 0.9;
    }

    heading += omega * dtSec;
    const dxStep = Math.cos(heading) * vLinear * dtSec;
    const dyStep = Math.sin(heading) * vLinear * dtSec;
    x += dxStep;
    y += dyStep;
    distanceMm += Math.hypot(dxStep, dyStep);

    const speedMs = Math.abs(vLinear) / 1000;
    if (speedMs > maxSpeedMs) maxSpeedMs = speedMs;
    speedSumMs += speedMs;

    // Out of arena physical bounds guard
    if (x < -120 || x > track.widthMm + 120 || y < -120 || y > track.heightMm + 120) {
      startBrake(currentTime, 'Pist tablası dışına çıkıldı');
      isRunning = false;
    }

    // Lap completion detection (must travel at least 60% of track length and pass within 95 mm of start)
    const distFromStart = Math.hypot(x - startX, y - startY);
    if (distanceMm > 500 && distFromStart > 220) {
      leftStartZone = true;
    }
    if (
      leftStartZone &&
      distanceMm > track.lengthMm * 0.55 &&
      distFromStart < 85 &&
      !completedLap
    ) {
      completedLap = true;
      lapTimeMs = Math.round(currentTime);
      // Record final frame and stop gracefully
      frames.push({
        tMs: Math.round(currentTime),
        xMm: Math.round(x * 10) / 10,
        yMm: Math.round(y * 10) / 10,
        headingRad: heading,
        speedMs: Math.round(speedMs * 100) / 100,
        lateralSlip: Math.round(lateralSlip * 100) / 100,
        sensors: [...sensors],
        position,
        error,
        pdOutput,
        pwmL: outputPWML,
        pwmR: outputPWMR,
        pwmImp: outputPWMImp,
        onLine: lineFound,
        state,
        distanceMm: Math.round(distanceMm),
        lapProgress: 1,
      });
      break;
    }

    if (step % recordEvery === 0) {
      frames.push({
        tMs: Math.round(currentTime),
        xMm: Math.round(x * 10) / 10,
        yMm: Math.round(y * 10) / 10,
        headingRad: heading,
        speedMs: Math.round(speedMs * 100) / 100,
        lateralSlip: Math.round(lateralSlip * 100) / 100,
        sensors: [...sensors],
        position,
        error,
        pdOutput,
        pwmL: outputPWML,
        pwmR: outputPWMR,
        pwmImp: outputPWMImp,
        onLine: lineFound,
        state,
        distanceMm: Math.round(distanceMm),
        lapProgress: Math.min(0.99, distanceMm / Math.max(1000, track.lengthMm)),
      });
    }
  }

  const totalTimeMs = frames.length > 0 ? frames[frames.length - 1].tMs : 0;

  return {
    id: `sim-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    label: meta.label ?? `PWM ${velocityPWM} · KP ${cfg.KP} · KD ${cfg.KD}`,
    trackId: track.id,
    createdAt: new Date().toISOString(),
    color: meta.color ?? '#14e0c8',
    completedLap,
    lapTimeMs,
    totalTimeMs,
    distanceMm: Math.round(distanceMm),
    avgSpeedMs: totalSteps > 0 ? Math.round((speedSumMs / totalSteps) * 100) / 100 : 0,
    maxSpeedMs: Math.round(maxSpeedMs * 100) / 100,
    onLinePct: totalSteps > 0 ? Math.round((onLineSteps / totalSteps) * 1000) / 10 : 0,
    offLineEvents,
    intersectionsDetected,
    dashBridgesCompleted,
    failsafeTriggered,
    failsafeReason,
    configSnapshot: {
      BASE_VELOCITY_PWM: velocityPWM,
      KP: cfg.KP,
      KD: cfg.KD,
      IMPELLER_PWM: cfg.IMPELLER_PWM,
      OFFLINE_DASH_COAST_MS: cfg.OFFLINE_DASH_COAST_MS,
    },
    frames,
  };
}

/**
 * Analyzes any trace (from USBasp EEPROM Mode 3, pasted serial, or simulation frames)
 * and computes Barrera.ino-grade telemetry KPIs, PD recomputation, and peak detection.
 */
export function analyzePositionTrace(
  input: EepromPositionSample[] | SimulationFrame[],
  options: {
    kp: number;
    kd: number;
    basePwm: number;
    maxFwd?: number;
    maxRev?: number;
    errorPeakThreshold?: number;
    pdPeakThreshold?: number;
  }
): TraceAnalysisResult {
  const maxFwd = options.maxFwd ?? 200;
  const maxRev = options.maxRev ?? -120;
  const errTh = options.errorPeakThreshold ?? 3500;
  const pdTh = options.pdPeakThreshold ?? 220;

  const samples: TraceSample[] = [];
  const peaks: TracePeak[] = [];

  let prevError = 0;
  let onLineTimeMs = 0;
  let offLineTimeMs = 0;
  let offLineExits = 0;
  let wasOnLine = true;
  let sqErrSum = 0;
  let onLineCount = 0;
  let maxAbsError = 0;
  let maxAbsPd = 0;
  let pdSaturationCount = 0;

  for (let i = 0; i < input.length; i++) {
    const item = input[i];
    const tMs = item.tMs;
    const dtMs = i > 0 ? Math.max(0.5, tMs - input[i - 1].tMs) : 10;
    const onLine = item.onLine;
    const position = item.position;
    const error = onLine ? position - 7500 : 0;

    if (onLine) {
      onLineTimeMs += dtMs;
      sqErrSum += error * error;
      onLineCount++;
      if (Math.abs(error) > maxAbsError) maxAbsError = Math.abs(error);
    } else {
      offLineTimeMs += dtMs;
      if (wasOnLine) {
        offLineExits++;
        peaks.push({
          index: i,
          tMs,
          type: 'offline',
          value: 0,
          label: `Çizgi Kaybı #${offLineExits}`,
        });
      }
    }

    const deltaError = onLine && wasOnLine ? error - prevError : 0;
    if (onLine) prevError = error;
    wasOnLine = onLine;

    const pTerm = onLine ? error * options.kp : 0;
    const dTerm = onLine ? deltaError * options.kd : 0;
    let pdOutput = Math.max(-1000, Math.min(1000, Math.round(pTerm + dTerm)));

    if ('pdOutput' in item && !onLine) {
      pdOutput = item.pdOutput;
    }

    if (Math.abs(pdOutput) > maxAbsPd) maxAbsPd = Math.abs(pdOutput);
    if (Math.abs(pdOutput) >= 180) pdSaturationCount++;

    const pwmL =
      'pwmL' in item
        ? item.pwmL
        : Math.max(maxRev, Math.min(maxFwd, Math.round(options.basePwm + pdOutput)));
    const pwmR =
      'pwmR' in item
        ? item.pwmR
        : Math.max(maxRev, Math.min(maxFwd, Math.round(options.basePwm - pdOutput)));

    samples.push({
      index: i,
      tMs,
      position,
      error,
      deltaError,
      pTerm: Math.round(pTerm),
      dTerm: Math.round(dTerm),
      pdOutput,
      pwmL,
      pwmR,
      onLine,
      state: 'state' in item ? item.state : onLine ? 'PID' : 'DASH_COAST',
      xMm: 'xMm' in item ? item.xMm : undefined,
      yMm: 'yMm' in item ? item.yMm : undefined,
      speedMs: 'speedMs' in item ? item.speedMs : undefined,
    });
  }

  // Local extrema peak detection (debounced by 60 ms)
  let lastErrPeakMs = -999;
  let lastPdPeakMs = -999;
  for (let i = 1; i < samples.length - 1; i++) {
    const prev = samples[i - 1];
    const cur = samples[i];
    const next = samples[i + 1];
    if (!cur.onLine) continue;

    if (
      Math.abs(cur.error) >= errTh &&
      Math.abs(cur.error) >= Math.abs(prev.error) &&
      Math.abs(cur.error) >= Math.abs(next.error) &&
      cur.tMs - lastErrPeakMs >= 60
    ) {
      lastErrPeakMs = cur.tMs;
      peaks.push({
        index: cur.index,
        tMs: cur.tMs,
        type: 'error',
        value: cur.error,
        label: cur.error > 0 ? 'Sağ Sapma Piki' : 'Sol Sapma Piki',
      });
    }

    if (
      Math.abs(cur.pdOutput) >= pdTh &&
      Math.abs(cur.pdOutput) >= Math.abs(prev.pdOutput) &&
      Math.abs(cur.pdOutput) >= Math.abs(next.pdOutput) &&
      cur.tMs - lastPdPeakMs >= 60
    ) {
      lastPdPeakMs = cur.tMs;
      peaks.push({
        index: cur.index,
        tMs: cur.tMs,
        type: 'pd',
        value: cur.pdOutput,
        label: 'PD Doyum / Darbe Piki',
      });
    }
  }

  peaks.sort((a, b) => a.tMs - b.tMs);

  const activeTimeMs =
    samples.length >= 2 ? samples[samples.length - 1].tMs - samples[0].tMs : 0;
  const avgDtMs = samples.length >= 2 ? activeTimeMs / (samples.length - 1) : 10;

  return {
    samples,
    activeTimeMs: Math.round(activeTimeMs),
    onLineTimeMs: Math.round(onLineTimeMs),
    offLineTimeMs: Math.round(offLineTimeMs),
    onLinePct:
      onLineTimeMs + offLineTimeMs > 0
        ? Math.round((onLineTimeMs / (onLineTimeMs + offLineTimeMs)) * 1000) / 10
        : 0,
    offLineExits,
    rmsError: onLineCount > 0 ? Math.round(Math.sqrt(sqErrSum / onLineCount)) : 0,
    maxAbsError,
    maxAbsPd,
    pdSaturationCount,
    peaks,
    sampleRateHz: avgDtMs > 0 ? Math.round((1000 / avgDtMs) * 10) / 10 : 100,
  };
}

/*
  TrackLogic.h - Pure Geometry & Sensor-History Line State Machine
  Turquoise-Velox v1

  Zero time-based maneuvers: every mode transition (FOLLOW, DASH_STRAIGHT,
  TURN_LEFT, TURN_RIGHT, INTERSECTION) is decided strictly from 16-sensor
  spatial geometry and recent pre-loss sensor memory. Works identically from
  60 PWM to 250 PWM without retuning any durations.
*/

#ifndef TURQUOISE_VELOX_V1_TRACK_LOGIC_H
#define TURQUOISE_VELOX_V1_TRACK_LOGIC_H

#include <stdint.h>

#ifndef TOTAL_SENSORS
#define TOTAL_SENSORS 16
#endif
#ifndef LINE_CENTER_POSITION
#define LINE_CENTER_POSITION 7500
#endif
#ifndef DASH_CENTER_HALF_BAND
#define DASH_CENTER_HALF_BAND 3400
#endif
#ifndef DASH_OUTER_MIN_IDX
#define DASH_OUTER_MIN_IDX 3
#endif
#ifndef DASH_OUTER_MAX_IDX
#define DASH_OUTER_MAX_IDX 12
#endif
#ifndef EDGE_LATCH_CONFIRM_FRAMES
#define EDGE_LATCH_CONFIRM_FRAMES 2
#endif
#ifndef CURVE_CLEAR_HALF_BAND
#define CURVE_CLEAR_HALF_BAND 2600
#endif
#ifndef CURVE_CLEAR_FRAMES
#define CURVE_CLEAR_FRAMES 6
#endif
#ifndef CORNER_CLEAR_HALF_BAND
#define CORNER_CLEAR_HALF_BAND 1200
#endif
#ifndef CORNER_CLEAR_FRAMES
#define CORNER_CLEAR_FRAMES 24
#endif
#ifndef SPLIT_BRANCH_MAX_DIST
#define SPLIT_BRANCH_MAX_DIST 4200
#endif
#ifndef REACQUIRE_CONFIRM_FRAMES
#define REACQUIRE_CONFIRM_FRAMES 2
#endif
#ifndef DASH_EDGE_REACQUIRE_FRAMES
#define DASH_EDGE_REACQUIRE_FRAMES 4
#endif
#ifndef DASH_REACQUIRE_CENTER_BAND
#define DASH_REACQUIRE_CENTER_BAND 4500
#endif
#ifndef REACQUIRE_CONSISTENCY_BAND
#define REACQUIRE_CONSISTENCY_BAND 2200
#endif
#ifndef CORNER_CONFIRM_FRAMES
#define CORNER_CONFIRM_FRAMES 5
#endif
#ifndef CORNER_EDGE_WEIGHT_PCT
#define CORNER_EDGE_WEIGHT_PCT 65
#endif

enum TrackMode : uint8_t {
  MODE_FOLLOW = 0,        // Normal closed-loop PD line tracking
  MODE_DASH_STRAIGHT = 1, // All-white after centered black line -> straight ahead
  MODE_TURN_LEFT = 2,     // All-white after left-shifted/left-corner line -> pivot left
  MODE_TURN_RIGHT = 3,    // All-white after right-shifted/right-corner line -> pivot right
  MODE_INTERSECTION = 4   // Both sides black (+ crossing / loop entry) -> straight ahead
};

enum ExitDirection : uint8_t {
  DIR_CENTER = 0,
  DIR_LEFT = 1,
  DIR_RIGHT = 2
};

enum PatternKind : uint8_t {
  PAT_BLANK = 0,        // 0 active sensors
  PAT_LINE = 1,         // single clean line (1..6 sensors, including S0 and S15)
  PAT_CORNER_LEFT = 2,  // unilateral wide arm extending to left outer edge (90-deg left)
  PAT_CORNER_RIGHT = 3, // unilateral wide arm extending to right outer edge (90-deg right)
  PAT_INTERSECTION = 4, // both left & right sides active (+ crossing / all-black bar)
  PAT_SPLIT = 5         // multiple separated clusters (e.g. acute V-corner or adjacent track)
};

struct SensorCluster {
  uint8_t startIdx;
  uint8_t endIdx;
  uint8_t activeCount;
  uint16_t position;
  uint16_t weightSum;
};

struct SensorFrame {
  uint16_t mask;
  uint8_t activeCount;
  int8_t firstIdx;
  int8_t lastIdx;
  uint8_t span;
  uint8_t leftSideCount;   // active in S0..S5
  uint8_t rightSideCount;  // active in S10..S15
  uint8_t clusterCount;    // separated by >= 2 white sensors (1-sensor dip bridged)
  SensorCluster clusters[3];
  uint16_t fullPosition;   // weighted centroid across all active sensors
  PatternKind pattern;
};

struct TrackDecision {
  TrackMode mode;
  PatternKind pattern;
  uint16_t targetPosition;   // centroid to track in MODE_FOLLOW
  bool resetDerivative;      // true on first frame after gap/turn/intersection/split jump
  bool holdStraight;         // true when motors must drive equal (dash or intersection)
  bool pivotActive;          // true during MODE_TURN_LEFT / MODE_TURN_RIGHT
  bool pivotRight;           // direction when pivotActive == true
  bool brakeSpinCandidate;   // true on first reacquire frame during pivot -> damp spin
  bool cornerCarveActive;    // true on confirmed unilateral 90-deg corner arm
};

struct TrackState {
  TrackMode mode;
  ExitDirection exitDir;
  bool exitFromCorner;       // true when exitDir came from 90-deg corner arm or acute V-split
  uint8_t edgeLatchCount;    // consecutive outer-edge frames (rejects 1-frame dash-end noise)
  ExitDirection edgeLatchDir;
  uint8_t centerCleanStreak;
  uint8_t reacquireCount;
  uint16_t reacquirePos;
  uint8_t cornerConfirmCount;
  ExitDirection cornerConfirmDir;
  uint16_t lastLinePos;
  bool hasLineHistory;
};

static inline void trackStateReset(TrackState &s) {
  s.mode = MODE_FOLLOW;
  s.exitDir = DIR_CENTER;
  s.exitFromCorner = false;
  s.edgeLatchCount = 0;
  s.edgeLatchDir = DIR_CENTER;
  s.centerCleanStreak = CORNER_CLEAR_FRAMES;
  s.reacquireCount = 0;
  s.reacquirePos = LINE_CENTER_POSITION;
  s.cornerConfirmCount = 0;
  s.cornerConfirmDir = DIR_CENTER;
  s.lastLinePos = LINE_CENTER_POSITION;
  s.hasLineHistory = false;
}

static inline uint16_t absDiffU16(uint16_t a, uint16_t b) {
  return (a > b) ? (uint16_t)(a - b) : (uint16_t)(b - a);
}

// Extract full spatial geometry from the 16 calibrated sensor values (0..255).
static inline SensorFrame extractSensorFrame(const uint8_t sensors[TOTAL_SENSORS]) {
  SensorFrame f;
  f.mask = 0;
  f.activeCount = 0;
  f.firstIdx = -1;
  f.lastIdx = -1;
  f.span = 0;
  f.leftSideCount = 0;
  f.rightSideCount = 0;
  f.clusterCount = 0;
  f.fullPosition = LINE_CENTER_POSITION;
  f.pattern = PAT_BLANK;

  uint32_t totalWtd = 0;
  uint16_t totalSum = 0;

  // Single-pass extraction + cluster segmentation (bridges 1-sensor dip; splits on >= 2 white gap)
  bool inCluster = false;
  uint8_t whiteGap = 0;
  uint32_t cWtd = 0;
  uint16_t cSum = 0;
  uint8_t cStart = 0;
  uint8_t cEnd = 0;
  uint8_t cCount = 0;

  for (uint8_t i = 0; i < TOTAL_SENSORS; i++) {
    const uint8_t v = sensors[i];
    if (v > 0) {
      f.mask |= (uint16_t)(1U << i);
      f.activeCount++;
      if (f.firstIdx < 0) f.firstIdx = (int8_t)i;
      f.lastIdx = (int8_t)i;
      if (i <= 5) f.leftSideCount++;
      if (i >= 10) f.rightSideCount++;
      totalWtd += (uint32_t)v * (uint32_t)i * 1000UL;
      totalSum += v;

      if (!inCluster) {
        inCluster = true;
        cStart = i;
        cEnd = i;
        cCount = 1;
        cWtd = (uint32_t)v * (uint32_t)i * 1000UL;
        cSum = v;
      } else {
        cEnd = i;
        cCount++;
        cWtd += (uint32_t)v * (uint32_t)i * 1000UL;
        cSum += v;
      }
      whiteGap = 0;
    } else if (inCluster) {
      whiteGap++;
      if (whiteGap >= 2) {
        if (f.clusterCount < 3) {
          SensorCluster &c = f.clusters[f.clusterCount++];
          c.startIdx = cStart;
          c.endIdx = cEnd;
          c.activeCount = cCount;
          c.weightSum = cSum;
          c.position = cSum ? (uint16_t)(cWtd / cSum) : LINE_CENTER_POSITION;
        }
        inCluster = false;
      }
    }
  }

  if (inCluster && f.clusterCount < 3) {
    SensorCluster &c = f.clusters[f.clusterCount++];
    c.startIdx = cStart;
    c.endIdx = cEnd;
    c.activeCount = cCount;
    c.weightSum = cSum;
    c.position = cSum ? (uint16_t)(cWtd / cSum) : LINE_CENTER_POSITION;
  }

  if (f.activeCount == 0) {
    f.pattern = PAT_BLANK;
    return f;
  }

  f.span = (uint8_t)(f.lastIdx - f.firstIdx + 1);
  // Avoid redundant 32-bit division when only 1 cluster exists (99% of frames)
  if (f.clusterCount == 1) {
    f.fullPosition = f.clusters[0].position;
  } else {
    f.fullPosition = totalSum ? (uint16_t)(totalWtd / totalSum) : LINE_CENTER_POSITION;
  }

  // 1) Intersection (+ crossing / all-black / tilted crossing spanning both outer wings):
  //    Requires >= 13 active sensors OR BOTH outer wings reached (S0..S3 AND S12..S15).
  //    This guarantees an off-center 90-deg L-corner (e.g. S0..S11 or S4..S15, where one
  //    outer wing is completely white) is NEVER misclassified as a + intersection!
  const bool isCrossing =
      (f.activeCount >= 13) ||
      (f.firstIdx <= 3 && f.lastIdx >= 12 &&
       f.leftSideCount >= 2 && f.rightSideCount >= 2 &&
       f.activeCount >= 6);
  if (isCrossing) {
    f.pattern = PAT_INTERSECTION;
    return f;
  }

  // 2) Unilateral 90-degree / sharp corner arm (single side extends cleanly to outer edge
  //    while the opposite outer wing S12..S15 or S0..S3 stays completely white):
  //    Mathematically disjoint from both isCrossing and each other.
  //    Requires >=6 active sensors (or >=5 reaching S0..S1 / S14..S15) so a wide 5-sensor
  //    normal 20 mm line drifting at S2..S6 does not falsely trigger corner-carve hold.
  const bool isCornerLeft =
      (f.clusterCount == 1) &&
      (f.activeCount >= 6 || (f.activeCount >= 5 && f.firstIdx <= 1)) &&
      (f.span >= 5) &&
      (f.firstIdx <= 2) &&
      (f.lastIdx <= 11) &&
      (f.leftSideCount >= 3);

  const bool isCornerRight =
      (f.clusterCount == 1) &&
      (f.activeCount >= 6 || (f.activeCount >= 5 && f.lastIdx >= 14)) &&
      (f.span >= 5) &&
      (f.lastIdx >= 13) &&
      (f.firstIdx >= 4) &&
      (f.rightSideCount >= 3);

  if (isCornerLeft && !isCornerRight) {
    f.pattern = PAT_CORNER_LEFT;
    return f;
  }
  if (isCornerRight && !isCornerLeft) {
    f.pattern = PAT_CORNER_RIGHT;
    return f;
  }

  // 3) Multiple disconnected clusters (e.g., acute V-corner approach or neighboring track)
  if (f.clusterCount >= 2) {
    f.pattern = PAT_SPLIT;
    return f;
  }

  // 4) Normal single line (1..6 sensors, including S0 alone or S15 alone!)
  f.pattern = PAT_LINE;
  return f;
}

// Select the cluster closest to our previous line position (continuity tracking on PAT_SPLIT)
static inline uint16_t selectNearestClusterPos(const SensorFrame &f, uint16_t refPos,
                                               uint8_t &outStart, uint8_t &outEnd) {
  uint8_t bestIdx = 0;
  uint16_t bestDist = 65535U;
  for (uint8_t k = 0; k < f.clusterCount; k++) {
    const uint16_t d = absDiffU16(f.clusters[k].position, refPos);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = k;
    }
  }
  outStart = f.clusters[bestIdx].startIdx;
  outEnd = f.clusters[bestIdx].endIdx;
  return f.clusters[bestIdx].position;
}

// Update pre-loss spatial exit memory based purely on current black sensor positions.
static inline void updateExitMemory(TrackState &s, const SensorFrame &f,
                                    uint16_t trackedPos, uint8_t startIdx, uint8_t endIdx) {
  if (f.pattern == PAT_CORNER_LEFT) {
    s.exitDir = DIR_LEFT;
    s.exitFromCorner = true;
    s.edgeLatchCount = 0;
    s.edgeLatchDir = DIR_CENTER;
    s.centerCleanStreak = 0;
    return;
  }
  if (f.pattern == PAT_CORNER_RIGHT) {
    s.exitDir = DIR_RIGHT;
    s.exitFromCorner = true;
    s.edgeLatchCount = 0;
    s.edgeLatchDir = DIR_CENTER;
    s.centerCleanStreak = 0;
    return;
  }

  // Outer-edge exit zone: centroid outside +-DASH_CENTER_HALF_BAND (~+-27 mm)
  // OR line actively reaching outer sensors S0..S2 / S13..S15.
  // A normal 20 mm line (3..6 sensors) slightly off-center in S3..S12 NEVER enters this zone!
  const bool inLeftZone =
      (trackedPos < (uint16_t)(LINE_CENTER_POSITION - DASH_CENTER_HALF_BAND)) ||
      (startIdx < DASH_OUTER_MIN_IDX);
  const bool inRightZone =
      (trackedPos > (uint16_t)(LINE_CENTER_POSITION + DASH_CENTER_HALF_BAND)) ||
      (endIdx > DASH_OUTER_MAX_IDX);

  if (inLeftZone && !inRightZone) {
    if (s.edgeLatchDir == DIR_LEFT) {
      if (s.edgeLatchCount < 255) s.edgeLatchCount++;
    } else {
      s.edgeLatchDir = DIR_LEFT;
      s.edgeLatchCount = 1;
    }
    // Require EDGE_LATCH_CONFIRM_FRAMES (2) consecutive outer-edge frames so a 1-frame
    // grazing/dying pixel at the cut end of a black dash NEVER triggers a 180-deg pivot!
    if (s.edgeLatchCount >= EDGE_LATCH_CONFIRM_FRAMES) {
      if (s.exitDir != DIR_LEFT) s.exitFromCorner = false;
      s.exitDir = DIR_LEFT;
    }
    s.centerCleanStreak = 0;
  } else if (inRightZone && !inLeftZone) {
    if (s.edgeLatchDir == DIR_RIGHT) {
      if (s.edgeLatchCount < 255) s.edgeLatchCount++;
    } else {
      s.edgeLatchDir = DIR_RIGHT;
      s.edgeLatchCount = 1;
    }
    if (s.edgeLatchCount >= EDGE_LATCH_CONFIRM_FRAMES) {
      if (s.exitDir != DIR_RIGHT) s.exitFromCorner = false;
      s.exitDir = DIR_RIGHT;
    }
    s.centerCleanStreak = 0;
  } else if (inLeftZone && inRightZone) {
    // Wide blob touching both outer bounds: pause center clearing without flipping turn memory
    s.edgeLatchCount = 0;
    s.edgeLatchDir = DIR_CENTER;
    s.centerCleanStreak = 0;
  } else {
    // Strictly inside central corridor [S3..S12] and |err| <= DASH_CENTER_HALF_BAND:
    // NEVER latch or flip DIR_LEFT <-> DIR_RIGHT here.
    s.edgeLatchCount = 0;
    s.edgeLatchDir = DIR_CENTER;

    // Dual-hysteresis clearing:
    //  - Normal curve exit: clears quickly (CURVE_CLEAR_FRAMES = 6, +-2600, 1..6 sensors)
    //    so curves right before dashed lines (Pist 1!) or slightly wide 5-sensor real lines
    //    ALWAYS clear back to DIR_CENTER before hitting the white gap!
    //  - Confirmed 90-deg arm / acute V-split: uses strict narrow hysteresis (CORNER_CLEAR_FRAMES = 24,
    //    +-1200, 1..4 sensors) so merged wide acute V-tips NEVER wipe turn memory right before white.
    const uint16_t clearBand = s.exitFromCorner ? CORNER_CLEAR_HALF_BAND : CURVE_CLEAR_HALF_BAND;
    const uint8_t clearFrames = s.exitFromCorner ? CORNER_CLEAR_FRAMES : CURVE_CLEAR_FRAMES;
    const uint8_t maxLineWidth = s.exitFromCorner ? 4 : 6;

    if (f.pattern == PAT_LINE && f.activeCount >= 1 &&
        f.activeCount <= maxLineWidth && f.span <= maxLineWidth &&
        absDiffU16(trackedPos, LINE_CENTER_POSITION) <= clearBand) {
      if (s.centerCleanStreak < 255) s.centerCleanStreak++;
      if (s.centerCleanStreak >= clearFrames) {
        s.exitDir = DIR_CENTER;
        s.exitFromCorner = false;
      }
    } else {
      s.centerCleanStreak = 0;
    }
  }
}

static inline TrackDecision trackLogicStep(TrackState &s, const SensorFrame &f) {
  TrackDecision d;
  d.mode = s.mode;
  d.pattern = f.pattern;
  d.targetPosition = s.lastLinePos;
  d.resetDerivative = false;
  d.holdStraight = false;
  d.pivotActive = false;
  d.pivotRight = false;
  d.brakeSpinCandidate = false;
  d.cornerCarveActive = false;

  // =========================================================================
  // 1) INTERSECTION ENTRY / CONTINUATION (highest priority when both sides black)
  // =========================================================================
  if (f.pattern == PAT_INTERSECTION) {
    s.mode = MODE_INTERSECTION;
    s.exitDir = DIR_CENTER;
    s.exitFromCorner = false;
    s.edgeLatchCount = 0;
    s.edgeLatchDir = DIR_CENTER;
    s.centerCleanStreak = CORNER_CLEAR_FRAMES;
    s.reacquireCount = 0;
    s.cornerConfirmCount = 0;
    s.cornerConfirmDir = DIR_CENTER;

    d.mode = MODE_INTERSECTION;
    d.holdStraight = true;
    d.resetDerivative = true;
    return d;
  }

  // =========================================================================
  // 2) CURRENTLY IN INTERSECTION: stay straight until narrow outgoing line clears!
  // =========================================================================
  if (s.mode == MODE_INTERSECTION) {
    // Only a clean single line (<= 6 active sensors, single cluster) exits an intersection.
    // Wide asymmetric trailing edges (e.g. tilted exit) are ignored so robot never swerves.
    const bool narrowExitLine =
        (f.pattern == PAT_LINE && f.activeCount <= 6 && f.span <= 6);

    if (narrowExitLine) {
      if (s.reacquireCount > 0 &&
          absDiffU16(f.fullPosition, s.reacquirePos) > REACQUIRE_CONSISTENCY_BAND) {
        s.reacquireCount = 0;
      }
      s.reacquirePos = f.fullPosition;
      if (s.reacquireCount < REACQUIRE_CONFIRM_FRAMES) s.reacquireCount++;

      if (s.reacquireCount >= REACQUIRE_CONFIRM_FRAMES) {
        s.mode = MODE_FOLLOW;
        s.reacquireCount = 0;
        s.lastLinePos = f.fullPosition;
        s.hasLineHistory = true;
        updateExitMemory(s, f, f.fullPosition, (uint8_t)f.firstIdx, (uint8_t)f.lastIdx);

        d.mode = MODE_FOLLOW;
        d.targetPosition = f.fullPosition;
        d.resetDerivative = true;
        return d;
      }
    } else if (f.pattern == PAT_BLANK) {
      // Intersection immediately followed by white gap (e.g. Pist 2 dashed marker):
      // transition cleanly to straight dash mode without swerving.
      s.mode = MODE_DASH_STRAIGHT;
      s.exitDir = DIR_CENTER;
      s.reacquireCount = 0;
      d.mode = MODE_DASH_STRAIGHT;
      d.holdStraight = true;
      d.resetDerivative = true;
      return d;
    } else {
      s.reacquireCount = 0;
    }

    d.mode = MODE_INTERSECTION;
    d.holdStraight = true;
    d.resetDerivative = true;
    return d;
  }

  // =========================================================================
  // 3) CURRENTLY IN WHITE GAP (DASH_STRAIGHT) OR CORNER PIVOT (TURN_LEFT/RIGHT)
  // =========================================================================
  if (s.mode == MODE_DASH_STRAIGHT || s.mode == MODE_TURN_LEFT || s.mode == MODE_TURN_RIGHT) {
    if (f.pattern == PAT_BLANK) {
      s.reacquireCount = 0;
      d.mode = s.mode;
      d.resetDerivative = true;
      if (s.mode == MODE_DASH_STRAIGHT) {
        d.holdStraight = true;
      } else {
        d.pivotActive = true;
        d.pivotRight = (s.mode == MODE_TURN_RIGHT);
      }
      return d;
    }

    // Line or corner arm seen -> require REACQUIRE_CONFIRM_FRAMES consistent frames
    uint8_t cStart = (f.firstIdx >= 0) ? (uint8_t)f.firstIdx : 0;
    uint8_t cEnd   = (f.lastIdx >= 0) ? (uint8_t)f.lastIdx : 0;
    uint16_t candPos = f.fullPosition;
    if (f.pattern == PAT_SPLIT) {
      // Pick cluster nearest center on dash, or nearest turn edge on corner pivot
      const uint16_t ref = (s.mode == MODE_DASH_STRAIGHT)
                               ? LINE_CENTER_POSITION
                               : (s.mode == MODE_TURN_LEFT ? 0U : (uint16_t)((TOTAL_SENSORS - 1) * 1000U));
      candPos = selectNearestClusterPos(f, ref, cStart, cEnd);
    }

    if (s.reacquireCount > 0 &&
        absDiffU16(candPos, s.reacquirePos) > REACQUIRE_CONSISTENCY_BAND) {
      s.reacquireCount = 0;
    }
    s.reacquirePos = candPos;

    // During straight dashed-line bridging, require extra confirmation frames (~3 ms)
    // if a candidate appears only at the extreme outer edge (|err| > 4500), rejecting
    // brief dust/side-marker specks while still catching a genuinely drifted continuation line.
    uint8_t requiredConfirm = REACQUIRE_CONFIRM_FRAMES;
    if (s.mode == MODE_DASH_STRAIGHT &&
        absDiffU16(candPos, LINE_CENTER_POSITION) > DASH_REACQUIRE_CENTER_BAND) {
      requiredConfirm = DASH_EDGE_REACQUIRE_FRAMES;
    }

    if (s.reacquireCount < requiredConfirm) s.reacquireCount++;

    if (s.reacquireCount >= requiredConfirm) {
      const bool wasPivot = (s.mode == MODE_TURN_LEFT || s.mode == MODE_TURN_RIGHT);
      s.mode = MODE_FOLLOW;
      s.reacquireCount = 0;
      s.cornerConfirmCount = 0;
      s.cornerConfirmDir = DIR_CENTER;
      s.edgeLatchCount = 0;
      s.edgeLatchDir = DIR_CENTER;
      if (wasPivot) {
        s.exitFromCorner = false;
      }
      s.lastLinePos = candPos;
      s.hasLineHistory = true;
      updateExitMemory(s, f, candPos, cStart, cEnd);

      d.mode = MODE_FOLLOW;
      d.targetPosition = candPos;
      d.resetDerivative = true;
      return d;
    }

    // Still confirming (1st frame of seeing line):
    //   - On dash straight: stay straight for this 1 frame (~0.75 ms)
    //   - On turn pivot: brake the spin immediately so robot doesn't whip past the line!
    d.mode = s.mode;
    d.targetPosition = candPos;
    d.resetDerivative = true;
    if (s.mode == MODE_DASH_STRAIGHT) {
      d.holdStraight = true;
    } else {
      d.pivotActive = true;
      d.pivotRight = (s.mode == MODE_TURN_RIGHT);
      d.brakeSpinCandidate = true;
    }
    return d;
  }

  // =========================================================================
  // 4) MODE_FOLLOW: Normal Line Tracking, Corner Carve, Split Continuity, or Loss
  // =========================================================================
  if (f.pattern == PAT_BLANK) {
    // Classify white loss STRICTLY from pre-loss black sensor geometry!
    s.reacquireCount = 0;
    s.cornerConfirmCount = 0;
    s.cornerConfirmDir = DIR_CENTER;

    if (!s.hasLineHistory || s.exitDir == DIR_CENTER) {
      s.mode = MODE_DASH_STRAIGHT;
      d.mode = MODE_DASH_STRAIGHT;
      d.holdStraight = true;
    } else if (s.exitDir == DIR_LEFT) {
      s.mode = MODE_TURN_LEFT;
      d.mode = MODE_TURN_LEFT;
      d.pivotActive = true;
      d.pivotRight = false;
    } else {
      s.mode = MODE_TURN_RIGHT;
      d.mode = MODE_TURN_RIGHT;
      d.pivotActive = true;
      d.pivotRight = true;
    }
    d.resetDerivative = true;
    return d;
  }

  // Confirmed / developing unilateral 90-degree corner arm
  if (f.pattern == PAT_CORNER_LEFT || f.pattern == PAT_CORNER_RIGHT) {
    const ExitDirection armDir = (f.pattern == PAT_CORNER_LEFT) ? DIR_LEFT : DIR_RIGHT;
    if (s.cornerConfirmDir == armDir) {
      if (s.cornerConfirmCount <= CORNER_CONFIRM_FRAMES) s.cornerConfirmCount++;
    } else {
      s.cornerConfirmDir = armDir;
      s.cornerConfirmCount = 1;
    }

    // Immediately latch turn direction so even a fast overshoot onto white pivots correctly
    s.exitDir = armDir;
    s.exitFromCorner = true;
    s.edgeLatchCount = 0;
    s.edgeLatchDir = DIR_CENTER;
    s.centerCleanStreak = 0;

    if (s.cornerConfirmCount >= CORNER_CONFIRM_FRAMES) {
      // Confirmed 90-deg L-corner (not a 1-2 frame tilted intersection edge):
      // Blend centroid toward the outer corner edge for early decisive carving!
      const uint16_t edgePos = (armDir == DIR_LEFT)
                                   ? (uint16_t)((uint16_t)f.firstIdx * 1000U)
                                   : (uint16_t)((uint16_t)f.lastIdx * 1000U);
      const uint32_t blended =
          ((uint32_t)edgePos * (uint32_t)CORNER_EDGE_WEIGHT_PCT +
           (uint32_t)f.fullPosition * (uint32_t)(100U - CORNER_EDGE_WEIGHT_PCT)) / 100UL;
      const uint16_t target = (uint16_t)blended;

      s.lastLinePos = target;
      s.hasLineHistory = true;
      d.mode = MODE_FOLLOW;
      d.targetPosition = target;
      d.cornerCarveActive = true;
      d.resetDerivative = (s.cornerConfirmCount == CORNER_CONFIRM_FRAMES);
      return d;
    }

    // Frames 1..(CORNER_CONFIRM_FRAMES - 1) of unilateral wide arm: hold steady on lastLinePos
    // so a tilted + intersection entry cannot yank the robot sideways before the opposite wing hits!
    d.mode = MODE_FOLLOW;
    d.targetPosition = s.lastLinePos;
    d.resetDerivative = true;
    return d;
  }

  // Normal single line or split multi-cluster
  s.cornerConfirmCount = 0;
  s.cornerConfirmDir = DIR_CENTER;

  uint8_t cStart = (uint8_t)f.firstIdx;
  uint8_t cEnd   = (uint8_t)f.lastIdx;
  uint16_t trackedPos = f.fullPosition;
  bool resetD = !s.hasLineHistory;

  if (f.pattern == PAT_SPLIT) {
    // Stay smoothly on the cluster closest to our current line (ignore stray parallel/branch)
    trackedPos = selectNearestClusterPos(f, s.lastLinePos, cStart, cEnd);
    resetD = true;

    // Acute V-corner memory: only latch a secondary branch if it is close enough to be a
    // converging V-leg (<= SPLIT_BRANCH_MAX_DIST ~33.6 mm). Far-off 40 mm Fibonacci marker
    // squares (5000 units) and neighboring parallel tracks are safely ignored!
    bool hasLeftBranch = false;
    bool hasRightBranch = false;
    for (uint8_t k = 0; k < f.clusterCount; k++) {
      if (f.clusters[k].startIdx == cStart && f.clusters[k].endIdx == cEnd) continue;
      if (absDiffU16(f.clusters[k].position, trackedPos) > SPLIT_BRANCH_MAX_DIST) continue;
      if (f.clusters[k].position < trackedPos) hasLeftBranch = true;
      else if (f.clusters[k].position > trackedPos) hasRightBranch = true;
    }
    if (hasLeftBranch && !hasRightBranch) {
      s.exitDir = DIR_LEFT;
      s.exitFromCorner = true;
      s.edgeLatchCount = 0;
      s.edgeLatchDir = DIR_CENTER;
      s.centerCleanStreak = 0;
    } else if (hasRightBranch && !hasLeftBranch) {
      s.exitDir = DIR_RIGHT;
      s.exitFromCorner = true;
      s.edgeLatchCount = 0;
      s.edgeLatchDir = DIR_CENTER;
      s.centerCleanStreak = 0;
    }
  } else {
    updateExitMemory(s, f, trackedPos, cStart, cEnd);
  }
  s.lastLinePos = trackedPos;
  s.hasLineHistory = true;

  d.mode = MODE_FOLLOW;
  d.targetPosition = trackedPos;
  d.resetDerivative = resetD;
  return d;
}

#endif  // TURQUOISE_VELOX_V1_TRACK_LOGIC_H

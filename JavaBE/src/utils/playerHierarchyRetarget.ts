import type { BedrockAnimationClip } from '@/utils/animationTranslator';
import { readChannel, sampleChannel } from '@/utils/animationTrackMath';
import { getPlayerSkeletonProfile, javaPivotToBedrockPivot, type PlayerArmModel } from '@/utils/playerSkeletonProfiles';

/**
 * Java player-part (sibling) semantics → Bedrock nested player rig.
 *
 * COORDINATE CONTRACT (verified against vanilla data, see notes below)
 * ---------------------------------------------------------------------
 * Every importer upstream of this stage (GeckoLib/Blockbench JSON, PlayerAnimator `player_animation`
 * files, Emotecraft, PAL) emits keyframes in Bedrock animation convention. For the humanoid player
 * those values are numerically identical to Java `ModelPart` euler rotations (degrees instead of
 * radians), and positions differ only by the Y axis (Bedrock Y-up vs Java model Y-down):
 *   - vanilla bob: Java `rightArm.zRot += cos(age*0.09)*0.05+0.05`  ↔  Bedrock `rightarm` Z `cos(life_time*103.2)*2.865+2.865`
 *   - vanilla bow/zombie arms: Java `xRot = -π/2`  ↔  Bedrock rotation X `-90`
 *   - PlayerAnimator's GeckoLib reader passes limb rotations through unchanged and only negates
 *     part position Y when converting a Blockbench/Bedrock file to Java.
 * The previous implementation treated every input as Java model-space and mirrored rotation X/Z
 * and position Y, so every ported player clip played inverted (forward lean became backward lean,
 * stride phases flipped). Values are therefore NOT mirrored here.
 *
 * HIERARCHY CONTRACT
 * ------------------
 * Java's PlayerModel parts (head, body, arms, legs) are root siblings: rotating `body` (the torso)
 * does not move the head or arms. Bedrock nests head/arms under `body`, so an animated torso would
 * drag them along. The only bones that need compensation are therefore the direct deform children
 * of Bedrock `body` (head, leftArm, rightArm) and only while the torso track is non-identity. Every
 * other track — root (whole-body), waist, legs, items, layers, cape — is passed through exactly as
 * authored, including Molang expressions and easing, because its parent chain is identical on both
 * platforms. Overlay layers follow their base part on both platforms (Java copyFrom ↔ Bedrock child)
 * and the cape follows the torso on both, so neither receives a fabricated track.
 */

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

const IDENTITY: Quat = [0, 0, 0, 1];
const isNear = (a: number, b = 0, eps = 1e-5) => Math.abs(a - b) < eps;

function qMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
function qInverse(q: Quat): Quat { return [-q[0], -q[1], -q[2], q[3]]; }
/** Java ModelPart order: Quaternionf.rotationZYX(z, y, x) == Rz * Ry * Rx (X applied first). */
function qFromEulerDegrees(degrees: Vec3): Quat {
  const [x, y, z] = degrees.map((v) => (v * Math.PI) / 360);
  const qx: Quat = [Math.sin(x), 0, 0, Math.cos(x)];
  const qy: Quat = [0, Math.sin(y), 0, Math.cos(y)];
  const qz: Quat = [0, 0, Math.sin(z), Math.cos(z)];
  return qMul(qMul(qz, qy), qx);
}
function qToEulerDegrees(q: Quat): Vec3 {
  const [x, y, z, w] = q;
  const sinr = 2 * (w * x + y * z);
  const cosr = 1 - 2 * (x * x + y * y);
  const sinp = 2 * (w * y - z * x);
  const siny = 2 * (w * z + x * y);
  const cosy = 1 - 2 * (y * y + z * z);
  return [
    (Math.atan2(sinr, cosr) * 180) / Math.PI,
    (Math.asin(Math.max(-1, Math.min(1, sinp))) * 180) / Math.PI,
    (Math.atan2(siny, cosy) * 180) / Math.PI,
  ];
}
/** Row-major rotation matrix of a unit quaternion. */
function qToMatrix(q: Quat): number[][] {
  const [x, y, z, w] = q;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}

/**
 * HEAD LOOK CONTRACT
 * ------------------
 * Java keeps the vanilla look rotation on an un-animated head (PlayerAnimator only replaces axes a
 * clip keys), and the head is a root sibling, so its world rotation is exactly the look rotation.
 * An animated head axis replaces the look. Bedrock nests the head under the torso and plays
 * `look_at_target` AFTER the ported clips, adding [query.target_x_rotation, query.target_y_rotation, 0]
 * to the head's euler values. A constant counter-rotation is only right while the player looks
 * straight ahead (euler sums are not rotation composition), so the head track is emitted as Molang
 * that solves, every frame:  euler(clip) + look = ZYX-decompose(torso^-1 * target), where target is
 * the live look rotation (un-animated head) or the authored head rotation (animated head).
 */
const LOOK_X = 'query.target_x_rotation';
const LOOK_Y = 'query.target_y_rotation';
const fmt = (v: number) => String(Math.round(v * 1e6) / 1e6);
function linear(terms: Array<[number, string]>): string {
  const parts = terms.filter(([coefficient]) => Math.abs(coefficient) > 1e-6).map(([coefficient, expr]) => `${fmt(coefficient)} * ${expr}`);
  return parts.length ? `(${parts.join(' + ')})` : '0.0';
}
function headLookSolveExpression(torso: Quat, authored: Quat | null): unknown[] {
  const t = qToMatrix(torso);
  if (authored) {
    // Absolute head pose: the composition is constant; only cancel the look added afterwards.
    const [x, y, z] = qToEulerDegrees(qMul(qInverse(torso), authored));
    return [`${fmt(x)} - ${LOOK_X}`, `${fmt(y)} - ${LOOK_Y}`, Math.round(z * 1e5) / 1e5];
  }
  const cx = `math.cos(${LOOK_X})`, sx = `math.sin(${LOOK_X})`, cy = `math.cos(${LOOK_Y})`, sy = `math.sin(${LOOK_Y})`;
  // Look rotation L = Ry(lookY) * Rx(lookX) (Java ModelPart ZYX order with z = 0), columns as expressions.
  const l: string[][] = [
    [cy, `${sy} * ${sx}`, `${sy} * ${cx}`],
    ['', cx, `(-${sx})`],
    [`(-${sy})`, `${cy} * ${sx}`, `${cy} * ${cx}`],
  ];
  // P = T^T * L ; P_ij = sum_k T_ki * L_kj
  const p = (i: number, j: number) => linear([0, 1, 2].filter((k) => l[k][j] !== '').map((k) => [t[k][i], l[k][j]] as [number, string]));
  return [
    `math.atan2(${p(2, 1)}, ${p(2, 2)}) - ${LOOK_X}`,
    `math.asin(math.clamp(-${p(2, 0)}, -1.0, 1.0)) - ${LOOK_Y}`,
    `math.atan2(${p(1, 0)}, ${p(0, 0)})`,
  ];
}
function writeExpressionChannel(frames: Array<{ time: number; value: unknown[] }>): unknown {
  if (frames.length === 1) return frames[0].value;
  const out: Record<string, unknown[]> = {};
  for (const frame of frames) out[String(round(frame.time))] = frame.value;
  return out;
}

function qRotate(q: Quat, v: Vec3): Vec3 {
  const out = qMul(qMul(q, [v[0], v[1], v[2], 0]), qInverse(q));
  return [out[0], out[1], out[2]];
}
/** Keep successive euler samples on the same branch so linear interpolation never takes the long way round. */
function unwrapNear(value: Vec3, previous: Vec3 | null): Vec3 {
  if (!previous) return value;
  return value.map((component, axis) => {
    let next = component;
    while (next - previous[axis] > 180) next -= 360;
    while (next - previous[axis] < -180) next += 360;
    return next;
  }) as Vec3;
}

function hasSpecialChannelSemantics(channel: unknown): boolean {
  if (typeof channel === 'string') return true;
  if (Array.isArray(channel)) return channel.some((entry) => typeof entry === 'string');
  if (!channel || typeof channel !== 'object') return false;
  const record = channel as Record<string, unknown>;
  if ('pre' in record || 'post' in record || 'lerp_mode' in record || 'easing' in record || 'easing_args' in record) return true;
  return Object.values(record).some((value) => {
    if (Array.isArray(value)) return value.some((entry) => typeof entry === 'string');
    if (!value || typeof value !== 'object') return typeof value === 'string';
    const keyframe = value as Record<string, unknown>;
    return 'pre' in keyframe || 'post' in keyframe || 'lerp_mode' in keyframe || 'easing' in keyframe || 'easing_args' in keyframe;
  });
}
function channelIsArithmetic(channel: unknown): boolean {
  return channel === undefined || (!hasSpecialChannelSemantics(channel) && readChannel(channel) !== null);
}
function channelTimes(channel: unknown): number[] {
  if (channel === undefined) return [];
  return (readChannel(channel) ?? []).map((frame) => frame.time);
}
function sampleVec(channel: unknown, time: number, fallback: Vec3): Vec3 {
  if (channel === undefined) return fallback;
  const frames = readChannel(channel);
  if (!frames) return fallback;
  const sampled = sampleChannel(frames, time);
  // A single-component Bedrock vector applies to all three axes.
  if (sampled.length === 1) return [sampled[0], sampled[0], sampled[0]];
  return [sampled[0] ?? fallback[0], sampled[1] ?? fallback[1], sampled[2] ?? fallback[2]];
}
const ZERO: Vec3 = [0, 0, 0];
const round = (v: number) => Math.round(v * 100000) / 100000;

function writeChannel(frames: Array<{ time: number; value: Vec3 }>): unknown {
  if (frames.length === 1) return frames[0].value.map(round);
  const out: Record<string, number[]> = {};
  for (const frame of frames) out[String(round(frame.time))] = frame.value.map(round);
  return out;
}

/** Bedrock children of the torso that are independent root siblings in Java's PlayerModel. */
const TORSO_CHILDREN_WITH_JAVA_SIBLING_SEMANTICS = ['head', 'leftArm', 'rightArm'] as const;

export interface PlayerHierarchyRetargetResult {
  clips: Record<string, BedrockAnimationClip>;
  transformed: number;
  warnings: string[];
  /** Per clip: bones that only received a compensation track (no authored source track). */
  compensationOnlyBones: Record<string, string[]>;
}

/**
 * Retargets Java PlayerModel sibling-part transforms onto Bedrock's nested humanoid rig.
 * See the module header for the coordinate and hierarchy contracts.
 */
export function retargetJavaPlayerHierarchy(
  clips: Record<string, BedrockAnimationClip>,
  armModel: PlayerArmModel = 'classic',
): PlayerHierarchyRetargetResult {
  const bedrockBones = getPlayerSkeletonProfile('bedrock', armModel).bones;
  const bedrockPivot = new Map(bedrockBones.map((bone) => [bone.name, bone.pivot as Vec3]));
  // Bedrock pivots expressed in Java model space (Y-down, neck at y=0).
  const javaPivot = (name: string): Vec3 => {
    const pivot = bedrockPivot.get(name) ?? ZERO;
    return javaPivotToBedrockPivot(pivot) as Vec3; // the transform is its own inverse: y' = 24 - y
  };
  const torsoPivot = javaPivot('body');
  const warnings: string[] = [];
  const compensationOnlyBones: Record<string, string[]> = {};
  let transformed = 0;
  const output: Record<string, BedrockAnimationClip> = {};

  for (const [clipId, clip] of Object.entries(clips)) {
    const bones = (clip.bones ?? {}) as Record<string, Record<string, unknown>>;
    const torso = bones.body;
    const torsoMoves = Boolean(torso && (torso.rotation !== undefined || torso.position !== undefined || torso.scale !== undefined));
    if (!torsoMoves) {
      const head = bones.head;
      if (head?.rotation !== undefined && channelIsArithmetic(head.rotation)) {
        const headTimes = [...new Set([0, ...channelTimes(head.rotation)])].sort((a, b) => a - b);
        const rotation = writeExpressionChannel(headTimes.map((time) => ({
          time,
          value: headLookSolveExpression(IDENTITY, qFromEulerDegrees(sampleVec(head.rotation, time, ZERO))),
        })));
        output[clipId] = { ...clip, bones: { ...bones, head: { ...head, rotation } } };
        transformed += 1;
        continue;
      }
      output[clipId] = clip;
      continue;
    }
    if (!channelIsArithmetic(torso.rotation) || !channelIsArithmetic(torso.position)) {
      warnings.push(`clip ${clipId}: torso track uses Molang/easing keyframes, so head/arm independence from the torso could not be solved arithmetically; tracks are preserved as authored`);
      output[clipId] = clip;
      continue;
    }

    const rewritten: Record<string, Record<string, unknown>> = Object.fromEntries(
      Object.entries(bones).map(([name, track]) => [name, { ...track }]),
    );
    const compensated: string[] = [];
    let changed = false;

    for (const childName of TORSO_CHILDREN_WITH_JAVA_SIBLING_SEMANTICS) {
      const childTrack = bones[childName];
      if (childTrack && (!channelIsArithmetic(childTrack.rotation) || !channelIsArithmetic(childTrack.position))) {
        warnings.push(`clip ${clipId}: ${childName} uses Molang/easing keyframes, so its independence from the animated torso is not compensated; preserved as authored`);
        continue;
      }
      const times = [...new Set([
        0,
        ...channelTimes(torso.rotation),
        ...channelTimes(torso.position),
        ...channelTimes(childTrack?.rotation),
        ...channelTimes(childTrack?.position),
      ])].sort((a, b) => a - b);

      const childPivot = javaPivot(childName);
      const rotationFrames: Array<{ time: number; value: Vec3 }> = [];
      const positionFrames: Array<{ time: number; value: Vec3 }> = [];
      let previousEuler: Vec3 | null = null;
      for (const time of times) {
        const torsoRotation = qFromEulerDegrees(sampleVec(torso.rotation, time, ZERO));
        const torsoPosition = sampleVec(torso.position, time, ZERO);
        const torsoOrigin: Vec3 = [torsoPivot[0] + torsoPosition[0], torsoPivot[1] - torsoPosition[1], torsoPivot[2] + torsoPosition[2]];

        const childRotation = qFromEulerDegrees(sampleVec(childTrack?.rotation, time, ZERO));
        const childPosition = sampleVec(childTrack?.position, time, ZERO);
        const childOrigin: Vec3 = [childPivot[0] + childPosition[0], childPivot[1] - childPosition[1], childPivot[2] + childPosition[2]];

        const inverseTorso = qInverse(torsoRotation);
        const localRotation = qMul(inverseTorso, childRotation);
        const localOrigin = qRotate(inverseTorso, [
          childOrigin[0] - torsoOrigin[0],
          childOrigin[1] - torsoOrigin[1],
          childOrigin[2] - torsoOrigin[2],
        ]);
        const bindOffset: Vec3 = [childPivot[0] - torsoPivot[0], childPivot[1] - torsoPivot[1], childPivot[2] - torsoPivot[2]];
        const javaOffset: Vec3 = [localOrigin[0] - bindOffset[0], localOrigin[1] - bindOffset[1], localOrigin[2] - bindOffset[2]];
        const euler = unwrapNear(qToEulerDegrees(localRotation), previousEuler);
        previousEuler = euler;
        rotationFrames.push({ time, value: euler });
        positionFrames.push({ time, value: [javaOffset[0], -javaOffset[1], javaOffset[2]] });
      }

      const torsoRotates = times.some((time) => sampleVec(torso.rotation, time, ZERO).some((v) => !isNear(v, 0, 1e-4)));
      const rotationNeeded = rotationFrames.some((frame) => frame.value.some((v) => !isNear(v, 0, 1e-4)));
      const positionNeeded = positionFrames.some((frame) => frame.value.some((v) => !isNear(v, 0, 1e-4)));
      if (!rotationNeeded && !positionNeeded && !childTrack) continue;
      const track = { ...(childTrack ?? {}) } as Record<string, unknown>;
      if (childName === 'head' && (torsoRotates || childTrack?.rotation !== undefined)) {
        track.rotation = writeExpressionChannel(times.map((time) => ({
          time,
          value: headLookSolveExpression(
            qFromEulerDegrees(sampleVec(torso.rotation, time, ZERO)),
            childTrack?.rotation !== undefined ? qFromEulerDegrees(sampleVec(childTrack.rotation, time, ZERO)) : null,
          ),
        })));
      } else if (rotationNeeded || childTrack?.rotation !== undefined) track.rotation = writeChannel(rotationFrames);
      if (positionNeeded || childTrack?.position !== undefined) track.position = writeChannel(positionFrames);
      rewritten[childName] = track;
      if (!childTrack) compensated.push(childName);
      changed = true;
    }

    if (compensated.length > 0) compensationOnlyBones[clipId] = compensated;
    if (changed) transformed += 1;
    output[clipId] = changed ? { ...clip, bones: rewritten } : clip;
  }
  return { clips: output, transformed, warnings, compensationOnlyBones };
}

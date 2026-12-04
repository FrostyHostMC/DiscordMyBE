import { SOURCE_RIG_METADATA, type BedrockAnimationClip } from '@/utils/animationTranslator';
import { analyzeChannel, formatSeconds, isPlainObject } from '@/utils/animationChannelMath';

export type PlayerAnimationSourceProfile = 'serious-player-animations' | 'player-animation-library';

type NumericVector = [number, number, number];

function readSourceRigMetadata(clip: BedrockAnimationClip): NonNullable<BedrockAnimationClip[typeof SOURCE_RIG_METADATA]> | undefined {
  const direct = clip[SOURCE_RIG_METADATA];
  if (direct) return direct;
  // Vite's SSR module graph can evaluate aliased modules in separate contexts. Symbol.for
  // normally shares the key, but retain compatibility with equivalent symbol-keyed metadata
  // from a separately evaluated module instance.
  const compatibleKey = Object.getOwnPropertySymbols(clip).find(
    (key) => key.description === 'javabe.sourceRigMetadata',
  );
  return compatibleKey ? (clip as any)[compatibleKey] : undefined;
}

function canonicalPalBoneName(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s-]+/g, '_').toLowerCase();
}

function vectorizeBendValue(value: unknown): unknown {
  if (typeof value === 'number' || typeof value === 'string') return [value, 0, 0];
  if (Array.isArray(value)) return [value[0] ?? 0, 0, 0];
  if (!isPlainObject(value)) return value;
  if (Array.isArray(value.vector)) return { ...value, vector: [value.vector[0] ?? 0, 0, 0] };
  if (value.value !== undefined) return { ...value, vector: [value.value, 0, 0] };
  const result: Record<string, unknown> = { ...value };
  if (value.pre !== undefined) result.pre = vectorizeBendValue(value.pre);
  if (value.post !== undefined) result.post = vectorizeBendValue(value.post);
  for (const [key, entry] of Object.entries(value)) {
    if (/^\s*-?\d+(?:\.\d+)?\s*$/.test(key)) result[key] = vectorizeBendValue(entry);
  }
  return result;
}

function numericVector(value: unknown): NumericVector | null {
  let candidate: unknown = value;
  if (isPlainObject(candidate)) {
    candidate = candidate.post ?? candidate.vector ?? candidate.pre ?? candidate.value;
  }
  if (typeof candidate === 'number') return [candidate, 0, 0];
  if (!Array.isArray(candidate) || candidate.length === 0) return null;
  const vector = [0, 1, 2].map((index) => Number(candidate[index] ?? 0));
  return vector.every(Number.isFinite) ? vector as NumericVector : null;
}

function numericChannelEntries(channel: unknown): Array<{ time: number; value: unknown }> {
  if (isPlainObject(channel)) {
    return Object.entries(channel)
      .filter(([key]) => /^\s*-?\d+(?:\.\d+)?\s*$/.test(key))
      .map(([key, value]) => ({ time: Number(key), value }))
      .filter((entry) => Number.isFinite(entry.time))
      .sort((left, right) => left.time - right.time);
  }
  return [{ time: 0, value: channel }];
}

function sampleVectorChannel(channel: unknown, time: number, fallback: NumericVector): NumericVector | null {
  // A missing Bedrock channel means the bone stays at its neutral transform. Do not
  // interpret an absent position/rotation track as a malformed keyframe.
  if (channel === undefined || channel === null) return fallback;
  const entries = numericChannelEntries(channel).map((entry) => ({
    time: entry.time,
    pre: numericVector(isPlainObject(entry.value) ? entry.value.pre ?? entry.value.vector ?? entry.value.post ?? entry.value.value : entry.value),
    post: numericVector(entry.value),
  }));
  if (entries.length === 0) return fallback;
  if (entries.some((entry) => !entry.pre || !entry.post)) return null;
  if (time <= entries[0].time) return entries[0].post!;
  if (time >= entries[entries.length - 1].time) return entries[entries.length - 1].post!;
  for (let index = 0; index < entries.length - 1; index += 1) {
    const left = entries[index], right = entries[index + 1];
    if (time < left.time || time > right.time) continue;
    const span = right.time - left.time;
    const amount = span <= 0 ? 1 : (time - left.time) / span;
    return [0, 1, 2].map((axis) => left.post![axis] + (right.pre![axis] - left.post![axis]) * amount) as NumericVector;
  }
  return entries[entries.length - 1].post!;
}

function multiply3(left: number[][], right: number[][]): number[][] {
  return left.map((row, rowIndex) => right[0].map((_, columnIndex) =>
    row.reduce((sum, value, innerIndex) => sum + value * right[innerIndex][columnIndex], 0),
  ));
}

function rotationZYX(rotation: NumericVector): number[][] {
  const [x, y, z] = rotation;
  const cx = Math.cos(x), sx = Math.sin(x);
  const cy = Math.cos(y), sy = Math.sin(y);
  const cz = Math.cos(z), sz = Math.sin(z);
  const rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
  const ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
  const rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]];
  return multiply3(multiply3(rz, ry), rx);
}

function applyPalBendToBone(
  position: NumericVector,
  rotationDegrees: NumericVector,
  pivot: NumericVector,
  bendRadians: number,
): { position: NumericVector; rotation: NumericVector } {
  const [x, y, z] = rotationDegrees.map((value) => value * Math.PI / 180) as NumericVector;
  const boneRotation = rotationZYX([x, y, z]);
  const c = Math.cos(bendRadians), s = Math.sin(bendRadians);
  const bendRotation = [[1, 0, 0], [0, c, -s], [0, s, c]];
  const combined = multiply3(bendRotation, boneRotation);
  const sinY = Math.max(-1, Math.min(1, -combined[2][0]));
  const outY = Math.asin(sinY);
  const cosY = Math.cos(outY);
  const outX = Math.abs(cosY) > 1e-7
    ? Math.atan2(combined[2][1], combined[2][2])
    : Math.atan2(-combined[1][2], combined[1][1]);
  const outZ = Math.abs(cosY) > 1e-7 ? Math.atan2(combined[1][0], combined[0][0]) : 0;

  // Port of PAL MatrixUtil.applyMatrixToBone + HumanoidAnimationController's
  // T(0,18,0) * Rx(torsoBend) * T(0,-18,0) transform.
  const qx = pivot[0] - position[0];
  const qy = pivot[1] + position[1];
  const qz = -pivot[2] - position[2];
  const m30 = qx;
  const m31 = 18 - 18 * c + c * qy - s * qz;
  const m32 = -18 * s + s * qy + c * qz;
  return {
    position: [-m30 + pivot[0], m31 - pivot[1], -m32 + pivot[2]],
    rotation: [outX * 180 / Math.PI, outY * 180 / Math.PI, outZ * 180 / Math.PI],
  };
}

function channelTimes(channel: unknown): number[] {
  return numericChannelEntries(channel).map((entry) => entry.time);
}

export interface PalTorsoBendResult {
  clips: Record<string, BedrockAnimationClip>;
  transformedClips: number;
  transformedBones: number;
  warnings: string[];
}

/**
 * PAL's HumanoidAnimationController applies torso.bend around (0,18,0) to head, both arms,
 * and cape when applyBendToOtherBones is enabled. Bake the same matrix into Bedrock-standard
 * position/rotation tracks; no custom runtime or non-Bedrock channel is emitted.
 */
export function applyPalTorsoBend(
  clips: Record<string, BedrockAnimationClip>,
  onLog?: (line: string) => void,
): PalTorsoBendResult {
  const output: Record<string, BedrockAnimationClip> = {};
  const warnings: string[] = [];
  let transformedClips = 0;
  let transformedBones = 0;
  const topBones: Array<{ name: string; pivot: NumericVector }> = [
    { name: 'head', pivot: [0, 24, 0] },
    { name: 'right_arm', pivot: [5, 22, 0] },
    { name: 'left_arm', pivot: [-5, 22, 0] },
    { name: 'cape', pivot: [0, 24, 2] },
  ];
  for (const [clipId, clip] of Object.entries(clips)) {
    const metadata = readSourceRigMetadata(clip);
    const bendEntry = Object.entries(metadata?.bendTracks ?? {}).find(([bone]) => canonicalPalBoneName(bone) === 'torso');
    if (!metadata || metadata.applyBendToOtherBones !== true || !bendEntry) {
      const reason = !metadata
        ? 'source rig metadata is unavailable'
        : metadata.applyBendToOtherBones !== true
          ? 'applyBendToOtherBones is not enabled'
          : 'no torso bend track was retained';
      warnings.push(`${clipId}: PAL torso bend propagation skipped because ${reason}`);
      output[clipId] = clip;
      continue;
    }
    const bendAnalysis = analyzeChannel('rotation', vectorizeBendValue(bendEntry[1]));
    if (bendAnalysis.value === null || bendAnalysis.problems.some((problem) => problem.kind === 'unsupported')) {
      const warning = `${clipId}: PAL torso.bend uses an unsupported or malformed keyframe expression; top-bone propagation was withheld`;
      warnings.push(warning);
      onLog?.(`[PLAYER-BEND] ${warning}.`);
      output[clipId] = clip;
      continue;
    }
    const bones = { ...(clip.bones ?? {}) };
    const duration = Math.max(0, Number(clip.animation_length ?? 0), ...channelTimes(bendAnalysis.value));
    const times = new Set<number>([0, duration, ...channelTimes(bendAnalysis.value)]);
    for (const bone of Object.values(bones)) {
      for (const channel of ['position', 'rotation', 'scale']) {
        for (const time of channelTimes(bone[channel])) times.add(time);
      }
    }
    for (let time = 0.05; time < duration; time += 0.05) times.add(Number(time.toFixed(3)));
    const orderedTimes = [...times].filter((time) => Number.isFinite(time) && time >= 0 && time <= Math.max(duration, 0.001)).sort((a, b) => a - b);
    let clipChanged = false;
    for (const topBone of topBones) {
      const sourceKey = Object.keys(bones).find((name) => canonicalPalBoneName(name) === topBone.name);
      const sourceTrack = sourceKey ? { ...bones[sourceKey] } : {};
      const positions: Record<string, NumericVector> = {};
      const rotations: Record<string, NumericVector> = {};
      let boneSupported = true;
      for (const time of orderedTimes) {
        const bendVector = sampleVectorChannel(bendAnalysis.value, time, [0, 0, 0]);
        const position = sampleVectorChannel(sourceTrack.position, time, [0, 0, 0]);
        const rotation = sampleVectorChannel(sourceTrack.rotation, time, [0, 0, 0]);
        if (!bendVector || !position || !rotation) {
          boneSupported = false;
          break;
        }
        const bendRadians = bendVector[0] * Math.PI / 180;
        const transformed = Math.abs(bendRadians) < 1e-8
          ? { position, rotation }
          : applyPalBendToBone(position, rotation, topBone.pivot, bendRadians);
        const key = formatSeconds(time);
        positions[key] = transformed.position;
        rotations[key] = transformed.rotation;
      }
      if (!boneSupported) {
        warnings.push(`${clipId}: PAL torso.bend could not be composed with expression-driven ${topBone.name} channels; that bone was left unchanged`);
        continue;
      }
      const targetKey = sourceKey ?? topBone.name;
      bones[targetKey] = { ...sourceTrack, position: positions, rotation: rotations };
      transformedBones += 1;
      clipChanged = true;
    }
    if (clipChanged) transformedClips += 1;
    output[clipId] = clipChanged ? { ...clip, bones } : clip;
    if (clipChanged) onLog?.(`[PLAYER-BEND] ${clipId}: PAL torso bend propagated to ${topBones.length} Bedrock top-bone tracks using source pivots and 20Hz transform sampling.`);
  }
  return { clips: output, transformedClips, transformedBones, warnings };
}


export interface PlayerRootSeparationResult {
  clips: Record<string, BedrockAnimationClip>;
  transformed: number;
  withheldChannels: string[];
}

/**
 * SPA and PAL have different player skeleton contracts. SPA uses BODY as a whole-player root
 * and TORSO as the upper body. PAL uses BODY as the waist pivot and TORSO as the upper-body
 * pivot. Bedrock uses root -> waist -> body, so each source framework needs its own mapping.
 */
export function adaptPlayerSourceBoneHierarchy(
  clips: Record<string, BedrockAnimationClip>,
  profile: PlayerAnimationSourceProfile,
  onLog?: (line: string) => void,
): PlayerRootSeparationResult {
  const output: Record<string, BedrockAnimationClip> = {};
  const withheldChannels: string[] = [];
  let transformed = 0;
  for (const [clipId, clip] of Object.entries(clips)) {
    const bones = { ...(clip.bones ?? {}) };
    const sourceBody = bones.body;
    if (!sourceBody) {
      output[clipId] = clip;
      continue;
    }
    if (profile === 'player-animation-library') {
      if (bones.waist) {
        const warning = `${clipId}: PAL BODY and explicit WAIST tracks collide; neither track is merged without source transform evidence`;
        withheldChannels.push(warning);
        onLog?.(`[PLAYER-HIERARCHY] ${warning}.`);
        output[clipId] = clip;
        continue;
      }
      // PAL's HumanoidAnimationController registers body at (0,12,0) and torso at (0,24,0).
      // These correspond to Bedrock waist and body respectively; preserve every authored channel.
      bones.waist = sourceBody;
      delete bones.body;
      output[clipId] = { ...clip, bones };
      transformed += 1;
      onLog?.(`[PLAYER-HIERARCHY] ${clipId}: PAL BODY pivot mapped to Bedrock waist; TORSO remains mapped to Bedrock body.`);
      continue;
    }
    if (bones.root) {
      const warning = `${clipId}: source BODY root and explicit ROOT tracks collide; body channels are not merged without source transform evidence`;
      withheldChannels.push(warning);
      onLog?.(`[PLAYER-HIERARCHY] ${warning}.`);
      output[clipId] = clip;
      continue;
    }
    const rootTrack = { ...sourceBody };
    const withheld: string[] = [];
    if (rootTrack.rotation !== undefined) { delete rootTrack.rotation; withheld.push('rotation'); }
    if (rootTrack.scale !== undefined) { delete rootTrack.scale; withheld.push('scale'); }
    if (rootTrack.position !== undefined) bones.root = rootTrack;
    delete bones.body;
    output[clipId] = { ...clip, bones };
    transformed += 1;
    if (withheld.length > 0) {
      const warning = `${clipId}: ${profile} BODY-root ${withheld.join('/')} channel(s) withheld until pivot-compensating geometry is available`;
      withheldChannels.push(warning);
      onLog?.(`[PLAYER-HIERARCHY] ${warning}.`);
    } else {
      onLog?.(`[PLAYER-HIERARCHY] ${clipId}: source BODY root translation separated onto Bedrock root; TORSO remains mapped to Bedrock body.`);
    }
  }
  return { clips: output, transformed, withheldChannels };
}

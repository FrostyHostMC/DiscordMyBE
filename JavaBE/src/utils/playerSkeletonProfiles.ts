/**
 * Vanilla player rig contracts sourced from Java 1.21.x PlayerEntityModel/BipedEntityModel
 * and Mojang bedrock-samples humanoid.custom.geo.json + geometry.humanoid.customSlim.
 * Both platforms use 16 model pixels per block. Java player parts are root siblings; Bedrock
 * has root -> waist -> body -> head/arms and root -> legs. Slim changes arm width and Bedrock
 * arm/item pivots, not the semantic bone names.
 */
export type PlayerArmModel = 'classic' | 'slim';
export type PlayerRigPlatform = 'java' | 'bedrock';
export interface PlayerRigBoneProfile {
  name: string;
  parent: string | null;
  pivot: readonly [number, number, number];
  size: readonly [number, number, number] | null;
  role: 'deform' | 'overlay' | 'root' | 'attachment';
}
export interface PlayerSkeletonProfile {
  id: string;
  platform: PlayerRigPlatform;
  armModel: PlayerArmModel;
  coordinateUnit: 'model-pixel';
  bones: readonly PlayerRigBoneProfile[];
}
const java = (armModel: PlayerArmModel): PlayerRigBoneProfile[] => {
  const armWidth = armModel === 'slim' ? 3 : 4;
  return [
    { name: 'root', parent: null, pivot: [0, 0, 0], size: null, role: 'root' },
    { name: 'head', parent: 'root', pivot: [0, 0, 0], size: [8, 8, 8], role: 'deform' },
    { name: 'hat', parent: 'root', pivot: [0, 0, 0], size: [8, 8, 8], role: 'overlay' },
    { name: 'body', parent: 'root', pivot: [0, 0, 0], size: [8, 12, 4], role: 'deform' },
    { name: 'right_arm', parent: 'root', pivot: [-5, 2, 0], size: [armWidth, 12, 4], role: 'deform' },
    { name: 'left_arm', parent: 'root', pivot: [5, 2, 0], size: [armWidth, 12, 4], role: 'deform' },
    { name: 'right_leg', parent: 'root', pivot: [-1.9, 12, 0], size: [4, 12, 4], role: 'deform' },
    { name: 'left_leg', parent: 'root', pivot: [1.9, 12, 0], size: [4, 12, 4], role: 'deform' },
    { name: 'right_sleeve', parent: 'root', pivot: [-5, 2, 0], size: [armWidth, 12, 4], role: 'overlay' },
    { name: 'left_sleeve', parent: 'root', pivot: [5, 2, 0], size: [armWidth, 12, 4], role: 'overlay' },
    { name: 'right_pants', parent: 'root', pivot: [-1.9, 12, 0], size: [4, 12, 4], role: 'overlay' },
    { name: 'left_pants', parent: 'root', pivot: [1.9, 12, 0], size: [4, 12, 4], role: 'overlay' },
    { name: 'jacket', parent: 'root', pivot: [0, 0, 0], size: [8, 12, 4], role: 'overlay' },
    { name: 'ear', parent: 'root', pivot: [0, 0, 0], size: null, role: 'overlay' },
    { name: 'cloak', parent: 'root', pivot: [0, 0, 0], size: null, role: 'overlay' },
  ];
};
const bedrockClassic: PlayerRigBoneProfile[] = [
  { name: 'root', parent: null, pivot: [0, 0, 0], size: null, role: 'root' },
  { name: 'waist', parent: 'root', pivot: [0, 12, 0], size: null, role: 'root' },
  { name: 'body', parent: 'waist', pivot: [0, 24, 0], size: [8, 12, 4], role: 'deform' },
  { name: 'head', parent: 'body', pivot: [0, 24, 0], size: [8, 8, 8], role: 'deform' },
  { name: 'hat', parent: 'head', pivot: [0, 24, 0], size: [8, 8, 8], role: 'overlay' },
  { name: 'leftArm', parent: 'body', pivot: [5, 22, 0], size: [4, 12, 4], role: 'deform' },
  { name: 'leftSleeve', parent: 'leftArm', pivot: [5, 22, 0], size: [4, 12, 4], role: 'overlay' },
  { name: 'leftItem', parent: 'leftArm', pivot: [6, 15, 1], size: null, role: 'attachment' },
  { name: 'rightArm', parent: 'body', pivot: [-5, 22, 0], size: [4, 12, 4], role: 'deform' },
  { name: 'rightSleeve', parent: 'rightArm', pivot: [-5, 22, 0], size: [4, 12, 4], role: 'overlay' },
  { name: 'rightItem', parent: 'rightArm', pivot: [-6, 15, 1], size: null, role: 'attachment' },
  { name: 'leftLeg', parent: 'root', pivot: [1.9, 12, 0], size: [4, 12, 4], role: 'deform' },
  { name: 'leftPants', parent: 'leftLeg', pivot: [1.9, 12, 0], size: [4, 12, 4], role: 'overlay' },
  { name: 'rightLeg', parent: 'root', pivot: [-1.9, 12, 0], size: [4, 12, 4], role: 'deform' },
  { name: 'rightPants', parent: 'rightLeg', pivot: [-1.9, 12, 0], size: [4, 12, 4], role: 'overlay' },
  { name: 'jacket', parent: 'body', pivot: [0, 24, 0], size: [8, 12, 4], role: 'overlay' },
  { name: 'cape', parent: 'body', pivot: [0, 24, -3], size: null, role: 'overlay' },
];
const bedrockSlim = bedrockClassic.map((bone) => {
  if (bone.name === 'leftArm' || bone.name === 'leftSleeve') return { ...bone, pivot: [5, 21.5, 0] as const, size: bone.size ? [3, 12, 4] as const : null };
  if (bone.name === 'rightArm' || bone.name === 'rightSleeve') return { ...bone, pivot: [-5, 21.5, 0] as const, size: bone.size ? [3, 12, 4] as const : null };
  if (bone.name === 'leftItem') return { ...bone, pivot: [6, 14.5, 1] as const };
  if (bone.name === 'rightItem') return { ...bone, pivot: [-6, 14.5, 1] as const };
  return bone;
});
export const PLAYER_SKELETON_PROFILES: Record<PlayerRigPlatform, Record<PlayerArmModel, PlayerSkeletonProfile>> = {
  java: {
    classic: { id: 'java-player-classic-1.21', platform: 'java', armModel: 'classic', coordinateUnit: 'model-pixel', bones: java('classic') },
    slim: { id: 'java-player-slim-1.21', platform: 'java', armModel: 'slim', coordinateUnit: 'model-pixel', bones: java('slim') },
  },
  bedrock: {
    classic: { id: 'bedrock-player-classic-mojang-samples', platform: 'bedrock', armModel: 'classic', coordinateUnit: 'model-pixel', bones: bedrockClassic },
    slim: { id: 'bedrock-player-slim-mojang-samples', platform: 'bedrock', armModel: 'slim', coordinateUnit: 'model-pixel', bones: bedrockSlim },
  },
};
export const BEDROCK_PLAYER_BONE_NAMES = bedrockClassic.map((bone) => bone.name) as readonly string[];
export const JAVA_PLAYER_BONE_NAMES = java('classic').map((bone) => bone.name) as readonly string[];
export function getPlayerSkeletonProfile(platform: PlayerRigPlatform, armModel: PlayerArmModel): PlayerSkeletonProfile {
  return PLAYER_SKELETON_PROFILES[platform][armModel];
}

export interface PlayerRigBoneAudit {
  sourceBone: string;
  javaClassic: string | null;
  javaSlim: string | null;
  bedrockClassic: string | null;
  bedrockSlim: string | null;
  sourceParent?: string | null;
  resolvedTarget: string | null;
  targetParents: Partial<Record<'javaClassic' | 'javaSlim' | 'bedrockClassic' | 'bedrockSlim', string | null>>;
  /** Whether the source parent relationship agrees with the corresponding Bedrock parent. */
  parentRelationship: 'same' | 'different' | 'unmeasured';
  sourceParentOnJavaProfile: string | null;
  bedrockParentForTarget: string | null;
  attachment: boolean;
  status: 'exact' | 'variant-compatible' | 'unmapped';
}

/** Audits each discovered source bone against all four authoritative vanilla player profiles.
 * A name match is not enough: the profile parent and role are returned so callers can detect
 * hierarchy changes and attachment-vs-deform mismatches rather than silently aliasing them.
 */
export function auditPlayerRigBones(
  bones: string[],
  sourceParents: Record<string, string> = {},
  mappedTargets: Record<string, string> = {},
): PlayerRigBoneAudit[] {
  const profiles = {
    javaClassic: getPlayerSkeletonProfile('java', 'classic'),
    javaSlim: getPlayerSkeletonProfile('java', 'slim'),
    bedrockClassic: getPlayerSkeletonProfile('bedrock', 'classic'),
    bedrockSlim: getPlayerSkeletonProfile('bedrock', 'slim'),
  } as const;
  const normalized = (value: string) => normaliseBoneName(value);
  return [...new Set(bones)].map((sourceBone) => {
    const resolvedTarget = mappedTargets[sourceBone] ?? sourceBone;
    const generatedBendSegment = /_bend$/i.test(resolvedTarget);
    const profileTarget = generatedBendSegment ? resolvedTarget.replace(/_bend$/i, '') : resolvedTarget;
    const key = normalized(profileTarget);
    const matches = Object.fromEntries(
      Object.entries(profiles).map(([profileKey, profile]) => {
        const hit = profile.bones.find((bone) => normalized(bone.name) === key);
        // Bend joints are generated by the port's geometry writer, not present in Mojang's
        // unmodified skeleton profile. Their parent is the matching vanilla bone.
        const resolved = hit && generatedBendSegment
          ? { ...hit, name: resolvedTarget, parent: hit.name }
          : hit;
        return [profileKey, resolved ?? null];
      }),
    ) as Record<keyof typeof profiles, PlayerRigBoneProfile | null>;
    const present = Object.values(matches).filter(Boolean).length;
    const roles = Object.values(matches).filter(Boolean).map((bone) => bone!.role);
    const allFour = present === 4;
    const variantCompatible = present > 0 && new Set(roles).size === 1;
    const sourceParent = sourceParents[sourceBone] ?? null;
    const sourceParentProfile = sourceParent
      ? profiles.javaClassic.bones.find((bone) => normalized(bone.name) === normalized(sourceParent)) ?? null
      : null;
    const bedrockTarget = matches.bedrockClassic;
    const parentRelationship: PlayerRigBoneAudit['parentRelationship'] =
      !sourceParent || !sourceParentProfile || !bedrockTarget
        ? 'unmeasured'
        : normalized(sourceParentProfile.parent ?? '') === normalized(bedrockTarget.parent ?? '')
          ? 'same'
          : 'different';
    return {
      sourceBone,
      javaClassic: generatedBendSegment ? null : matches.javaClassic?.name ?? null,
      javaSlim: generatedBendSegment ? null : matches.javaSlim?.name ?? null,
      bedrockClassic: matches.bedrockClassic?.name ?? null,
      bedrockSlim: matches.bedrockSlim?.name ?? null,
      sourceParent,
      resolvedTarget: mappedTargets[sourceBone] ?? null,
      parentRelationship,
      sourceParentOnJavaProfile: sourceParentProfile?.parent ?? null,
      bedrockParentForTarget: bedrockTarget?.parent ?? null,
      targetParents: {
        javaClassic: matches.javaClassic?.parent ?? null,
        javaSlim: matches.javaSlim?.parent ?? null,
        bedrockClassic: matches.bedrockClassic?.parent ?? null,
        bedrockSlim: matches.bedrockSlim?.parent ?? null,
      },
      attachment: roles.includes('attachment'),
      status: generatedBendSegment && allFour
        ? 'variant-compatible'
        : allFour && variantCompatible
          ? 'exact'
          : present > 0 && variantCompatible
            ? 'variant-compatible'
            : 'unmapped',
    };
  });
}
function normaliseBoneName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}
/** Bone names are identical across variants; cube width is the reliable classic/slim discriminator. */
export function detectPlayerArmModelFromGeometry(geometry: unknown): PlayerArmModel | null {
  if (!geometry || typeof geometry !== 'object') return null;
  const doc = geometry as Record<string, unknown>;
  const list = Array.isArray(doc['minecraft:geometry']) ? doc['minecraft:geometry'] as Array<Record<string, unknown>> : [doc];
  const widths: number[] = [];
  for (const candidate of list) {
    const bones = Array.isArray(candidate.bones) ? candidate.bones as Array<Record<string, unknown>> : [];
    for (const bone of bones) {
      const name = normaliseBoneName(String(bone.name ?? ''));
      if (name !== 'leftarm' && name !== 'rightarm') continue;
      const cubes = Array.isArray(bone.cubes) ? bone.cubes as Array<Record<string, unknown>> : [];
      for (const cube of cubes) if (Array.isArray(cube.size) && typeof cube.size[0] === 'number') widths.push(cube.size[0]);
    }
  }
  if (!widths.length) return null;
  const width = widths.sort((a, b) => a - b)[Math.floor(widths.length / 2)];
  if (Math.abs(width - 3) < 0.01) return 'slim';
  if (Math.abs(width - 4) < 0.01) return 'classic';
  return null;
}
export function detectPlayerArmModelFromEvidence(evidence: string[]): PlayerArmModel | null {
  const text = evidence.join('\n').toLowerCase();
  if (/slim|thin_arms|thinarm|alex/.test(text)) return 'slim';
  if (/wide_arms|widearm|steve|classic/.test(text)) return 'classic';
  return null;
}
/** ModelPart pivots are local to each part; this helper converts the Java rig's Y-down pivot frame to Bedrock's geometry frame. */
export function javaPivotToBedrockPivot(pivot: readonly [number, number, number], javaModelHeight = 24): [number, number, number] {
  return [pivot[0], javaModelHeight - pivot[1], pivot[2]];
}

/** Normalize Java ModelPart names and resolve only names present in the vanilla player model. */
export function isVanillaJavaPlayerBone(rawName: string): boolean {
  const key = normaliseBoneName(rawName);
  return JAVA_PLAYER_BONE_NAMES.some((name) => normaliseBoneName(name) === key);
}

/** Check that a proposed target bone exists on the selected Bedrock player geometry. */
export function isBedrockPlayerBone(rawName: string, armModel: PlayerArmModel = 'classic'): boolean {
  return getPlayerSkeletonProfile('bedrock', armModel).bones.some((bone) => bone.name === rawName);
}

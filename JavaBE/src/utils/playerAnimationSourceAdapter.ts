import type { BedrockAnimationClip } from '@/utils/animationTranslator';

export type PlayerAnimationSourceProfile = 'serious-player-animations' | 'player-animation-library';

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

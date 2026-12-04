import type { BedrockAnimationClip } from '@/utils/animationTranslator';

export type PlayerAnimationSourceProfile = 'serious-player-animations' | 'player-animation-library';

export interface PlayerRootSeparationResult {
  clips: Record<string, BedrockAnimationClip>;
  transformed: number;
  withheldChannels: string[];
}

/**
 * SPA and PAL's native player rig use BODY for the whole-player root and TORSO for the upper body.
 * Bedrock instead uses root -> waist -> body. Keep root translation separate from the torso pose.
 * Root rotation/scale need pivot compensation and are withheld rather than copied to a mismatched pivot.
 */
export function separatePlayerRootTracks(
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
    if (!sourceBody || bones.root) {
      output[clipId] = clip;
      if (sourceBody && bones.root) {
        const warning = `${clipId}: source BODY root and explicit ROOT tracks collide; body channels are not merged without source transform evidence`;
        withheldChannels.push(warning);
        onLog?.(`[PLAYER-HIERARCHY] ${warning}.`);
      }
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

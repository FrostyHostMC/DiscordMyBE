import { SOURCE_RIG_METADATA, type BedrockAnimationClip } from '@/utils/animationTranslator';
import type { PlayerClipTrigger } from '@/utils/playerAnimationTriggers';
import type { PlayerModEvidence } from '@/utils/playerModEvidence';
import type { PlayerOwnerDecision } from '@/utils/playerRigClassifier';
import { planOffhandPlayback } from '@/utils/playerOffhandResolver';
import { planViewModels } from '@/utils/playerViewModelMapper';
import { injectPlayerRigBones, type GeometryCandidate } from '@/utils/playerBoneInjector';

/**
 * Automated player animation port.
 *
 * Composes the player-specific stages that a Java player animation mod needs and that the
 * generic animation importer cannot know about:
 *
 *  1. rig discrimination is reported per clip owner (class evidence vs rig-shape evidence);
 *  2. every clip's real scope (arms / body / legs) is decided from the bones it animates, so the
 *     first-person hand tracks and the third-person body tracks are known instead of guessed;
 *  3. custom source bones that cannot be matched to the vanilla player skeleton are reported
 *     and withheld; an unverified source model never replaces the player's skin geometry;
 *  4. off-hand / dual-wield clips are wired to a behaviour-pack script only when source evidence
 *     identifies the off-hand slot, which Molang cannot query.
 *
 * Nothing here invents gameplay: every emitted file is derived from the source clips or from a
 * model the archive really ships.
 */

export interface PlayerAnimationPortReport {
  owners: PlayerOwnerDecision[];
  clipsInspected: number;
  armClips: string[];
  bodyClips: string[];
  legOnlyClips: string[];
  firstPersonTaggedClips: string[];
  perspectiveConflicts: string[];
  firstPersonEvidence: string[];
  dualWieldDetected: boolean;
  offhandEvidence: string[];
  offhandClips: string[];
  mainhandClips: string[];
  injectedBones: string[];
  injectedGeometryIdentifier: string | null;
  injectedSlimGeometryIdentifier: string | null;
  gatedClips: number;
  scriptActions: number;
  runtimeTriggerActions: number;
  notes: string[];
  summary: string;
}

export interface PlayerAnimationPortResult {
  files: Record<string, string>;
  scriptCode: string;
  geometryIdentifier: string | null;
  slimGeometryIdentifier: string | null;
  report: PlayerAnimationPortReport;
}

function buildRuntimeTriggerScript(
  triggers: PlayerClipTrigger[],
  clips: Record<string, BedrockAnimationClip>,
): { script: string; actions: number; notes: string[] } {
  const actions = triggers
    .filter((trigger) => trigger.scriptDriven && trigger.runtimeEvent && trigger.runtimeTrigger)
    .map((trigger) => {
      const length = Number(clips[trigger.clipId]?.animation_length ?? 0);
      return {
        eventName: trigger.runtimeEvent as string,
        clipId: trigger.clipId,
        blendOutTime: Number.isFinite(length) && length > 0
          ? Math.round(Math.min(0.25, Math.max(0.05, length * 0.1)) * 1000) / 1000
          : 0.15,
      };
    });
  if (actions.length === 0) return { script: '', actions: 0, notes: [] };
  const notes = actions.map((action) =>
    `${action.clipId} replays from world.afterEvents.${action.eventName} after bytecode-confirmed Java trigger evidence`,
  );
  const script = `
// Bytecode-proven Java player animation runtime triggers.
// Use a unique import binding so this can safely merge with other generated script modules.
import { world as javabeRuntimeWorld } from '@minecraft/server';
// Event-to-entity bindings follow the current @minecraft/server after-event contracts.
const PORTED_JAVA_RUNTIME_ACTIONS = ${JSON.stringify(actions, null, 2)};
const PORTED_JAVA_RUNTIME_ENTITY = {
  entityHurt: (event) => event.hurtEntity,
  entityHitEntity: (event) => event.damagingEntity,
  playerSwingStart: (event) => event.player,
  itemUse: (event) => event.source,
  playerEmote: (event) => event.player,
};
const PORTED_JAVA_RUNTIME_GROUPS = PORTED_JAVA_RUNTIME_ACTIONS.reduce((groups, action) => {
  (groups[action.eventName] ??= []).push(action);
  return groups;
}, {});
for (const [eventName, eventActions] of Object.entries(PORTED_JAVA_RUNTIME_GROUPS)) {
  const signal = javabeRuntimeWorld.afterEvents[eventName];
  if (!signal || typeof signal.subscribe !== 'function') {
    console.warn('[AIPPY-ANIM] Runtime trigger event unavailable: ' + eventName);
    continue;
  }
  signal.subscribe((event) => {
    const player = PORTED_JAVA_RUNTIME_ENTITY[eventName]?.(event);
    if (!player || player.typeId !== 'minecraft:player' || typeof player.playAnimation !== 'function') return;
    if (eventName === 'playerSwingStart' && event.swingSource && event.swingSource !== 'Attack') return;
    for (const action of eventActions) {
      try {
        player.playAnimation(action.clipId, {
          blendOutTime: action.blendOutTime,
          stopExpression: 'query.any_animation_finished',
        });
        console.info('[AIPPY-ANIM] Java runtime trigger ' + eventName + ' -> ' + action.clipId);
      } catch (error) {
        console.warn('[AIPPY-ANIM] Java runtime trigger FAILED for ' + action.clipId + ': ' + (error instanceof Error ? error.message : String(error)));
      }
    }
  });
}
`;
  return { script, actions: actions.length, notes };
}

export function collectPlayerAnimationCustomBones(
  clips: Record<string, BedrockAnimationClip>,
  sourceBoneToPlayerBone: Record<string, string> = {},
): { bones: Array<Record<string, unknown>>; warnings: string[] } {
  const definitions = new Map<string, Record<string, unknown>>();
  const conflicted = new Set<string>();
  const warnings: string[] = [];
  for (const clip of Object.values(clips)) {
    const metadata = clip[SOURCE_RIG_METADATA];
    if (!metadata) continue;
    for (const [name, definition] of Object.entries(metadata.modelBones)) {
      const sourceParent = metadata.parents[name];
      if (!sourceParent) {
        warnings.push(`PAL custom pivot "${name}" has no parent entry and is withheld rather than injected as an inactive orphan`);
        continue;
      }
      if (conflicted.has(name)) continue;
      const candidate = {
        name,
        pivot: definition.pivot,
        parent: sourceBoneToPlayerBone[sourceParent] ?? sourceParent,
      };
      const previous = definitions.get(name);
      if (previous && JSON.stringify(previous) !== JSON.stringify(candidate)) {
        definitions.delete(name);
        conflicted.add(name);
        warnings.push(`PAL custom pivot "${name}" has conflicting pivot/parent declarations across clips and is withheld`);
      } else if (!previous) {
        definitions.set(name, candidate);
      }
    }
  }
  return { bones: [...definitions.values()], warnings };
}

export function buildPlayerAnimationPort(options: {
  modId: string;
  clips: Record<string, BedrockAnimationClip>;
  triggers: PlayerClipTrigger[];
  decisions: PlayerOwnerDecision[];
  evidence: PlayerModEvidence;
  geometryCandidates?: GeometryCandidate[];
  sourceBoneToPlayerBone?: Record<string, string>;
  onLog?: (line: string) => void;
}): PlayerAnimationPortResult {
  const log = (line: string) => options.onLog?.(line);
  const viewModels = planViewModels(options.clips, options.evidence);
  const offhand = planOffhandPlayback({ clips: options.clips, evidence: options.evidence });
  const clipBones = [...new Set(Object.values(options.clips).flatMap((clip) => Object.keys(clip.bones ?? {})))];
  const bendBones = clipBones.filter((bone) => /_bend$/i.test(bone));
  const customPivots = collectPlayerAnimationCustomBones(options.clips, options.sourceBoneToPlayerBone);
  const rigInjection = injectPlayerRigBones({
    candidates: options.geometryCandidates ?? [],
    clipBones,
    bendBones,
    needsWaistParenting: clipBones.includes('waist'),
    customBones: customPivots.bones as any[],
    modId: options.modId,
  });
  const gatedClips = options.triggers.filter((trigger) => Boolean(trigger.condition) || trigger.scriptDriven).length;
  const runtimeTriggers = buildRuntimeTriggerScript(options.triggers, options.clips);

  for (const note of viewModels.notes) log(`[PLAYER-VIEW] ${note}`);
  if (viewModels.perspectiveConflicts.length > 0) {
    log(`[PLAYER-VIEW] Perspective check: ${viewModels.perspectiveConflicts.slice(0, 4).join(' | ')}.`);
  }
  for (const note of offhand.notes) log(`[PLAYER-OFFHAND] ${note}`);
  for (const warning of customPivots.warnings) log(`[PLAYER-PIVOT] ${warning}.`);

  const scriptActions = (offhand.script ? 2 : 0) + runtimeTriggers.actions;
  const notes = [...viewModels.notes, ...offhand.notes, rigInjection.note, ...runtimeTriggers.notes, ...customPivots.warnings];
  const summary = [
    `${Object.keys(options.clips).length} player clip(s) inspected; ${viewModels.armClips.length} arm-only clip(s) (first-person only with explicit safe view-model evidence), ${viewModels.bodyClips.length} body track(s)`,
    `${gatedClips} clip(s) carry a translated trigger`,
    'all emitted player tracks are retargeted onto the native Bedrock player skeleton; unsupported custom joints are explicitly approximated or reported',
    offhand.offhandClips.length > 0
      ? `${offhand.offhandClips.length} off-hand clip(s) wired to the behaviour pack`
      : 'no off-hand clip found',
    runtimeTriggers.actions > 0
      ? `${runtimeTriggers.actions} bytecode-backed runtime trigger(s) wired to Bedrock after-events`
      : 'no unambiguous bytecode-backed one-shot runtime triggers found',
  ].join('; ');

  return {
    files: rigInjection.files,
    scriptCode: [offhand.script, runtimeTriggers.script].filter(Boolean).join('\\n\\n'),
    geometryIdentifier: rigInjection.geometryIdentifier,
    slimGeometryIdentifier: rigInjection.slimGeometryIdentifier,
    report: {
      owners: options.decisions,
      clipsInspected: Object.keys(options.clips).length,
      armClips: viewModels.armClips,
      bodyClips: viewModels.bodyClips,
      legOnlyClips: viewModels.legOnlyClips,
      firstPersonTaggedClips: viewModels.firstPersonTaggedClips,
      perspectiveConflicts: viewModels.perspectiveConflicts,
      firstPersonEvidence: viewModels.firstPersonEvidence,
      dualWieldDetected: offhand.dualWieldDetected,
      offhandEvidence: offhand.evidence,
      offhandClips: offhand.offhandClips,
      mainhandClips: offhand.mainhandClips,
      injectedBones: rigInjection.injectedBones,
      injectedGeometryIdentifier: rigInjection.geometryIdentifier,
      injectedSlimGeometryIdentifier: rigInjection.slimGeometryIdentifier,
      gatedClips,
      scriptActions,
      runtimeTriggerActions: runtimeTriggers.actions,
      notes,
      summary,
    },
  };
}
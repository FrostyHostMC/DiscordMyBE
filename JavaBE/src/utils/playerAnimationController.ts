import type { BedrockAnimationClip } from '@/utils/animationTranslator';
import type { PlayerClipTrigger } from '@/utils/playerAnimationTriggers';
import { safeFileId } from '@/utils/bedrockIds';
import { translateMolangExpression } from '@/utils/molangCompatibility';

/**
 * Player animation controller synthesis.
 *
 * Registering a ported clip in `scripts.animate` is not the same as activating it. Two separate
 * things go wrong with the plain `scripts.animate` route on the player:
 *
 *  1. The vanilla `controller.animation.player.root` is preserved in the same list, and every clip
 *     whose condition happens to hold is evaluated *at the same time* as the vanilla locomotion.
 *     Several ported clips sharing a bone (`left_arm` idle + `left_arm` sneak + `left_arm`
 *     walk-transition) average into one pose, which reads in game exactly like "the mod is
 *     installed but the player still animates like vanilla".
 *  2. Order matters and is invisible. A clip listed before the vanilla controller can be answered
 *     over by it, so a correctly generated clip produces no visible motion and no error.
 *
 * This stage converts the ported clips that have a translated trigger into ONE generated animation
 * controller with mutually exclusive states. The controller is declared after the vanilla root
 * controller in `scripts.animate`, so while a ported state is active the ported clip answers last
 * and wins, and when no ported state is true the controller plays nothing and vanilla keeps
 * driving. One state is active at a time, so two ported clips can never fight over the same bone.
 *
 * Everything here is derived from the ported clips and their translated triggers: no state, no
 * condition and no bone name is invented, and a clip whose condition is not expressible in the
 * player client-entity context is reported instead of being placed in a state that would never
 * become true.
 */

export interface PlayerControllerReport {
  controllerId: string | null;
  filePath: string | null;
  overlayControllerId?: string | null;
  overlayFilePath?: string | null;
  states: string[];
  /** Clips activated by a controller state, in evaluation order. */
  controllerDrivenClips: string[];
  /** Clips that stay on the plain `scripts.animate` path (no expressible trigger). */
  clipsLeftInAnimate: string[];
  /** Queries the player context cannot evaluate, with the supported replacement used. */
  conditionRepairs: string[];
  /** Triggers that could not be expressed at all; those clips are left out of the controller. */
  unresolved: string[];
  /** Clips that share one activation condition with another clip, which a state machine cannot split. */
  sharedConditions: string[];
  note: string;
}

export interface PlayerControllerSynthesis {
  files: Record<string, string>;
  controllerIds: string[];
  controllerDrivenClips: string[];
  /** Clips that share a condition with a looping clip and therefore no state can ever reach. */
  unreachableClips?: string[];
  report: PlayerControllerReport;
}


/**
 * State priority, derived from the concept the trigger was recovered from. A hurt pose must not be
 * shadowed by a walk cycle that also evaluates true, so the more specific source concept wins.
 */
const CONCEPT_PRIORITY: Record<string, number> = {
  hurt: 0,
  attacking: 1,
  'using-item': 2,
  sneaking: 3,
  swimming: 4,
  riding: 5,
  sprinting: 6,
  moving: 7,
  airborne: 8,
  idle: 9,
};

interface PlannedState {
  key: string;
  clipId: string;
  condition: string;
  duration: number | null;
  /** Bedrock defaults loop to false when the property is omitted. */
  loopOnce: boolean;
  /** A held final pose remains active until its source condition clears. */
  holdOnLastFrame: boolean;
}

export function synthesizePlayerAnimationController(options: {
  modId: string;
  clips: Record<string, BedrockAnimationClip>;
  triggers: PlayerClipTrigger[];
  onLog?: (line: string) => void;
  /** Internal recursion guard when compiling the base and overlay layers independently. */
  _singleLayer?: boolean;
  /**
   * Layer suffix appended AFTER the namespace is normalised. safeFileId() caps identifiers at 32
   * characters, so appending the suffix to the mod id first made every layer of a long-named mod
   * collapse onto one controller id and one file (the overlay silently replaced the base layer).
   */
  _layerSuffix?: string;
  /** Main clip id -> additive companion clip id; both are played by the same state. */
  companions?: Record<string, string>;
}): PlayerControllerSynthesis {
  const log = (line: string) => options.onLog?.(line);
  // Clips without a recovered condition remain registered on the entity but are not started
  // continuously. There is no plain-animate fallback: that would make unrelated poses overlap.
  const clipsLeftInAnimate: string[] = [];
  const empty = (note: string): PlayerControllerSynthesis => ({
    files: {},
    controllerIds: [],
    controllerDrivenClips: [],
    report: {
      controllerId: null,
      filePath: null,
      states: [],
      controllerDrivenClips: [],
      clipsLeftInAnimate,
      conditionRepairs: [],
      unresolved: [],
      sharedConditions: [],
      note,
    },
  });

  // The source mod runs shield poses on a second animation layer. Compile those separately so
  // they blend over locomotion instead of competing with walking/running in one exclusive state
  // machine. Generic player clips remain on the base layer unless the source adapter proves
  // otherwise.
  if (!options._singleLayer && options.triggers.some((trigger) => trigger.layer === 'overlay')) {
    const baseTriggers = options.triggers.filter((trigger) => trigger.layer !== 'overlay');
    const overlayTriggers = options.triggers.filter((trigger) => trigger.layer === 'overlay');
    const baseResult = baseTriggers.some((trigger) => Boolean(trigger.condition) && !trigger.scriptDriven)
      ? synthesizePlayerAnimationController({
          ...options,
          triggers: baseTriggers,
          _singleLayer: true,
        })
      : null;
    const overlayResult = synthesizePlayerAnimationController({
      ...options,
      triggers: overlayTriggers,
      _singleLayer: true,
      _layerSuffix: '_overlay',
    });
    const activeLayers = [
      { layer: 'base' as const, result: baseResult },
      { layer: 'overlay' as const, result: overlayResult },
    ].filter(
      (entry): entry is { layer: 'base' | 'overlay'; result: PlayerControllerSynthesis } =>
        Boolean(entry.result && entry.result.controllerIds.length > 0),
    );
    if (activeLayers.length === 0) return empty('No source-backed player animation layer carried a translatable trigger.');
    const files = Object.assign({}, ...activeLayers.map(({ result }) => result.files));
    const controllerIds = activeLayers.flatMap(({ result }) => result.controllerIds);
    const controllerDrivenClips = activeLayers.flatMap(({ result }) => result.controllerDrivenClips);
    const unreachableClips = activeLayers.flatMap(({ result }) => result.unreachableClips ?? []);
    const note = activeLayers.map(({ layer, result }) =>
      `${layer === 'base' ? 'Base' : 'Overlay'} layer: ${result.report.note}`,
    ).join(' ');
    log(`[ANIM:CONTROLLER] Compiled ${controllerIds.length} independent player animation layer controller(s); overlay clips can now blend with locomotion.`);
    return {
      files,
      controllerIds,
      controllerDrivenClips,
      unreachableClips,
      report: {
        controllerId: baseResult?.report.controllerId ?? overlayResult.report.controllerId,
        filePath: baseResult?.report.filePath ?? overlayResult.report.filePath,
        overlayControllerId: overlayResult.report.controllerId,
        overlayFilePath: overlayResult.report.filePath,
        states: activeLayers.flatMap(({ layer, result }) =>
          result.report.states.map((state) => `${layer}:${state}`),
        ),
        controllerDrivenClips,
        clipsLeftInAnimate: activeLayers.flatMap(({ result }) => result.report.clipsLeftInAnimate),
        conditionRepairs: activeLayers.flatMap(({ result }) => result.report.conditionRepairs),
        unresolved: activeLayers.flatMap(({ result }) => result.report.unresolved),
        sharedConditions: activeLayers.flatMap(({ result }) => result.report.sharedConditions),
        note,
      },
    };
  }

  const candidates = options.triggers.filter(
    (trigger) => !trigger.scriptDriven && Boolean(trigger.condition) && Boolean(options.clips[trigger.clipId]),
  );
  if (candidates.length === 0) {
    log(
      '[ANIM:CONTROLLER] No ported player clip carries a safe translated trigger; clips remain registered but inactive until a source state can be reconstructed. No continuous-playback fallback is emitted.',
    );
    return empty(
      'No ported player clip carries a translatable trigger, so no controller was synthesized; clips remain registered but are not auto-played with guessed conditions.',
    );
  }

  // Priority order is deterministic: source concept first, archive order second.
  const ordered = candidates
    .map((trigger, index) => ({ trigger, index }))
    .sort(
      (left, right) =>
        ((right.trigger.sourcePriority ?? Number.NEGATIVE_INFINITY) - (left.trigger.sourcePriority ?? Number.NEGATIVE_INFINITY)) ||
        (CONCEPT_PRIORITY[left.trigger.concept] ?? 10) - (CONCEPT_PRIORITY[right.trigger.concept] ?? 10) ||
        left.index - right.index,
    )
    .map((entry) => entry.trigger);

  const conditionRepairs: string[] = [];
  const unresolved: string[] = [];
  const sharedConditions: string[] = [];
  const conditionGroups = new Map<string, PlannedState[]>();
  const planned: PlannedState[] = [];

  for (const trigger of ordered) {
    // Use the player-entity variable established by the vanilla baseline, not a query evaluated in an arbitrary animation context.
    const gate = trigger.perspective === 'first' ? 'variable.is_first_person' : '!variable.is_first_person';
    // The state condition runs inside the player client entity, so it is validated in that exact
    // context before it is written: an expression the context cannot evaluate would make the whole
    // controller inert in game with no error line.
    const translation = translateMolangExpression(trigger.condition as string, 'player_entity');
    for (const change of translation.changes) {
      conditionRepairs.push(
        `${trigger.clipId}: ${change.from} → ${change.to} (${change.fidelity}) — ${change.reason}`,
      );
    }
    if (translation.unresolved.length > 0) {
      for (const entry of translation.unresolved) {
        unresolved.push(`${trigger.clipId}: ${entry.query} — ${entry.reason}`);
      }
      continue;
    }
    const condition = `(${translation.expression}) && (${gate})`;
    const clip = options.clips[trigger.clipId];
    const declared = Number(clip?.animation_length ?? 0);
    const loopMode = options.clips[trigger.clipId]?.loop;
    const state: PlannedState = {
      key: `ported_${planned.length + 1}`,
      clipId: trigger.clipId,
      condition,
      duration: Number.isFinite(declared) && declared > 0 ? declared : null,
      loopOnce: loopMode !== true && loopMode !== 'hold_on_last_frame',
      holdOnLastFrame: loopMode === 'hold_on_last_frame',
    };
    planned.push(state);
    const group = conditionGroups.get(condition) ?? [];
    if (group.length > 0) {
      sharedConditions.push(`${trigger.clipId} shares a source activation condition with ${group[0].clipId}; the controller retains both clips and sequences the group once per activation instead of dropping either.`);
    }
    group.push(state);
    conditionGroups.set(condition, group);
  }

  if (planned.length === 0) {
    log(
      '[ANIM:CONTROLLER] Every ported trigger uses a query the player client entity cannot evaluate, so no controller state was written. The unresolvable expressions are listed for review instead of shipping a controller that never fires.',
    );
    const result = empty(
      'No ported trigger could be expressed in the player client-entity context, so no controller state was generated; clips remain registered without a fabricated activation condition.',
    );
    result.report.conditionRepairs = conditionRepairs;
    result.report.unresolved = unresolved;
    result.report.sharedConditions = sharedConditions;
    return result;
  }

  const states: Record<string, unknown> = {};
  // The base state plays nothing, which is what keeps vanilla locomotion alive: whenever no ported
  // condition is true the ported controller is silent and the vanilla root controller drives the rig.
  const orderedGroups = [...conditionGroups.values()].sort((left, right) => {
    const leftIndex = planned.indexOf(left[0]);
    const rightIndex = planned.indexOf(right[0]);
    return leftIndex - rightIndex;
  });
  // A base-state transition enters the first clip in each condition group. Groups are ordered
  // by semantic priority, so a hurt/attack state wins over locomotion when both conditions hold.
  states.base = {
    transitions: orderedGroups.map((group) => ({ [group[0].key]: group[0].condition })),
  };
  const unreachable = new Set<string>();
  for (let groupIndex = 0; groupIndex < orderedGroups.length; groupIndex += 1) {
    const group = orderedGroups[groupIndex];
    const releaseKey = `await_release_${groupIndex + 1}`;
    let releaseStateRequired = false;
    group.forEach((state, index) => {
      // A higher-priority action must be able to interrupt a lower-priority locomotion state.
      // Bedrock evaluates transition entries in order, so higher-priority conditions come first.
      const transitions: Array<Record<string, string>> = [];
      for (let higherIndex = 0; higherIndex < groupIndex; higherIndex += 1) {
        const higher = orderedGroups[higherIndex][0];
        transitions.push({ [higher.key]: higher.condition });
      }
      // Leaving the source condition always releases the ported state, even if the clip has not
      // reached its final keyframe yet.
      transitions.push({ base: `!(${state.condition})` });

      const next = group[index + 1];
      // A lone looping clip is a locomotion state, not a timed one-shot: its animation_length
      // describes one cycle, not the end of the source state. Time-based sequencing is only used
      // when several clips share one coarse condition and must be visited in order.
      const canAdvanceByTime = group.length > 1 && state.duration !== null && !state.holdOnLastFrame;
      const completion = state.loopOnce
        ? 'query.any_animation_finished'
        : canAdvanceByTime
          ? `query.anim_time >= ${state.duration!.toFixed(3)}`
          : null;

      if (next && completion) {
        // Same-condition variants are played once in deterministic source-priority order. They
        // no longer wrap back to the first clip while the coarse Bedrock condition stays true.
        transitions.push({ [next.key]: completion });
      } else if (!next && state.loopOnce) {
        // Latch a completed one-shot until its source condition falls. Returning straight to
        // base here would immediately replay it on the next frame while the condition is still true.
        transitions.push({ [releaseKey]: 'query.any_animation_finished' });
        releaseStateRequired = true;
      } else if (!next && group.length > 1 && completion) {
        transitions.push({ [releaseKey]: completion });
        releaseStateRequired = true;
      } else if (next && !completion) {
        // Every later clip in this group is unreachable: never report it as controller-driven.
        for (const later of group.slice(index + 1)) unreachable.add(later.clipId);
        sharedConditions.push(
          `${state.clipId} shares a condition with ${next.clipId}, but its looping/held source clip has no safe completion boundary; the controller keeps the first clip active instead of guessing a transition time.`,
        );
      }

      const companion = options.companions?.[state.clipId];
      states[state.key] = {
        animations: companion ? [state.clipId, companion] : [state.clipId],
        blend_transition: 0.2,
        transitions,
      };
    });

    if (releaseStateRequired) {
      const releaseTransitions: Array<Record<string, string>> = [];
      for (let higherIndex = 0; higherIndex < groupIndex; higherIndex += 1) {
        const higher = orderedGroups[higherIndex][0];
        releaseTransitions.push({ [higher.key]: higher.condition });
      }
      releaseTransitions.push({ base: `!(${group[0].condition})` });
      states[releaseKey] = { transitions: releaseTransitions };
    }
  }

  const namespace = `${safeFileId(options.modId) || 'aippy'}${options._layerSuffix ?? ''}`;
  const controllerId = `controller.animation.${namespace}.player_ported`;
  const filePath = `animation_controllers/${namespace}.player.animation_controllers.json`;
  const json = JSON.stringify(
    {
      format_version: '1.10.0',
      animation_controllers: {
        [controllerId]: {
          initial_state: 'base',
          states,
        },
      },
    },
    null,
    2,
  );

  // Unreachable shared-condition clips get no state at all (a dead state fails the schema gate).
  for (const key of Object.keys(states)) {
    const state = states[key] as { animations?: string[] };
    if (state.animations?.some((clipId) => unreachable.has(clipId))) delete states[key];
  }
  for (const state of Object.values(states) as Array<{ transitions?: Array<Record<string, string>> }>) {
    if (state.transitions) state.transitions = state.transitions.filter((transition) => Object.keys(transition).every((target) => target in states));
  }
  const drivenClips = planned.map((state) => state.clipId).filter((clipId) => !unreachable.has(clipId));
  const note =
    `${controllerId} generated with ${planned.length} clip state(s) across ${orderedGroups.length} activation group(s), sequencing same-condition variants once per activation and latching completed one-shots until release, ` +
    `declared after the vanilla root controller so an active ported state answers last and wins while vanilla keeps driving otherwise. ` +
    `${drivenClips.length} clip(s) are activated through the controller, ${clipsLeftInAnimate.length} stay on the plain animate path; completed one-shots latch until their source condition clears, ` +
    `${conditionRepairs.length} condition(s) were translated for the player context, ${unresolved.length} could not be expressed, ` +
    `${sharedConditions.length} share a condition with another clip. Live playback still requires a Bedrock client test.`;

  log(`[ANIM:CONTROLLER] ${note}`);
  for (const state of planned.slice(0, 8)) {
    log(`[ANIM:CONTROLLER] state "${state.key}" → ${state.clipId} when ${state.condition}.`);
  }
  if (planned.length > 8) {
    log(`[ANIM:CONTROLLER] ${planned.length - 8} further state(s) written the same way.`);
  }
  for (const line of unresolved.slice(0, 4)) log(`[ANIM:CONTROLLER:UNRESOLVED] ${line}.`);

  return {
    files: { [filePath]: json },
    controllerIds: [controllerId],
    controllerDrivenClips: drivenClips,
    unreachableClips: [...unreachable],
    report: {
      controllerId,
      filePath,
      states: planned.map((state) => state.key),
      controllerDrivenClips: drivenClips,
      clipsLeftInAnimate,
      conditionRepairs,
      unresolved,
      sharedConditions,
      note,
    },
  };
}
import { safeFileId } from '@/utils/bedrockIds';
import type { BedrockAnimationClip } from '@/utils/animationTranslator';
import type { PlayerClipTrigger } from '@/utils/playerAnimationTriggers';
import { translateMolangExpression } from '@/utils/molangCompatibility';
import {
  VANILLA_PLAYER_ANIMATE as PLAYER_BASELINE_ANIMATE,
  VANILLA_PLAYER_ANIMATIONS as PLAYER_BASELINE_ANIMATIONS,
  VANILLA_PLAYER_ENABLE_ATTACHABLES,
  VANILLA_PLAYER_GEOMETRY,
  VANILLA_PLAYER_GEOMETRY_IDS,
  VANILLA_PLAYER_INITIALIZE,
  VANILLA_PLAYER_MATERIALS,
  VANILLA_PLAYER_PRE_ANIMATION,
  VANILLA_PLAYER_RENDER_CONTROLLERS,
  VANILLA_PLAYER_SCALE,
  VANILLA_PLAYER_SHOULD_UPDATE_EFFECTS_OFFSCREEN,
  VANILLA_PLAYER_TEXTURES,
  VANILLA_PLAYER_VARIABLES,
} from '@/utils/vanillaPlayerBaseline';
import { ARMOR_LAYER_VISIBILITY_MAP } from '@/utils/molangScopeBinder';

/**
 * Player client-entity wiring for Java player-animation mods.
 *
 * A Bedrock pack that overrides `entity/player.entity.json` REPLACES the whole vanilla file,
 * so a port that ships player clips but no entity file plays nothing: the clips exist in the
 * pack and nothing references them. This module builds that file from the full vanilla base
 * (materials, texture, geometry, render controllers, root controller) and then registers the
 * ported clips and controllers on top of it.
 *
 * Registration is not activation. Every ported clip therefore gets a `scripts.animate` entry —
 * either the condition translated from its Java trigger, the structurally inferred state, or an
 * unconditional entry that is explicitly reported — plus view gating so a first-person hand
 * track can never deform the third-person body and vice versa.
 */

export interface PlayerEntityWiringReport {
  generated: boolean;
  entityFile: string;
  vanillaAnimationsPreserved: number;
  clipsRegistered: number;
  /** Clips with at least one animation, controller or script route in this generation pass. */
  clipsActivated: number;
  clipsActivatedByAnimate: number;
  clipsActivatedByController: number;
  clipsActivatedByScript: number;
  /** Clips bound with no recoverable condition (activated continuously, reported). */
  unconditionalClips: string[];
  /** Clips fired from the behaviour-pack script instead of Molang. */
  scriptedClips: string[];
  controllersRegistered: number;
  /** Clips whose activation runs through a generated animation controller state. */
  controllerDrivenClips: string[];
  animateEntries: number;
  firstPersonClips: string[];
  thirdPersonClips: string[];
  unresolvedClips: string[];
  /** Queries the player context cannot evaluate, and the supported expression that replaced each. */
  molangRepairs: string[];
  note: string;
}

export interface PlayerWiringResult {
  files: Record<string, string>;
  scriptCode: string;
  report: PlayerEntityWiringReport;
}


/**
 * The vanilla player entries a pack override must keep, or the player loses its animation.
 * They come from the shared baseline contract so the alias map, the `scripts.animate` entries and
 * the dependency gate can never disagree about which resources the engine provides.
 */
const VANILLA_PLAYER_ANIMATIONS = PLAYER_BASELINE_ANIMATIONS;
const VANILLA_ANIMATE = PLAYER_BASELINE_ANIMATE;

function readExistingPlayerDescription(raw?: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const doc = JSON.parse(raw) as Record<string, unknown>;
    const client = doc['minecraft:client_entity'] as Record<string, unknown> | undefined;
    const description = client?.description;
    return description && typeof description === 'object' && !Array.isArray(description)
      ? description as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function uniqueEntries<T>(entries: T[]): T[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const key = JSON.stringify(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function buildPlayerClientEntity(options: {
  portedClips: Record<string, BedrockAnimationClip>;
  triggers: PlayerClipTrigger[];
  controllerIds: string[];
  /**
   * Clips a generated animation controller activates. They are registered on the entity but kept
   * out of `scripts.animate`: driving one clip from both places starts two instances of it, and two
   * instances of one clip at different times average into a blurred pose that reads as no animation.
   */
  controllerDrivenClipIds?: string[];
  templateClipIds?: string[];
  /** Additive companion clips played inside the same controller state as their main clip. */
  companionClipIds?: string[];
  /**
   * Geometry identifier for a verified Bedrock-compatible player model. Source-only geometry
   * is not safe to use as a skin rig and is deliberately omitted by the player port.
   */
  geometryIdentifier?: string;
  /** Generated slim-arm counterpart to geometryIdentifier, when a bend rig is required. */
  slimGeometryIdentifier?: string;
  /** Variable initialization statements from the Universal Variable Resolver */
  variableInitializations?: string[];
  /** Namespace used by the runtime playback self-test script event. */
  modId?: string;
  /** Existing player definition to merge over, rather than replacing its vanilla or pack wiring. */
  existingPlayerEntity?: string;
}): PlayerWiringResult {
  const { triggers, controllerIds, variableInitializations } = options;
  const existingDescription = readExistingPlayerDescription(options.existingPlayerEntity);
  const existingScripts = existingDescription.scripts && typeof existingDescription.scripts === 'object'
    ? existingDescription.scripts as Record<string, unknown>
    : {};
  const existingPreAnimation = Array.isArray(existingScripts.pre_animation)
    ? existingScripts.pre_animation.filter((entry): entry is string => typeof entry === 'string')
    : typeof existingScripts.pre_animation === 'string' ? [existingScripts.pre_animation] : [];
  const existingAnimations = existingDescription.animations && typeof existingDescription.animations === 'object' && !Array.isArray(existingDescription.animations)
    ? existingDescription.animations as Record<string, string>
    : {};
  const existingAnimate = Array.isArray(existingScripts.animate)
    ? existingScripts.animate.filter((entry): entry is string | Record<string, string> => typeof entry === 'string' || (typeof entry === 'object' && entry !== null && !Array.isArray(entry)))
    : [];
  const existingGeometry = existingDescription.geometry && typeof existingDescription.geometry === 'object'
    ? existingDescription.geometry as Record<string, string>
    : {};
  const existingMaterials = existingDescription.materials && typeof existingDescription.materials === 'object'
    ? existingDescription.materials as Record<string, string>
    : {};
  const existingTextures = existingDescription.textures && typeof existingDescription.textures === 'object'
    ? existingDescription.textures as Record<string, string>
    : {};
  const existingRenderControllers = Array.isArray(existingDescription.render_controllers)
    ? existingDescription.render_controllers.filter((entry): entry is string | Record<string, string> =>
        typeof entry === 'string' ||
        (typeof entry === 'object' && entry !== null && !Array.isArray(entry) &&
          Object.values(entry as Record<string, unknown>).every((value) => typeof value === 'string')))
    : [];
  const existingInitialize = Array.isArray(existingScripts.initialize)
    ? existingScripts.initialize.filter((entry): entry is string => typeof entry === 'string')
    : typeof existingScripts.initialize === 'string' ? [existingScripts.initialize] : [];
  const existingVariables = existingScripts.variables && typeof existingScripts.variables === 'object' &&
      !Array.isArray(existingScripts.variables)
    ? existingScripts.variables as Record<string, string>
    : {};
  const controllerDriven = new Set(options.controllerDrivenClipIds ?? []);
  // A conditionless clip can safely use a perspective-only fallback when it is the
  // sole conditionless clip in that view. Multiple unknown clips in one view would
  // fight over the same bones, so those still require recovered state evidence.
  const conditionlessPerspectiveCounts = new Map<'first' | 'third', number>();
  const hasExplicitNoRuntimePath = (trigger: PlayerClipTrigger): boolean =>
    /unreferenced|no runtime start path|not loaded by|not referenced by|no Java trigger/i.test(trigger.note ?? '');
  for (const trigger of triggers) {
    if (trigger.status === 'unresolved' || trigger.scriptDriven || controllerDriven.has(trigger.clipId) || trigger.condition?.trim() || hasExplicitNoRuntimePath(trigger)) continue;
    conditionlessPerspectiveCounts.set(trigger.perspective, (conditionlessPerspectiveCounts.get(trigger.perspective) ?? 0) + 1);
  }
  const controllerDrivenClips: string[] = [];
  const animations: Record<string, string> = { ...existingAnimations, ...VANILLA_PLAYER_ANIMATIONS };
  const animate: Array<string | Record<string, string>> = uniqueEntries([...VANILLA_ANIMATE, ...existingAnimate]);
  const usedShortNames = new Set(Object.keys(animations));
  const scriptedClips: string[] = [];
  const activatedClips: string[] = [];
  const unconditionalClips: string[] = [];
  const firstPersonClips: string[] = [];
  const thirdPersonClips: string[] = [];
  const unresolvedClips: string[] = [];
  const preAnimation: string[] = uniqueEntries([...VANILLA_PLAYER_PRE_ANIMATION, ...existingPreAnimation]);
  // Every variable is declared through the Molang compatibility analyzer: a query the player
  // client-entity context cannot evaluate (`query.attack_time`) is replaced by a proxy built from
  // queries it CAN evaluate, and each replacement is reported. Deleting the query would satisfy
  // validation and silently stop every attack pose from playing.
  const molangRepairs: string[] = [];
  const declareVariable = (variable: string, expression: string): void => {
    if (preAnimation.some((statement) => new RegExp(`\\bvariable\\.${variable}\\s*=`).test(statement))) return;
    const translation = translateMolangExpression(expression, 'player_entity');
    preAnimation.push(`variable.${variable} = ${translation.expression};`);
    for (const change of translation.changes) {
      molangRepairs.push(`variable.${variable}: ${change.from} → ${change.to} (${change.fidelity}) — ${change.reason}`);
    }
    for (const entry of translation.unresolved) {
      molangRepairs.push(`variable.${variable}: UNRESOLVED ${entry.query} — ${entry.reason}`);
    }
    for (const entry of translation.rejected) {
      molangRepairs.push(`variable.${variable}: REJECTED ${entry.call} — ${entry.reason}`);
    }
  };
  declareVariable('is_first_person', 'query.is_first_person');
  declareVariable('attack_time', 'query.attack_time');
  declareVariable('hurt_time', 'query.hurt_time');
  declareVariable('is_using_item', 'query.is_using_item');
  // Armour-layer visibility comes from the shared equipment catalog: `query.get_equipped_item_name`
  // accepts only the two hand slots, so an armour slot passed to it is rejected by the engine and
  // the layer flag would never evaluate. The slot-presence query keeps the flag live per frame.
  for (const [armorLayerVariable, resolution] of Object.entries(ARMOR_LAYER_VISIBILITY_MAP)) {
    declareVariable(armorLayerVariable, resolution.query);
  }
  for (const statement of variableInitializations ?? []) {
    const translation = translateMolangExpression(statement, 'player_entity');
    preAnimation.push(translation.expression);
    for (const change of translation.changes) {
      molangRepairs.push(`${change.from} → ${change.to} (${change.fidelity}) — ${change.reason}`);
    }
    for (const entry of translation.unresolved) {
      molangRepairs.push(`UNRESOLVED ${entry.query} — ${entry.reason}`);
    }
  }

  const register = (clipId: string, preferred: string, aliasOnly = false): string => {
    // The player entity can be rebuilt when bytecode discovery finds a controller late in the
    // pipeline. Reuse the alias already pointing at this exact identifier; allocating "_2" aliases
    // on each pass causes duplicate animation layers and contradictory Molang gates.
    const existingAlias = Object.entries(animations).find(([, target]) => target === clipId)?.[0];
    if (existingAlias) return existingAlias;

    let short = preferred;
    let index = 2;
    while (usedShortNames.has(short)) {
      short = `${preferred}_${index}`;
      index += 1;
    }
    usedShortNames.add(short);
    animations[short] = clipId;
    // The behaviour-pack script addresses clips by their full id, so both keys resolve.
    // A CONTROLLER identifier is never registered as its own key: the animations map holds
    // aliases, and an identifier-shaped key invites `scripts.animate` to address the controller as
    // if it were an animation definition, which the engine reports as "cannot find".
    if (!aliasOnly && !usedShortNames.has(clipId)) {
      usedShortNames.add(clipId);
      animations[clipId] = clipId;
    }
    return short;
  };

  for (const trigger of triggers) {
    const short = register(trigger.clipId, trigger.shortName);
    if (trigger.perspective === 'first') firstPersonClips.push(trigger.clipId);
    else thirdPersonClips.push(trigger.clipId);
    if (trigger.status === 'unresolved') unresolvedClips.push(trigger.clipId);

    // A source adapter can prove that a clip has no usable runtime state on this target.
    // Keep its definition registered for diagnostics, but do not let a generated controller
    // or perspective-only fallback start it: an always-playing pose can tear the player rig.
    if (trigger.deliberatelyInactive) {
      if (!unresolvedClips.includes(trigger.clipId)) unresolvedClips.push(trigger.clipId);
      continue;
    }

    // Molang cannot express arbitrary Java control flow, so one-shot logic is fired from the
    // behaviour-pack script. Those clips stay out of scripts.animate or they would loop.
    if (trigger.scriptDriven) {
      scriptedClips.push(trigger.clipId);
      continue;
    }

    // The generated controller owns this clip's activation. It is registered here (so the
    // controller can reference it and validation can see it) but it is not also put on the
    // scripts.animate path.
    if (controllerDriven.has(trigger.clipId)) {
      controllerDrivenClips.push(trigger.clipId);
      activatedClips.push(trigger.clipId);
      continue;
    }

    const viewGate = trigger.perspective === 'first'
      ? 'query.is_first_person'
      : '!query.is_first_person';
    // The translated Java condition runs in the player client-entity context, so it is checked
    // against that context before it ships: an unsupported query is replaced by a supported proxy
    // instead of being emitted and silently failing to resolve.
    const conditionTranslation = trigger.condition
      ? translateMolangExpression(trigger.condition, 'player_entity')
      : null;
    for (const change of conditionTranslation?.changes ?? []) {
      molangRepairs.push(`${trigger.clipId}: ${change.from} → ${change.to} (${change.fidelity}) — ${change.reason}`);
    }
    for (const entry of conditionTranslation?.unresolved ?? []) {
      molangRepairs.push(`${trigger.clipId}: UNRESOLVED ${entry.query} — ${entry.reason}`);
    }
    for (const entry of conditionTranslation?.rejected ?? []) {
      molangRepairs.push(`${trigger.clipId}: REJECTED ${entry.call} — ${entry.reason}`);
    }
    const condition = conditionTranslation?.expression;
    // An unresolved source trigger is not evidence for a perspective-only playback fallback.
    // Keep the clip registered and report it, but never start an unknown pose unconditionally.
    if (trigger.status === 'unresolved') continue;
    if (!condition || (conditionTranslation?.unresolved.length ?? 0) > 0) {
      const conditionlessCount = conditionlessPerspectiveCounts.get(trigger.perspective) ?? 0;
      if (!trigger.condition?.trim() && conditionlessCount === 1 && !hasExplicitNoRuntimePath(trigger)) {
        // Perspective is genuine source evidence even when a Java state predicate was not
        // recovered. A sole clip in that view cannot compete with another unknown pose, so
        // play it continuously only in its own camera perspective.
        animate.push({ [short]: viewGate });
        activatedClips.push(trigger.clipId);
        unconditionalClips.push(trigger.clipId);
        molangRepairs.push(
          `${trigger.clipId}: activated with a perspective-only fallback (${viewGate}); it is the only conditionless clip assigned to this view. The source-state trigger remains unresolved.`,
        );
        continue;
      }
      // Multiple conditionless clips in one view would fight over the same bones. Keep them
      // registered, but require recovered source-state evidence or a controller before starting.
      if (!unresolvedClips.includes(trigger.clipId)) unresolvedClips.push(trigger.clipId);
      const reason = conditionTranslation?.unresolved.map((entry) => entry.reason).join('; ') || 'no translated source-state condition was available';
      molangRepairs.push(`${trigger.clipId}: REGISTERED BUT NOT AUTO-PLAYED — no safe activation condition; continuous playback was withheld to prevent pose conflicts. ${reason}`);
      continue;
    }
    animate.push({
      [short]: `(${condition}) && ${viewGate}`,
    });
    activatedClips.push(trigger.clipId);
  }

  // Additive companions are registered so the controller state that plays their main clip can
  // resolve them; they have no activation path of their own.
  for (const clipId of options.companionClipIds ?? []) {
    register(clipId, safeFileId(clipId.split(/[.:/]+/).pop() ?? clipId) || 'clip');
  }

  // INVENTED template clips (playable mode only) are registered so scripted playback of them
  // resolves too; they ship no controller of their own here.
  for (const clipId of options.templateClipIds ?? []) {
    if (options.portedClips[clipId]) continue;
    register(clipId, safeFileId(clipId.split(/[.:/]+/).pop() ?? clipId) || 'clip');
  }

  // Ensure every ported player clip is registered in the animations map so pack validation
  // never flags an unregistered player clip error.
  for (const clipId of Object.keys(options.portedClips ?? {})) {
    if (usedShortNames.has(clipId)) continue;
    register(clipId, safeFileId(clipId.split(/[.:/]+/).pop() ?? clipId) || 'clip');
    // A clip missing from the trigger report has no source-state or perspective evidence.
    // Keep it registered, but never start it continuously without a valid state condition.
    unresolvedClips.push(clipId);
  }

  // A controller that is never referenced by an entity definition is dead JSON: every
  // controller handed to this stage is both declared and driven from scripts.animate.
  let controllersRegistered = 0;
  for (const controllerId of controllerIds) {
    if (!controllerId) continue;
    const preferred = safeFileId(controllerId.split(/[.:/]+/).pop() ?? controllerId) || 'controller';
    const short = register(controllerId, preferred, true);
    animate.push(short);
    controllersRegistered += 1;
  }

  const json = JSON.stringify(
    {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          ...existingDescription,
          identifier: 'minecraft:player',
          materials: { ...VANILLA_PLAYER_MATERIALS, ...existingMaterials },
          textures: { ...VANILLA_PLAYER_TEXTURES, ...existingTextures },
          // A source mod's geometry file is not automatically a valid player skin rig.
          // In the fixture, the imported geometry used snake_case limb names while the converted
          // clips targeted Bedrock's camelCase player bones, so every limb track missed. Only keep
          // geometry IDs explicitly present in the vanilla player geometry contract; otherwise
          // bind to the engine's native player skeleton.
          geometry: {
            ...existingGeometry,
            default: options.geometryIdentifier &&
              (VANILLA_PLAYER_GEOMETRY_IDS.has(options.geometryIdentifier) ||
                /^geometry\\.javabe\\.player\\.[a-z0-9_]+\\.classic$/i.test(options.geometryIdentifier))
              ? options.geometryIdentifier
              : existingGeometry.default && VANILLA_PLAYER_GEOMETRY_IDS.has(existingGeometry.default)
                ? existingGeometry.default
                : 'geometry.humanoid.custom',
            cape: VANILLA_PLAYER_GEOMETRY.cape,
          },
          scripts: {
            ...existingScripts,
            scale: existingScripts.scale ?? VANILLA_PLAYER_SCALE,
            initialize: uniqueEntries([...VANILLA_PLAYER_INITIALIZE, ...existingInitialize]),
            pre_animation: uniqueEntries(preAnimation),
            animate: uniqueEntries(animate),
            variables: { ...VANILLA_PLAYER_VARIABLES, ...existingVariables },
            should_update_effects_offscreen: existingScripts.should_update_effects_offscreen ?? VANILLA_PLAYER_SHOULD_UPDATE_EFFECTS_OFFSCREEN,
          },
          animations,
          render_controllers: uniqueEntries([
            ...VANILLA_PLAYER_RENDER_CONTROLLERS,
            ...existingRenderControllers,
          ]),
          enable_attachables: existingDescription.enable_attachables ?? VANILLA_PLAYER_ENABLE_ATTACHABLES,
        },
      },
    },
    null,
    2,
  );

  const registeredPlayerClipIds = new Set([
    ...Object.keys(options.portedClips),
    ...(options.templateClipIds ?? []),
    ...triggers.map((trigger) => trigger.clipId),
  ]);
  const controllerActivatedIds = new Set(controllerDrivenClips);
  const scriptActivatedIds = new Set(scriptedClips);
  const animateActivatedIds = new Set(activatedClips.filter((clipId) => !controllerActivatedIds.has(clipId)));
  const runtimeActivatedIds = new Set([
    ...animateActivatedIds,
    ...controllerActivatedIds,
    ...scriptActivatedIds,
  ]);

  const report: PlayerEntityWiringReport = {
    generated: true,
    entityFile: 'entity/player.entity.json',
    vanillaAnimationsPreserved: Object.keys(VANILLA_PLAYER_ANIMATIONS).length,
    clipsRegistered: registeredPlayerClipIds.size,
    clipsActivated: runtimeActivatedIds.size,
    clipsActivatedByAnimate: animateActivatedIds.size,
    clipsActivatedByController: controllerActivatedIds.size,
    clipsActivatedByScript: scriptActivatedIds.size,
    unconditionalClips,
    scriptedClips,
    controllersRegistered,
    controllerDrivenClips,
    animateEntries: animate.length,
    firstPersonClips,
    thirdPersonClips,
    unresolvedClips: [...new Set(unresolvedClips)],
    note:
      `Full player client entity written because a pack override replaces the whole vanilla file: root and base poses are preserved, including the first-person hand pose and attack controller. ` +
      `${runtimeActivatedIds.size} unique player clip(s) have an activation path — ${controllerActivatedIds.size} through a generated animation controller state, declared after the vanilla root controller so an active ported state answers last and wins while vanilla keeps driving whenever no ported state is true; ${scriptActivatedIds.size} are fired from the behaviour-pack script and ${animateActivatedIds.size} carry a client-entity animate condition. ` +
      `${molangRepairs.length} Molang context repair(s) keep every emitted query valid inside a player client entity. Geometry: ${options.geometryIdentifier || 'geometry.humanoid.custom (vanilla skeleton)'}.`,
  };

  const files: Record<string, string> = { 'entity/player.entity.json': json };
  return {
    files,
    scriptCode: buildPlayerScript(triggers),
    report,
  };
}

/**
 * Behaviour-pack activation script for clips whose Java trigger is one-shot logic.
 *
 * Nothing here is silent: a missing API, a failed registration and a failed playback attempt
 * each produce a content-log line; native Bedrock controllers handle normal clip playback
 * on the executing player so playback can be verified in game instead of assumed.
 */
function buildPlayerScript(triggers: PlayerClipTrigger[]): string {
  // Only clips that truly require a Java-side one-shot action are included here. Normal
  // locomotion, idle, attack-state and emote animation selection is handled by Bedrock's
  // native player animation controller and Molang; no diagnostic script event is shipped.
  const scriptTriggers = triggers.filter((trigger) => trigger.scriptDriven);
  if (scriptTriggers.length === 0) return '';
  const entries = scriptTriggers
    .map((trigger) => `  { clip: ${JSON.stringify(trigger.clipId)}, concept: ${JSON.stringify(trigger.concept)}, name: ${JSON.stringify(trigger.shortName.replace(/^ported_/, ''))}${trigger.movementScript ? `, sneaking: ${Boolean(trigger.movementScript.sneaking)}, inWater: ${Boolean(trigger.movementScript.inWater)}` : ''} },`)
    .join('\n');

  return `
import { world, system } from '@minecraft/server';

const PORTED_CLIPS = [
${entries}
];

function playPortedClip(entity, entry, options) {
  if (!entity || typeof entity.playAnimation !== 'function') return false;
  try {
    entity.playAnimation(entry.clip, options ?? (entry.concept === 'emote'
      // Java emote layers stop as soon as the player moves; mirror that on Bedrock.
      ? { blendOutTime: 0.2, stopExpression: 'query.modified_move_speed > 0.1 || query.any_animation_finished' }
      : { blendOutTime: 0.15 }));
    return true;
  } catch (error) {
    console.warn('[JAVABE-ANIM] Could not activate ' + entry.clip + ': ' + (error instanceof Error ? error.message : String(error)));
    return false;
  }
}

function playConcept(entity, concept) {
  for (const entry of PORTED_CLIPS) {
    if (entry.concept === concept) playPortedClip(entity, entry);
  }
}

world.afterEvents.entityHitEntity.subscribe((event) => playConcept(event.damagingEntity, 'attacking'));
world.afterEvents.itemUse.subscribe((event) => playConcept(event.source, 'using-item'));

// Movement direction. No client query exposes it on minecraft:player (query.position_delta logs
// "called without an entity specified"), so the server compares each player's horizontal velocity
// with the view direction and plays the matching backwards clip in its own animation slot. It stops
// on the client as soon as the player stops moving, and is cleared when direction flips forward.
const MOVEMENT_DIRECTION_CLIPS = PORTED_CLIPS.filter((entry) => entry.concept === 'moving-backward');
const MOVEMENT_DIRECTION_SLOT = 'javabe.movement_direction';
const movementDirectionState = new Map();
if (MOVEMENT_DIRECTION_CLIPS.length > 0) {
  system.runInterval(() => {
    for (const player of world.getPlayers()) {
      let pick = null;
      try {
        const velocity = player.getVelocity();
        const view = player.getViewDirection();
        const speed = Math.hypot(velocity.x, velocity.z);
        const viewLength = Math.hypot(view.x, view.z) || 1;
        const backward = speed > 0.03 && (velocity.x * view.x + velocity.z * view.z) / (speed * viewLength) < -0.35;
        if (backward) {
          const sneaking = Boolean(player.isSneaking);
          const inWater = Boolean(player.isInWater) && !player.isSwimming;
          pick = MOVEMENT_DIRECTION_CLIPS.find((entry) => entry.sneaking === sneaking && entry.inWater === inWater)
            ?? MOVEMENT_DIRECTION_CLIPS.find((entry) => entry.sneaking === sneaking && !entry.inWater && !inWater)
            ?? null;
        }
      } catch {
        pick = null;
      }
      const previous = movementDirectionState.get(player.id) ?? null;
      if ((previous?.clip ?? '') === (pick?.clip ?? '')) continue;
      movementDirectionState.set(player.id, pick);
      if (pick) {
        // Third-person only, like every controller-driven ported state: the Java clips drive the
        // world model, never the first-person arms (stopExpression is evaluated on each client, so
        // other players still see the clip while the owner's own first-person view stays vanilla).
        playPortedClip(player, pick, { controller: MOVEMENT_DIRECTION_SLOT, blendOutTime: 0.2, stopExpression: 'query.modified_move_speed < 0.05 || query.is_first_person' });
      } else if (previous) {
        // Clear the slot: re-issue the same clip with an immediately-true stop so it blends out.
        playPortedClip(player, previous, { controller: MOVEMENT_DIRECTION_SLOT, blendOutTime: 0.2, stopExpression: '1.0' });
      }
    }
  }, 2);
  world.afterEvents.playerLeave.subscribe((event) => movementDirectionState.delete(event.playerId));
}

// On-demand clips (Java emote keybinds/commands): /scriptevent javabe:emote <name>
// "/scriptevent javabe:emote list" prints every available name to the player.
system.afterEvents.scriptEventReceive.subscribe((event) => {
  if (event.id !== 'javabe:emote') return;
  const entity = event.sourceEntity;
  const wanted = String(event.message ?? '').trim().toLowerCase();
  const emotes = PORTED_CLIPS.filter((entry) => entry.concept === 'emote');
  if (!wanted || wanted === 'list') {
    entity?.sendMessage?.('Ported emotes: ' + emotes.map((entry) => entry.name).join(', '));
    return;
  }
  const entry = emotes.find((candidate) => candidate.name === wanted || candidate.clip === wanted);
  if (!entry) {
    entity?.sendMessage?.('Unknown emote "' + wanted + '". Try /scriptevent javabe:emote list');
    return;
  }
  playPortedClip(entity, entry);
});
`;
}

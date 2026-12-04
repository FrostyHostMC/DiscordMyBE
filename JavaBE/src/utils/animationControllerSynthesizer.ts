import type { DecompileClassSummary } from '@/types/remaker';
import type { JvmClassIR, JvmInstruction, JvmMethodIR } from '@/utils/jvmBytecodeIR';
import type { BedrockAnimationClip } from '@/utils/animationTranslator';

/**
 * Java controller reconstruction is evidence-driven. A class name or an animation-related
 * method call is not enough to invent a Bedrock state graph. We retain bytecode and only emit
 * a controller when state constants, branch guards, target states, and clip bindings can all
 * be tied to concrete instructions.
 */
export interface ControllerSignals {
  controllerClasses?: string[];
  stateMachineClasses?: string[];
  animationIds?: string[];
  entityClasses?: DecompileClassSummary[];
  /** Full bytecode for animation-related classes and their directly referenced enum state types. */
  bytecodeClasses?: JvmClassIR[];
  /** Exact player rig classes recovered from archive evidence. */
  playerClassNames?: string[];
  /** Canonical Java animation id -> exported Bedrock animation id after player rig renaming. */
  sourceClipIdToExportedClipId?: Record<string, string>;
  /** Exported animation id -> source JSON loop mode, used to resolve PAL DEFAULT stages. */
  animationLoopModes?: Record<string, boolean | 'hold_on_last_frame'>;
}

export interface SynthesizedController {
  filePath: string;
  controllerId: string;
  ownerId: string;
  sourceClass: string;
  /** PAL animation-layer priority; larger values are evaluated later and can override lower layers. */
  priority?: number;
  /** Loop overrides recovered from PAL RawAnimation static fields. */
  animationLoopOverrides?: Record<string, boolean | 'hold_on_last_frame'>;
  kind: 'animation-controller' | 'state-machine';
  states: string[];
  json: string;
}

/**
 * PAL RawAnimation loop modes belong to a controller stage, not to the shared source clip.
 * Clone each overridden clip per controller/mode and rewrite that controller's references so
 * two PAL layers can safely use the same source animation with different loop semantics.
 */
export function applyControllerAnimationLoopOverrides(
  controllers: SynthesizedController[],
  sourceClips: Record<string, BedrockAnimationClip>,
): { controllers: SynthesizedController[]; clips: Record<string, BedrockAnimationClip>; aliasesCreated: number; warnings: string[] } {
  const clips: Record<string, BedrockAnimationClip> = { ...sourceClips };
  const aliasByMode = new Map<string, string>();
  const warnings: string[] = [];
  let aliasesCreated = 0;
  const updatedControllers = controllers.map((controller) => {
    if (!controller.animationLoopOverrides || Object.keys(controller.animationLoopOverrides).length === 0) return controller;
    let document: Record<string, any>;
    try {
      document = JSON.parse(controller.json);
    } catch {
      warnings.push(`${controller.controllerId}: generated controller JSON could not be parsed for PAL loop-mode aliasing`);
      return controller;
    }
    const controllerDocument = Object.values(document.animation_controllers ?? {})[0] as Record<string, any> | undefined;
    const states = controllerDocument?.states;
    if (!states || typeof states !== 'object') {
      warnings.push(`${controller.controllerId}: generated controller has no state map for PAL loop-mode aliasing`);
      return controller;
    }
    for (const state of Object.values(states) as Array<Record<string, any>>) {
      if (!Array.isArray(state.animations)) continue;
      state.animations = state.animations.map((animationId: unknown) => {
        if (typeof animationId !== 'string') return animationId;
        const loopMode = controller.animationLoopOverrides?.[animationId];
        if (loopMode === undefined) return animationId;
        const sourceClip = sourceClips[animationId];
        if (!sourceClip) {
          warnings.push(`${controller.controllerId}: loop override for missing clip "${animationId}" was withheld`);
          return animationId;
        }
        const modeName = loopMode === true ? 'loop' : loopMode === 'hold_on_last_frame' ? 'hold' : 'once';
        const aliasKey = `${animationId}|${modeName}`;
        let aliasId = aliasByMode.get(aliasKey);
        if (!aliasId) {
          const base = `animation.javabe.pal_${cleanIdentifier(animationId)}_${modeName}`;
          aliasId = base;
          let suffix = 2;
          while (clips[aliasId] && JSON.stringify(clips[aliasId]) !== JSON.stringify({ ...sourceClip, loop: loopMode })) {
            aliasId = `${base}_${suffix++}`;
          }
          aliasByMode.set(aliasKey, aliasId);
          if (!clips[aliasId]) {
            clips[aliasId] = { ...sourceClip, loop: loopMode };
            aliasesCreated += 1;
          }
        }
        return aliasId;
      });
    }
    return { ...controller, json: JSON.stringify(document, null, 2) };
  });
  return { controllers: updatedControllers, clips, aliasesCreated, warnings };
}

export interface ControllerSynthesis {
  controllers: SynthesizedController[];
  files: Record<string, string>;
  controllerIdsByOwner: Record<string, string[]>;
  analysis: {
    bytecodeClassesInspected: number;
    controllerCandidates: number;
    stateEnumsFound: number;
    completeGraphsRecovered: number;
    candidatesWithheld: Array<{ sourceClass: string; reason: string }>;
  };
}

const ACC_ENUM = 0x4000;
const ACC_STATIC = 0x0008;
const CONDITIONAL_BRANCHES = new Set([0x99, 0x9a, 0x9b, 0x9c, 0x9d, 0x9e, 0x9f, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xc6, 0xc7]);
const CONTROLLER_CALL = /(?:animationcontroller|setanimation|triggeranim|stopanimation|startanimation|transitionto|setstate|setcurrentstate|changestate|animationstate|rawanimation|thenplay|thenloop|setandcontinue|registerfactory|playeranimationfactory|playeranimationlibrary|playeranimator|emotecraft|geckolib)/i;

function cleanIdentifier(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_.-]+/g, '_').replace(/^[_.-]+|[_.-]+$/g, '') || 'controller';
}

function isEnumStateClass(item: JvmClassIR): boolean {
  return (item.access & ACC_ENUM) !== 0 ||
    item.fields.some((field) => (field.access & ACC_ENUM) !== 0 && field.descriptor.includes(item.name.replace(/\./g, '/')));
}

function enumStateNames(item: JvmClassIR): string[] {
  return item.fields
    .filter((field) => (field.access & ACC_ENUM) !== 0 || ((field.access & ACC_STATIC) !== 0 && field.descriptor.includes(item.name.replace(/\./g, '/'))))
    .map((field) => field.name)
    .filter((name) => name && !name.startsWith('$'));
}

function lambdaTargets(method: JvmMethodIR): Array<{
  owner: string; name: string; descriptor?: string; controllerName: string; transitionTicks?: number; priority?: number;
}> {
  const targets = new Map<string, { owner: string; name: string; descriptor?: string; controllerName: string; transitionTicks?: number; priority?: number }>();
  for (let index = 0; index < method.instructions.length; index++) {
    const instruction = method.instructions[index];
    const bootstrap = instruction.constant?.bootstrapMethod;
    if (!bootstrap) continue;
    for (const argument of bootstrap.arguments ?? []) {
      const reference = argument.reference;
      if (argument.kind !== 'MethodHandle' || !reference?.owner || !reference.name) continue;
      let controllerName = '';
      let transitionTicks: number | undefined;
      let priority: number | undefined;
      // PAL's registerFactory(id, priority, factory) takes a priority integer, not a
      // transition duration. Preserve it for layer ordering; never turn 1000 into a 50-second blend.
      const nearbyCalls = method.instructions.slice(index + 1, index + 12);
      const isFactoryRegistration = nearbyCalls.some((candidate) =>
        /registerfactory/i.test(String(candidate.constant?.name ?? '')),
      ) || method.calls.some((call) =>
        /playeranimationfactory/i.test(String(call.owner ?? '')) &&
        /registerfactory/i.test(String(call.name ?? '')),
      );
      const numericBeforeLambda = method.instructions
        .slice(Math.max(0, index - 8), index)
        .reverse()
        .map((candidate) => {
          const value = candidate.constant?.value;
          if (typeof value === 'number' && Number.isFinite(value)) return value;
          if (candidate.opcode >= 0x02 && candidate.opcode <= 0x08) return candidate.opcode - 0x03;
          if (candidate.opcode === 0x10 || candidate.opcode === 0x11) return candidate.operands[0];
          if (candidate.opcode === 0x0b || candidate.opcode === 0x0e) return 0;
          if (candidate.opcode === 0x0c || candidate.opcode === 0x0f) return 1;
          if (candidate.opcode === 0x0d) return 2;
          return undefined;
        });
      if (isFactoryRegistration) {
        priority = numericBeforeLambda.find((value) => typeof value === 'number' && Number.isFinite(value));
      }
      for (let previous = index - 1; previous >= 0 && previous >= index - 12; previous--) {
        const candidate = method.instructions[previous];
        const value = candidate.constant?.value;
        const numeric = typeof value === 'number' && Number.isFinite(value)
          ? value
          : candidate.opcode >= 0x02 && candidate.opcode <= 0x08
            ? candidate.opcode - 0x03
            : candidate.opcode === 0x10 || candidate.opcode === 0x11
              ? candidate.operands[0]
              : candidate.opcode === 0x0b || candidate.opcode === 0x0e
                ? 0
                : candidate.opcode === 0x0c || candidate.opcode === 0x0f
                  ? 1
                  : candidate.opcode === 0x0d
                    ? 2
                    : undefined;
        if (!controllerName && candidate.mnemonic.startsWith('ldc') && typeof value === 'string') controllerName = value;
        if (!isFactoryRegistration && transitionTicks === undefined && numeric !== undefined) transitionTicks = numeric;
        if (controllerName && (isFactoryRegistration ? priority !== undefined : transitionTicks !== undefined)) break;
      }
      const target = { owner: reference.owner, name: reference.name, descriptor: reference.descriptor, controllerName: controllerName || reference.name, transitionTicks, priority };
      targets.set(target.owner + '#' + target.name + '#' + (target.descriptor ?? '') + '#' + target.controllerName + '#' + (target.priority ?? ''), target);
    }
  }
  return [...targets.values()];
}

function isStringConstant(instruction: JvmInstruction): string | null {
  const value = instruction.constant?.value;
  return instruction.mnemonic.startsWith('ldc') && typeof value === 'string' ? value : null;
}

type RawAnimationLoopMode = 'default' | 'play_once' | 'loop' | 'hold_on_last_frame';

type RawAnimationStageBinding =
  | { kind: 'animation'; clipId: string; loopMode: RawAnimationLoopMode }
  | { kind: 'wait'; waitTicks: number };

interface RawAnimationFieldBinding {
  clipId: string;
  stages: RawAnimationStageBinding[];
}

function resourceLocationToClipId(
  resourceLocation: string,
  known: Set<string>,
  sourceClipIdToExportedClipId: Record<string, string> = {},
): string | null {
  const trimmed = resourceLocation.trim();
  const separator = trimmed.indexOf(':');
  if (separator <= 0) return known.has(trimmed) ? trimmed : null;
  const namespace = trimmed.slice(0, separator);
  const rawResourcePath = trimmed.slice(separator + 1).split(String.fromCharCode(92)).join('/');
  const resourcePath = rawResourcePath.toLowerCase().endsWith('.json') ? rawResourcePath.slice(0, -5) : rawResourcePath;
  const dottedPath = resourcePath.split('/').join('.');
  const basename = dottedPath.split('.').pop() ?? dottedPath;
  const exactCandidates = [
    `animation.${namespace}.${dottedPath}`,
    `animation.${namespace}.${basename}`,
  ];
  for (const candidate of exactCandidates) {
    const exported = sourceClipIdToExportedClipId[candidate];
    if (exported && known.has(exported)) return exported;
    if (known.has(candidate)) return candidate;
  }
  const sourceMatches = [...new Set([...Object.keys(sourceClipIdToExportedClipId), ...known])].filter((clipId) =>
    clipId.includes(`.${namespace}.`) &&
    (clipId.endsWith(`.${dottedPath}`) || clipId.endsWith(`.${basename}`)),
  );
  const exportedMatches = [...new Set(sourceMatches.map((sourceId) => sourceClipIdToExportedClipId[sourceId] ?? sourceId))]
    .filter((clipId) => known.has(clipId));
  return exportedMatches.length === 1 ? exportedMatches[0] : null;
}

/**
 * PAL caches RawAnimation instances in static fields and references them from controller lambdas.
 * Reconstruct each RawAnimation stage in order, including play, loop, hold, and wait semantics.
 * Unsupported or ambiguous field initializers are withheld rather than flattened into a guessed clip.
 */
function recoverRawAnimationFieldBindings(
  classes: JvmClassIR[],
  knownClips: Set<string>,
  sourceClipIdToExportedClipId: Record<string, string> = {},
  animationLoopModes: Record<string, boolean | 'hold_on_last_frame'> = {},
): Map<string, RawAnimationFieldBinding> {
  const bindings = new Map<string, RawAnimationFieldBinding>();
  const staticStringFields = new Map<string, string>();
  for (const ownerClass of classes) {
    for (const field of ownerClass.fields) {
      if (field.descriptor === 'Ljava/lang/String;' && typeof field.constant?.value === 'string') {
        staticStringFields.set(`${ownerClass.name}#${field.name}`, field.constant.value);
      }
    }
  }

  const segmentFor = (method: JvmMethodIR, endIndex: number): JvmInstruction[] => {
    let startIndex = 0;
    for (let index = endIndex - 1; index >= 0; index -= 1) {
      if (method.instructions[index].opcode === 0xb3) {
        startIndex = index + 1;
        break;
      }
    }
    return method.instructions.slice(startIndex, endIndex + 1);
  };

  const resolveStrings = (instructions: JvmInstruction[]): string[] => instructions.flatMap((instruction) => {
    const direct = isStringConstant(instruction);
    if (direct) return [direct];
    if (instruction.opcode === 0xb2 && instruction.constant?.descriptor === 'Ljava/lang/String;' &&
        instruction.constant.owner && instruction.constant.name) {
      const value = staticStringFields.get(`${instruction.constant.owner}#${instruction.constant.name}`);
      return value ? [value] : [];
    }
    return [];
  });

  const resourceLocationFrom = (instructions: JvmInstruction[]): string | null => {
    const strings = resolveStrings(instructions);
    const factory = instructions.find((entry) =>
      ['fromNamespaceAndPath', 'parse', 'tryParse', 'of'].includes(String(entry.constant?.name ?? '')),
    );
    if (factory?.constant?.name === 'fromNamespaceAndPath' && strings.length >= 2) {
      return `${strings[strings.length - 2]}:${strings[strings.length - 1]}`;
    }
    return strings.find((value) => value.includes(':')) ??
      (strings.length >= 2 ? `${strings[strings.length - 2]}:${strings[strings.length - 1]}` : null);
  };

  const numericBefore = (instructions: JvmInstruction[], endIndex: number): number | null => {
    for (let index = endIndex - 1; index >= 0 && index >= endIndex - 9; index -= 1) {
      const candidate = instructions[index];
      const value = candidate.constant?.value;
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (candidate.opcode >= 0x02 && candidate.opcode <= 0x08) return candidate.opcode - 0x03;
      if (candidate.opcode === 0x10 || candidate.opcode === 0x11) {
        const operand = candidate.operands[0];
        if (typeof operand === 'number' && Number.isFinite(operand)) return operand;
      }
    }
    return null;
  };

  const identifierFields = new Map<string, string>();
  for (const ownerClass of classes) {
    for (const method of ownerClass.methods) {
      for (let index = 0; index < method.instructions.length; index += 1) {
        const instruction = method.instructions[index];
        const field = instruction.constant;
        if (instruction.opcode !== 0xb3 || field?.kind !== 'Fieldref' ||
            !field.owner || !field.name || !/Identifier|ResourceLocation/.test(field.descriptor ?? '')) continue;
        const resourceLocation = resourceLocationFrom(segmentFor(method, index));
        if (resourceLocation) identifierFields.set(`${field.owner}#${field.name}`, resourceLocation);
      }
    }
  }

  for (const ownerClass of classes) {
    for (const method of ownerClass.methods) {
      for (let index = 0; index < method.instructions.length; index += 1) {
        const instruction = method.instructions[index];
        const field = instruction.constant;
        if (instruction.opcode !== 0xb3 || field?.kind !== 'Fieldref' ||
            !field.owner || !field.name || !/RawAnimation/.test(field.descriptor ?? '')) continue;
        const segment = segmentFor(method, index);
        const stageCalls = segment
          .map((entry, position) => ({ entry, position, name: String(entry.constant?.name ?? '') }))
          .filter((item) => ['thenPlay', 'thenLoop', 'thenPlayAndHold', 'thenPlayXTimes', 'thenWait', 'then'].includes(item.name));
        if (stageCalls.length === 0) continue;

        const stages: RawAnimationStageBinding[] = [];
        let previousStagePosition = -1;
        let supported = true;
        for (const stageCall of stageCalls) {
          const stageSegment = segment.slice(previousStagePosition + 1, stageCall.position + 1);
          previousStagePosition = stageCall.position;
          if (stageCall.name === 'thenWait') {
            const waitTicks = numericBefore(stageSegment, stageSegment.length);
            if (waitTicks === null || waitTicks < 0) { supported = false; break; }
            stages.push({ kind: 'wait', waitTicks });
            continue;
          }

          const identifierReferences = stageSegment
            .filter((entry) => entry.opcode === 0xb2 && /Identifier|ResourceLocation/.test(entry.constant?.descriptor ?? ''))
            .map((entry) => entry.constant)
            .filter((reference) => Boolean(reference?.owner && reference.name))
            .map((reference) => identifierFields.get(`${reference!.owner}#${reference!.name}`))
            .filter((value): value is string => Boolean(value));
          const resourceLocations = [...new Set(
            identifierReferences.length > 0
              ? identifierReferences
              : [resourceLocationFrom(stageSegment)].filter((value): value is string => Boolean(value)),
          )];
          if (resourceLocations.length !== 1) { supported = false; break; }
          const clipId = resourceLocationToClipId(resourceLocations[0], knownClips, sourceClipIdToExportedClipId);
          if (!clipId) { supported = false; break; }

          let loopMode: RawAnimationLoopMode = 'default';
          if (stageCall.name === 'thenLoop') loopMode = 'loop';
          else if (stageCall.name === 'thenPlayAndHold') loopMode = 'hold_on_last_frame';
          else if (stageCall.name === 'then') {
            const loopType = stageSegment.find((entry) =>
              entry.constant?.kind === 'Fieldref' &&
              /LoopType/.test(entry.constant.owner ?? '') &&
              typeof entry.constant.name === 'string',
            )?.constant?.name;
            if (loopType === 'LOOP') loopMode = 'loop';
            else if (loopType === 'HOLD_ON_LAST_FRAME') loopMode = 'hold_on_last_frame';
            else if (loopType === 'PLAY_ONCE') loopMode = 'play_once';
            else if (loopType !== 'DEFAULT') { supported = false; break; }
          } else if (stageCall.name === 'thenPlayXTimes') {
            const playCount = numericBefore(stageSegment, stageSegment.length);
            const sourceLoopMode = animationLoopModes[clipId];
            if (playCount === null || playCount < 1 || !Number.isInteger(playCount) ||
                sourceLoopMode === true || sourceLoopMode === 'hold_on_last_frame') {
              supported = false;
              break;
            }
            for (let repeat = 0; repeat < playCount - 1; repeat += 1) {
              stages.push({ kind: 'animation', clipId, loopMode: 'play_once' });
            }
          }
          stages.push({ kind: 'animation', clipId, loopMode });
        }
        if (!supported || stages.length === 0) continue;
        const firstClip = stages.find((stage): stage is Extract<RawAnimationStageBinding, { kind: 'animation' }> => stage.kind === 'animation')?.clipId;
        if (!firstClip) continue;
        bindings.set(`${field.owner}#${field.name}`, { clipId: firstClip, stages });
      }
    }
  }
  return bindings;
}

function stateReferences(instructions: JvmInstruction[], enumName: string, names: Set<string>): string[] {
  return [...new Set(instructions
    .filter((instruction) => instruction.constant?.kind === 'Fieldref' &&
      instruction.constant.owner === enumName &&
      typeof instruction.constant.name === 'string' && names.has(instruction.constant.name))
    .map((instruction) => String(instruction.constant?.name)))];
}

function queryForCall(name: string, owner?: string): string | null {
  const key = name.toLowerCase();
  const ownerName = (owner ?? '').replace(/\\/g, '/').toLowerCase();
  const isPalAnimationData = ownerName.includes('playeranimcore') && ownerName.endsWith('animationdata');
  if (isPalAnimationData && key === 'ismoving') {
    // PAL AnimationData.isMoving() is velocity > 0.015F. Bedrock does not expose PAL's
    // raw player velocity tuple in player-controller context; position_delta is entity-scoped
    // and logs "called without an entity specified" for player controllers. Use the supported
    // player-safe movement-speed query with PAL's exact threshold rather than emitting an invalid query.
    return 'query.modified_move_speed > 0.015';
  }
  if (isPalAnimationData && key === 'ismovinglenient') {
    return 'query.modified_move_speed > 0.000001';
  }
  if (key === 'isfirstpersonpass') return 'query.is_first_person';
  const exact: Record<string, string> = {
    ismoving: 'query.is_moving',
    ismovingfast: 'query.modified_move_speed > 0.01',
    issprinting: 'query.is_sprinting',
    isswimming: 'query.is_swimming',
    isonground: 'query.is_on_ground',
    isfallflying: 'query.is_gliding',
    isgliding: 'query.is_gliding',
    isalive: 'query.is_alive',
    isdead: '!query.is_alive',
    isinwater: 'query.is_in_water',
    isbaby: 'query.is_baby',
    isriding: 'query.is_riding',
    isangry: 'query.is_angry',
    isshiftkeydown: 'query.is_sneaking',
    iscrouching: 'query.is_sneaking',
    issneaking: 'query.is_sneaking',
    isusingitem: 'query.is_using_item',
    isblocking: 'query.is_using_item',
    ishurt: 'query.hurt_time > 0',
    isfalling: '!query.is_on_ground',
    isjumping: '!query.is_on_ground',
    ispassenger: 'query.is_riding',
    isgliding: 'query.is_gliding',
    isfallflying: 'query.is_gliding',
    isdeadordying: '!query.is_alive',
    isbaby: 'query.is_baby',
    iswet: 'query.is_in_water',
    isunderwater: 'query.is_underwater',
    isonfire: 'query.is_on_fire',
    isburning: 'query.is_on_fire',
    isattacking: 'variable.attack_time > 0.05',
  };
  return exact[key] ?? null;
}

function predicateForBlock(method: JvmMethodIR, blockStart: number): string | null {
  const block = method.blocks.find((item) => item.start === blockStart);
  if (!block) return null;
  const offsets = new Set(block.instructionOffsets);
  const calls = method.instructions
    .filter((instruction) => offsets.has(instruction.offset) && instruction.constant?.name)
    .map((instruction) => queryForCall(String(instruction.constant?.name), instruction.constant?.owner))
    .filter((value): value is string => Boolean(value));
  const unique = [...new Set(calls)];
  return unique.length === 1 ? unique[0] : null;
}

function branchConditionForSuccessor(method: JvmMethodIR, blockStart: number, successor: number): string | null {
  const block = blockAt(method, blockStart);
  if (!block) return null;
  const branch = method.instructions.find((instruction) =>
    block.instructionOffsets.includes(instruction.offset) &&
    CONDITIONAL_BRANCHES.has(instruction.opcode) &&
    instruction.branchTargets.length > 0,
  );
  if (!branch) return block.successors.length <= 1 ? '' : null;
  const predicate = predicateForBlock(method, blockStart);
  if (!predicate) return null;
  const taken = branch.branchTargets.includes(successor);
  if (branch.opcode === 0x99 || branch.opcode === 0xc6) return taken ? invertCondition(predicate) : predicate;
  if (branch.opcode === 0x9a || branch.opcode === 0xc7) return taken ? predicate : invertCondition(predicate);
  if (branch.opcode === 0x9f || branch.opcode === 0xa0) {
    const index = method.instructions.findIndex((instruction) => instruction.offset === branch.offset);
    const previous = index > 0 ? method.instructions[index - 1] : undefined;
    const comparesWithZero = previous?.opcode === 0x03 ||
      ((previous?.opcode === 0x10 || previous?.opcode === 0x11) && previous.operands[0] === 0);
    if (!comparesWithZero) return null;
    return branch.opcode === 0xa0 ? (taken ? predicate : invertCondition(predicate)) : (taken ? invertCondition(predicate) : predicate);
  }
  return null;
}

function pathConditionsToBlock(method: JvmMethodIR, targetStart: number): string[] {
  const entry = method.blocks.find((block) => block.start === 0) ?? method.blocks[0];
  if (!entry) return [];
  const paths: string[] = [];
  const visit = (offset: number, conditions: string[], visited: Set<number>, depth: number): void => {
    if (depth > 48 || paths.length >= 128) return;
    if (offset === targetStart) {
      if (conditions.length > 0) paths.push(conditions.map((condition) => '(' + condition + ')').join(' && '));
      return;
    }
    const block = blockAt(method, offset);
    if (!block) return;
    for (const successor of block.successors) {
      if (visited.has(successor)) continue;
      const condition = branchConditionForSuccessor(method, offset, successor);
      if (condition === null) continue;
      const next = condition ? [...conditions, condition] : conditions;
      const nextVisited = new Set(visited);
      nextVisited.add(successor);
      visit(successor, next, nextVisited, depth + 1);
    }
  };
  visit(entry.start, [], new Set([entry.start]), 0);
  return [...new Set(paths)];
}

function combinePathConditions(paths: string[]): string | null {
  if (paths.length === 0) return null;
  if (paths.length === 1) return paths[0];
  return paths.map((path) => '(' + path + ')').join(' || ');
}

function blockAt(method: JvmMethodIR, offset: number) {
  return method.blocks.find((block) => block.start === offset);
}

function clipIdsInBlock(
  method: JvmMethodIR,
  blockStart: number,
  known: Set<string>,
  rawAnimationFields: Map<string, RawAnimationFieldBinding> = new Map(),
): string[] {
  const block = blockAt(method, blockStart);
  if (!block) return [];
  const offsets = new Set(block.instructionOffsets);
  const instructions = method.instructions.filter((instruction) => offsets.has(instruction.offset));
  const stringClips = instructions
    .map(isStringConstant)
    .filter((value): value is string => Boolean(value && known.has(value)));
  const fieldClips = instructions
    .filter((instruction) => instruction.opcode === 0xb2 && instruction.constant?.kind === 'Fieldref' &&
      /RawAnimation/.test(instruction.constant.descriptor ?? '') && instruction.constant.owner && instruction.constant.name)
    .flatMap((instruction) => rawAnimationFields.get(`${instruction.constant!.owner}#${instruction.constant!.name}`)?.stages
      .filter((stage): stage is Extract<RawAnimationStageBinding, { kind: 'animation' }> => stage.kind === 'animation')
      .map((stage) => stage.clipId) ?? []);
  return [...new Set([...stringClips, ...fieldClips])];
}

function recoverInitialState(controller: JvmClassIR, enumClass: JvmClassIR, states: Set<string>): string | null {
  const constructor = controller.methods.filter((method) => method.name === '<init>' || method.name === '<clinit>');
  const found = new Set<string>();
  for (const method of constructor) {
    for (const instruction of method.instructions) {
      const ref = instruction.constant;
      if (ref?.kind === 'Fieldref' && ref.owner === enumClass.name && ref.name && states.has(ref.name)) found.add(ref.name);
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

function bytecodeNumber(instruction: JvmInstruction): number | null {
  const value = instruction.constant?.value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const op = instruction.opcode;
  if (op >= 0x02 && op <= 0x08) return op - 0x03;
  if (op === 0x10 || op === 0x11) return instruction.operands[0] ?? null;
  if (op === 0x0b || op === 0x0e) return 0;
  if (op === 0x0c || op === 0x0f) return 1;
  if (op === 0x0d) return 2;
  return null;
}

/** Recover javac's synthetic enum-switch map (enum constant -> generated case key). */
function enumSwitchMapKeys(classes: JvmClassIR[], enumClass: JvmClassIR): Map<string, Map<number, string>> {
  const output = new Map<string, Map<number, string>>();
  const stateNames = new Set(enumStateNames(enumClass));
  for (const owner of classes) {
    for (const method of owner.methods) {
      const instructions = method.instructions;
      for (let index = 0; index < instructions.length; index++) {
        const stateRef = instructions[index].constant;
        if (stateRef?.kind !== 'Fieldref' || stateRef.owner !== enumClass.name ||
            !stateRef.name || !stateNames.has(stateRef.name)) continue;
        const ordinalIndex = instructions.findIndex((instruction, at) =>
          at > index && at <= index + 6 && instruction.constant?.name === 'ordinal');
        if (ordinalIndex < 0) continue;
        const storeIndex = instructions.findIndex((instruction, at) =>
          at > ordinalIndex && at <= ordinalIndex + 6 && instruction.opcode === 0x4f);
        if (storeIndex < 0) continue;
        const mapRef = instructions.slice(0, index).reverse()
          .map((instruction) => instruction.constant)
          .find((constant) => constant?.kind === 'Fieldref' &&
            (String(constant.name ?? '').includes('$SwitchMap$') || String(constant.owner ?? '').includes('$SwitchMap$')));
        if (!mapRef?.name) continue;
        const keys = instructions.slice(ordinalIndex + 1, storeIndex)
          .map(bytecodeNumber)
          .filter((value): value is number => value !== null);
        const caseKey = keys[keys.length - 1];
        if (caseKey === undefined) continue;
        const mapping = output.get(mapRef.owner + '#' + mapRef.name) ?? output.get(mapRef.name) ?? new Map<number, string>();
        mapping.set(caseKey, stateRef.name);
        if (mapRef.owner) output.set(mapRef.owner + '#' + mapRef.name, mapping);
        output.set(mapRef.name, mapping);
      }
    }
  }
  return output;
}

function switchStateCases(method: JvmMethodIR, enumClass: JvmClassIR, classes: JvmClassIR[]): Array<{ state: string; target: number }> {
  const mappedSwitches = enumSwitchMapKeys(classes, enumClass);
  const stateNames = enumStateNames(enumClass);
  const cases: Array<{ state: string; target: number }> = [];
  for (const instruction of method.instructions) {
    if (instruction.opcode !== 0xaa && instruction.opcode !== 0xab) continue;
    const switchMapRef = method.instructions
      .filter((candidate) => candidate.offset < instruction.offset)
      .reverse()
      .map((candidate) => candidate.constant)
      .find((constant) => constant?.kind === 'Fieldref' &&
        (String(constant.name ?? '').includes('$SwitchMap$') || String(constant.owner ?? '').includes('$SwitchMap$')));
    const mapped = switchMapRef?.name
      ? (switchMapRef.owner ? mappedSwitches.get(switchMapRef.owner + '#' + switchMapRef.name) : undefined) ??
        mappedSwitches.get(switchMapRef.name)
      : undefined;
    const keys = instruction.opcode === 0xaa
      ? instruction.branchTargets.slice(1).map((_, index) => (instruction.operands[0] ?? 0) + index)
      : instruction.operands;
    for (let index = 0; index < keys.length; index++) {
      const state = mapped?.get(keys[index]) ?? (!switchMapRef ? stateNames[keys[index]] : undefined);
      const target = instruction.branchTargets[index + 1];
      if (state && target !== undefined) cases.push({ state, target });
    }
  }
  return cases;
}

function reachableClipIds(method: JvmMethodIR, start: number, known: Set<string>, maxDepth = 2): string[] {
  const queue: Array<{ offset: number; depth: number }> = [{ offset: start, depth: 0 }];
  const visited = new Set<number>(); const clips = new Set<string>();
  while (queue.length) {
    const current = queue.shift()!;
    if (visited.has(current.offset) || current.depth > maxDepth) continue;
    visited.add(current.offset);
    const block = blockAt(method, current.offset); if (!block) continue;
    for (const clip of clipIdsInBlock(method, block.start, known)) clips.add(clip);
    for (const successor of block.successors) if (!visited.has(successor)) queue.push({ offset: successor, depth: current.depth + 1 });
  }
  return [...clips];
}

function branchCondition(branch: JvmInstruction, predicate: string, taken: boolean): string | null {
  if (branch.opcode === 0x99 || branch.opcode === 0xc6) return taken ? '!' + predicate : predicate;
  if (branch.opcode === 0x9a || branch.opcode === 0xc7) return taken ? predicate : '!' + predicate;
  if (branch.opcode === 0x9f || branch.opcode === 0xa0) return branch.opcode === 0xa0 ? (taken ? predicate : '!' + predicate) : (taken ? '!' + predicate : predicate);
  return null;
}
function recoverStateBindings(
  controller: JvmClassIR,
  enumClass: JvmClassIR,
  states: Set<string>,
  knownClips: Set<string>,
  allClasses: JvmClassIR[],
): Map<string, string> {
  const bindings = new Map<string, string>();
  for (const method of controller.methods) {
    for (const block of method.blocks) {
      const referencedStates = stateReferences(
        method.instructions.filter((instruction) => block.instructionOffsets.includes(instruction.offset)),
        enumClass.name,
        states,
      );
      const clips = clipIdsInBlock(method, block.start, knownClips);
      if (referencedStates.length === 1 && clips.length === 1) bindings.set(referencedStates[0], clips[0]);
    }
    // javac enum switch bodies often contain clip constants in the case block but no enum
    // Fieldref: the enum was lowered to a synthetic int switch map before the tableswitch.
    for (const entry of switchStateCases(method, enumClass, allClasses)) {
      if (bindings.has(entry.state)) continue;
      const direct = clipIdsInBlock(method, entry.target, knownClips);
      const clips = direct.length === 1 ? direct : reachableClipIds(method, entry.target, knownClips, 2);
      if (clips.length === 1) bindings.set(entry.state, clips[0]);
    }
  }
  return bindings;
}

function recoverTransitions(
  controller: JvmClassIR,
  enumClass: JvmClassIR,
  states: Set<string>,
  allClasses: JvmClassIR[],
): Array<{ from: string; to: string; condition: string }> {
  const edges: Array<{ from: string; to: string; condition: string }> = [];
  const addEdge = (from: string, to: string, condition: string | null) => {
    if (condition && from !== to) edges.push({ from, to, condition });
  };
  for (const method of controller.methods) {
    for (const block of method.blocks) {
      const branch = method.instructions.find((instruction) =>
        block.instructionOffsets.includes(instruction.offset) &&
        CONDITIONAL_BRANCHES.has(instruction.opcode) &&
        instruction.branchTargets.length > 0,
      );
      if (!branch) continue;
      const predicate = predicateForBlock(method, block.start);
      if (!predicate) continue;
      const currentStates = stateReferences(
        method.instructions.filter((instruction) => block.instructionOffsets.includes(instruction.offset)),
        enumClass.name,
        states,
      );
      if (currentStates.length !== 1) continue;
      for (const successor of block.successors) {
        const targetBlock = blockAt(method, successor);
        if (!targetBlock) continue;
        const targets = stateReferences(
          method.instructions.filter((instruction) => targetBlock.instructionOffsets.includes(instruction.offset)),
          enumClass.name,
          states,
        );
        if (targets.length !== 1) continue;
        addEdge(currentStates[0], targets[0], branchCondition(branch, predicate, branch.branchTargets.includes(successor)));
      }
    }

    // Recover state context from tableswitch/lookupswitch case labels. Each branch's source
    // state comes from its case label; the destination remains an explicit enum constant in
    // the branch successor, so no transition is guessed from method or field names.
    for (const entry of switchStateCases(method, enumClass, allClasses)) {
      const queue: Array<{ offset: number; depth: number }> = [{ offset: entry.target, depth: 0 }];
      const visited = new Set<number>();
      while (queue.length) {
        const current = queue.shift()!;
        if (visited.has(current.offset) || current.depth > 4) continue;
        visited.add(current.offset);
        const block = blockAt(method, current.offset);
        if (!block) continue;
        const branch = method.instructions.find((instruction) =>
          block.instructionOffsets.includes(instruction.offset) &&
          CONDITIONAL_BRANCHES.has(instruction.opcode) && instruction.branchTargets.length > 0,
        );
        if (branch) {
          const predicate = predicateForBlock(method, block.start);
          if (predicate) {
            for (const successor of block.successors) {
              const targetBlock = blockAt(method, successor);
              if (!targetBlock) continue;
              const targets = stateReferences(
                method.instructions.filter((instruction) => targetBlock.instructionOffsets.includes(instruction.offset)),
                enumClass.name,
                states,
              );
              if (targets.length === 1) {
                addEdge(entry.state, targets[0], branchCondition(branch, predicate, branch.branchTargets.includes(successor)));
              }
            }
          }
        }
        for (const successor of block.successors) {
          if (!visited.has(successor)) queue.push({ offset: successor, depth: current.depth + 1 });
        }
      }
    }
  }
  return edges.filter((edge, index, all) =>
    all.findIndex((candidate) => candidate.from === edge.from && candidate.to === edge.to && candidate.condition === edge.condition) === index);
}

function invertCondition(condition: string): string {
  const value = condition.trim();
  if (value.startsWith('!(') && value.endsWith(')')) return value.slice(2, -1);
  if (value.startsWith('!') && !value.includes('&&') && !value.includes('||')) return value.slice(1);
  return `!(${value})`;
}

/**
 * GeckoLib-style controllers are often Java lambdas rather than enum state machines.
 * Recover a state graph only when a lambda's branch blocks lead directly to exact
 * animation-id constants and the branch predicate maps to a known Bedrock query.
 */
function recoverLambdaStates(
  controller: JvmClassIR,
  byName: Map<string, JvmClassIR>,
  knownClips: Set<string>,
  sourceClipIdToExportedClipId: Record<string, string> = {},
  animationLoopModes: Record<string, boolean | 'hold_on_last_frame'> = {},
): Array<{
  initialState: string; states: Record<string, unknown>; stateNames: string[];
  sourceMethod: string; controllerName: string; transitionTicks?: number; priority?: number;
}> {
  const graphs: Array<{
    initialState: string; states: Record<string, unknown>; stateNames: string[];
    sourceMethod: string; controllerName: string; transitionTicks?: number; priority?: number;
    animationLoopOverrides: Record<string, boolean | 'hold_on_last_frame'>;
  }> = [];
  const rawAnimationFields = recoverRawAnimationFieldBindings([...byName.values()], knownClips, sourceClipIdToExportedClipId, animationLoopModes);
  const seenMethods = new Set<string>();
  for (const registrationMethod of controller.methods) {
    for (const target of lambdaTargets(registrationMethod)) {
      const targetKey = target.owner + '#' + target.name + '#' + (target.descriptor ?? '') + '#' + target.controllerName + '#' + (target.priority ?? '');
      if (seenMethods.has(targetKey)) continue;
      seenMethods.add(targetKey);
      const lambdaClass = byName.get(target.owner);
      const lambdaMethod = lambdaClass?.methods.find((method) => method.name === target.name && (!target.descriptor || method.descriptor === target.descriptor));
      if (!lambdaMethod) continue;
      const recovered = new Map<string, { stages: RawAnimationStageBinding[]; condition: string; order: number }>();
      const animationLoopOverrides: Record<string, boolean | 'hold_on_last_frame'> = {};
      const controllerOverrideModes = new Map<string, boolean | 'hold_on_last_frame'>();
      let order = 0;
      for (const block of lambdaMethod.blocks) {
        const clips = clipIdsInBlock(lambdaMethod, block.start, knownClips, rawAnimationFields);
        const blockInstructions = lambdaMethod.instructions.filter((instruction) => block.instructionOffsets.includes(instruction.offset));
        const rawField = blockInstructions.find((instruction) => instruction.opcode === 0xb2 &&
          instruction.constant?.kind === 'Fieldref' && /RawAnimation/.test(instruction.constant.descriptor ?? '') &&
          instruction.constant.owner && instruction.constant.name);
        const rawBinding = rawField?.constant
          ? rawAnimationFields.get(`${rawField.constant.owner}#${rawField.constant.name}`)
          : undefined;
        const stages: RawAnimationStageBinding[] = rawBinding?.stages ??
          (clips.length === 1 ? [{ kind: 'animation', clipId: clips[0], loopMode: 'default' }] : []);
        if (stages.length === 0) continue;
        const condition = combinePathConditions(pathConditionsToBlock(lambdaMethod, block.start));
        if (!condition) continue;
        const entryKey = `${rawField?.constant?.owner ?? ''}#${rawField?.constant?.name ?? stages.map((stage) => stage.kind === 'animation' ? stage.clipId : `wait:${stage.waitTicks}`).join('->')}|${condition}`;
        if (recovered.has(entryKey)) continue;
        const terminalStageIndex = stages.findIndex((stage) => {
          if (stage.kind !== 'animation') return false;
          const mode = stage.loopMode === 'default'
            ? animationLoopModes[stage.clipId] === true
              ? 'loop'
              : animationLoopModes[stage.clipId] === 'hold_on_last_frame'
                ? 'hold_on_last_frame'
                : 'play_once'
            : stage.loopMode;
          return mode === 'loop' || mode === 'hold_on_last_frame';
        });
        const effectiveStages = terminalStageIndex >= 0 ? stages.slice(0, terminalStageIndex + 1) : stages;
        const localModes = new Map<string, boolean | 'hold_on_last_frame'>();
        let localConflict = false;
        for (const stage of effectiveStages) {
          if (stage.kind !== 'animation') continue;
          const mode = stage.loopMode === 'default'
            ? animationLoopModes[stage.clipId] === true
              ? 'loop'
              : animationLoopModes[stage.clipId] === 'hold_on_last_frame'
                ? 'hold_on_last_frame'
                : 'play_once'
            : stage.loopMode;
          const override = mode === 'loop' ? true : mode === 'hold_on_last_frame' ? 'hold_on_last_frame' : mode === 'play_once' ? false : undefined;
          if (override === undefined) continue;
          const previous = localModes.get(stage.clipId);
          if (previous !== undefined && previous !== override) localConflict = true;
          localModes.set(stage.clipId, override);
        }
        if (localConflict) continue;
        let controllerConflict = false;
        for (const [clipId, override] of localModes) {
          const previous = controllerOverrideModes.get(clipId);
          if (previous !== undefined && previous !== override) controllerConflict = true;
        }
        if (controllerConflict) continue;
        for (const [clipId, override] of localModes) {
          controllerOverrideModes.set(clipId, override);
          if (override !== (animationLoopModes[clipId] === true ? true : animationLoopModes[clipId] === 'hold_on_last_frame' ? 'hold_on_last_frame' : false)) {
            animationLoopOverrides[clipId] = override;
          }
        }
        recovered.set(entryKey, { stages: effectiveStages, condition, order: order++ });
      }
      if (recovered.size === 0) continue;
      const entries = [...recovered.values()].sort((a, b) => {
        const score = (condition: string) => ({
          and: condition.split('&&').length - 1,
          or: condition.split('||').length - 1,
          not: condition.split('!').length - 1,
        });
        const left = score(a.condition), right = score(b.condition);
        return right.and - left.and || left.or - right.or || left.not - right.not || a.order - b.order;
      });
      const states: Record<string, unknown> = { default: { animations: [], transitions: [] } };
      const stateNames = ['default'];
      const used = new Set(['default']);
      const defaultTransitions: Array<Record<string, string>> = [];
      const uniqueState = (base: string): string => {
        let candidate = base || 'state_chain';
        let suffix = 2;
        while (used.has(candidate)) candidate = `${base}_${suffix++}`;
        used.add(candidate);
        stateNames.push(candidate);
        return candidate;
      };
      for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
        const entry = entries[entryIndex];
        const firstClip = entry.stages.find((stage): stage is Extract<RawAnimationStageBinding, { kind: 'animation' }> => stage.kind === 'animation')?.clipId;
        const suffix = cleanIdentifier(firstClip?.split('.').pop() ?? `wait_${entryIndex + 1}`);
        const stageKeys = entry.stages.map((stage, index) =>
          uniqueState(index === 0 ? `state_${suffix}` : `state_${suffix}_stage_${index + 1}`),
        );
        defaultTransitions.push({ [stageKeys[0]]: entry.condition });
        for (let stageIndex = 0; stageIndex < entry.stages.length; stageIndex += 1) {
          const stage = entry.stages[stageIndex];
          const stateKey = stageKeys[stageIndex];
          const nextState = stageKeys[stageIndex + 1];
          if (stage.kind === 'wait') {
            const waitVariable = `variable.javabe_pal_wait_${cleanIdentifier(target.controllerName)}_${entryIndex + 1}_${stageIndex + 1}`;
            const destination = nextState ?? uniqueState(`await_release_${suffix}_${entryIndex + 1}`);
            if (!nextState) {
              states[destination] = { animations: [], transitions: [{ default: invertCondition(entry.condition) }] };
            }
            states[stateKey] = {
              animations: [],
              on_entry: [`${waitVariable} = query.life_time;`],
              transitions: [{ [destination]: `query.life_time - ${waitVariable} >= ${(stage.waitTicks / 20).toFixed(3)}` }],
            };
            continue;
          }
          const effectiveMode = stage.loopMode === 'default'
            ? animationLoopModes[stage.clipId] === true
              ? 'loop'
              : animationLoopModes[stage.clipId] === 'hold_on_last_frame'
                ? 'hold_on_last_frame'
                : 'play_once'
            : stage.loopMode;
          if (effectiveMode === 'loop' || effectiveMode === 'hold_on_last_frame') {
            states[stateKey] = { animations: [stage.clipId], transitions: [{ default: invertCondition(entry.condition) }] };
            continue;
          }
          if (nextState) {
            states[stateKey] = { animations: [stage.clipId], transitions: [{ [nextState]: 'query.any_animation_finished' }] };
          } else {
            const releaseState = uniqueState(`await_release_${suffix}_${entryIndex + 1}`);
            states[releaseState] = { animations: [], transitions: [{ default: invertCondition(entry.condition) }] };
            states[stateKey] = { animations: [stage.clipId], transitions: [{ [releaseState]: 'query.any_animation_finished' }] };
          }
        }
      }
      (states.default as { transitions: Array<Record<string, string>> }).transitions = defaultTransitions;
      graphs.push({
        initialState: 'default', states, stateNames, sourceMethod: target.name,
        controllerName: target.controllerName, transitionTicks: target.transitionTicks, priority: target.priority,
        animationLoopOverrides,
      });
    }
  }
  return graphs;
}

function ownerForController(controller: JvmClassIR, mobIds: string[], summaries: DecompileClassSummary[], playerClassNames: string[] = []): string | null {
  const playerClasses = new Set(playerClassNames.map((value) => value.split(' (')[0]));
  if (mobIds.includes('player') && playerClasses.has(controller.name)) return 'player';
  const ownRegistryIds = summaries
    .filter((summary) => summary.qualifiedClassName === controller.name)
    .flatMap((summary) => summary.registryIds ?? []);
  const ownMatches = [...new Set(ownRegistryIds)].filter((id) => mobIds.includes(id));
  if (ownMatches.length === 1) return ownMatches[0];
  const referencedOwners = new Set<string>();
  for (const method of controller.methods) {
    for (const reference of [...method.calls, ...method.fieldAccesses]) {
      if (reference.owner) referencedOwners.add(reference.owner);
    }
  }
  const matched = summaries
    .filter((summary) => summary.qualifiedClassName && referencedOwners.has(summary.qualifiedClassName))
    .flatMap((summary) => summary.registryIds ?? []);
  if (mobIds.includes('player') && [...referencedOwners].some((owner) => playerClasses.has(owner))) return 'player';
  const exact = [...new Set(matched)].filter((id) => mobIds.includes(id));
  if (exact.length === 1) return exact[0];
  return mobIds.length === 1 ? mobIds[0] : null;
}

/**
 * Reconstruct only graphs supported by explicit enum state references, a recovered constructor
 * initial state, branch guards mapped to Bedrock queries, and exact animation string bindings.
 * Unknown Java predicates or dynamic state dispatch are retained as withheld diagnostics rather
 * than replaced with periodic or guessed Molang conditions.
 */
/** Order player controllers like PAL's AnimationStack: low priorities first, high last.
 * For equal explicit PAL priorities, the first-registered layer is highest, so it must be emitted last.
 */
export function orderPlayerAnimationControllerIds(
  controllerIds: string[],
  controllers: SynthesizedController[],
): string[] {
  const metadata = new Map<string, { priority: number; sourceOrder: number }>();
  controllers.forEach((controller, sourceOrder) => {
    if (controller.ownerId === 'player' && controller.priority !== undefined && Number.isFinite(controller.priority)) {
      metadata.set(controller.controllerId, { priority: controller.priority, sourceOrder });
    }
  });
  return controllerIds
    .map((id, originalOrder) => ({ id, originalOrder, meta: metadata.get(id) }))
    .sort((left, right) => {
      const priorityDelta = (left.meta?.priority ?? 0) - (right.meta?.priority ?? 0);
      if (priorityDelta !== 0) return priorityDelta;
      if (left.meta && right.meta) return right.meta.sourceOrder - left.meta.sourceOrder;
      return left.originalOrder - right.originalOrder;
    })
    .map((entry) => entry.id);
}

export function synthesizeAnimationControllersFromBytecode(
  mobIds: string[],
  signals: ControllerSignals = {},
): ControllerSynthesis {
  const classes = signals.bytecodeClasses ?? [];
  const byName = new Map(classes.map((item) => [item.name, item]));
  const knownClips = new Set(signals.animationIds ?? []);
  const explicitNames = new Set([...(signals.controllerClasses ?? []), ...(signals.stateMachineClasses ?? [])]);
  const candidates = classes.filter((item) =>
    explicitNames.has(item.name) ||
    item.methods.some((method) => method.calls.some((call) => CONTROLLER_CALL.test([call.owner, call.name].filter(Boolean).join('.')))),
  );
  const enums = classes.filter(isEnumStateClass).map((item) => ({ item, names: enumStateNames(item) })).filter((entry) => entry.names.length > 1);
  const controllers: SynthesizedController[] = [];
  const files: Record<string, string> = {};
  const controllerIdsByOwner: Record<string, string[]> = {};
  const candidatesWithheld: Array<{ sourceClass: string; reason: string }> = [];
  let completeGraphsRecovered = 0;

  for (const candidate of candidates) {
    const enumCandidates = enums.filter(({ item }) =>
      candidate.fields.some((field) => field.descriptor.includes(item.name.replace(/\./g, '/'))) ||
      candidate.methods.some((method) => [...method.calls, ...method.fieldAccesses].some((reference) => reference.owner === item.name)),
    );
    if (enumCandidates.length === 0) {
      const lambdaGraphs = recoverLambdaStates(candidate, byName, knownClips, signals.sourceClipIdToExportedClipId, signals.animationLoopModes);
      const ownerId = ownerForController(candidate, mobIds, signals.entityClasses ?? [], signals.playerClassNames ?? []);
      if (lambdaGraphs.length > 0 && ownerId) {
        const modId = ownerId.split(':')[0] || 'java_mod';
        const className = candidate.name.split('.').pop() ?? 'controller';
        const usedNames = new Set<string>();
        for (const lambdaGraph of lambdaGraphs) {
          let token = cleanIdentifier(lambdaGraph.controllerName || lambdaGraph.sourceMethod);
          if (usedNames.has(token)) token += '_' + cleanIdentifier(lambdaGraph.sourceMethod);
          usedNames.add(token);
          const controllerId = 'controller.animation.' + cleanIdentifier(modId + '.' + className + '.' + token);
          const filePath = 'animation_controllers/' + cleanIdentifier(className + '_' + token) + '.controller.json';
          const states = JSON.parse(JSON.stringify(lambdaGraph.states)) as Record<string, Record<string, unknown>>;
          if (lambdaGraph.transitionTicks !== undefined && Number.isFinite(lambdaGraph.transitionTicks) && lambdaGraph.transitionTicks >= 0) {
            const blendSeconds = Math.round((lambdaGraph.transitionTicks / 20) * 1000) / 1000;
            for (const stateName of lambdaGraph.stateNames) {
              if (stateName !== 'default') states[stateName].blend_transition = blendSeconds;
            }
          }
          const json = JSON.stringify({ format_version: '1.10.0', animation_controllers: {
            [controllerId]: { initial_state: lambdaGraph.initialState, states },
          } }, null, 2);
          files[filePath] = json;
          controllers.push({
            filePath, controllerId, ownerId, sourceClass: candidate.name,
            priority: lambdaGraph.priority,
            animationLoopOverrides: lambdaGraph.animationLoopOverrides,
            kind: 'animation-controller', states: lambdaGraph.stateNames, json,
          });
          controllerIdsByOwner[ownerId] = [...(controllerIdsByOwner[ownerId] ?? []), controllerId];
          completeGraphsRecovered += 1;
        }
      } else {
        const referencesRawAnimationField = candidate.methods.some((method) =>
          method.instructions.some((instruction) =>
            instruction.opcode === 0xb2 && /RawAnimation/.test(instruction.constant?.descriptor ?? ''),
          ),
        );
        candidatesWithheld.push({ sourceClass: candidate.name, reason: lambdaGraphs.length > 0
          ? 'The lambda graph was recovered but its owning entity could not be resolved uniquely.'
          : referencesRawAnimationField
            ? 'PAL RawAnimation fields were referenced but no complete single-stage branch graph could be recovered. Single-stage thenPlay/thenLoop/thenPlayAndHold bindings are supported; multi-stage thenPlayXTimes/thenWait chains and unresolved animation resource ids are deliberately withheld rather than flattened.'
            : 'No enum graph or branch-to-clip lambda graph with recognized query guards was recovered.' });
      }
      continue;
    }
    if (enumCandidates.length !== 1) {
      candidatesWithheld.push({ sourceClass: candidate.name, reason: 'More than one enum state type is referenced; ownership of transitions is ambiguous.' });
      continue;
    }
    const enumClass = enumCandidates[0].item;
    const stateNames = enumCandidates[0].names;
    const states = new Set(stateNames);
    const initialState = recoverInitialState(candidate, enumClass, states);
    const bindings = recoverStateBindings(candidate, enumClass, states, knownClips, classes);
    const transitions = recoverTransitions(candidate, enumClass, states, classes);
    const ownerId = ownerForController(candidate, mobIds, signals.entityClasses ?? [], signals.playerClassNames ?? []);
    if (!initialState || bindings.size !== stateNames.length || transitions.length === 0 || !ownerId) {
      const missing = [
        !initialState ? 'initial state is not unambiguous in constructor bytecode' : '',
        bindings.size !== stateNames.length ? 'not every enum state has an exact animation-id string binding in its state block' : '',
        transitions.length === 0 ? 'no branch-to-state transition with a recognized Bedrock query guard was recovered' : '',
        !ownerId ? 'controller owner could not be resolved to exactly one discovered entity' : '',
      ].filter(Boolean);
      candidatesWithheld.push({ sourceClass: candidate.name, reason: missing.join('; ') });
      continue;
    }
    const statesJson: Record<string, unknown> = {};
    for (const state of stateNames) {
      const outgoing = transitions.filter((edge) => edge.from === state);
      statesJson[state] = {
        animations: [bindings.get(state)],
        transitions: outgoing.map((edge) => ({ [edge.to]: edge.condition })),
      };
    }
    const modId = ownerId.split(':')[0] || 'java_mod';
    const controllerId = 'controller.animation.' + cleanIdentifier(modId + '.' + candidate.name.split('.').pop());
    const filePath = 'animation_controllers/' + cleanIdentifier(candidate.name.split('.').pop()) + '.controller.json';
    const json = JSON.stringify({ format_version: '1.10.0', animation_controllers: {
      [controllerId]: { initial_state: initialState, states: statesJson },
    } }, null, 2);
    files[filePath] = json;
    controllers.push({
      filePath, controllerId, ownerId, sourceClass: candidate.name,
      kind: signals.stateMachineClasses?.includes(candidate.name) ? 'state-machine' : 'animation-controller',
      states: stateNames, json,
    });
    controllerIdsByOwner[ownerId] = [...(controllerIdsByOwner[ownerId] ?? []), controllerId];
    completeGraphsRecovered += 1;
  }

  return {
    controllers, files, controllerIdsByOwner,
    analysis: {
      bytecodeClassesInspected: classes.length,
      controllerCandidates: candidates.length,
      stateEnumsFound: enums.length,
      completeGraphsRecovered,
      candidatesWithheld,
    },
  };
}

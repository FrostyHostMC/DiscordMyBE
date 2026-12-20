/**
 * Universal animation-state inference.
 *
 * Java animation mods start clips from code (mixins, GeckoLib controllers, PlayerAnimator layers).
 * When that code is present, the bytecode/source adapters recover the exact condition. Very often
 * it is not: a resource pack ships only `player_animation/*.json`, a GeckoLib mob's controller is a
 * lambda the decompiler cannot resolve, or the mod obfuscates its state machine. Leaving every such
 * clip inert means the port "installs" but nothing animates.
 *
 * This module is the universal fallback. It decomposes each clip identifier into semantic facets
 * (motion, direction, posture, airborne, action, held item) using a vocabulary shared by every
 * Minecraft animation format, then composes a Bedrock condition from queries that are valid in the
 * destination context. It is deliberately conservative:
 *
 *  - a token is only used when the whole identifier decomposes into known words or ignorable
 *    filler ("backflip" does not become "back" + something); unknown words lower confidence;
 *  - conditions are made mutually exclusive inside a layer from the SIBLING clips actually present
 *    (a walk clip only excludes sprinting when the pack ships a run clip, and so on);
 *  - two clips that resolve to the same facet signature are never both started — the canonical one
 *    is kept and the variant is reported;
 *  - emotes, cinematics and anything without a recognised state stay unresolved;
 *  - every result is tagged as inferred so reports never present it as source-verified.
 *
 * Nothing here is specific to one mod: the same rules apply to every archive.
 */

export type InferenceTarget = 'player' | 'mob';

type Motion = 'idle' | 'walk' | 'run';
type Posture = 'sneak' | 'swim' | 'crawl' | 'glide' | 'ride' | 'sleep' | 'sit' | 'fly' | 'water' | 'climb';
type Air = 'jump' | 'fall' | 'air' | 'rise' | 'sink';
type Action = 'attack' | 'hurt' | 'guard' | 'bow' | 'crossbow' | 'throw' | 'eat' | 'use' | 'death' | 'hold' | 'spawn' | 'tame';
type Item = 'sword' | 'axe' | 'pickaxe' | 'shovel' | 'hoe' | 'bow' | 'crossbow' | 'trident' | 'spear' | 'shield' | 'mace' | 'food';

interface Facets {
  motion?: Motion;
  backward?: boolean;
  postures: Set<Posture>;
  air?: Air;
  action?: Action;
  item?: Item;
  vehicle?: string;
  unknownTokens: string[];
  recognisedTokens: string[];
}

const VOCAB: Record<string, (f: Facets) => void> = {};
const word = (words: string[], apply: (f: Facets) => void) => { for (const w of words) VOCAB[w] = apply; };

word(['idle', 'idling', 'stand', 'standing', 'still', 'breath', 'breathe', 'breathing', 'neutral', 'static', 'stationary', 'wait', 'waiting'], (f) => { f.motion = f.motion ?? 'idle'; });
word(['walk', 'walking', 'walks', 'move', 'moving', 'movement', 'locomotion', 'stroll', 'strolling', 'step', 'steps'], (f) => { if (f.motion !== 'run') f.motion = 'walk'; });
word(['run', 'running', 'runs', 'sprint', 'sprinting', 'jog', 'jogging', 'gallop', 'galloping', 'charge', 'charging', 'dash', 'dashing'], (f) => { f.motion = 'run'; });
word(['back', 'backward', 'backwards', 'reverse', 'reversed', 'retreat', 'retreating'], (f) => { f.backward = true; });
word(['sneak', 'sneaking', 'crouch', 'crouching', 'crouched', 'shift', 'stealth'], (f) => { f.postures.add('sneak'); });
word(['swim', 'swimming', 'swims', 'paddle', 'paddling', 'underwater'], (f) => { f.postures.add('swim'); });
word(['crawl', 'crawling', 'prone'], (f) => { f.postures.add('crawl'); });
word(['glide', 'gliding', 'elytra'], (f) => { f.postures.add('glide'); });
word(['fly', 'flying', 'flight', 'hover', 'hovering', 'flap', 'flapping'], (f) => { f.postures.add('fly'); });
word(['ride', 'riding', 'mount', 'mounted', 'saddle', 'saddled', 'passenger'], (f) => { f.postures.add('ride'); });
const VEHICLES: Record<string, string[]> = {
  boat: ['minecraft:boat', 'minecraft:chest_boat'], raft: ['minecraft:boat', 'minecraft:chest_boat'],
  minecart: ['minecraft:minecart', 'minecraft:chest_minecart', 'minecraft:hopper_minecart', 'minecraft:tnt_minecart', 'minecraft:command_block_minecart'], cart: ['minecraft:minecart'],
  horse: ['minecraft:horse', 'minecraft:donkey', 'minecraft:mule', 'minecraft:skeleton_horse', 'minecraft:zombie_horse'],
  donkey: ['minecraft:donkey'], mule: ['minecraft:mule'], pig: ['minecraft:pig'], strider: ['minecraft:strider'], camel: ['minecraft:camel'], llama: ['minecraft:llama'],
};
for (const vehicle of Object.keys(VEHICLES)) word([vehicle], (f) => { f.postures.add('ride'); f.vehicle = vehicle; });
word(['sit', 'sitting', 'seated'], (f) => { f.postures.add('sit'); });
word(['sleep', 'sleeping', 'asleep', 'bed', 'lay', 'lying', 'laying'], (f) => { f.postures.add('sleep'); });
word(['jump', 'jumping', 'leap', 'leaping', 'hop', 'hopping'], (f) => { f.air = 'jump'; });
word(['fall', 'falling', 'airborne', 'midair', 'inair', 'land', 'landing'], (f) => { f.air = f.air ?? 'fall'; });
word(['air'], (f) => { f.air = f.air ?? 'air'; });
word(['climb', 'climbing', 'climbs', 'ladder', 'vine', 'vines', 'scaffold', 'scaffolding'], (f) => { f.postures.add('climb'); });
word(['creative'], (f) => { f.postures.add('fly'); });
word(['forward', 'forwards'], (f) => { f.motion = f.motion ?? 'walk'; });
word(['water', 'wade', 'wading', 'tread', 'treading', 'float', 'floating'], (f) => { f.postures.add('water'); });
word(['up', 'ascend', 'ascending', 'rise', 'rising', 'upward', 'upwards'], (f) => { f.air = 'rise'; });
word(['down', 'descend', 'descending', 'sink', 'sinking', 'downward', 'downwards', 'dive', 'diving'], (f) => { f.air = 'sink'; });
word(['attack', 'attacking', 'swing', 'swinging', 'punch', 'punching', 'slash', 'slashing', 'strike', 'striking', 'stab', 'stabbing', 'smash', 'chop', 'combo', 'melee', 'bite', 'biting', 'claw', 'slam', 'mine', 'mining', 'dig', 'digging'], (f) => { f.action = 'attack'; });
word(['hurt', 'damage', 'damaged', 'flinch', 'stagger', 'staggered', 'knockback', 'stun', 'stunned', 'pain'], (f) => { f.action = 'hurt'; });
word(['block', 'blocking', 'guard', 'guarding', 'parry', 'parrying', 'defend', 'defending'], (f) => { f.action = 'guard'; });
word(['aim', 'aiming', 'draw', 'drawing', 'pull', 'pulling'], (f) => { f.action = f.action ?? 'bow'; });
word(['throw', 'throwing', 'toss'], (f) => { f.action = 'throw'; });
word(['eat', 'eating', 'drink', 'drinking', 'consume', 'consuming', 'feed', 'feeding'], (f) => { f.action = 'eat'; });
word(['use', 'using', 'interact', 'interacting', 'cast', 'casting'], (f) => { f.action = f.action ?? 'use'; });
word(['death', 'die', 'dies', 'dying', 'dead'], (f) => { f.action = 'death'; });
word(['hold', 'holding', 'held', 'carry', 'carrying', 'wield', 'wielding'], (f) => { f.action = f.action ?? 'hold'; });
word(['spawn', 'spawning', 'emerge', 'emerging'], (f) => { f.action = f.action ?? 'spawn'; });
word(['sword', 'swords', 'blade', 'katana', 'dagger'], (f) => { f.item = 'sword'; });
word(['axe', 'axes'], (f) => { f.item = 'axe'; });
word(['pickaxe', 'pick'], (f) => { f.item = 'pickaxe'; });
word(['shovel', 'spade'], (f) => { f.item = 'shovel'; });
word(['hoe'], (f) => { f.item = 'hoe'; });
word(['bow'], (f) => { f.item = 'bow'; f.action = f.action ?? 'bow'; });
word(['crossbow'], (f) => { f.item = 'crossbow'; f.action = f.action === 'attack' ? 'attack' : 'crossbow'; });
word(['trident'], (f) => { f.item = 'trident'; });
word(['spear', 'lance', 'javelin'], (f) => { f.item = 'spear'; });
word(['shield'], (f) => { f.item = 'shield'; f.action = f.action ?? 'guard'; });
word(['mace', 'hammer'], (f) => { f.item = 'mace'; });
word(['food'], (f) => { f.item = 'food'; f.action = f.action ?? 'eat'; });

/** Filler that never changes meaning. */
const IGNORABLE = new Set([
  'animation', 'animations', 'anim', 'anims', 'player', 'players', 'pose', 'poses', 'loop', 'looping', 'cycle',
  'default', 'normal', 'basic', 'base', 'main', 'new', 'custom', 'generic', 'state', 'tp', 'third', 'person',
  'thirdperson', 'body', 'full', 'fullbody', 'controller', 'clip', 'motion', 'action', 'v', 'ver', 'version',
  'start', 'end', 'front', 'slow', 'fast', 'normal', 'simple', 'entity', 'mob', 'model',
  'left', 'right', 'side', 'in', 'on', 'the', 'a', 'and', 'with', 'to', 'of', 'ground', 'grounded',
]);
/** Cinematic/emote words: a clip carrying one of these is never auto-started. */
const NEVER_AUTO = new Set([
  'emote', 'emotes', 'dance', 'dancing', 'wave', 'waving', 'cinematic', 'cutscene', 'intro', 'outro', 'taunt',
  'celebrate', 'celebration', 'flip', 'backflip', 'frontflip', 'pose_test', 'test', 'debug', 'tpose', 't_pose',
  'phase', 'transition', 'transform', 'roar', 'summon', 'special', 'ultimate', 'skill', 'ability',
]);

const VOCAB_WORDS = Object.keys(VOCAB).filter((w) => w.length >= 3).sort((a, b) => b.length - a.length);
const IGNORABLE_WORDS = [...IGNORABLE].filter((w) => w.length >= 3).sort((a, b) => b.length - a.length);

/** Split a compound token into known words only if it decomposes completely ("idlesneak"). */
function decompose(token: string): string[] | null {
  if (VOCAB[token] || IGNORABLE.has(token)) return [token];
  const memo = new Map<number, string[] | null>();
  const walk = (start: number): string[] | null => {
    if (start === token.length) return [];
    if (memo.has(start)) return memo.get(start)!;
    for (const candidate of [...VOCAB_WORDS, ...IGNORABLE_WORDS]) {
      if (!token.startsWith(candidate, start)) continue;
      const rest = walk(start + candidate.length);
      if (rest) { const result = [candidate, ...rest]; memo.set(start, result); return result; }
    }
    memo.set(start, null);
    return null;
  };
  return walk(0);
}

export function clipNameTokens(name: string): string[] {
  const segments = name.replace(/\\/g, '/').split(/[.:/]+/).filter(Boolean);
  // The last segment carries the state; earlier ones are namespaces ("animation.mymod.zombie.walk").
  const tail = segments[segments.length - 1] ?? name;
  return tail
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Za-z])(\d)/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0 && !/^\d+$/.test(token) && !/^v\d+$/.test(token));
}

export function parseClipFacets(name: string): Facets | null {
  const facets: Facets = { postures: new Set(), unknownTokens: [], recognisedTokens: [] };
  const tokens = clipNameTokens(name);
  if (tokens.length === 0) return null;
  for (const token of tokens) {
    if (NEVER_AUTO.has(token)) return null;
    const parts = decompose(token);
    if (!parts) { facets.unknownTokens.push(token); continue; }
    for (const part of parts) {
      if (IGNORABLE.has(part)) continue;
      const apply = VOCAB[part];
      if (apply) { apply(facets); facets.recognisedTokens.push(part); }
    }
  }
  const recognised = facets.motion || facets.backward || facets.postures.size > 0 || facets.air || facets.action || facets.item;
  return recognised ? facets : null;
}

// ── Destination conditions ──────────────────────────────────────────────────────────────────────
const SPEED = 'query.modified_move_speed';
const MOVING = `${SPEED} > 0.05`;
const STILL = `${SPEED} <= 0.05`;
// Movement DIRECTION has no client query on minecraft:player (query.position_delta logs "called
// without an entity specified" there), so backwards clips are resolved by the behaviour script.

const POSTURE_CONDITION: Record<Posture, { player?: string; mob?: string }> = {
  sneak: { player: 'query.is_sneaking', mob: 'query.is_sneaking' },
  swim: { player: 'query.is_swimming', mob: '(query.is_swimming || query.is_in_water)' },
  crawl: { player: 'query.is_crawling' },
  glide: { player: 'query.is_gliding', mob: 'query.is_gliding' },
  // Creative flight has no client query on the player; elytra flight is 'glide'.
  fly: { mob: '!query.is_on_ground' },
  ride: { player: 'query.is_riding', mob: 'query.is_riding' },
  sit: { player: 'query.is_riding', mob: 'query.is_sitting' },
  sleep: { player: 'query.is_sleeping', mob: 'query.is_sleeping' },
  water: { player: '(query.is_in_water && !query.is_swimming)', mob: 'query.is_in_water' },
  // No client query reports ladder/vine climbing on either target: such clips play on demand.
  climb: {},
};
const AIR_CONDITION: Record<Air, string> = {
  jump: '(!query.is_on_ground && query.vertical_speed > 0.0)',
  fall: '(!query.is_on_ground && query.vertical_speed <= 0.0)',
  air: '!query.is_on_ground',
  rise: 'query.vertical_speed > 0.0',
  sink: 'query.vertical_speed < 0.0',
};
const HELD: Record<Item, string> = {
  sword: "query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_sword')",
  axe: "query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_axe')",
  pickaxe: "query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_pickaxe')",
  shovel: "query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_shovel')",
  hoe: "query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_hoe')",
  bow: "query.is_item_name_any('slot.weapon.mainhand', 0, 'minecraft:bow')",
  crossbow: "query.is_item_name_any('slot.weapon.mainhand', 0, 'minecraft:crossbow')",
  trident: "query.is_item_name_any('slot.weapon.mainhand', 0, 'minecraft:trident')",
  spear: "(query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_spear') || query.is_item_name_any('slot.weapon.mainhand', 0, 'minecraft:trident'))",
  shield: "(query.is_item_name_any('slot.weapon.mainhand', 0, 'minecraft:shield') || query.is_item_name_any('slot.weapon.offhand', 0, 'minecraft:shield'))",
  mace: "query.is_item_name_any('slot.weapon.mainhand', 0, 'minecraft:mace')",
  food: "query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_food')",
};
const ACTION_CONDITION: Record<Action, { player?: string; mob?: string }> = {
  attack: { player: 'variable.attack_time > 0.0', mob: '(query.is_delayed_attacking || variable.attack_time > 0.0)' },
  hurt: { player: 'query.hurt_time > 0', mob: 'query.hurt_time > 0' },
  guard: { player: 'query.is_using_item', mob: 'query.is_using_item' },
  bow: { player: 'query.is_using_item', mob: 'query.is_charging' },
  crossbow: { player: 'query.is_using_item', mob: 'query.is_charging' },
  throw: { player: 'query.is_using_item', mob: 'query.is_charging' },
  eat: { player: 'query.is_using_item', mob: 'query.is_eating' },
  use: { player: 'query.is_using_item', mob: 'query.is_using_item' },
  death: { player: '!query.is_alive', mob: '!query.is_alive' },
  hold: { player: 'true', mob: 'true' },
  spawn: { mob: 'query.life_time < 1.0' },
  tame: { mob: 'query.is_tamed' },
};
/** Default item for an action when the name carries none (shield for guard, bow for aim). */
const ACTION_DEFAULT_ITEM: Partial<Record<Action, Item>> = { guard: 'shield', bow: 'bow', crossbow: 'crossbow', throw: 'spear' };

const ACTION_PRIORITY: Record<Action, number> = {
  death: 100, hurt: 90, attack: 80, guard: 70, crossbow: 65, bow: 65, throw: 65, eat: 60, use: 55, hold: 40, spawn: 95, tame: 30,
};
const CONCEPT_OF_ACTION: Record<Action, string> = {
  death: 'hurt', hurt: 'hurt', attack: 'attacking', guard: 'using-item', bow: 'using-item', crossbow: 'using-item', throw: 'using-item',
  eat: 'using-item', use: 'using-item', hold: 'using-item', spawn: 'idle', tame: 'idle',
};

export interface InferredClipState {
  clipId: string;
  concept: string;
  condition: string;
  layer: 'base' | 'overlay';
  /** Higher = more specific; used to order controller states so specific states are tested first. */
  priority: number;
  facets: string[];
  note: string;
  /** Set when the state is resolved by the behaviour script instead of a client condition. */
  movementScript?: { backward: true; sneaking?: boolean; inWater?: boolean };
}

export interface InferenceCandidate {
  clipId: string;
  /** Identifier carrying the state words (source clip key or file name). */
  name: string;
  /** Bones the clip animates; arm/item-only clips are overlays. */
  bones: string[];
}

export interface InferenceResult {
  inferred: Map<string, InferredClipState>;
  /** Clips recognised but withheld because a more canonical clip owns the same state. */
  variants: Array<{ clipId: string; canonical: string; signature: string }>;
}

function signature(f: Facets): string {
  return [
    f.vehicle ?? '-',
    f.motion ?? '-', f.backward ? 'back' : '-', [...f.postures].sort().join('+') || '-',
    f.air ?? '-', f.action ?? '-', f.item ?? '-',
  ].join('|');
}

const ARM_OR_ITEM_BONE = /arm|hand|item|sleeve|weapon|shield|finger|wrist|elbow|forearm/i;

/**
 * Infers activation conditions for a set of sibling clips that share one owner (the player, or one
 * mob). Siblings matter: exclusions are derived from what the archive actually ships.
 */
export function inferClipStates(candidates: InferenceCandidate[], target: InferenceTarget, siblingNames: string[] = []): InferenceResult {
  const parsed = candidates
    .map((candidate) => ({ candidate, facets: parseClipFacets(candidate.name) }))
    .filter((entry): entry is { candidate: InferenceCandidate; facets: Facets } => entry.facets !== null);

  // Canonical selection per identical state signature.
  const variants: InferenceResult['variants'] = [];
  const bySignature = new Map<string, Array<{ candidate: InferenceCandidate; facets: Facets }>>();
  for (const entry of parsed) {
    const key = signature(entry.facets);
    bySignature.set(key, [...(bySignature.get(key) ?? []), entry]);
  }
  const kept: Array<{ candidate: InferenceCandidate; facets: Facets }> = [];
  for (const [key, group] of bySignature) {
    const ranked = [...group].sort((a, b) =>
      a.facets.unknownTokens.length - b.facets.unknownTokens.length ||
      a.candidate.name.split(/[.:/]+/).length - b.candidate.name.split(/[.:/]+/).length ||
      b.candidate.bones.length - a.candidate.bones.length ||
      a.candidate.name.length - b.candidate.name.length,
    );
    kept.push(ranked[0]);
    for (const other of ranked.slice(1)) variants.push({ clipId: other.candidate.clipId, canonical: ranked[0].candidate.clipId, signature: key });
  }

  // A clip carrying unrecognised words is only auto-started when no cleaner sibling (including
  // clips resolved from source evidence) already owns the same recognised state: the unknown word
  // is probably the very thing that distinguishes it ("climbing_backwards" vs "walking_backwards").
  const siblingSignatures = new Map<string, number>();
  for (const name of siblingNames) {
    const facets = parseClipFacets(name);
    if (facets) siblingSignatures.set(signature(facets), Math.min(siblingSignatures.get(signature(facets)) ?? Infinity, facets.unknownTokens.length));
  }
  for (let index = kept.length - 1; index >= 0; index -= 1) {
    const entry = kept[index];
    if (entry.facets.unknownTokens.length === 0) continue;
    const cleaner = siblingSignatures.get(signature(entry.facets));
    if (cleaner !== undefined && cleaner < entry.facets.unknownTokens.length) {
      variants.push({ clipId: entry.candidate.clipId, canonical: '(source-resolved sibling)', signature: signature(entry.facets) });
      kept.splice(index, 1);
    }
  }

  // Sibling facets (including clips resolved elsewhere, passed by name) drive exclusions.
  const siblingFacets = [
    ...kept.map((entry) => entry.facets),
    ...siblingNames.map((name) => parseClipFacets(name)).filter((f): f is Facets => f !== null),
  ];
  const layerOf = (entry: { candidate: InferenceCandidate; facets: Facets }): 'base' | 'overlay' => {
    const f = entry.facets;
    if (f.action === 'death' || f.action === 'spawn') return 'base';
    if (f.action) return 'overlay';
    const bones = entry.candidate.bones;
    if (target === 'player' && bones.length > 0 && bones.every((bone) => ARM_OR_ITEM_BONE.test(bone))) return 'overlay';
    return 'base';
  };
  const postureCond = (p: Posture) => POSTURE_CONDITION[p][target];

  const inferred = new Map<string, InferredClipState>();
  for (const entry of kept) {
    const f = entry.facets;
    const layer = layerOf(entry);
    const parts: string[] = [];
    const facetsUsed: string[] = [];
    const sameLayerSiblings = siblingFacets.filter((s) => s !== f && (s.action ? 'overlay' : 'base') === (f.action ? 'overlay' : 'base'));

    // Posture.
    let postureUnsupported = false;
    for (const posture of f.postures) {
      const condition = postureCond(posture);
      if (!condition) { postureUnsupported = true; break; }
      parts.push(condition);
      facetsUsed.push(posture);
    }
    if (postureUnsupported) continue;
    if (target === 'player' && f.vehicle) {
      parts.push(`query.is_riding_any_entity_of_type(${VEHICLES[f.vehicle].map((id) => `'${id}'`).join(', ')})`);
      facetsUsed.push(f.vehicle);
    }

    // Action (+ held item).
    if (f.action) {
      const condition = ACTION_CONDITION[f.action][target];
      if (!condition) continue;
      if (condition !== 'true') parts.push(condition);
      facetsUsed.push(f.action);
    }
    const item = f.item ?? (f.action ? ACTION_DEFAULT_ITEM[f.action] : undefined);
    if (item) {
      if (target === 'player') parts.push(HELD[item]);
      facetsUsed.push(item);
    }
    if (f.action === 'hold' && !item) continue; // "hold" alone says nothing about what is held

    // Airborne.
    if (f.air) { parts.push(AIR_CONDITION[f.air]); facetsUsed.push(f.air); }

    // Motion. A posture/air clip without motion words is that posture's idle when a moving sibling
    // with the same posture exists; otherwise it covers the whole posture.
    const samePosture = (s: Facets) => [...s.postures].sort().join('+') === [...f.postures].sort().join('+') && !s.action === !f.action && !s.air === !f.air;
    const movingSiblingInPosture = sameLayerSiblings.some((s) => samePosture(s) && (s.motion === 'walk' || s.motion === 'run'));
    const motion = f.motion ?? (movingSiblingInPosture && !f.action && !f.backward && !f.air ? 'idle' : undefined);
    if (motion === 'idle') { parts.push(STILL); facetsUsed.push('idle'); }
    if (motion === 'walk') {
      parts.push(MOVING);
      if (sameLayerSiblings.some((s) => samePosture(s) && s.motion === 'run')) parts.push('!query.is_sprinting');
      facetsUsed.push('walk');
    }
    if (motion === 'run') { parts.push(target === 'player' ? 'query.is_sprinting' : `${SPEED} > 0.7`); facetsUsed.push('run'); }

    // Direction: a backwards clip is started by the behaviour script from server velocity vs view
    // direction (supported postures only); forward clips stay on the client controller.
    if (f.backward) {
      if (target !== 'player') continue;
      const unsupported = [...f.postures].filter((posture) => posture !== 'sneak' && posture !== 'water');
      if (unsupported.length > 0 || f.air || f.action || f.item) continue;
      facetsUsed.push('backward');
      inferred.set(entry.candidate.clipId, {
        clipId: entry.candidate.clipId,
        concept: 'moving-backward',
        condition: '',
        layer: 'base',
        priority: 50 + f.postures.size * 10,
        facets: facetsUsed,
        movementScript: { backward: true, sneaking: f.postures.has('sneak'), inWater: f.postures.has('water') },
        note: `Inferred from clip identity (${facetsUsed.join(', ')}); no client query exposes movement direction on the player, so the behaviour script plays it while the velocity points behind the view direction.`,
      });
      continue;
    }

    // Base-layer exclusions from sibling postures and engine postures that replace locomotion.
    if (layer === 'base' && !f.action) {
      const siblingPostures = new Set(sameLayerSiblings.flatMap((s) => [...s.postures]));
      const engineExclusive: Posture[] = target === 'player' ? ['ride', 'sleep', 'glide', 'swim', 'crawl'] : ['sleep'];
      for (const posture of new Set<Posture>([...siblingPostures, ...engineExclusive])) {
        if (f.postures.has(posture)) continue;
        const condition = postureCond(posture);
        if (!condition || parts.includes(condition)) continue; // never negate what this clip requires
        if (!parts.includes(`!${condition}`) && !parts.includes(`!(${condition})`)) parts.push(condition.startsWith('(') ? `!${condition}` : `!(${condition})`);
      }
      if (!f.air && sameLayerSiblings.some((s) => s.air && samePostureIgnoringAir(s, f))) parts.push('query.is_on_ground');
    }
    // Overlay exclusions: an item action only excludes a sibling with the same action and a more
    // specific posture, e.g. "shield" excludes "shield_sneak".
    if (layer === 'overlay' && f.action) {
      for (const sibling of sameLayerSiblings) {
        if (sibling.action !== f.action || (sibling.item ?? '') !== (f.item ?? '')) continue;
        for (const posture of sibling.postures) {
          if (f.postures.has(posture)) continue;
          const condition = postureCond(posture);
          if (condition && !parts.includes(`!(${condition})`) && !parts.includes(`!${condition}`)) parts.push(condition.startsWith('(') ? `!${condition}` : `!(${condition})`);
        }
      }
    }

    if (parts.length === 0) continue;
    const concept = f.action
      ? CONCEPT_OF_ACTION[f.action]
      : f.postures.has('sneak') ? 'sneaking'
        : f.postures.has('swim') ? 'swimming'
          : f.postures.has('ride') || f.postures.has('sit') ? 'riding'
            : f.air ? 'airborne'
              : motion === 'run' ? 'sprinting'
                : motion === 'walk' || f.backward ? 'moving'
                  : 'idle';
    const priority = (f.action ? ACTION_PRIORITY[f.action] : 0) + f.postures.size * 10 + (f.air ? 8 : 0) + (f.backward ? 4 : 0) + (motion === 'run' ? 3 : motion === 'walk' ? 2 : 0) + (item ? 1 : 0);
    inferred.set(entry.candidate.clipId, {
      clipId: entry.candidate.clipId,
      concept,
      condition: parts.join(' && '),
      layer,
      priority,
      facets: facetsUsed,
      note: `Inferred from clip identity (${facetsUsed.join(', ')})${f.unknownTokens.length ? `; unrecognised word(s) ${f.unknownTokens.join(', ')} ignored` : ''}. No Java condition was recoverable, so this is an approximation built from engine queries and must be checked in game.`,
    });
  }
  return { inferred, variants };
}

function samePostureIgnoringAir(a: Facets, b: Facets): boolean {
  return [...a.postures].sort().join('+') === [...b.postures].sort().join('+') && !a.action === !b.action;
}

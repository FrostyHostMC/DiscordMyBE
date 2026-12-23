import { resolveJavaSoundEvent } from '@/utils/soundConverter';
import { liftJavaAbilities } from '@/utils/javaAbilityLift';
import type { ExtractedZipEntry } from '@/utils/zip';
import { translateJavaCommand } from '@/utils/javaCommandTranslator';

/**
 * Universal Palladium power port.
 *
 * Palladium (and any framework with the same data layout) describes superpowers as JSON:
 *   data/<ns>/palladium/powers/**.json        -> { abilities: { <name>: { type, conditions, ... } } }
 *   data/<ns>/palladium/item_powers/**.json   -> { slot, item: [...], power }
 *
 * Bedrock has no such framework, so the powers are compiled into a data table plus a small
 * runtime in the behaviour pack script. Every ability that has a Bedrock form is carried over;
 * every ability that does not is counted with its reason. Nothing here is keyed on one mod.
 */

const decoder = new TextDecoder();
const POWER_PATH = /(?:^|\/)data\/([^/]+)\/palladium\/powers\/(.+)\.json$/i;
const ITEM_POWER_PATH = /(?:^|\/)data\/([^/]+)\/palladium\/item_powers\/(.+)\.json$/i;

type Json = Record<string, unknown>;

interface CompiledAbility {
  name: string;
  type: string;
  unlock: unknown[];
  enable: unknown[];
  first: string[];
  tick: string[];
  last: string[];
  effects: Array<{ effect: string; level: number; note: string }>;
  /** Source icon reference (`ns:path`), only used to build the HUD; removed from the runtime table. */
  icon?: string;
  /** Two-character HUD icon code, set for key-driven abilities shown on the generated ability bar. */
  hud?: string;
  /** Palladium animation timer: the ability keeps an integer `value` that rises to this maximum while enabled and falls to 0 while not. */
  timer?: number;
  /** Palladium energy bar spent per game tick while the ability is enabled. */
  energy?: { bar: string; amount: number };
}

export interface PalladiumPortReport {
  powers: number;
  itemBindings: number;
  abilities: number;
  carried: number;
  commandsTranslated: number;
  commandsDropped: number;
  approximated: Array<{ ability: string; note: string }>;
  notPorted: Array<{ reason: string; count: number }>;
  grantFunctions: number;
  keyAbilities: number;
  /** One line per ability class lifted from the mod's bytecode. */
  liftLog: string[];
}

const ALWAYS_ON = new Set([
  'palladium:command', 'palladium:dummy', 'palladium:attribute_modifier', 'palladium:damage_immunity',
  'eop:aoe_command',
]);
const SUPPORTED_CONDITIONS = new Set([
  'palladium:has_tag', 'palladium:not', 'palladium:and', 'palladium:or', 'palladium:objective_score',
  'palladium:item_in_slot', 'palladium:ability_enabled', 'palladium:ability_unlocked',
  'palladium:is_under_water', 'palladium:has_effect', 'palladium:dimension', 'palladium:mod_loaded',
  'palladium:crouching', 'palladium:sprinting', 'palladium:interval', 'palladium:has_power',
  'palladium:action', 'palladium:toggle', 'palladium:activation', 'palladium:held',
  'jbe:jump_down', 'palladium:ability_integer_property', 'palladium:animation_timer_ability',
  'palladium:health', 'palladium:entity_type',
  'palladium:on_ground', 'palladium:in_water', 'palladium:is_moving', 'palladium:is_fast_flying',
  'palladium:is_hovering_or_flying', 'palladium:is_hovering_or_levitating', 'palladium:pose', 'palladium:empty_slot',
  'palladium:experience_level_buyable', 'palladium:scoreboard_score_buyable',
  'palladium:ability_ticks', 'palladium:ability_first_tick', 'palladium:ability_on_cooldown', 'palladium:is_hovering',
  'palladium:has_movement_input', 'palladium:energy_bar', 'palladium:is_in_rain',
]);

const REASON_KEY_DRIVEN = 'needs a custom key press, which Bedrock cannot bind';
const REASON_RENDER = 'visual layer (render layer, animation or HUD) is handled by the resource-pack stages, not by a power';

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9_.-]/g, '_');

function asRecord(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
}
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * Condition types whose exact id varies per mod/namespace but whose SUFFIX names a well-known
 * shared-addon-library or community-convention check (e.g. a wall-climb API, a mainhand/offhand
 * cast check). Matched by suffix, not by any specific mod's namespace, so this covers any mod that
 * registers a custom condition of that shape -- nothing here is hardcoded to one mod.
 */
const GENERIC_CONDITION_SUFFIXES = [':is_mainhand', ':on_wall', ':wall_move'];
function genericConditionSuffix(type: string): string | null {
  for (const suf of GENERIC_CONDITION_SUFFIXES) if (type.endsWith(suf)) return suf;
  return null;
}

function conditionsSupported(list: unknown[]): boolean {
  return list.every((raw) => {
    const cond = asRecord(raw);
    if (!cond || typeof cond.type !== 'string') return false;
    if (!SUPPORTED_CONDITIONS.has(cond.type) && !genericConditionSuffix(cond.type)) return false;
    if (Array.isArray(cond.conditions)) return conditionsSupported(cond.conditions);
    return true;
  });
}

/** Java vanilla sound event -> Bedrock sound event name. Mod-namespaced sounds keep their id (the sound stage registers them). */
const ENTITY_SOUND_ACTIONS: Record<string, string> = { ambient: 'say', hurt: 'hurt', death: 'death', step: 'step' };
function bedrockSoundName(sound: string): { name: string; approximate: boolean } {
  const ns = sound.includes(':') ? sound.split(':')[0] : 'minecraft';
  if (ns !== 'minecraft') return { name: sound, approximate: false };
  const id = sound.replace(/^minecraft:/, '');
  const mapped = resolveJavaSoundEvent(id);
  if (mapped) return { name: mapped.replace(/\//g, '.').replace(/_\d+$/, ''), approximate: false };
  const m = /^entity\.([a-z_]+)\.(ambient|hurt|death|step)$/.exec(id);
  if (m) return { name: `mob.${m[1]}.${ENTITY_SOUND_ACTIONS[m[2]]}`, approximate: true };
  return { name: id, approximate: true };
}

/** Java particle -> Bedrock particle identifier (each identifier checked against the bedrock-samples resource pack). */
const JAVA_PARTICLE_TO_BEDROCK: Record<string, string> = {
  snowflake: 'minecraft:snowflake_particle', heart: 'minecraft:heart_particle', happy_villager: 'minecraft:villager_happy',
  angry_villager: 'minecraft:villager_angry', crit: 'minecraft:basic_crit_particle', flame: 'minecraft:basic_flame_particle',
  smoke: 'minecraft:basic_smoke_particle', large_smoke: 'minecraft:basic_smoke_particle', lava: 'minecraft:lava_particle',
  note: 'minecraft:note_particle', soul: 'minecraft:soul_particle', totem_of_undying: 'minecraft:totem_particle',
  glow: 'minecraft:glow_particle', white_smoke: 'minecraft:white_smoke_particle', sneeze: 'minecraft:sneeze',
  electric_spark: 'minecraft:electric_spark_particle', splash: 'minecraft:water_splash_particle',
  explosion: 'minecraft:large_explosion', explosion_emitter: 'minecraft:huge_explosion_emitter',
  dragon_breath: 'minecraft:dragon_breath_fire', enchant: 'minecraft:enchanting_table_particle',
  enchanted_hit: 'minecraft:magic_critical_hit_emitter', effect: 'minecraft:mobspell_emitter', witch: 'minecraft:witchspell_emitter',
  end_rod: 'minecraft:endrod', portal: 'minecraft:basic_portal_particle', bubble: 'minecraft:basic_bubble_particle',
  dripping_honey: 'minecraft:honey_drip_particle', soul_fire_flame: 'minecraft:soul_particle',
};
function bedrockParticle(id: string): string | null {
  const ns = id.includes(':') ? id.split(':')[0] : 'minecraft';
  const path = id.replace(/^[^:]*:/, '');
  return ns === 'minecraft' ? (JAVA_PARTICLE_TO_BEDROCK[path] ?? null) : id;
}

/** Abilities Palladium-style mods describe by shape (numeric fields), ported through Script API natives and effects. */
function applyGenericAbility(type: string, ability: Json, compiled: CompiledAbility, report: PalladiumPortReport, name: string): boolean {
  const num = (...keys: string[]): number | null => {
    for (const k of keys) { const v = Number(ability[k]); if (ability[k] !== undefined && ability[k] !== null && Number.isFinite(v)) return v; }
    return null;
  };
  const approx = (text: string) => report.approximated.push({ ability: name, note: text });
  const bare = type.replace(/^[^:]*:/, '');
  if (bare === 'healing') {
    compiled.tick = [`#heal ${num('amount') ?? 1} ${Math.max(1, Math.round(num('frequency') ?? 20))}`];
    return true;
  }
  if (bare === 'size' && num('scale') !== null) {
    compiled.first = [`#scale ${Math.min(16, Math.max(0.1, num('scale') as number))}`];
    compiled.last = ['#scale 1'];
    approx(`size ${num('scale')} applied through the scale component (hit-box and camera follow the engine's own scaling)`);
    return true;
  }
  if (bare === 'restrict_slots') {
    const slots = strings(ability.slots).filter((slot) => ['head', 'chest', 'legs', 'feet', 'offhand'].includes(slot));
    if (slots.length === 0) return false;
    compiled.tick = [`#restrict ${slots.join(' ')}`];
    const extra = strings(ability.slots).length - slots.length;
    if (extra > 0) approx(`${extra} modded equipment slot(s) (trinkets/curios) do not exist in Bedrock and are ignored`);
    return true;
  }
  if (bare === 'invisibility') { compiled.effects.push({ effect: 'invisibility', level: 0, note: 'invisibility ability granted as the Invisibility effect' }); return true; }
  if (/fire_immunity$/.test(bare)) { compiled.effects.push({ effect: 'fire_resistance', level: 0, note: 'fire immunity granted as Fire Resistance' }); return true; }
  if (/(^|_)invulnerable$/.test(bare)) { compiled.effects.push({ effect: 'resistance', level: 4, note: 'invulnerability granted as Resistance 5' }); return true; }
  if (bare === 'screenshake') {
    const intensity = Math.min(4, Math.max(0.1, ((num('vertical_intensity') ?? 1) + (num('horizontal_intensity') ?? 1)) / 4));
    const seconds = Math.max(0.1, (num('duration') ?? 10) / 20);
    compiled.first = [`camerashake add @s ${intensity.toFixed(2)} ${seconds.toFixed(2)} positional`];
    return true;
  }
  if (/projectile$/.test(bare) || bare === 'shoot') {
    const speed = num('velocity', 'speed') ?? 1.5;
    const data = asRecord(ability.entity_data) ?? {};
    const fiery = data.ExplosionBlockInteraction !== undefined || Number(data.ExplosionPower) > 0 || data.Fire === true;
    compiled.first = [`#shoot ${speed} ${fiery ? 1 : 0}`];
    approx(`projectile fired as a vanilla ${fiery ? 'fireball' : 'arrow'} (the mod's projectile entity is not carried)`);
    return true;
  }
  if (bare === 'energy_beam') {
    const range = Math.max(1, num('max_distance') ?? 16);
    const damage = num('damage') ?? 0;
    compiled.tick = [`#beam ${range} 3 minecraft:electric_spark_particle`];
    if (damage > 0) compiled.tick.push(`#beamdmg ${range} ${damage}`);
    approx('energy beam drawn as a particle line with ray damage (the beam texture is not carried)');
    return true;
  }
  const knock = num('knockback');
  const radius = num('radius');
  if (radius !== null && knock !== null && num('damage') === null) {
    compiled.first = [`#blast ${radius} ${knock} 0`];
    return true;
  }
  const motion = num('motion', 'motion_strength', 'boost_strength');
  if (motion !== null && motion > 0) {
    if (/dash|leap|jump|bounce|roll/.test(bare)) compiled.first = [`#launch ${motion} ${num('y_motion_boost') ?? 0.4}`];
    else compiled.tick = [`#launch ${(motion * 0.15).toFixed(3)} 0`];
    approx(`${bare} motion ${motion} applied as an impulse along the view direction`);
    return true;
  }
  return false;
}

function translateAll(cmds: string[], report: PalladiumPortReport): string[] {
  const out: string[] = [];
  for (const cmd of cmds) {
    const result = translateJavaCommand(cmd);
    if (result.ok && result.bedrock) { out.push(result.bedrock); report.commandsTranslated += 1; }
    else report.commandsDropped += 1;
  }
  return out;
}

function approximateAttribute(ability: Json): { effect: string; level: number; note: string } | null {
  const full = String(ability.attribute ?? '').replace(/^minecraft:/, '');
  const attribute = full.replace(/^generic\./, '').replace(/^[a-z_]+:/, '');
  const amount = Number(ability.amount);
  const operation = Number(ability.operation ?? 0);
  if (!Number.isFinite(amount) || amount === 0) return null;
  const up = amount > 0;
  const lvl = (n: number) => Math.max(0, Math.min(9, Math.round(n) - 1));
  const out = (effect: string, level: number, note: string) => ({ effect, level, note: `${note} approximated as ${effect.replace(/_/g, ' ')} ${level + 1} (Bedrock cannot add a raw attribute modifier)` });
  switch (attribute) {
    case 'attack_damage':
      return up ? out('strength', lvl(amount / 3), `+${amount} attack damage`) : out('weakness', lvl(Math.abs(amount) / 4), `${amount} attack damage`);
    case 'max_health':
      return up ? out('health_boost', lvl(amount / 4), `+${amount} max health`) : null;
    case 'movement_speed': {
      // Addition adds to the 0.1 base speed; multiply operations are fractions of it. Speed/Slowness change it by 20% / 15% per level.
      const fraction = operation === 0 ? amount / 0.1 : amount;
      return up ? out('speed', lvl(fraction / 0.2), `+${Math.round(fraction * 100)}% movement speed`) : out('slowness', lvl(Math.abs(fraction) / 0.15), `${Math.round(fraction * 100)}% movement speed`);
    }
    case 'armor':
    case 'armor_toughness':
    case 'knockback_resistance': {
      // Each armor point blocks about 4% of damage; Resistance blocks 20% per level (capped at level 5).
      const reduction = attribute === 'armor' ? amount * 0.04 : attribute === 'armor_toughness' ? amount * 0.02 : amount * 0.5;
      if (!up || reduction < 0.1) return null;
      return out('resistance', Math.min(4, lvl(reduction / 0.2)), `+${amount} ${attribute.replace(/_/g, ' ')}`);
    }
    case 'jump_power':
    case 'leaping':
      return up ? out('jump_boost', lvl(amount / 0.1), `+${amount} jump height`) : null;
    case 'fall_resistance':
      return up ? out('slow_falling', 0, `+${amount} fall resistance`) : null;
    case 'swim_speed':
      return up ? out('dolphins_grace', 0, `+${amount} swim speed`) : null;
    case 'destroy_speed':
      return up ? out('haste', lvl(amount / 0.2), `+${amount} mining speed`) : null;
    case 'entity_gravity':
    case 'gravity':
      // Any mod that reduces the vanilla gravity attribute (flight/hover/float/low-gravity abilities) --
      // Bedrock has no raw gravity knob, so a reduction is approximated as Slow Falling (descends gently,
      // no fall damage). An increase (falls faster) has no Bedrock equivalent and is left unported.
      return !up ? out('slow_falling', 0, `${amount} gravity`) : null;
    default:
      return null;
  }
}

function effectsFromImmunity(ability: Json): Array<{ effect: string; level: number; note: string }> {
  const sources = strings(ability.damage_sources).map((s) => s.toLowerCase());
  const out: Array<{ effect: string; level: number; note: string }> = [];
  const has = (re: RegExp) => sources.some((s) => re.test(s));
  if (has(/fire|lava|burn/)) out.push({ effect: 'fire_resistance', level: 0, note: 'fire damage immunity approximated as Fire Resistance' });
  if (has(/fall|fly_into_wall|kinetic/)) out.push({ effect: 'slow_falling', level: 0, note: 'fall damage immunity approximated as Slow Falling' });
  if (has(/drown/)) out.push({ effect: 'water_breathing', level: 0, note: 'drowning immunity approximated as Water Breathing' });
  if (has(/explosion|projectile|arrow|magic/)) out.push({ effect: 'resistance', level: 1, note: 'explosion/projectile immunity approximated as Resistance 2 (partial, Bedrock cannot filter by damage source)' });
  return out;
}

/** Bedrock inputs a script can actually observe, offered to the user for every key-driven ability. */
export const KEY_TRIGGERS: Array<{ id: string; label: string }> = [
  { id: 'sneak', label: 'Sneak (crouch) press' },
  { id: 'jump', label: 'Jump press' },
  { id: 'use_item', label: 'Use / right-click the held item' },
  { id: 'sneak_use_item', label: 'Sneak + use the held item' },
  { id: 'attack', label: 'Hit an entity' },
  { id: 'chat', label: 'Type !<ability name> in chat' },
  { id: 'none', label: 'Leave unbound' },
];
const KEY_CONDITION_TYPES = new Set(['palladium:action', 'palladium:toggle', 'palladium:activation', 'palladium:held']);
export const HUD_SLOTS = 6;
export const HUD_MARK = '\u00a77\u00a77\u00a79\u00a7r';
const DEFAULT_CYCLE = ['sneak', 'jump', 'sneak_use_item', 'attack'];

export interface KeyAbility {
  /** `<power id>#<ability name>`: the key every mapping is stored under. */
  id: string;
  powerId: string;
  abilityName: string;
  /** Human text shown beside the mapping. */
  label: string;
  mode: 'press' | 'toggle' | 'hold' | 'timed';
  /** How the Java mod bound it (right click, or the power's ability key). */
  javaKey: string;
  defaultTrigger: string;
  /** `power` abilities run in the generated power runtime; `lang` keys fire a Bedrock script event for the mod's own handler. */
  kind?: 'power' | 'lang';
  /** Script event fired when a `lang` key's input happens: `<namespace>:<key>`. */
  event?: string;
}

function findKeyCondition(list: unknown[]): Json | null {
  for (const raw of list) {
    const cond = asRecord(raw);
    if (!cond) continue;
    if (typeof cond.type === 'string' && KEY_CONDITION_TYPES.has(cond.type)) return cond;
    if (Array.isArray(cond.conditions)) {
      const nested = findKeyCondition(cond.conditions);
      if (nested) return nested;
    }
  }
  return null;
}

function prettify(name: string): string {
  return name.replace(/[._-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim();
}

function modeOf(type: string): KeyAbility['mode'] {
  if (type === 'palladium:toggle') return 'toggle';
  if (type === 'palladium:held') return 'hold';
  if (type === 'palladium:activation') return 'timed';
  return 'press';
}

/**
 * Finds every ability a player must trigger with a key in the Java mod and proposes a default
 * Bedrock input for it. Defaults never reuse an input inside one power, so a freshly ported mod
 * works without any choices; the interface lets the user change each one.
 */
export function detectPalladiumKeyAbilities(entries: ExtractedZipEntry[]): KeyAbility[] {
  const found: KeyAbility[] = [];
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const match = entry.path.replace(/\\/g, '/').match(POWER_PATH);
    if (!match) continue;
    let json: Json | null = null;
    try { json = asRecord(JSON.parse(decoder.decode(entry.data))); } catch { json = null; }
    const abilityMap = json ? asRecord(json.abilities) : null;
    if (!abilityMap) continue;
    const powerId = `${match[1]}:${match[2]}`;
    const powerLabel = typeof json!.name === 'string' ? (json!.name as string) : prettify(match[2].split('/').pop() ?? match[2]);
    let used = 0;
    for (const [name, rawAbility] of Object.entries(abilityMap)) {
      const ability = asRecord(rawAbility);
      const conditions = ability ? asRecord(ability.conditions) : null;
      const enabling = conditions && Array.isArray(conditions.enabling) ? conditions.enabling : [];
      const key = findKeyCondition(enabling);
      if (!ability || !key) continue;
      const javaKey = String(key.key_type ?? 'key_bind');
      let defaultTrigger: string;
      if (javaKey === 'right_click') defaultTrigger = 'use_item';
      else if (used < DEFAULT_CYCLE.length) defaultTrigger = DEFAULT_CYCLE[used++];
      else defaultTrigger = 'chat';
      const title = typeof ability.title === 'string' && ability.title.trim() ? (ability.title as string).trim() : prettify(name);
      found.push({
        id: `${powerId}#${name}`, powerId, abilityName: name,
        label: `${title} — ${powerLabel}`,
        mode: modeOf(String(key.type)),
        javaKey: javaKey === 'right_click' ? 'right-click' : 'ability key',
        defaultTrigger,
      });
    }
  }
  return found;
}

const LANG_PATH = /(?:^|\/)assets\/([^/]+)\/lang\/en_us\.json$/i;

/**
 * Java key bindings declared by any mod show up in its language file as `key.<namespace>.<name>`.
 * Each one becomes a mapping row, and when its Bedrock input happens the script fires
 * `scriptevent <namespace>:<name>`, the standard hook a Bedrock handler listens for.
 */
export function detectLangKeyBinds(entries: ExtractedZipEntry[]): KeyAbility[] {
  const found: KeyAbility[] = [];
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const match = entry.path.replace(/\\/g, '/').match(LANG_PATH);
    if (!match || match[1] === 'minecraft') continue;
    let lang: Json | null = null;
    try { lang = asRecord(JSON.parse(decoder.decode(entry.data))); } catch { lang = null; }
    if (!lang) continue;
    const ns = match[1];
    let used = 0;
    for (const [key, value] of Object.entries(lang)) {
      const m = key.match(/^key\.([^.]+)\.(.+)$/);
      if (!m || m[1] === 'categories' || m[1] === 'category' || typeof value !== 'string') continue;
      const name = m[2];
      found.push({
        id: `${ns}#key.${name}`, powerId: ns, abilityName: name,
        label: `${value} — ${ns}`,
        mode: 'press', javaKey: 'Java key bind',
        defaultTrigger: used < DEFAULT_CYCLE.length ? DEFAULT_CYCLE[used++] : 'chat',
        kind: 'lang', event: `${ns}:${slug(name)}`,
      });
    }
  }
  return found;
}

/** Everything the key-mapping panel lists: power abilities and plain Java key binds. */
export function detectKeyAbilities(entries: ExtractedZipEntry[]): KeyAbility[] {
  return [...detectPalladiumKeyAbilities(entries), ...detectLangKeyBinds(entries)];
}

export function portPalladiumPowers(
  entries: ExtractedZipEntry[],
  keyMappings: Record<string, string> = {},
  clientEntities: ReadonlySet<string> = new Set<string>(),
): {
  script: string;
  /** Form entities the script spawns: the pack's own entity each render layer shows, and the AI-less copy made for it. */
  forms: Array<{ source: string; form: string; anims: string[] }>;
  /** Icons the generated ability-bar HUD needs: HUD code -> source archive path (empty source = generic icon). */
  hudIcons: Array<{ code: string; source: string }>;
  files: Record<string, string>;
  report: PalladiumPortReport;
} {
  const report: PalladiumPortReport = {
    powers: 0, itemBindings: 0, abilities: 0, carried: 0, commandsTranslated: 0, commandsDropped: 0,
    approximated: [], notPorted: [], grantFunctions: 0, keyAbilities: 0, liftLog: [],
  };
  const lift = liftJavaAbilities(entries);
  report.liftLog = lift.log;
  const reasons = new Map<string, number>();
  const note = (reason: string) => reasons.set(reason, (reasons.get(reason) ?? 0) + 1);

  const powers: Array<{ id: string; abilities: CompiledAbility[]; bars?: Record<string, { max: number; inc: number; start: number }> }> = [];
  const bindings: Array<{ slot: string; items: string[]; power: string }> = [];
  const files: Record<string, string> = {};
  const forms = new Map<string, { source: string; form: string; anims: string[] }>();
  const layerTriggers = new Map<string, Map<string, string>>();
  const entryText = new Map<string, ExtractedZipEntry>();
  for (const entry of entries) if (!entry.isDirectory) entryText.set(entry.path.replace(/\\/g, '/').toLowerCase(), entry);
  const layerForm = (layerId: string): { source: string; form: string; anims: string[] } | null => {
    const m = layerId.match(/^([^:]+):(.+)$/);
    if (!m) return null;
    const entry = entryText.get(`assets/${m[1]}/palladium/render_layers/${m[2]}.json`.toLowerCase());
    if (!entry) return null;
    const models: string[] = [];
    const walk = (node: unknown) => {
      const rec = asRecord(node);
      if (!rec) return;
      const m = rec.model;
      if (typeof m === 'string') models.push(m);
      else {
        // {normal, slim} or {base, variables}: the first geometry string is the one to show.
        const mr = asRecord(m);
        const first = mr && (mr.normal ?? mr.base ?? mr.default ?? Object.values(mr).find((v) => typeof v === 'string'));
        if (typeof first === 'string') models.push(first);
      }
      if (Array.isArray(rec.animation_controller)) {
        for (const ctl of rec.animation_controller) {
          const cr = asRecord(ctl); const trig = cr && asRecord(cr.triggers);
          if (!cr || !trig || typeof cr.name !== 'string') continue;
          for (const [tn, steps] of Object.entries(trig)) {
            const st = Array.isArray(steps) ? asRecord(steps[0]) : null;
            if (st && typeof st.animation === 'string') triggers.set(`${cr.name}/${tn}`, st.animation);
          }
        }
      }
      if (Array.isArray(rec.layers)) for (const child of rec.layers) walk(child);
    };
    const triggers = new Map<string, string>();
    try { walk(JSON.parse(new TextDecoder().decode(entry.data))); } catch { return null; }
    layerTriggers.set(layerId, triggers);
    const VARIANT_ORDER = ['default', 'prototype', '10k'];
    let source: string | null = null;
    let stem = '';
    for (const model of models) {
      if (!/geo\.json$/i.test(model)) continue;
      const ns = model.includes(':') ? model.split(':')[0] : m[1];
      const base = model.replace(/^[^:]*:/, '').split('/').pop()!.replace(/\.geo\.json$/i, '').toLowerCase();
      if (!/#/.test(base)) {
        if (clientEntities.has(`${ns}:${base}`)) { source = `${ns}:${base}`; stem = base; break; }
        continue;
      }
      // A #VARIABLE in the name (per-skin geometry): use the pack's own variant, default skin first.
      const rx = new RegExp(`^${ns}:${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/#[a-z0-9_]+/gi, '([a-z0-9_]+)')}$`);
      const hits = [...clientEntities].filter((id) => rx.test(id));
      hits.sort((a, b) => {
        const ra = VARIANT_ORDER.findIndex((v) => a.endsWith(`_${v}`)); const rb = VARIANT_ORDER.findIndex((v) => b.endsWith(`_${v}`));
        return (ra < 0 ? 9 : ra) - (rb < 0 ? 9 : rb) || a.localeCompare(b);
      });
      if (hits[0]) { source = hits[0]; stem = hits[0].split(':')[1]; break; }
    }
    if (!source) return null;
    return { source, form: `jbe_form:${slug(m[1])}_${slug(stem)}`, anims: [] };
  };

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const path = entry.path.replace(/\\/g, '/');
    const power = path.match(POWER_PATH);
    const binding = path.match(ITEM_POWER_PATH);
    if (!power && !binding) continue;
    let json: Json | null = null;
    try { json = asRecord(JSON.parse(decoder.decode(entry.data))); } catch { json = null; }
    if (!json) continue;

    if (binding) {
      const items = strings(json.item).map((item) => item.replace(/^[^:]*:/, '').toLowerCase());
      if (items.length && typeof json.power === 'string') {
        bindings.push({ slot: String(json.slot ?? 'mainhand'), items, power: json.power as string });
        report.itemBindings += 1;
      }
      continue;
    }

    const id = `${power![1]}:${power![2]}`;
    const abilityMap = asRecord(json.abilities);
    if (!abilityMap) continue;
    const abilities: CompiledAbility[] = [];
    // Energy bars the power declares: a capped counter that refills by `auto_increase_per_tick` and is spent by abilities.
    const bars: Record<string, { max: number; inc: number; start: number }> = {};
    for (const [barName, rawBar] of Object.entries(asRecord(json.energy_bars) ?? {})) {
      const bar = asRecord(rawBar); if (!bar) continue;
      const max = Number(bar.max) > 0 ? Number(bar.max) : 100;
      const inc = Number(bar.auto_increase_per_tick) || 0;
      bars[barName] = { max, inc, start: Number.isFinite(Number(bar.start)) ? Number(bar.start) : (inc > 0 ? 0 : max) };
    }
    for (const [name, rawAbility] of Object.entries(abilityMap)) {
      const ability = asRecord(rawAbility);
      if (!ability || typeof ability.type !== 'string') continue;
      report.abilities += 1;
      const type = ability.type;
      const conditions = asRecord(ability.conditions) ?? {};
      const unlock = Array.isArray(conditions.unlocking) ? conditions.unlocking : [];
      const liftedAbility = lift.abilities.get(type);
      const enable = [...(Array.isArray(conditions.enabling) ? conditions.enabling : []), ...(liftedAbility?.conditions ?? [])];
      if (!conditionsSupported(unlock) || !conditionsSupported(enable)) {
        note('uses a condition Bedrock cannot evaluate');
        continue;
      }
      const compiled: CompiledAbility = { name, type, unlock, enable, first: [], tick: [], last: [], effects: [], icon: typeof ability.icon === 'string' ? (ability.icon as string) : '' };

      if (liftedAbility) {
        if (liftedAbility.tickOps.length === 0) { note(`ability class ${liftedAbility.className.split('/').pop()} has no operation the porter recognises yet`); continue; }
        compiled.tick = liftedAbility.tickOps;
        if (liftedAbility.unlifted.length) report.approximated.push({ ability: name, note: `class partly lifted; not translated: ${liftedAbility.unlifted.join(', ')}` });
      } else if (type === 'palladium:command') {
        compiled.first = translateAll(strings(ability.first_tick_commands), report);
        compiled.tick = translateAll(strings(ability.commands), report);
        compiled.last = translateAll(strings(ability.last_tick_commands), report);
      } else if (type === 'eop:aoe_command' || type === 'palladium:aoe_command') {
        const radius = Math.max(1, Math.round(Number(ability.radius) || 5));
        const inner = translateAll(strings(ability.commands), report).map((cmd) => `execute as @e[r=${radius},tag=!jbe_caster] run ${cmd}`);
        if (inner.length) {
          compiled.tick = ability.include_caster === false
            ? ['tag @s add jbe_caster', ...inner, 'tag @s remove jbe_caster']
            : inner.map((c) => c.replace(',tag=!jbe_caster', ''));
        }
      } else if (/damage$/.test(type) && Number.isFinite(Number(ability.damage)) && Number.isFinite(Number(ability.radius))) {
        const radius = Math.max(1, Math.round(Number(ability.radius) || 3));
        const amount = Math.max(0, Number(ability.damage));
        const exclusion = typeof ability.tag_ex === 'string' ? String(ability.tag_ex).replace(/[^A-Za-z0-9_.-]/g, '') : '';
        const filter = `r=${radius},tag=!jbe_caster${exclusion ? `,tag=!${exclusion}` : ''}`;
        compiled.tick = ['tag @s add jbe_caster', `damage @e[${filter}] ${amount} entity_attack`, 'tag @s remove jbe_caster'];
        if (Number(ability.fire_seconds) > 0) compiled.tick.push(`#ignite ${radius} ${Number(ability.fire_seconds)}`);
      } else if (type === 'palladium:particles' && (typeof ability.particle === 'string' || typeof ability.particle_type === 'string')) {
        const javaParticle = String(ability.particle ?? ability.particle_type);
        // A mod-namespaced particle has no Bedrock id of its own; use the vanilla particle of the same name.
        const particle = bedrockParticle(javaParticle.includes(':') && !javaParticle.startsWith('minecraft:') ? `minecraft:${javaParticle.split(':')[1]}` : javaParticle);
        if (!particle) { note(`particle ${javaParticle} has no verified Bedrock particle`); continue; }
        // The emitter file (amount, random offset, motion) decides how dense the burst is.
        let amount = 4; let spread = 0.6;
        const emitterId = strings(ability.emitter)[0];
        const em = emitterId?.match(/^([^:]+):(.+)$/);
        const emitterEntry = em ? entryText.get(`assets/${em[1]}/palladium/particle_emitters/${em[2]}.json`.toLowerCase()) : undefined;
        if (emitterEntry) {
          try {
            const e = asRecord(JSON.parse(new TextDecoder().decode(emitterEntry.data)));
            if (e) {
              const n = Number(e.amount); if (Number.isFinite(n) && n > 0) amount = Math.min(12, Math.max(1, Math.round(n / 8)));
              const r = Array.isArray(e.offset_random) ? Math.max(...e.offset_random.map((v: unknown) => Math.abs(Number(v)) || 0)) : 0;
              if (r > 0) spread = Math.min(2.5, Math.max(0.3, r / 10 + 0.3));
            }
          } catch { /* keep the defaults */ }
        }
        compiled.tick = [`#particles ${particle} ${amount} ${spread.toFixed(2)}`];
      } else if (/(^|[:_])explosion$/.test(type) && Number.isFinite(Number(ability.strength))) {
        compiled.first = [`#explode ${Math.min(10, Math.max(0, Number(ability.strength)))} ${ability.causes_fire === true ? 1 : 0}`];
      } else if (type === 'geckolib:render_layer_animation' && typeof ability.render_layer === 'string') {
        const form = layerForm(ability.render_layer);
        const anim = layerTriggers.get(ability.render_layer)?.get(`${ability.controller}/${ability.animation_trigger}`);
        if (!form || !anim) { note(REASON_RENDER); continue; }
        const known = forms.get(form.form) ?? form;
        if (!known.anims.includes(anim)) known.anims.push(anim);
        forms.set(form.form, known);
        compiled.first = [`#anim ${form.form} ${anim}`];
      } else if (type === 'palladium:render_layer' && typeof ability.render_layer === 'string') {
        const form = layerForm(ability.render_layer);
        if (!form) { note(REASON_RENDER); continue; }
        if (!forms.has(form.form)) forms.set(form.form, form);
        compiled.tick = [`#form ${form.form}`];
        compiled.last = [`#unform ${form.form}`];
        report.approximated.push({ ability: name, note: `render layer ${ability.render_layer} shown as the ${form.source} model following the player, who is made invisible while it is active` });
      } else if (applyGenericAbility(type, ability, compiled, report, name)) {
        // handled by the shape-based rules above
      } else if (type === 'palladium:attribute_modifier') {
        const attributeId = String(ability.attribute ?? '');
        const amount = Number(ability.amount);
        if (/(flight|levitation)_speed$|heroic_flight/.test(attributeId) && Number.isFinite(amount) && amount > 0) {
          compiled.tick = [`#fly ${Math.min(4, amount)}`];
          report.approximated.push({ ability: name, note: `${attributeId.replace(/^[^:]*:/, '')} ${amount} approximated as script flight: hold jump to rise and glide along the view direction` });
        } else if (/step_height/.test(attributeId) && Number.isFinite(amount) && amount > 0) {
          compiled.tick = [`#step ${Math.min(4, amount)}`];
          report.approximated.push({ ability: name, note: `step height +${amount} approximated by a small hop when walking into a ledge` });
        } else {
          const effect = approximateAttribute(ability);
          if (!effect) { note('attribute modifier with no Bedrock effect equivalent'); continue; }
          compiled.effects.push(effect);
          report.approximated.push({ ability: name, note: effect.note });
        }
      } else if (type === 'palladium:damage_immunity') {
        const granted = effectsFromImmunity(ability);
        if (granted.length === 0) { note('damage immunity to a source Bedrock cannot grant'); continue; }
        for (const effect of granted) { compiled.effects.push(effect); report.approximated.push({ ability: name, note: effect.note }); }
      } else if (type === 'palladium:hide_body_part') {
        const parts = new Set(strings(ability.body_parts).map((x) => x.replace(/_overlay$/, '')));
        if (parts.size < 5) { note('hides only some body parts, which Bedrock cannot do to the player model'); continue; }
        compiled.effects.push({ effect: 'invisibility', level: 0, note: `hiding ${parts.size} body parts approximated as full invisibility` });
        report.approximated.push({ ability: name, note: `hiding ${parts.size} body parts approximated as full invisibility (Bedrock cannot hide single parts of the player model)` });
      } else if (/animation_timer/.test(type)) {
        // The timer's `value` property is read by ability_integer_property conditions; the animation it
        // drives is handled by the resource-pack stages.
        compiled.timer = Math.max(1, Math.round(Number(ability.max_value) || 10));
      } else if (type === 'palladium:play_sound') {
        const sound = typeof ability.sound === 'string' ? ability.sound : '';
        if (!sound) { note('play_sound ability names no sound'); continue; }
        const volume = Number.isFinite(Number(ability.volume)) ? Number(ability.volume) : 1;
        const pitch = Number.isFinite(Number(ability.pitch)) ? Number(ability.pitch) : 1;
        // Java: playsound <sound> <source> <targets> <pos> <volume> <pitch>; the command translator maps
        // the sound id onto the Bedrock sound it resolves to.
        const bedrockSound = bedrockSoundName(sound);
        if (bedrockSound.approximate) report.approximated.push({ ability: name, note: `vanilla sound ${sound} played as ${bedrockSound.name} (name rule, not checked against Bedrock's sound list)` });
        compiled.first = translateAll([`playsound ${bedrockSound.name} master @a ~ ~ ~ ${volume} ${pitch}`], report);
        if (compiled.first.length === 0) { note(`sound ${sound} has no Bedrock sound it can be mapped to`); continue; }
        if (ability.looping === true) {
          report.approximated.push({ ability: name, note: `looping sound ${sound} plays once when the ability starts (Bedrock cannot hold a looping sound to an ability)` });
        }
      } else if (type === 'palladium:dummy') {
        // Pure state holder: other abilities read it through ability_enabled / ability_unlocked.
      } else if (ALWAYS_ON.has(type)) {
        note('ability type with no runtime form yet');
        continue;
      } else if (/toggle|action|held|activation|keybind|projectile|energy_beam|shoot/.test(type)) {
        note(REASON_KEY_DRIVEN);
        continue;
      } else if (/render|animation|overlay|hud|gui|skin|hide_body|shader|text_overlay|size/.test(type)) {
        note(REASON_RENDER);
        continue;
      } else {
        note(`ability type "${type}" has no Bedrock equivalent`);
        continue;
      }
      const usage = asRecord(ability.energy_bar_usage);
      if (usage && typeof usage.energy_bar === 'string' && Number(usage.amount) > 0) compiled.energy = { bar: usage.energy_bar, amount: Number(usage.amount) };
      abilities.push(compiled);
      report.carried += 1;
    }
    powers.push({ id, abilities, bars });
    report.powers += 1;
    const grant = slug(id.replace(':', '_').replace(/\//g, '_'));
    files[`functions/palladium/grant_${grant}.mcfunction`] =
      `# Grants the Palladium power ${id}. Bedrock has no /superpower command, so powers are given by tag.\ntag @s add jbe_power_${grant}\n`;
    files[`functions/palladium/revoke_${grant}.mcfunction`] =
      `# Removes the Palladium power ${id}.\ntag @s remove jbe_power_${grant}\n`;
    report.grantFunctions += 2;
  }

  const keyAbilities = detectPalladiumKeyAbilities(entries);
  const carriedKeys = new Set<string>();
  for (const p of powers) for (const a of p.abilities) carriedKeys.add(`${p.id}#${a.name}`);
  const keyMap: Record<string, string> = {};
  const keyLabels: Record<string, { label: string; trigger: string }> = {};
  for (const k of keyAbilities) {
    if (!carriedKeys.has(k.id)) continue;
    const trigger = KEY_TRIGGERS.some((t) => t.id === keyMappings[k.id]) ? keyMappings[k.id] : k.defaultTrigger;
    const chatName = slug(k.abilityName);
    keyMap[k.id] = trigger === 'chat' ? `chat:${chatName}` : trigger;
    const triggerText = trigger === 'chat' ? `type !${chatName} in chat` : (KEY_TRIGGERS.find((t) => t.id === trigger)?.label ?? trigger);
    keyLabels[k.id] = { label: k.label, trigger: triggerText };
    report.keyAbilities += 1;
  }
  const langKeys: Array<{ id: string; event: string; trigger: string; label: string }> = [];
  for (const k of detectLangKeyBinds(entries)) {
    const trigger = KEY_TRIGGERS.some((t) => t.id === keyMappings[k.id]) ? keyMappings[k.id] : k.defaultTrigger;
    langKeys.push({ id: k.id, event: k.event as string, trigger: trigger === 'chat' ? `chat:${slug(k.abilityName)}` : trigger, label: k.label.split(' — ')[0] });
    report.keyAbilities += 1;
  }
  report.notPorted = [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);

  if (powers.length === 0 && langKeys.length === 0) return { script: '', forms: [], hudIcons: [], files: {}, report };
  // Ability bar: the first HUD_SLOTS key-driven abilities of each power get an icon code. The icon is the
  // ability's own texture when the archive ships it; vanilla or missing icons use the generic icon ('00').
  const entryPaths = new Map<string, string>();
  for (const entry of entries) if (!entry.isDirectory) entryPaths.set(entry.path.replace(/\\/g, '/').toLowerCase(), entry.path.replace(/\\/g, '/'));
  const hudIcons: Array<{ code: string; source: string }> = [{ code: '00', source: '' }];
  const codeBySource = new Map<string, string>();
  for (const power of powers) {
    let slot = 0;
    for (const ability of power.abilities) {
      if (!keyMap[`${power.id}#${ability.name}`] || slot >= HUD_SLOTS) { delete ability.icon; continue; }
      slot += 1;
      let source = '';
      const ref = (ability.icon ?? '').replace(/^#/, '');
      const m = ref.match(/^([^:]+):(.+)$/);
      if (m && m[1] !== 'minecraft') {
        const candidate = entryPaths.get(`assets/${m[1]}/${m[2]}`.toLowerCase()) ?? entryPaths.get(`assets/${m[1]}/${m[2]}.png`.toLowerCase());
        if (candidate && /\.png$/i.test(candidate)) source = candidate;
      }
      if (!source) { ability.hud = '00'; delete ability.icon; continue; }
      let code = codeBySource.get(source);
      if (!code) {
        code = (hudIcons.length).toString(36).padStart(2, '0');
        codeBySource.set(source, code);
        hudIcons.push({ code, source });
      }
      ability.hud = code;
      delete ability.icon;
    }
  }
  const table = JSON.stringify({
    powers: powers.map((p) => ({ id: p.id, tag: `jbe_power_${slug(p.id.replace(':', '_').replace(/\//g, '_'))}`, abilities: p.abilities, bars: p.bars })),
    bindings: bindings.map((b) => ({ ...b, tag: `jbe_power_${slug(b.power.replace(':', '_').replace(/\//g, '_'))}` })),
  });
  return {
    script: RUNTIME.replace('__TABLE__', () => table).replace('__KEYMAP__', () => JSON.stringify(keyMap)).replace('__KEYLABELS__', () => JSON.stringify(keyLabels)).replace('__LANGKEYS__', () => JSON.stringify(langKeys)),
    forms: [...forms.values()], hudIcons, files, report,
  };
}

export function formatPalladiumPortLog(report: PalladiumPortReport): string[] {
  if (report.powers === 0 && report.keyAbilities === 0) return [];
  const lines = [
    `[PALLADIUM] ${report.powers} power(s) and ${report.itemBindings} item binding(s): ${report.carried}/${report.abilities} abilities carried into the behaviour-pack script; ` +
      `${report.commandsTranslated} command(s) translated, ${report.commandsDropped} dropped because Bedrock has no form for them. ${report.keyAbilities} key-driven abilit${report.keyAbilities === 1 ? 'y is' : 'ies are'} mapped to Bedrock inputs (announced to the player in chat when the power activates).`,
  ];
  for (const line of report.liftLog) lines.push(line);
  for (const item of report.notPorted.slice(0, 8)) lines.push(`[PALLADIUM:WARN] ${item.count}x not ported: ${item.reason}`);
  const unique = new Map<string, number>();
  for (const a of report.approximated) unique.set(a.note, (unique.get(a.note) ?? 0) + 1);
  for (const [text, count] of [...unique.entries()].slice(0, 6)) lines.push(`[PALLADIUM:APPROX] ${count}x ${text}`);
  return lines;
}

const RUNTIME = `// ── Palladium power runtime (generated by JavaBE) ──
import { world as palWorld, system as palSystem, EquipmentSlot as PalSlot } from '@minecraft/server';
const PALLADIUM = __TABLE__;
const palForms = new Map();
const PAL_SLOTS = { mainhand: PalSlot.Mainhand, offhand: PalSlot.Offhand, head: PalSlot.Head, chest: PalSlot.Chest, legs: PalSlot.Legs, feet: PalSlot.Feet };
const PAL_KEYMAP = __KEYMAP__;
const PAL_KEYLABELS = __KEYLABELS__;
const PAL_LANGKEYS = __LANGKEYS__;
const PAL_HUD_MARK = '\u00a77\u00a77\u00a79\u00a7r';
const palHudSent = new Map();
const palState = new Map();
const palInputs = new Map();
function palMark(player, kind) { if (!player || !player.id) return; const i = palInputs.get(player.id) || {}; i[kind] = palSystem.currentTick; palInputs.set(player.id, i); }
try { palWorld.afterEvents.playerButtonInput.subscribe((ev) => { if (String(ev.newButtonState) === 'Pressed') { if (String(ev.button) === 'Jump') palMark(ev.player, 'jumpEvt'); if (String(ev.button) === 'Sneak') palMark(ev.player, 'sneakEvt'); } }); } catch (e) {}
try { palWorld.afterEvents.itemUse.subscribe((ev) => palMark(ev.source, 'use')); } catch (e) {}
try { palWorld.afterEvents.entityHitEntity.subscribe((ev) => palMark(ev.damagingEntity, 'attack')); } catch (e) {}
try { if (palWorld.beforeEvents && palWorld.beforeEvents.chatSend) palWorld.beforeEvents.chatSend.subscribe((ev) => {
  const m = String(ev.message || '').trim();
  if (!m.startsWith('!')) return;
  const name = 'chat:' + m.slice(1).toLowerCase();
  if (Object.values(PAL_KEYMAP).includes(name)) { ev.cancel = true; palMark(ev.sender, name); }
}); } catch (e) {}
function palUpdateInput(player) {
  const i = palInputs.get(player.id) || {};
  const sneak = !!player.isSneaking; const jump = !!player.isJumping;
  i.sneakEdge = sneak && !i.sneakDown; i.jumpEdge = jump && !i.jumpDown; i.sneakDown = sneak; i.jumpDown = jump;
  palInputs.set(player.id, i); return i;
}
function palRecent(i, kind, now, window) { return i[kind] !== undefined && now - i[kind] <= window; }
function palPressed(i, trigger, now, player) {
  switch (trigger) {
    case 'sneak': return !!i.sneakEdge || palRecent(i, 'sneakEvt', now, 2);
    case 'jump': return !!i.jumpEdge || palRecent(i, 'jumpEvt', now, 2);
    case 'use_item': return palRecent(i, 'use', now, 2);
    case 'sneak_use_item': return palRecent(i, 'use', now, 2) && !!player.isSneaking;
    case 'attack': return palRecent(i, 'attack', now, 2);
    default: return typeof trigger === 'string' && trigger.startsWith('chat:') ? palRecent(i, trigger, now, 2) : false;
  }
}
function palHeld(i, trigger, now, player) {
  switch (trigger) {
    case 'sneak': return !!i.sneakDown;
    case 'jump': return !!i.jumpDown;
    case 'sneak_use_item': return palRecent(i, 'use', now, 6) && !!player.isSneaking;
    case 'use_item': return palRecent(i, 'use', now, 6);
    case 'attack': return palRecent(i, 'attack', now, 6);
    default: return typeof trigger === 'string' && trigger.startsWith('chat:') ? palRecent(i, trigger, now, 6) : false;
  }
}
function palKey(player, c, st) {
  const id = st.pid + '#' + st.cur; const trigger = PAL_KEYMAP[id];
  if (!trigger || trigger === 'none') return false;
  const now = palSystem.currentTick;
  const k = st.k[st.cur] || (st.k[st.cur] = { on: false, until: 0, cd: 0, stamp: -1, result: false });
  if (k.stamp === now) return k.result;
  k.stamp = now;
  const inp = palInputs.get(player.id) || {};
  const press = palPressed(inp, trigger, now, player);
  let result = false;
  if (c.type === 'palladium:action') { result = press && now >= k.cd; if (result) k.cd = now + (Number(c.cooldown) || 0); }
  else if (c.type === 'palladium:toggle') { if (press && now >= k.cd) { k.on = !k.on; k.cd = now + (Number(c.cooldown) || 0); } result = k.on; }
  else if (c.type === 'palladium:activation') { if (press && now >= k.cd && !k.on) { k.on = true; k.until = now + (Number(c.ticks) || 20); k.cd = k.until + (Number(c.cooldown) || 0); } if (k.on && now >= k.until) k.on = false; result = k.on; }
  else { result = palHeld(inp, trigger, now, player); }
  k.result = result; return result;
}
function palPath(id) { return String(id || '').replace(/^[^:]*:/, '').toLowerCase(); }
function palHolding(player, slot, item) {
  try {
    const eq = player.getComponent('minecraft:equippable');
    const stack = eq && eq.getEquipment(PAL_SLOTS[slot] || PalSlot.Mainhand);
    return !!stack && palPath(stack.typeId) === item;
  } catch (e) { return false; }
}
function palScore(player, objective) {
  try { const o = palWorld.scoreboard.getObjective(objective); const v = o ? o.getScore(player) : undefined; return v === undefined ? 0 : v; } catch (e) { return 0; }
}
function palOther(player, c, st) {
  const pid = c.power && c.power !== 'null' ? c.power : st.pid;
  return pid === st.pid ? st : palState.get(player.id + '|' + pid);
}
/** Is there a solid, non-liquid block directly ahead of the player at roughly chest height? Used
 * by any mod's wall-climb / wall-cling style condition (matched generically by suffix above). */
function palFacingSolidBlock(player) {
  try {
    const yaw = (player.getRotation().y) * Math.PI / 180;
    const dx = -Math.sin(yaw), dz = Math.cos(yaw);
    const l = player.location;
    const bx = Math.floor(l.x + dx * 0.6), bz = Math.floor(l.z + dz * 0.6);
    const by = Math.floor(l.y + 0.9);
    const b = player.dimension.getBlock({ x: bx, y: by, z: bz });
    return !!(b && !b.isAir && !b.isLiquid);
  } catch (e) { return false; }
}
function palCond(player, c, st) {
  switch (c.type) {
    case 'palladium:has_tag': return player.hasTag(c.tag);
    case 'palladium:not': return !(c.conditions || []).every((x) => palCond(player, x, st));
    case 'palladium:and': return (c.conditions || []).every((x) => palCond(player, x, st));
    case 'palladium:or': return (c.conditions || []).some((x) => palCond(player, x, st));
    case 'palladium:objective_score': { const s = palScore(player, c.objective); return s >= (c.min_score === undefined ? -2147483648 : c.min_score) && s <= (c.max_score === undefined ? 2147483647 : c.max_score); }
    case 'palladium:item_in_slot': return palHolding(player, c.slot || 'mainhand', palPath(c.item && c.item.item));
    case 'palladium:ability_enabled': { const o = palOther(player, c, st); return !!(o && o.enabled[c.ability]); }
    case 'palladium:ability_unlocked': { const o = palOther(player, c, st); return !!(o && o.unlocked[c.ability]); }
    case 'palladium:health': { try { const h = player.getComponent('minecraft:health'); const v = h ? h.currentValue : 20; return v >= (c.min_health === undefined ? -1e9 : Number(c.min_health)) && v <= (c.max_health === undefined ? 1e9 : Number(c.max_health)); } catch (e) { return false; } }
    case 'palladium:entity_type': return palPath(player.typeId) === palPath(c.entity_type);
    case 'palladium:animation_timer_ability':
    case 'palladium:ability_integer_property': { const o = palOther(player, c, st); const v = (o && o.v && o.v[c.ability]) || 0; return v >= (c.min === undefined ? -2147483648 : Number(c.min)) && v <= (c.max === undefined ? 2147483647 : Number(c.max)); }
    case 'palladium:ability_ticks': { const o = palOther(player, c, st); if (!o || !o.enabled[c.ability]) return false; const n = (palSystem.currentTick - (o['since:' + c.ability] || palSystem.currentTick)) + 1; return n >= (c.min === undefined ? 0 : Number(c.min)) && n <= (c.max === undefined ? 2147483647 : Number(c.max)); }
    case 'palladium:ability_first_tick': { const o = palOther(player, c, st); return !!(o && o.enabled[c.ability] && !o['was:' + c.ability]); }
    case 'palladium:ability_on_cooldown': { const o = palOther(player, c, st); const k = o && o.k && o.k[c.ability]; return !!(k && k.cd > palSystem.currentTick); }
    case 'palladium:energy_bar': { const o = palOther(player, c, st); const v = o && o.bar ? (o.bar[c.energy_bar] || 0) : 0; return v >= (c.min === undefined ? -1e9 : Number(c.min)) && v <= (c.max === undefined ? 1e9 : Number(c.max)); }
    case 'palladium:is_in_rain': { try { const w = player.dimension.getWeather(); if (String(w) === 'Clear') return false; const top = player.dimension.getTopmostBlock({ x: player.location.x, z: player.location.z }); return !top || player.location.y >= top.location.y; } catch (e) { return false; } }
    case 'palladium:is_hovering': return !!player.isFlying;
    case 'palladium:has_movement_input': { try { const v = player.getVelocity(); return Math.abs(v.x) + Math.abs(v.z) > 0.01; } catch (e) { return false; } }
    case 'palladium:is_under_water': return !!player.isInWater;
    case 'palladium:has_effect': { try { return !!player.getEffect(String(c.effect).replace(/^minecraft:/, '')); } catch (e) { return false; } }
    case 'palladium:dimension': return palPath(player.dimension.id) === palPath(c.dimension);
    case 'palladium:mod_loaded': return false;
    case 'palladium:interval': { const on = Math.max(1, Number(c.active_ticks) || 0); const off = Math.max(0, Number(c.disabled_ticks) || 0); return (palSystem.currentTick % (on + off)) < on; }
    case 'palladium:has_power': { const target = PALLADIUM.powers.find((p) => p.id === c.power); return !!target && palActive(player, target); }
    case 'palladium:action': case 'palladium:toggle': case 'palladium:activation': case 'palladium:held': return palKey(player, c, st);
    case 'jbe:jump_down': { const i = palInputs.get(player.id) || {}; return !!i.jumpDown; }
    case 'palladium:on_ground': return !!player.isOnGround;
    case 'palladium:in_water': return !!player.isInWater;
    case 'palladium:is_moving': { try { const v = player.getVelocity(); return Math.abs(v.x) + Math.abs(v.z) > 0.01; } catch (e) { return false; } }
    case 'palladium:is_fast_flying': return !!player.isGliding;
    case 'palladium:is_hovering_or_flying': case 'palladium:is_hovering_or_levitating': return !!(player.isFlying || player.isGliding);
    case 'palladium:pose': { const p = String(c.pose || '').toLowerCase(); if (p === 'swimming') return !!player.isSwimming; if (p === 'crouching' || p === 'sneaking') return !!player.isSneaking; if (p === 'sleeping') return !!player.isSleeping; if (p === 'fall_flying') return !!player.isGliding; return false; }
    case 'palladium:empty_slot': { try { const eq = player.getComponent('minecraft:equippable'); return !(eq && eq.getEquipment(PAL_SLOTS[c.slot || 'mainhand'] || PalSlot.Mainhand)); } catch (e) { return false; } }
    case 'palladium:experience_level_buyable': return (player.level || 0) >= (Number(c.xp_level) || 0);
    case 'palladium:scoreboard_score_buyable': return palScore(player, c.objective) >= (Number(c.score) || 0);
    case 'palladium:crouching': return !!player.isSneaking;
    case 'palladium:sprinting': return !!player.isSprinting;
    default: {
      const suf = genericConditionSuffix(String(c.type || ''));
      if (!suf) return false;
      if (suf === ':is_mainhand') { const want = String(c.hand_type || c.hand || 'right').toLowerCase(); return want !== 'left' && want !== 'offhand'; }
      if (suf === ':on_wall') return !player.isOnGround && palFacingSolidBlock(player);
      if (suf === ':wall_move') {
        if (player.isOnGround || !palFacingSolidBlock(player)) return false;
        try { const v = player.getVelocity(); return Math.abs(v.x) + Math.abs(v.z) > 0.01; } catch (e) { return true; }
      }
      return false;
    }
  }
}
function palNative(player, cmd) {
  const a = cmd.split(' ');
  if (a[0] === '#launch') {
    const k = Number(a[1]) || 1; const ky = Number(a[2]) || 0; const v = player.getViewDirection();
    player.applyImpulse({ x: v.x * k, y: v.y * k + ky, z: v.z * k });
  } else if (a[0] === '#beam') {
    const range = Number(a[1]) || 16; const density = Math.max(1, Number(a[2]) || 3); const v = player.getViewDirection(); const h = player.getHeadLocation();
    let id = a[3];
    for (let d = 1; d <= range; d += 1 / density) {
      const at = { x: h.x + v.x * d, y: h.y - 0.2 + v.y * d, z: h.z + v.z * d };
      try { player.dimension.spawnParticle(id, at); } catch (e) { if (id === 'minecraft:basic_flame_particle') break; id = 'minecraft:basic_flame_particle'; try { player.dimension.spawnParticle(id, at); } catch (e2) { break; } }
    }
  } else if (a[0] === '#particle') {
    try { const l = player.location; player.dimension.spawnParticle(a[1], { x: l.x, y: l.y + 1, z: l.z }); } catch (e) {}
  } else if (a[0] === '#particles') {
    try { const l = player.location; const n = Math.min(12, Number(a[2]) || 4); const sp = Number(a[3]) || 0.6; for (let i = 0; i < n; i++) player.dimension.spawnParticle(a[1], { x: l.x + (Math.random() - 0.5) * 2 * sp, y: l.y + 0.2 + Math.random() * 1.6, z: l.z + (Math.random() - 0.5) * 2 * sp }); } catch (e) {}
  } else if (a[0] === '#explode') {
    try { player.dimension.createExplosion(player.location, Number(a[1]) || 1, { causesFire: a[2] === '1', breaksBlocks: true, source: player }); } catch (e) {}
  } else if (a[0] === '#heal') {
    const f = Math.max(1, Number(a[2]) || 20);
    if (palSystem.currentTick % f === 0) { try { const h = player.getComponent('minecraft:health'); h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + (Number(a[1]) || 1))); } catch (e) {} }
  } else if (a[0] === '#blast') {
    const r = Number(a[1]) || 4; const k = Number(a[2]) || 1; const d = Number(a[3]) || 0; const o = player.location;
    for (const t of player.dimension.getEntities({ location: o, maxDistance: r })) {
      if (t.id === player.id) continue;
      const dx = t.location.x - o.x; const dz = t.location.z - o.z; const len = Math.hypot(dx, dz) || 1;
      try { t.applyKnockback(dx / len, dz / len, k, 0.4); } catch (e) { try { t.applyKnockback({ x: dx / len, z: dz / len }, k, 0.4); } catch (e2) {} }
      if (d > 0) { try { t.applyDamage(d, { cause: 'entityAttack', damagingEntity: player }); } catch (e) {} }
    }
  } else if (a[0] === '#ignite') {
    for (const t of player.dimension.getEntities({ location: player.location, maxDistance: Number(a[1]) || 3 })) { if (t.id !== player.id) { try { t.setOnFire(Number(a[2]) || 3, true); } catch (e) {} } }
  } else if (a[0] === '#shoot') {
    try {
      const s = Number(a[1]) || 1.5; const v = player.getViewDirection(); const h = player.getHeadLocation();
      const p = player.dimension.spawnEntity(a[2] === '1' ? 'minecraft:small_fireball' : 'minecraft:arrow', { x: h.x + v.x, y: h.y + v.y - 0.1, z: h.z + v.z });
      const c = p.getComponent('minecraft:projectile');
      if (c) { try { c.owner = player; } catch (e) {} c.shoot({ x: v.x * s, y: v.y * s, z: v.z * s }); } else { p.applyImpulse({ x: v.x * s, y: v.y * s, z: v.z * s }); }
    } catch (e) {}
  } else if (a[0] === '#beamdmg') {
    try { for (const hit of player.getEntitiesFromViewDirection({ maxDistance: Number(a[1]) || 16 })) { if (hit.entity.id !== player.id) hit.entity.applyDamage(Number(a[2]) || 1, { cause: 'entityAttack', damagingEntity: player }); } } catch (e) {}
  } else if (a[0] === '#scale') {
    try { player.getComponent('minecraft:scale').value = Number(a[1]) || 1; } catch (e) {}
  } else if (a[0] === '#restrict') {
    try {
      const eq = player.getComponent('minecraft:equippable'); const inv = player.getComponent('minecraft:inventory').container;
      for (const slot of a.slice(1)) {
        const st = eq.getEquipment(PAL_SLOTS[slot]);
        if (st) { eq.setEquipment(PAL_SLOTS[slot], undefined); const left = inv.addItem(st); if (left) player.dimension.spawnItem(left, player.location); }
      }
    } catch (e) {}
  } else if (a[0] === '#fly') {
    try {
      const sp = Number(a[1]) || 0.5; const v = player.getViewDirection();
      if (player.isJumping) player.applyImpulse({ x: v.x * sp * 0.12, y: 0.1 + sp * 0.04, z: v.z * sp * 0.12 });
      player.addEffect('slow_falling', 10, { amplifier: 0, showParticles: false });
    } catch (e) {}
  } else if (a[0] === '#step') {
    try {
      if (player.isOnGround) {
        const vel = player.getVelocity();
        if (Math.abs(vel.x) + Math.abs(vel.z) > 0.02) {
          const l = player.location; const n = Math.hypot(vel.x, vel.z) || 1;
          const bx = Math.floor(l.x + (vel.x / n) * 0.7); const bz = Math.floor(l.z + (vel.z / n) * 0.7); const by = Math.floor(l.y);
          const d = player.dimension; const b = d.getBlock({ x: bx, y: by, z: bz }); const up = d.getBlock({ x: bx, y: by + 1, z: bz });
          if (b && !b.isAir && !b.isLiquid && up && up.isAir) player.applyImpulse({ x: 0, y: 0.3 + 0.1 * Math.min(3, Number(a[1]) || 1), z: 0 });
        }
      }
    } catch (e) {}
  } else if (a[0] === '#form') {
    try {
      const key = player.id + '|' + a[1]; let f = palForms.get(key);
      const valid = f && (typeof f.isValid === 'function' ? f.isValid() : f.isValid);
      if (!valid) {
        const mine = 'jbe_form_' + player.id;
        for (const old of player.dimension.getEntities({ tags: [mine], type: a[1] })) { try { old.remove(); } catch (e) {} }
        f = player.dimension.spawnEntity(a[1], player.location); f.addTag('jbe_form'); f.addTag(mine); palForms.set(key, f);
      }
      f.teleport(player.location, { dimension: player.dimension, rotation: { x: 0, y: player.getRotation().y } });
      player.addEffect('invisibility', 10, { amplifier: 0, showParticles: false });
    } catch (e) {}
  } else if (a[0] === '#anim') {
    try { const f = palForms.get(player.id + '|' + a[1]); if (f) f.playAnimation(a[2]); } catch (e) {}
  } else if (a[0] === '#unform') {
    try { const key = player.id + '|' + a[1]; const f = palForms.get(key); if (f) { f.remove(); palForms.delete(key); } } catch (e) {}
  } else if (a[0] === '#sound') {
    if (palSystem.currentTick % (Number(a[2]) || 40) === 0) player.runCommand('playsound ' + a[1] + ' @a ~ ~ ~ 1 1');
  }
}
function palRun(player, cmds) { for (const cmd of cmds) { if (cmd.charAt(0) === '#') { try { palNative(player, cmd); } catch (e) {} continue; } try { player.runCommand(cmd); } catch (e) { /* a command can fail when its target is absent */ } } }
function palActive(player, power) {
  if (player.hasTag(power.tag)) return true;
  for (const b of PALLADIUM.bindings) { if (b.tag === power.tag && b.items.some((item) => palHolding(player, b.slot, item))) return true; }
  return false;
}
function palTick(player) {
  palUpdateInput(player);
  { const inp = palInputs.get(player.id) || {}; const now = palSystem.currentTick;
    for (const k of PAL_LANGKEYS) {
      if (!k.trigger || k.trigger === 'none') continue;
      if (palPressed(inp, k.trigger, now, player) && now - (inp['k:' + k.id] === undefined ? -99 : inp['k:' + k.id]) > 4) {
        inp['k:' + k.id] = now;
        try { player.runCommand('scriptevent ' + k.event); } catch (e) {}
      }
    } }
  for (const power of PALLADIUM.powers) {
    const key = player.id + '|' + power.id;
    let st = palState.get(key);
    const active = palActive(player, power);
    if (!active && !st) continue;
    if (!st) {
      st = { enabled: {}, unlocked: {}, k: {}, v: {}, bar: {}, pid: power.id }; palState.set(key, st);
      for (const bn of Object.keys(power.bars || {})) st.bar[bn] = power.bars[bn].start;
      for (const a of power.abilities) { const info = PAL_KEYLABELS[power.id + '#' + a.name]; if (info) { try { player.sendMessage('§e[Power] ' + info.label + ': ' + info.trigger); } catch (e) {} } }
    }
    for (let pass = 0; pass < 2; pass++) {
      for (const a of power.abilities) {
        const unlocked = active && a.unlock.every((c) => palCond(player, c, st));
        st.unlocked[a.name] = unlocked;
        st.cur = a.name;
        st.enabled[a.name] = unlocked && a.enable.every((c) => palCond(player, c, st));
      }
    }
    for (const bn of Object.keys(power.bars || {})) { const b = power.bars[bn]; st.bar[bn] = Math.min(b.max, (st.bar[bn] || 0) + b.inc * 2); }
    for (const a of power.abilities) {
      if (a.timer) { const cur = st.v[a.name] || 0; st.v[a.name] = st.enabled[a.name] ? Math.min(a.timer, cur + 1) : Math.max(0, cur - 1); }
    }
    for (const a of power.abilities) {
      const on = st.enabled[a.name]; const was = !!st['was:' + a.name];
      if (on && !was) { st['since:' + a.name] = palSystem.currentTick; palRun(player, a.first); }
      if (on && a.energy && st.bar) st.bar[a.energy.bar] = Math.max(0, (st.bar[a.energy.bar] || 0) - a.energy.amount * 2);
      if (on) { palRun(player, a.tick); for (const e of a.effects) { try { player.addEffect(e.effect, 40, { amplifier: e.level, showParticles: false }); } catch (err) {} } }
      if (!on && was) palRun(player, a.last);
      st['was:' + a.name] = on;
    }
    if (!active) palState.delete(key);
  }
}
function palHud(player) {
  let data = '';
  let shown = 0;
  for (const power of PALLADIUM.powers) {
    const st = palState.get(player.id + '|' + power.id);
    if (!st) continue;
    for (const a of power.abilities) {
      if (!a.hud || shown >= 6) continue;
      const k = st.k && st.k[a.name];
      const state = st.enabled[a.name] ? '1' : (k && k.cd > palSystem.currentTick ? 'c' : '0');
      data += a.hud + state; shown++;
    }
  }
  const payload = data.padEnd(18, '_') + PAL_HUD_MARK;
  const last = palHudSent.get(player.id);
  const now = palSystem.currentTick;
  if (last && last.payload === payload && now - last.at < 600) return;
  if (!last && shown === 0) return;
  palHudSent.set(player.id, { payload, at: now });
  try { player.onScreenDisplay.setTitle(payload, { fadeInDuration: 0, stayDuration: 72000, fadeOutDuration: 0 }); } catch (e) {}
}
palSystem.runInterval(() => { for (const player of palWorld.getAllPlayers()) { try { palHud(player); } catch (e) {} } }, 10);
palSystem.runInterval(() => { for (const player of palWorld.getAllPlayers()) { try { palTick(player); } catch (e) { console.warn('[Palladium] ' + e); } } }, 2);
`;

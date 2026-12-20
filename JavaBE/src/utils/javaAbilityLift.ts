import type { ExtractedZipEntry } from '@/utils/zip';
import { readClassNames, walkClassMethods, type BytecodeEvent, type WalkedMethod } from '@/utils/javaBytecodeWalk';
import { FABRIC_NAMES } from '@/utils/data/fabricNames';

/**
 * Lifts the behaviour of a mod's own Palladium ability classes out of its compiled bytecode.
 *
 * The data files only name an ability type (`alienevo:roll_leap`); what it does lives in Java. This
 * reads the class files, finds which class each type is registered to, turns Fabric's intermediary
 * method names into readable ones, and recognises the Minecraft operations a tick method performs.
 * Those operations become native Bedrock ops for the Palladium runtime. Nothing here knows any
 * particular mod: another mod's ability that calls the same game methods lifts the same way, and
 * anything unrecognised is listed rather than guessed.
 */

export interface LiftedAbility {
  /** Registered ability type, `<namespace>:<id>`. */
  type: string;
  className: string;
  /** Runtime ops run each tick while the ability is enabled (see the Palladium runtime's native ops). */
  tickOps: string[];
  /** Extra enabling conditions the class itself checks, in Palladium condition form. */
  conditions: Array<Record<string, unknown>>;
  /** Property defaults read from the class, by property name. */
  props: Record<string, number>;
  /** Operations that were recognised and what each became. */
  lifted: string[];
  /** Operations seen but not translated, so the log can name them. */
  unlifted: string[];
}

const ABILITY_SUPER = 'net/threetag/palladium/power/ability/Ability';
const TICK_METHODS = new Set(['tick']);

const readable = (event: Extract<BytecodeEvent, { kind: 'invoke' }>): string => {
  if (event.name.startsWith('method_')) return FABRIC_NAMES.methods[event.name] ?? event.name;
  return `${event.owner.split('/').pop()}.${event.name}`;
};
const readableField = (name: string): string => (name.startsWith('field_') ? FABRIC_NAMES.fields[name] ?? name : name);

const SNAKE = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$|^[a-z]{3,}$/;
const num = (v: number) => Math.round(v * 1000) / 1000;

interface ClassInfo {
  name: string;
  superName: string;
  methods: WalkedMethod[];
}

function loadClasses(entries: ExtractedZipEntry[]): Map<string, ClassInfo> {
  const classes = new Map<string, ClassInfo>();
  for (const entry of entries) {
    if (entry.isDirectory || !/\.class$/i.test(entry.path)) continue;
    const names = readClassNames(entry.data);
    const methods = names ? walkClassMethods(entry.data) : null;
    if (!names || !methods) continue;
    classes.set(names.name, { name: names.name, superName: names.superName, methods });
  }
  return classes;
}

/** `<namespace>:<id>` -> class, from every `register("id", Class::new)` in a registry class. */
function findRegistrations(classes: Map<string, ClassInfo>): Map<string, string> {
  const registered = new Map<string, string>();
  for (const info of classes.values()) {
    const init = info.methods.find((m) => m.name === '<clinit>');
    if (!init) continue;
    const namespace = init.events.find((e): e is Extract<BytecodeEvent, { kind: 'str' }> => e.kind === 'str')?.value;
    if (!namespace || !/^[a-z0-9_.-]+$/.test(namespace)) continue;
    let lastStr = '';
    for (const event of init.events) {
      if (event.kind === 'str') lastStr = event.value;
      else if (event.kind === 'invoke' && event.target === '<init>' && event.targetOwner && lastStr) {
        registered.set(`${namespace}:${lastStr}`, event.targetOwner);
      }
    }
  }
  return registered;
}

function isAbilityClass(classes: Map<string, ClassInfo>, name: string, depth = 0): boolean {
  const info = classes.get(name);
  if (!info || depth > 6) return false;
  return info.superName === ABILITY_SUPER || isAbilityClass(classes, info.superName, depth + 1);
}

/** Property names declared in the class initialiser, zipped with the defaults the class registers. */
function readProps(info: ClassInfo): Record<string, number> {
  const names: string[] = [];
  const clinit = info.methods.find((m) => m.name === '<clinit>');
  for (const event of clinit?.events ?? []) if (event.kind === 'str' && SNAKE.test(event.value)) names.push(event.value);
  const registrar = info.methods.find((m) => m.name === 'registerUniqueProperties') ?? info.methods.find((m) => m.name === '<init>');
  const values = (registrar?.events ?? []).filter((e): e is Extract<BytecodeEvent, { kind: 'num' }> => e.kind === 'num').map((e) => e.value);
  const props: Record<string, number> = {};
  names.forEach((name, index) => { if (values[index] !== undefined) props[name] = num(values[index]); });
  return props;
}

const firstMatching = (props: Record<string, number>, test: RegExp, skip?: RegExp): number | undefined => {
  for (const [name, value] of Object.entries(props)) if (test.test(name) && !(skip && skip.test(name))) return value;
  return undefined;
};

function liftTick(info: ClassInfo, type: string, classes: Map<string, ClassInfo>): LiftedAbility {
  const namespace = type.split(':')[0];
  const props = readProps(info);
  const lifted: string[] = [];
  const unlifted: string[] = [];
  const tickOps: string[] = [];
  const conditions: Array<Record<string, unknown>> = [];
  if (!info.methods.some((m) => TICK_METHODS.has(m.name))) lifted.push('data-only ability: the class has no code of its own');
  const tick = info.methods.find((m) => TICK_METHODS.has(m.name) && /AbilityInstance/.test(m.desc));
  // The tick method plus the same-class helpers it calls (two levels), so logic moved into
  // `startSound(player)`-style helpers is still read.
  const events: BytecodeEvent[] = [];
  const seen = new Set<WalkedMethod>();
  const collect = (method: WalkedMethod | undefined, depth: number) => {
    if (!method || seen.has(method) || depth > 2) return;
    seen.add(method);
    events.push(...method.events);
    for (const event of method.events) {
      if (event.kind === 'invoke' && event.owner === info.name) {
        collect(info.methods.find((m) => m.name === event.name && m.desc === event.desc), depth + 1);
      }
    }
  };
  collect(tick, 0);
  const calls = new Set<string>();
  const fields: string[] = [];
  const fieldOwners = new Map<string, string>();
  const strs: string[] = [];
  const nums: number[] = [];
  for (const event of events) {
    if (event.kind === 'invoke') calls.add(readable(event));
    else if (event.kind === 'field') { const label = `${event.owner.split('/').pop()}.${readableField(event.name)}`; fields.push(label); fieldOwners.set(label, event.owner); }
    else if (event.kind === 'str') strs.push(event.value);
    else if (event.kind === 'num') nums.push(event.value);
  }
  const has = (name: string) => calls.has(name);
  const hasField = (re: RegExp) => fields.some((f) => re.test(f));

  if (hasField(/JUMP_KEY_DOWN/)) { conditions.push({ type: 'jbe:jump_down' }); lifted.push('only while the jump key is held'); }

  // Launch the caster along its view direction.
  if (has('Entity.setVelocity')) {
    const base = firstMatching(props, /min|motion|speed|power|force|strength|velocity|launch|boost/, /(^|_)y(_|$)/) ?? nums.find((n) => n > 0) ?? 1;
    const lift = firstMatching(props, /(^|_)y(_|$)/) ?? 0;
    tickOps.push(`#launch ${num(base)} ${num(lift)}`);
    lifted.push(`launch along the view direction (force ${num(base)}, lift ${num(lift)})`);
  }

  // Particles from the caster, along the view direction.
  if (has('ServerWorld.spawnParticles')) {
    // The particle is a field of a registry holder class (`...ParticleTypes.NAME`), never a property of the ability.
    const particleField = fields.find((f) => /Particle(Type)?s?\./i.test(f));
    const particleName = particleField ? particleField.split('.').pop()!.toLowerCase() : '';
    const range = firstMatching(props, /range|distance|length/) ?? 16;
    const density = firstMatching(props, /density|count|amount/) ?? 3;
    const aimed = has('Entity.getRotationVector') || has('Entity.getRotationVec');
    if (particleName) {
      tickOps.push(`#beam ${num(range)} ${num(density)} ${namespace}:${particleName}`);
      lifted.push(`${aimed ? 'beam' : 'burst'} of ${namespace}:${particleName} particles (range ${num(range)}, density ${num(density)})`);
    } else {
      unlifted.push('spawns particles whose type could not be read');
    }
  }

  // A looping sound that plays while the ability is enabled (client SoundManager.play + a sound-event field).
  if (has('SoundManager.play') || has('SoundManager.playNextTick')) {
    const soundField = fields.find((f) => /SoundEvents?\./i.test(f));
    if (soundField) {
      let soundName = soundField.split('.').pop()!.toLowerCase();
      // The registry class names each sound event in its initialiser; use the registered name that
      // contains the field's own name (ROLL -> arburian_roll) rather than assuming they match.
      const registry = classes.get(fieldOwners.get(soundField) ?? '');
      const registered = (registry?.methods.find((m) => m.name === '<clinit>')?.events ?? [])
        .filter((e): e is Extract<BytecodeEvent, { kind: 'str' }> => e.kind === 'str').map((e) => e.value).filter((v) => SNAKE.test(v));
      const match = registered.find((v) => v === soundName) ?? registered.find((v) => v.includes(soundName));
      if (match) soundName = match;
      tickOps.push(`#sound ${namespace}.${soundName} 40`);
      lifted.push(`looping sound ${namespace}.${soundName} while enabled`);
    }
  }

  // Command tags other systems (functions, scoreboards) react to.
  if (has('Entity.addCommandTag')) {
    const tags = strs.filter((s) => s.length > 0 && !/^(MAIN_HAND|LEFT|RIGHT)$/.test(s));
    for (const tag of tags.slice(0, 2)) { tickOps.push(`tag @s add ${tag}`); lifted.push(`adds tag ${tag}`); }
  }
  if (has('Entity.removeCommandTag')) unlifted.push('removes a command tag');

  // Sounds named by a string constant.
  if (has('Entity.playSound') || has('World.playSound') || has('ServerWorld.playSound')) {
    const sound = strs.find((s) => /[a-z]/i.test(s) && !/^(MAIN_HAND|LEFT|RIGHT)$/.test(s));
    if (sound) { tickOps.push(`playsound ${sound} @a ~ ~ ~ 1 1`); lifted.push(`plays sound ${sound}`); }
    else unlifted.push('plays a sound from a registry entry');
  }

  // Everything else that changes the world is listed, not guessed.
  for (const call of calls) {
    if (/^(LivingEntity|Entity|PlayerEntity)\.(damage|heal|setHealth|addStatusEffect|removeStatusEffect|kill|teleport|requestTeleport|setPosition|refreshPositionAfterTeleport)$/.test(call)) unlifted.push(call);
    else if (/^(World|ServerWorld)\.(setBlockState|breakBlock|createExplosion|spawnEntity)$/.test(call)) unlifted.push(call);
    else if (/^Scoreboard\./.test(call)) unlifted.push(`${call} (scoreboard access)`);
    else if (/^PalladiumProperty\.set$/.test(call)) unlifted.push('writes a Palladium property (per-player ability state)');
  }
  return { type, className: info.name, tickOps, conditions, props, lifted, unlifted };
}

export function liftJavaAbilities(entries: ExtractedZipEntry[]): { abilities: Map<string, LiftedAbility>; log: string[] } {
  const abilities = new Map<string, LiftedAbility>();
  const log: string[] = [];
  const classes = loadClasses(entries);
  if (classes.size === 0) return { abilities, log };
  for (const [type, className] of findRegistrations(classes)) {
    if (!isAbilityClass(classes, className)) continue;
    const info = classes.get(className);
    if (!info) continue;
    const result = liftTick(info, type, classes);
    abilities.set(type, result);
    const parts = [...result.lifted, ...result.unlifted.map((u) => `not lifted: ${u}`)];
    log.push(`[LIFT] ${type} (${className.split('/').pop()}): ${parts.length ? parts.join('; ') : 'no recognised operations'}`);
  }
  return { abilities, log };
}

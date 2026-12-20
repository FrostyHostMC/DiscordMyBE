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
  'jbe:jump_down',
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

function conditionsSupported(list: unknown[]): boolean {
  return list.every((raw) => {
    const cond = asRecord(raw);
    if (!cond || typeof cond.type !== 'string') return false;
    if (!SUPPORTED_CONDITIONS.has(cond.type)) return false;
    if (Array.isArray(cond.conditions)) return conditionsSupported(cond.conditions);
    return true;
  });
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
  const attribute = String(ability.attribute ?? '').replace(/^minecraft:/, '').replace(/^generic\./, '');
  const amount = Number(ability.amount);
  const operation = Number(ability.operation ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (attribute === 'attack_damage' && operation === 0) {
    const level = Math.max(0, Math.round(amount / 3) - 1);
    return { effect: 'strength', level, note: `+${amount} attack damage approximated as Strength ${level + 1} (Bedrock cannot add a raw attribute modifier)` };
  }
  if (attribute === 'max_health' && operation === 0) {
    const level = Math.max(0, Math.round(amount / 4) - 1);
    return { effect: 'health_boost', level, note: `+${amount} max health approximated as Health Boost ${level + 1}` };
  }
  if (attribute === 'movement_speed' && (operation === 1 || operation === 2)) {
    const level = Math.max(0, Math.round(amount / 0.2) - 1);
    return { effect: 'speed', level, note: `+${Math.round(amount * 100)}% movement speed approximated as Speed ${level + 1}` };
  }
  return null;
}

function effectFromImmunity(ability: Json): { effect: string; level: number; note: string } | null {
  const sources = strings(ability.damage_sources).map((s) => s.toLowerCase());
  if (sources.some((s) => /fire|lava|burn/.test(s))) {
    return { effect: 'fire_resistance', level: 0, note: 'fire damage immunity approximated as Fire Resistance' };
  }
  return null;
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

export function portPalladiumPowers(entries: ExtractedZipEntry[], keyMappings: Record<string, string> = {}): {
  script: string;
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

  const powers: Array<{ id: string; abilities: CompiledAbility[] }> = [];
  const bindings: Array<{ slot: string; items: string[]; power: string }> = [];
  const files: Record<string, string> = {};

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
      } else if (type === 'palladium:attribute_modifier') {
        const effect = approximateAttribute(ability);
        if (!effect) { note('attribute modifier with no Bedrock effect equivalent'); continue; }
        compiled.effects.push(effect);
        report.approximated.push({ ability: name, note: effect.note });
      } else if (type === 'palladium:damage_immunity') {
        const effect = effectFromImmunity(ability);
        if (!effect) { note('damage immunity to a source Bedrock cannot grant'); continue; }
        compiled.effects.push(effect);
        report.approximated.push({ ability: name, note: effect.note });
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
      abilities.push(compiled);
      report.carried += 1;
    }
    powers.push({ id, abilities });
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

  if (powers.length === 0 && langKeys.length === 0) return { script: '', hudIcons: [], files: {}, report };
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
    powers: powers.map((p) => ({ id: p.id, tag: `jbe_power_${slug(p.id.replace(':', '_').replace(/\//g, '_'))}`, abilities: p.abilities })),
    bindings: bindings.map((b) => ({ ...b, tag: `jbe_power_${slug(b.power.replace(':', '_').replace(/\//g, '_'))}` })),
  });
  return {
    script: RUNTIME.replace('__TABLE__', () => table).replace('__KEYMAP__', () => JSON.stringify(keyMap)).replace('__KEYLABELS__', () => JSON.stringify(keyLabels)).replace('__LANGKEYS__', () => JSON.stringify(langKeys)),
    hudIcons, files, report,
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
function palCond(player, c, st) {
  switch (c.type) {
    case 'palladium:has_tag': return player.hasTag(c.tag);
    case 'palladium:not': return !(c.conditions || []).every((x) => palCond(player, x, st));
    case 'palladium:and': return (c.conditions || []).every((x) => palCond(player, x, st));
    case 'palladium:or': return (c.conditions || []).some((x) => palCond(player, x, st));
    case 'palladium:objective_score': { const s = palScore(player, c.objective); return s >= (c.min_score === undefined ? -2147483648 : c.min_score) && s <= (c.max_score === undefined ? 2147483647 : c.max_score); }
    case 'palladium:item_in_slot': return palHolding(player, c.slot || 'mainhand', palPath(c.item && c.item.item));
    case 'palladium:ability_enabled': return !!st.enabled[c.ability];
    case 'palladium:ability_unlocked': return !!st.unlocked[c.ability];
    case 'palladium:is_under_water': return !!player.isInWater;
    case 'palladium:has_effect': { try { return !!player.getEffect(String(c.effect).replace(/^minecraft:/, '')); } catch (e) { return false; } }
    case 'palladium:dimension': return palPath(player.dimension.id) === palPath(c.dimension);
    case 'palladium:mod_loaded': return false;
    case 'palladium:interval': { const on = Math.max(1, Number(c.active_ticks) || 0); const off = Math.max(0, Number(c.disabled_ticks) || 0); return (palSystem.currentTick % (on + off)) < on; }
    case 'palladium:has_power': { const target = PALLADIUM.powers.find((p) => p.id === c.power); return !!target && palActive(player, target); }
    case 'palladium:action': case 'palladium:toggle': case 'palladium:activation': case 'palladium:held': return palKey(player, c, st);
    case 'jbe:jump_down': { const i = palInputs.get(player.id) || {}; return !!i.jumpDown; }
    case 'palladium:crouching': return !!player.isSneaking;
    case 'palladium:sprinting': return !!player.isSprinting;
    default: return false;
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
      st = { enabled: {}, unlocked: {}, k: {}, pid: power.id }; palState.set(key, st);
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
    for (const a of power.abilities) {
      const on = st.enabled[a.name]; const was = !!st['was:' + a.name];
      if (on && !was) palRun(player, a.first);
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

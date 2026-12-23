import type { ExtractedZipEntry } from '@/utils/zip';

/**
 * Universal item data-usage evidence.
 *
 * A mod's own data documents prove how an item is used even when no Java class names it:
 *   - recipes         : the item is a crafting ingredient or a crafting result;
 *   - item_powers     : a power framework (Palladium style) binds the item to a power;
 *   - loot tables     : the item is a loot entry;
 *   - function files  : a command script mentions the item.
 * Nothing here is keyed on a mod, namespace or display name. It only reports where an item id
 * appears, and the semantics layer decides how much that proves.
 */

const decoder = new TextDecoder();

export interface ItemDataUsage {
  /** Recipe documents that list the item as an ingredient (document file names). */
  ingredientIn: string[];
  /** Recipe documents whose result is the item. */
  resultOf: string[];
  /** Power ids a power framework binds to the item (e.g. palladium item_powers). */
  powers: string[];
  lootEntries: number;
  functionMentions: number;
}

function slugOf(raw: string): string {
  return raw.replace(/^#/, '').replace(/^[a-z0-9_.-]+:/i, '').toLowerCase();
}

function usageOf(map: Map<string, ItemDataUsage>, slug: string): ItemDataUsage {
  let usage = map.get(slug);
  if (!usage) {
    usage = { ingredientIn: [], resultOf: [], powers: [], lootEntries: 0, functionMentions: 0 };
    map.set(slug, usage);
  }
  return usage;
}

function addUnique(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

const RESULT_KEYS = new Set(['result', 'results', 'output', 'outputs']);
const ID_KEYS = new Set(['item', 'id', 'name']);

/** Collects every item id string in a recipe fragment; tags (#x or {"tag": ...}) are not items. */
function collectIds(node: unknown, out: string[], depth = 0): void {
  if (depth > 12 || node === null || node === undefined) return;
  if (typeof node === 'string') {
    if (/^[a-z0-9_.-]+:[a-z0-9_/.-]+$/i.test(node) && !node.startsWith('#')) out.push(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectIds(child, out, depth + 1);
    return;
  }
  if (typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'tag' || key === 'type' || key === 'category' || key === 'group') continue;
      if (typeof value === 'string' && !ID_KEYS.has(key) && key !== 'item') {
        if (key !== 'base' && key !== 'addition' && key !== 'template' && key !== 'ingredient') continue;
      }
      collectIds(value, out, depth + 1);
    }
  }
}

function readRecipe(map: Map<string, ItemDataUsage>, doc: unknown, file: string): void {
  if (!doc || typeof doc !== 'object') return;
  const root = doc as Record<string, unknown>;
  const results: string[] = [];
  const ingredients: string[] = [];
  for (const [key, value] of Object.entries(root)) {
    if (key === 'type' || key === 'category' || key === 'group' || key === 'pattern') continue;
    collectIds(value, RESULT_KEYS.has(key) ? results : ingredients);
  }
  for (const id of results) addUnique(usageOf(map, slugOf(id)).resultOf, file);
  for (const id of ingredients) addUnique(usageOf(map, slugOf(id)).ingredientIn, file);
}

function readItemPowers(map: Map<string, ItemDataUsage>, doc: unknown): void {
  if (!doc || typeof doc !== 'object') return;
  const root = doc as { item?: unknown; items?: unknown; power?: unknown; powers?: unknown };
  const ids: string[] = [];
  for (const raw of [root.item, root.items]) {
    if (typeof raw === 'string') ids.push(raw);
    else if (Array.isArray(raw)) for (const value of raw) if (typeof value === 'string') ids.push(value);
  }
  const powers: string[] = [];
  for (const raw of [root.power, root.powers]) {
    if (typeof raw === 'string') powers.push(raw);
    else if (Array.isArray(raw)) for (const value of raw) if (typeof value === 'string') powers.push(value);
  }
  if (powers.length === 0) return;
  for (const id of ids) for (const power of powers) addUnique(usageOf(map, slugOf(id)).powers, power);
}

function readLoot(map: Map<string, ItemDataUsage>, doc: unknown, depth = 0): void {
  if (depth > 12 || !doc || typeof doc !== 'object') return;
  if (Array.isArray(doc)) {
    for (const child of doc) readLoot(map, child, depth + 1);
    return;
  }
  const node = doc as Record<string, unknown>;
  if (node.type === 'minecraft:item' && typeof node.name === 'string') usageOf(map, slugOf(node.name)).lootEntries += 1;
  for (const value of Object.values(node)) readLoot(map, value, depth + 1);
}

function parseJson(entry: ExtractedZipEntry): unknown {
  try {
    // Mod JSON is often hand-written: tolerate trailing commas, never guess at anything else.
    return JSON.parse(decoder.decode(entry.data).replace(/,\s*([}\]])/g, '$1'));
  } catch {
    return undefined;
  }
}

export function collectItemDataUsage(entries: ExtractedZipEntry[]): Map<string, ItemDataUsage> {
  const map = new Map<string, ItemDataUsage>();
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const path = entry.path.replace(/\\/g, '/').toLowerCase();
    const file = path.split('/').pop() ?? path;
    if (path.endsWith('.json')) {
      if (/\/recipes?\//.test(path)) readRecipe(map, parseJson(entry), file);
      else if (/\/item_powers\//.test(path)) readItemPowers(map, parseJson(entry));
      else if (/\/loot_tables?\//.test(path)) readLoot(map, parseJson(entry));
    } else if (path.endsWith('.mcfunction') && /\/data\//.test(path)) {
      const text = decoder.decode(entry.data);
      const seen = new Set<string>();
      for (const match of text.matchAll(/\b[a-z0-9_.-]+:([a-z0-9_/.-]+)/gi)) seen.add(match[1].toLowerCase());
      for (const slug of seen) usageOf(map, slug).functionMentions += 1;
    }
  }
  return map;
}

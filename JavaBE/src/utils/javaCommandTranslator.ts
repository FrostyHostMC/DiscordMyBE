/**
 * Universal Java -> Bedrock command translation.
 *
 * Only commands whose Bedrock equivalent is known are translated. Everything else is returned
 * as `unsupported` with a reason, so the caller can keep it as a visible "not ported" comment
 * instead of silently dropping it or guessing a Bedrock form. Nothing here is keyed on a mod.
 */

export interface CommandResult {
  ok: boolean;
  /** Bedrock command (without a leading slash) when ok. */
  bedrock?: string;
  reason?: string;
}

const fail = (reason: string): CommandResult => ({ ok: false, reason });
const done = (bedrock: string): CommandResult => ({ ok: true, bedrock });

/** Splits on `separator` outside [], {}, () and quotes. */
export function splitOutside(text: string, separator: RegExp | string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = '';
  const isSep = (char: string) => (typeof separator === 'string' ? char === separator : separator.test(char));
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      current += char;
      if (char === '\\') { current += text[++i] ?? ''; continue; }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    if (char === '[' || char === '{' || char === '(') depth++;
    if (char === ']' || char === '}' || char === ')') depth--;
    if (depth === 0 && isSep(char)) { parts.push(current); current = ''; continue; }
    current += char;
  }
  parts.push(current);
  return parts;
}

function stripMinecraft(id: string): string {
  return id.replace(/^minecraft:/i, '');
}

function rangeToBedrock(value: string): { min?: string; max?: string } | null {
  const match = value.match(/^(-?\d+(?:\.\d+)?)?(\.\.)?(-?\d+(?:\.\d+)?)?$/);
  if (!match || (!match[1] && !match[3])) return null;
  if (!match[2]) return { min: match[1], max: match[1] };
  return { min: match[1], max: match[3] };
}

export function translateSelector(selector: string): { ok: boolean; value?: string; reason?: string } {
  const match = selector.match(/^@([aeprsn])(?:\[(.*)\])?$/s);
  if (!match) return { ok: true, value: selector }; // a player name or UUID: same on both editors
  const target = match[1];
  if (target === 'n') return { ok: false, reason: 'the @n selector has no Bedrock equivalent' };
  if (!match[2]) return { ok: true, value: `@${target}` };
  const out: string[] = [];
  for (const raw of splitOutside(match[2], ',')) {
    const eq = raw.indexOf('=');
    if (eq < 0) return { ok: false, reason: `selector argument "${raw}" is not key=value` };
    const key = raw.slice(0, eq).trim();
    const value = raw.slice(eq + 1).trim();
    switch (key) {
      case 'limit': out.push(`c=${value}`); break;
      case 'sort':
        if (value === 'nearest') break; // Bedrock's default
        if (value === 'furthest') { out.push('c=-1'); break; }
        return { ok: false, reason: `selector sort=${value} has no Bedrock equivalent` };
      case 'distance': {
        const range = rangeToBedrock(value);
        if (!range) return { ok: false, reason: `selector distance=${value} was not understood` };
        if (range.min !== undefined) out.push(`rm=${range.min}`);
        if (range.max !== undefined) out.push(`r=${range.max}`);
        break;
      }
      case 'level': {
        const range = rangeToBedrock(value);
        if (!range) return { ok: false, reason: `selector level=${value} was not understood` };
        if (range.min !== undefined) out.push(`lm=${range.min}`);
        if (range.max !== undefined) out.push(`l=${range.max}`);
        break;
      }
      case 'gamemode': out.push(`m=${value}`); break;
      case 'type': out.push(`type=${value.startsWith('!') ? `!${stripMinecraft(value.slice(1))}` : stripMinecraft(value)}`); break;
      case 'tag': case 'name': case 'scores': case 'x': case 'y': case 'z':
      case 'dx': case 'dy': case 'dz': case 'x_rotation': case 'y_rotation':
        out.push(`${key === 'x_rotation' ? 'rx' : key === 'y_rotation' ? 'ry' : key}=${value}`); break;
      default:
        return { ok: false, reason: `selector argument "${key}" has no Bedrock equivalent` };
    }
  }
  return { ok: true, value: out.length ? `@${target}[${out.join(',')}]` : `@${target}` };
}

/** Rewrites every selector token of an argument list, or reports why one cannot be written. */
function mapSelectors(tokens: string[]): { ok: boolean; tokens?: string[]; reason?: string } {
  const mapped: string[] = [];
  for (const token of tokens) {
    if (token.startsWith('@')) {
      const result = translateSelector(token);
      if (!result.ok) return { ok: false, reason: result.reason };
      mapped.push(result.value as string);
    } else mapped.push(token);
  }
  return { ok: true, tokens: mapped };
}

/** Plain text of a simple Java text component; null for anything with events or NBT. */
function simpleText(json: string): string | null {
  const trimmed = json.trim();
  try {
    const doc = JSON.parse(trimmed) as unknown;
    const walk = (node: unknown): string | null => {
      if (typeof node === 'string') return node;
      if (Array.isArray(node)) {
        const parts = node.map(walk);
        return parts.some((part) => part === null) ? null : parts.join('');
      }
      if (node && typeof node === 'object') {
        const component = node as Record<string, unknown>;
        const allowed = new Set(['text', 'color', 'bold', 'italic', 'underlined', 'strikethrough', 'obfuscated', 'extra', 'font']);
        if (Object.keys(component).some((key) => !allowed.has(key))) return null;
        if (typeof component.text !== 'string') return null;
        const extra = component.extra === undefined ? '' : walk(component.extra);
        return extra === null ? null : component.text + extra;
      }
      return null;
    };
    return walk(doc);
  } catch {
    return null;
  }
}

const rawtext = (text: string) => JSON.stringify({ rawtext: [{ text }] });

function effectName(id: string): string {
  return stripMinecraft(id);
}

function translateFunctionRef(ref: string): string {
  const match = ref.match(/^([a-z0-9_.-]+):(.+)$/i);
  const [namespace, path] = match ? [match[1], match[2]] : ['minecraft', ref];
  return `java/${namespace.toLowerCase()}/${path.toLowerCase().replace(/[^a-z0-9_/.-]/g, '_')}`;
}

function translateExecute(rest: string): CommandResult {
  const tokens = splitOutside(rest.trim(), /\s/).filter((token) => token.length > 0);
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const word = tokens[i];
    if (word === 'run') {
      const inner = translateJavaCommand(tokens.slice(i + 1).join(' '));
      if (!inner.ok) return inner;
      out.push('run', inner.bedrock as string);
      return done(`execute ${out.join(' ')}`);
    }
    if (word === 'as' || word === 'at') {
      const sel = tokens[i + 1];
      if (!sel) return fail('execute is missing its selector');
      const mapped = translateSelector(sel);
      if (!mapped.ok) return fail(mapped.reason ?? 'selector not translatable');
      out.push(word, mapped.value as string);
      i += 2;
      continue;
    }
    if ((word === 'if' || word === 'unless') && tokens[i + 1] === 'entity') {
      const mapped = translateSelector(tokens[i + 2] ?? '');
      if (!mapped.ok) return fail(mapped.reason ?? 'selector not translatable');
      out.push(word, 'entity', mapped.value as string);
      i += 3;
      continue;
    }
    if ((word === 'if' || word === 'unless') && tokens[i + 1] === 'score' && tokens[i + 4] === 'matches') {
      out.push(word, 'score', tokens[i + 2], tokens[i + 3], 'matches', tokens[i + 5]);
      i += 6;
      continue;
    }
    if ((word === 'if' || word === 'unless') && tokens[i + 1] === 'block' && tokens.length >= i + 6) {
      const block = tokens[i + 5];
      if (block.startsWith('#')) return fail('block tags (#tag) cannot be tested by a Bedrock execute condition');
      if (block.includes('[')) return fail('Java block-state syntax in an execute condition differs from Bedrock block states');
      out.push(word, 'block', tokens[i + 2], tokens[i + 3], tokens[i + 4], stripMinecraft(block));
      i += 6;
      continue;
    }
    if (word === 'positioned' && tokens[i + 1] === 'as') {
      const mapped = translateSelector(tokens[i + 2] ?? '');
      if (!mapped.ok) return fail(mapped.reason ?? 'selector not translatable');
      out.push('positioned', 'as', mapped.value as string);
      i += 3;
      continue;
    }
    if (word === 'positioned' && tokens[i + 1] !== 'over') {
      out.push(word, tokens[i + 1], tokens[i + 2], tokens[i + 3]);
      i += 4;
      continue;
    }
    if (word === 'rotated' && tokens[i + 1] === 'as') {
      const mapped = translateSelector(tokens[i + 2] ?? '');
      if (!mapped.ok) return fail(mapped.reason ?? 'selector not translatable');
      out.push('rotated', 'as', mapped.value as string);
      i += 3;
      continue;
    }
    if (word === 'rotated') { out.push(word, tokens[i + 1], tokens[i + 2]); i += 3; continue; }
    if (word === 'align' || word === 'anchored' || word === 'in') { out.push(word, tokens[i + 1]); i += 2; continue; }
    if (word === 'facing' && tokens[i + 1] === 'entity') {
      const mapped = translateSelector(tokens[i + 2] ?? '');
      if (!mapped.ok) return fail(mapped.reason ?? 'selector not translatable');
      out.push('facing', 'entity', mapped.value as string, tokens[i + 3] ?? 'feet');
      i += 4;
      continue;
    }
    if (word === 'facing') { out.push(word, tokens[i + 1], tokens[i + 2], tokens[i + 3]); i += 4; continue; }
    return fail(`execute sub-command "${word}" has no direct Bedrock equivalent`);
  }
  return fail('execute has no run clause');
}

export function translateJavaCommand(line: string): CommandResult {
  const text = line.trim().replace(/^\//, '');
  if (!text) return done('');
  // Template placeholders (`%NUMBER`, `%num.2`) are filled in by the mod's own build step, and `$(x)` is a
  // Java function macro. Neither is a real command, so Bedrock would reject the line; keep it as a comment.
  if (/(^|\s)%[\w.-]+/.test(text) || /^\$|\$\(/.test(text)) return fail('unresolved template placeholder or function macro');
  // Java-only entity kinds and selector forms Bedrock cannot parse.
  if (/type=!?(marker|item_display|block_display|text_display|interaction|#|palladium:)/.test(text)) return fail('Java-only entity type in selector');
  if (/(^|\s)#[\w.]+/.test(text.replace(/"[^"]*"/g, ''))) return fail('fake-player name starting with # is not valid on Bedrock');
  const head = text.split(/\s+/, 1)[0].toLowerCase();
  const rest = text.slice(head.length).trim();
  const tokens = splitOutside(rest, /\s/).filter((token) => token.length > 0);

  switch (head) {
    case 'execute': return translateExecute(rest);
    case 'function': {
      if (!tokens[0] || tokens[0].startsWith('#')) return fail('function tags cannot be called by name on Bedrock');
      if (tokens.length > 1) return fail('function with arguments or conditions is not supported on Bedrock');
      return done(`function ${translateFunctionRef(tokens[0])}`);
    }
    case 'say': return done(`say ${rest}`);
    case 'effect': {
      const sub = tokens[0];
      const sel = mapSelectors([tokens[1] ?? '@s']);
      if (!sel.ok) return fail(sel.reason ?? 'selector not translatable');
      const target = (sel.tokens as string[])[0];
      if (sub === 'give') {
        if (!tokens[2]) return fail('effect give is missing the effect');
        const seconds = tokens[3] === 'infinite' ? '1000000' : (tokens[3] ?? '30');
        return done(`effect ${target} ${effectName(tokens[2])} ${seconds} ${tokens[4] ?? '0'} ${tokens[5] ?? 'false'}`);
      }
      if (sub === 'clear') return done(tokens[2] ? `effect ${target} ${effectName(tokens[2])} 0` : `effect ${target} clear`);
      return fail('unknown effect sub-command');
    }
    case 'tp': case 'teleport': {
      const sel = mapSelectors(tokens);
      if (!sel.ok) return fail(sel.reason ?? 'selector not translatable');
      return done(`tp ${(sel.tokens as string[]).join(' ')}`);
    }
    case 'kill': case 'give': case 'clear': case 'summon': case 'tag': case 'spreadplayers': case 'xp': case 'gamemode': {
      if (head === 'summon' && /[{[]/.test(rest)) return fail('summon with NBT data cannot be expressed in a Bedrock command');
      const sel = mapSelectors(tokens.map((token) => stripMinecraftToken(token)));
      if (!sel.ok) return fail(sel.reason ?? 'selector not translatable');
      return done(`${head} ${(sel.tokens as string[]).join(' ')}`.trim());
    }
    case 'playsound': {
      // Java: playsound <sound> <source> <targets> [pos] [volume] [pitch] [minVolume]
      if (tokens.length < 3) return fail('playsound is missing arguments');
      const sel = mapSelectors([tokens[2]]);
      if (!sel.ok) return fail(sel.reason ?? 'selector not translatable');
      const tail = tokens.slice(3, 9);
      return done(`playsound ${tokens[0]} ${(sel.tokens as string[])[0]} ${tail.join(' ')}`.trim());
    }
    case 'title': {
      const sel = mapSelectors([tokens[0] ?? '']);
      if (!sel.ok) return fail(sel.reason ?? 'selector not translatable');
      const target = (sel.tokens as string[])[0];
      const kind = tokens[1];
      if (kind === 'clear' || kind === 'reset') return done(`title ${target} ${kind}`);
      if (kind === 'times') return done(`titleraw ${target} times ${tokens.slice(2).join(' ')}`);
      if (kind === 'title' || kind === 'subtitle' || kind === 'actionbar') {
        const text = simpleText(tokens.slice(2).join(' '));
        if (text === null) return fail('title text uses components (events, NBT, scores) that cannot be written as rawtext');
        return done(`titleraw ${target} ${kind} ${rawtext(text)}`);
      }
      return fail('unknown title sub-command');
    }
    case 'tellraw': {
      const sel = mapSelectors([tokens[0] ?? '']);
      if (!sel.ok) return fail(sel.reason ?? 'selector not translatable');
      const text = simpleText(tokens.slice(1).join(' '));
      if (text === null) return fail('tellraw uses components (events, NBT, scores) that cannot be written as rawtext');
      return done(`tellraw ${(sel.tokens as string[])[0]} ${rawtext(text)}`);
    }
    case 'scoreboard': {
      if (tokens[0] === 'objectives' && tokens[1] === 'add') return done(`scoreboard objectives add ${tokens[2]} dummy${tokens[4] ? ` ${tokens.slice(4).join(' ')}` : ''}`);
      if (tokens[0] === 'objectives' && tokens[1] === 'remove') return done(`scoreboard objectives remove ${tokens[2]}`);
      if (tokens[0] === 'players' && ['set', 'add', 'remove', 'reset'].includes(tokens[1])) {
        const sel = mapSelectors([tokens[2] ?? '']);
        if (!sel.ok) return fail(sel.reason ?? 'selector not translatable');
        return done(`scoreboard players ${tokens[1]} ${(sel.tokens as string[])[0]} ${tokens.slice(3).join(' ')}`.trim());
      }
      if (tokens[0] === 'players' && tokens[1] === 'operation' && tokens.length >= 7) {
        const sel = mapSelectors([tokens[2], tokens[5]]);
        if (!sel.ok) return fail(sel.reason ?? 'selector not translatable');
        const [a, b] = sel.tokens as string[];
        return done(`scoreboard players operation ${a} ${tokens[3]} ${tokens[4]} ${b} ${tokens[6]}`);
      }
      return fail('this scoreboard form has no Bedrock equivalent');
    }
    case 'item': {
      // item replace entity <sel> <slot> with <item> [count]
      if (tokens[0] === 'replace' && tokens[1] === 'entity' && tokens[4] === 'with') {
        const sel = mapSelectors([tokens[2]]);
        if (!sel.ok) return fail(sel.reason ?? 'selector not translatable');
        if (/[{[]/.test(tokens[5] ?? '')) return fail('item components/NBT cannot be expressed in a Bedrock command');
        return done(`replaceitem entity ${(sel.tokens as string[])[0]} slot.${tokens[3]} 0 ${stripMinecraft(tokens[5] ?? '')} ${tokens[6] ?? '1'}`);
      }
      return fail('this item form has no Bedrock equivalent');
    }
    case 'particle': return fail('Java particle names and arguments differ from Bedrock particles; no particle map was recovered');
    case 'data': return fail('Bedrock commands cannot read or write entity/block NBT');
    case 'attribute': return fail('Bedrock commands cannot change attributes (use a behavior-pack component or script)');
    case 'damage': return fail('Bedrock has no /damage command');
    case 'bossbar': return fail('Bedrock has no bossbar command');
    case 'advancement': return fail('Bedrock has no advancements');
    case 'schedule': return fail('Bedrock has no /schedule command');
    default: return fail(`"${head}" has no known Bedrock equivalent`);
  }
}

function stripMinecraftToken(token: string): string {
  return token.startsWith('minecraft:') ? token.slice('minecraft:'.length) : token;
}

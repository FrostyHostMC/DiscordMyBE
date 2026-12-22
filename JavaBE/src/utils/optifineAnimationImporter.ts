import type { BedrockAnimationClip } from '@/utils/animationTranslator';

/**
 * OptiFine / EMF custom-entity-model animation translator.
 *
 * `.jem` / `.jpm` documents carry an `animations` list. Each entry is a dictionary evaluated
 * top to bottom every frame: `var.x = expr` stores a helper, `bone.rx = expr` drives a part
 * (`tx/ty/tz` offset, `rx/ry/rz` rotation in RADIANS, `sx/sy/sz` scale, `visible`).
 *
 * Bedrock has no per-frame statement list inside a clip, so helpers are inlined into the
 * channels that use them. A helper that reads its own previous-frame value (persistent state)
 * cannot be inlined; it is evaluated as 0 and reported. Trigonometry crosses a unit boundary:
 * OptiFine works in radians, Molang `math.sin/cos` in degrees, so angles are converted.
 * Nothing is dropped silently: every approximation lands in `notes`.
 */

const RAD_TO_DEG = '57.29578';
const DEG_TO_RAD = '0.01745329';
const MAX_EXPRESSION_LENGTH = 6000;

/** Entity inputs → Molang. Entries marked approximate are named in the notes. */
const ENTITY_INPUTS: Record<string, { molang: string; approximate?: boolean }> = {
  age: { molang: '(query.life_time * 20)' },
  frame_time: { molang: 'query.delta_time' },
  frame_counter: { molang: '(query.life_time * 20)', approximate: true },
  limb_swing: { molang: '(query.modified_distance_moved * 1.5)', approximate: true },
  limb_speed: { molang: 'math.clamp(query.modified_move_speed * 4, 0, 1)', approximate: true },
  head_pitch: { molang: `(query.target_x_rotation * ${DEG_TO_RAD})` },
  head_yaw: { molang: `(query.target_y_rotation * ${DEG_TO_RAD})` },
  is_child: { molang: 'query.is_baby' },
  is_in_water: { molang: 'query.is_in_water' },
  is_on_ground: { molang: 'query.is_on_ground' },
  is_riding: { molang: 'query.is_riding' },
  is_sitting: { molang: 'query.is_sitting' },
  is_sneaking: { molang: 'query.is_sneaking' },
  is_swimming: { molang: 'query.is_swimming' },
  is_sleeping: { molang: 'query.is_sleeping' },
  is_jumping: { molang: 'query.is_jumping' },
  is_on_fire: { molang: 'query.is_on_fire' },
  is_hurt: { molang: '(query.hurt_time > 0)' },
  hurt_time: { molang: 'query.hurt_time' },
  death_time: { molang: 'query.death_ticks' },
  swing_progress: { molang: 'variable.attack_time', approximate: true },
  pos_x: { molang: 'query.position(0)' },
  pos_y: { molang: 'query.position(1)' },
  pos_z: { molang: 'query.position(2)' },
  health: { molang: 'query.health' },
  max_health: { molang: 'query.max_health' },
};

const MATH_PASSTHROUGH: Record<string, string> = {
  abs: 'math.abs',
  sqrt: 'math.sqrt',
  exp: 'math.exp',
  pow: 'math.pow',
  floor: 'math.floor',
  ceil: 'math.ceil',
  round: 'math.round',
  min: 'math.min',
  max: 'math.max',
  clamp: 'math.clamp',
  lerp: 'math.lerp',
  log: 'math.ln',
  fmod: 'math.mod',
};

type Token = { kind: 'num' | 'id' | 'op' | 'lp' | 'rp' | 'comma'; text: string };

function tokenize(source: string): Token[] | null {
  const tokens: Token[] = [];
  const pattern = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)[fFdD]?|([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)|(\|\||&&|==|!=|<=|>=|[+\-*/%<>!])|(\()|(\))|(,))/y;
  let index = 0;
  const text = source.trim();
  while (index < text.length) {
    pattern.lastIndex = index;
    const match = pattern.exec(text);
    if (!match || match[0].length === 0) return null;
    index = pattern.lastIndex;
    if (match[1] !== undefined) tokens.push({ kind: 'num', text: match[1] });
    else if (match[2] !== undefined) tokens.push({ kind: 'id', text: match[2] });
    else if (match[3] !== undefined) tokens.push({ kind: 'op', text: match[3] });
    else if (match[4] !== undefined) tokens.push({ kind: 'lp', text: '(' });
    else if (match[5] !== undefined) tokens.push({ kind: 'rp', text: ')' });
    else tokens.push({ kind: 'comma', text: ',' });
    while (index < text.length && /\s/.test(text[index])) index += 1;
  }
  return tokens;
}

interface TranslationContext {
  defs: Map<string, string>;
  notes: Set<string>;
  unknown: Set<string>;
}

class ExpressionParser {
  private position = 0;
  constructor(private readonly tokens: Token[], private readonly ctx: TranslationContext) {}

  parse(): string {
    const value = this.or();
    if (this.position < this.tokens.length) throw new Error('trailing tokens');
    return value;
  }

  private peek(): Token | undefined {
    return this.tokens[this.position];
  }

  private takeOp(...ops: string[]): string | null {
    const token = this.peek();
    if (token && token.kind === 'op' && ops.includes(token.text)) {
      this.position += 1;
      return token.text;
    }
    return null;
  }

  private binary(next: () => string, ...ops: string[]): string {
    let left = next();
    for (;;) {
      const op = this.takeOp(...ops);
      if (!op) return left;
      const right = next();
      left = op === '%' ? `math.mod(${left}, ${right})` : `(${left} ${op} ${right})`;
    }
  }

  private or = (): string => this.binary(this.and, '||');
  private and = (): string => this.binary(this.equality, '&&');
  private equality = (): string => this.binary(this.relational, '==', '!=');
  private relational = (): string => this.binary(this.additive, '<', '>', '<=', '>=');
  private additive = (): string => this.binary(this.multiplicative, '+', '-');
  private multiplicative = (): string => this.binary(this.unary, '*', '/', '%');

  private unary = (): string => {
    const op = this.takeOp('-', '!', '+');
    if (op === '-') return `(-${this.unary()})`;
    if (op === '!') return `(!${this.unary()})`;
    if (op === '+') return this.unary();
    return this.primary();
  };

  private primary(): string {
    const token = this.peek();
    if (!token) throw new Error('unexpected end');
    this.position += 1;
    if (token.kind === 'num') return token.text;
    if (token.kind === 'lp') {
      const inner = this.or();
      this.expect('rp');
      return `(${inner})`;
    }
    if (token.kind !== 'id') throw new Error(`unexpected ${token.text}`);
    if (this.peek()?.kind === 'lp') {
      this.position += 1;
      const args: string[] = [];
      if (this.peek()?.kind !== 'rp') {
        args.push(this.or());
        while (this.peek()?.kind === 'comma') {
          this.position += 1;
          args.push(this.or());
        }
      }
      this.expect('rp');
      return this.call(token.text.toLowerCase(), args);
    }
    return this.identifier(token.text);
  }

  private expect(kind: Token['kind']): void {
    if (this.peek()?.kind !== kind) throw new Error(`expected ${kind}`);
    this.position += 1;
  }

  private call(name: string, args: string[]): string {
    const a = args;
    switch (name) {
      case 'sin': case 'cos': case 'tan':
        return `math.${name}((${a[0] ?? '0'}) * ${RAD_TO_DEG})`;
      case 'asin': case 'acos': case 'atan':
        return `(math.${name}(${a[0] ?? '0'}) * ${DEG_TO_RAD})`;
      case 'atan2':
        return `(math.atan2(${a[0] ?? '0'}, ${a[1] ?? '1'}) * ${DEG_TO_RAD})`;
      case 'torad':
        return `((${a[0] ?? '0'}) * ${DEG_TO_RAD})`;
      case 'todeg':
        return `((${a[0] ?? '0'}) * ${RAD_TO_DEG})`;
      case 'if': {
        if (a.length < 3) return '0';
        let result = a.length % 2 === 1 ? a[a.length - 1] : '0';
        const pairs = a.length % 2 === 1 ? a.length - 1 : a.length;
        for (let i = pairs - 2; i >= 0; i -= 2) result = `(${a[i]} ? ${a[i + 1]} : ${result})`;
        return result;
      }
      case 'equals':
        return `(${a[0] ?? '0'} == ${a[1] ?? '0'})`;
      case 'in': {
        const [value, ...options] = a;
        if (value === undefined || options.length === 0) return '0';
        return `(${options.map((option) => `(${value} == ${option})`).join(' || ')})`;
      }
      case 'between':
        return `(${a[0] ?? '0'} >= ${a[1] ?? '0'} && ${a[0] ?? '0'} <= ${a[2] ?? '0'})`;
      case 'print':
        return a[a.length - 1] ?? '0';
      case 'random':
        this.ctx.notes.add('random(x) is fixed at 0.5: Bedrock has no seeded per-entity random, so per-entity variation is lost (APPROXIMATED)');
        return '0.5';
      default: {
        const mapped = MATH_PASSTHROUGH[name];
        if (mapped) return `${mapped}(${a.join(', ')})`;
        this.ctx.unknown.add(`${name}()`);
        return '0';
      }
    }
  }

  private identifier(name: string): string {
    const lower = name.toLowerCase();
    if (lower === 'true') return '1';
    if (lower === 'false') return '0';
    if (lower === 'pi') return '3.14159265';
    if (/^(var|varb|global_var|global_varb)\./.test(lower)) {
      const stored = this.ctx.defs.get(lower);
      if (stored !== undefined) return `(${stored})`;
      this.ctx.notes.add(
        `helper ${lower} is read before it is set (persistent per-frame state, e.g. a smoothing accumulator); evaluated as 0 because Bedrock clips keep no such state (APPROXIMATED)`,
      );
      return '0';
    }
    const boneRef = /^(.+)\.(tx|ty|tz|rx|ry|rz|sx|sy|sz|visible|visible_boss)$/.exec(lower);
    if (boneRef) {
      const stored = this.ctx.defs.get(lower);
      if (stored !== undefined) return `(${stored})`;
      this.ctx.notes.add(
        `reads of ${lower} before the pack sets it want the vanilla animation value, which a Bedrock clip cannot read; rest value used (APPROXIMATED)`,
      );
      return /^s[xyz]$|^visible/.test(boneRef[2]) ? '1' : '0';
    }
    const input = ENTITY_INPUTS[lower];
    if (input) {
      if (input.approximate) this.ctx.notes.add(`entity input ${lower} is mapped to the closest Bedrock query (${input.molang}) (APPROXIMATED)`);
      return input.molang;
    }
    this.ctx.unknown.add(lower);
    return '0';
  }
}

export interface CemBoneInfo {
  bone: string;
  /** Sign that turns a source rotation into a Bedrock rotation. */
  mask: [number, number, number];
  /** Sign that turns a source offset into a Bedrock position (x mirrors, y is already up). */
  factor: [number, number, number];
}

export interface CemAnimationResult {
  clip: BedrockAnimationClip | null;
  notes: string[];
  channels: number;
  dropped: number;
  statements: number;
}

function axisMask(value: unknown): [number, number, number] {
  const flags = String(value ?? 'xy').toLowerCase();
  return [flags.includes('x') ? -1 : 1, flags.includes('y') ? -1 : 1, flags.includes('z') ? -1 : 1];
}

/** Bone name and axis mask for every part id of a CEM document (same naming as the geometry importer). */
export function indexCemParts(
  models: unknown,
  nameOf: (part: Record<string, unknown>, fallback: string) => string,
): Map<string, CemBoneInfo> {
  const index = new Map<string, CemBoneInfo>();
  let counter = 0;
  const walk = (list: unknown, depth: number) => {
    if (!Array.isArray(list) || depth > 12) return;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const part = entry as Record<string, unknown>;
      counter += 1;
      const bone = nameOf(part, `part_${counter}`);
      const mask = axisMask(part.invertAxis);
      const info: CemBoneInfo = { bone, mask, factor: [mask[0], -mask[1], mask[2]] };
      for (const key of [part.id, part.part, part.name]) {
        if (typeof key === 'string' && key.trim() && !index.has(key.trim().toLowerCase())) {
          index.set(key.trim().toLowerCase(), info);
        }
      }
      walk(part.submodels ?? part.children, depth + 1);
    }
  };
  walk(models, 0);
  return index;
}

export function translateCemAnimations(
  animationLists: unknown[],
  boneIndex: Map<string, CemBoneInfo>,
): CemAnimationResult {
  const ctx: TranslationContext = { defs: new Map(), notes: new Set(), unknown: new Set() };
  let statements = 0;
  let failed = 0;

  for (const list of animationLists) {
    if (!Array.isArray(list)) continue;
    for (const block of list) {
      if (!block || typeof block !== 'object') continue;
      for (const [rawKey, rawValue] of Object.entries(block as Record<string, unknown>)) {
        statements += 1;
        const key = rawKey.trim().toLowerCase();
        const text = typeof rawValue === 'number' || typeof rawValue === 'boolean' ? String(rawValue) : String(rawValue ?? '');
        const tokens = tokenize(text);
        if (!tokens || tokens.length === 0) {
          failed += 1;
          ctx.notes.add(`expression for ${key} could not be tokenised and was skipped`);
          continue;
        }
        try {
          ctx.defs.set(key, new ExpressionParser(tokens, ctx).parse());
        } catch {
          failed += 1;
          ctx.notes.add(`expression for ${key} could not be parsed and was skipped`);
        }
      }
    }
  }

  const bones: Record<string, Record<string, unknown>> = {};
  let channels = 0;
  let dropped = 0;
  const ensure = (name: string) => (bones[name] ??= {});

  const channelFor = (bone: string, kind: 'rotation' | 'position' | 'scale', axis: number, value: string) => {
    if (value.length > MAX_EXPRESSION_LENGTH) {
      dropped += 1;
      ctx.notes.add(`channel ${bone}.${kind} dropped: the inlined expression is ${value.length} characters (over ${MAX_EXPRESSION_LENGTH})`);
      return;
    }
    const target = ensure(bone);
    const current = (target[kind] as string[] | undefined) ?? (kind === 'scale' ? ['1', '1', '1'] : ['0', '0', '0']);
    current[axis] = value;
    target[kind] = current;
    channels += 1;
  };

  const visibleKeys = new Set<string>();
  for (const [key, value] of ctx.defs) {
    const match = /^(.+)\.(tx|ty|tz|rx|ry|rz|sx|sy|sz|visible)$/.exec(key);
    if (!match) continue;
    const info = boneIndex.get(match[1]);
    if (!info) continue;
    const prop = match[2];
    if (prop === 'visible') {
      visibleKeys.add(key);
      continue;
    }
    const axis = 'xyz'.indexOf(prop[1]);
    const sign = info.mask[axis];
    if (prop[0] === 'r') channelFor(info.bone, 'rotation', axis, `(${value}) * ${(sign * Number(RAD_TO_DEG)).toFixed(5)}`);
    else if (prop[0] === 't') channelFor(info.bone, 'position', axis, info.factor[axis] < 0 ? `-(${value})` : `(${value})`);
    else channelFor(info.bone, 'scale', axis, `(${value})`);
  }
  for (const key of visibleKeys) {
    const info = boneIndex.get(key.replace(/\.visible$/, ''));
    if (!info) continue;
    const existing = bones[info.bone]?.scale as string[] | undefined;
    const gate = `((${ctx.defs.get(key)}) ? 1 : 0)`;
    for (let axis = 0; axis < 3; axis += 1) {
      const base = existing?.[axis] && existing[axis] !== '1' ? existing[axis] : '1';
      channelFor(info.bone, 'scale', axis, base === '1' ? gate : `${base} * ${gate}`);
    }
  }

  if (ctx.unknown.size > 0) {
    ctx.notes.add(`unrecognised names evaluated as 0: ${[...ctx.unknown].slice(0, 12).join(', ')}${ctx.unknown.size > 12 ? ', …' : ''}`);
  }
  if (failed > 0) ctx.notes.add(`${failed} of ${statements} statement(s) could not be translated`);

  if (Object.keys(bones).length === 0) return { clip: null, notes: [...ctx.notes], channels, dropped, statements };
  return {
    clip: { loop: true, animation_length: 1, bones },
    notes: [...ctx.notes],
    channels,
    dropped,
    statements,
  };
}

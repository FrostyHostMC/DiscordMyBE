/**
 * Minimal Java class-file walker: turns every method body into an ordered list of the events
 * that matter for evidence recovery — string constants, integer constants, field reads and
 * method invocations. It never executes or decompiles anything; it only reads the operands of
 * instructions that really exist in the method.
 */

export type BytecodeEvent =
  | { kind: 'str'; value: string }
  | { kind: 'int'; value: number }
  | { kind: 'num'; value: number }
  | { kind: 'field'; owner: string; name: string }
  | { kind: 'invoke'; owner: string; name: string; desc: string; bootstrap?: number; target?: string; targetOwner?: string };

export interface WalkedMethod {
  name: string;
  desc: string;
  events: BytecodeEvent[];
}

// Operand byte counts for fixed-length opcodes. -1 marks the variable-length ones handled below.
const OPERAND_BYTES: Record<number, number> = (() => {
  const table: Record<number, number> = {};
  for (let op = 0; op <= 0xc9; op += 1) table[op] = 0;
  const set = (ops: number[], n: number) => ops.forEach((op) => { table[op] = n; });
  set([0x10, 0x12, 0x15, 0x16, 0x17, 0x18, 0x19, 0x36, 0x37, 0x38, 0x39, 0x3a, 0xa9, 0xbc], 1);
  set([0x11, 0x13, 0x14, 0x84, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xbb, 0xbd, 0xc0, 0xc1, 0xc6, 0xc7], 2);
  for (let op = 0x99; op <= 0xa8; op += 1) table[op] = 2;
  set([0xc5], 3);
  set([0xb9, 0xba, 0xc8, 0xc9], 4);
  table[0xaa] = -1; // tableswitch
  table[0xab] = -1; // lookupswitch
  table[0xc4] = -1; // wide
  return table;
})();

interface PoolEntry {
  tag: number;
  a?: number;
  b?: number;
  text?: string;
  int?: number;
  num?: number;
}

function readPool(view: DataView, data: Uint8Array): { pool: PoolEntry[]; end: number } | null {
  const count = view.getUint16(8);
  const pool: PoolEntry[] = new Array(count);
  const decoder = new TextDecoder();
  let offset = 10;
  for (let index = 1; index < count; index += 1) {
    const tag = view.getUint8(offset);
    offset += 1;
    if (tag === 1) {
      const length = view.getUint16(offset);
      pool[index] = { tag, text: decoder.decode(data.subarray(offset + 2, offset + 2 + length)) };
      offset += 2 + length;
    } else if (tag === 3) {
      pool[index] = { tag, int: view.getInt32(offset) };
      offset += 4;
    } else if (tag === 4) {
      pool[index] = { tag, num: view.getFloat32(offset) };
      offset += 4;
    } else if (tag === 5 || tag === 6) {
      pool[index] = tag === 6 ? { tag, num: view.getFloat64(offset) } : { tag };
      offset += 8;
      index += 1;
    } else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) {
      pool[index] = { tag, a: view.getUint16(offset) };
      offset += 2;
    } else if (tag === 9 || tag === 10 || tag === 11 || tag === 12 || tag === 17 || tag === 18) {
      pool[index] = { tag, a: view.getUint16(offset), b: view.getUint16(offset + 2) };
      offset += 4;
    } else if (tag === 15) {
      pool[index] = { tag, a: view.getUint8(offset), b: view.getUint16(offset + 1) };
      offset += 3;
    } else {
      return null;
    }
  }
  return { pool, end: offset };
}

export function walkClassMethods(data: Uint8Array): WalkedMethod[] | null {
  if (data.length < 24) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  try {
    if (view.getUint32(0) !== 0xcafebabe) return null;
    const parsed = readPool(view, data);
    if (!parsed) return null;
    const { pool } = parsed;
    const utf = (index: number | undefined) => (index ? pool[index]?.text ?? '' : '');
    const className = (index: number | undefined) => (index ? utf(pool[index]?.a) : '');
    const nameOf = (index: number | undefined) => (index ? utf(pool[index]?.a) : '');
    const descOf = (index: number | undefined) => (index ? utf(pool[index]?.b) : '');

    let offset = parsed.end + 6; // access, this, super
    const interfaces = view.getUint16(offset);
    offset += 2 + interfaces * 2;

    const skipAttributes = (count: number) => {
      for (let i = 0; i < count; i += 1) {
        offset += 2;
        offset += 4 + view.getUint32(offset);
      }
    };

    const fields = view.getUint16(offset);
    offset += 2;
    for (let i = 0; i < fields; i += 1) {
      offset += 6;
      const attrs = view.getUint16(offset);
      offset += 2;
      skipAttributes(attrs);
    }

    const methodCount = view.getUint16(offset);
    offset += 2;
    const methods: WalkedMethod[] = [];
    for (let m = 0; m < methodCount; m += 1) {
      const name = utf(view.getUint16(offset + 2));
      const desc = utf(view.getUint16(offset + 4));
      const attrCount = view.getUint16(offset + 6);
      offset += 8;
      const events: BytecodeEvent[] = [];
      for (let a = 0; a < attrCount; a += 1) {
        const attrName = utf(view.getUint16(offset));
        const attrLength = view.getUint32(offset + 2);
        const body = offset + 6;
        if (attrName === 'Code') {
          const codeLength = view.getUint32(body + 4);
          const start = body + 8;
          const end = start + codeLength;
          let pc = start;
          const pushInt = (value: number) => events.push({ kind: 'int', value });
          const pushConst = (index: number) => {
            const entry = pool[index];
            if (!entry) return;
            if (entry.tag === 3 && entry.int !== undefined) pushInt(entry.int);
            else if ((entry.tag === 4 || entry.tag === 6) && entry.num !== undefined) events.push({ kind: 'num', value: Math.round(entry.num * 1e6) / 1e6 });
            else if (entry.tag === 8) events.push({ kind: 'str', value: utf(entry.a) });
          };
          while (pc < end) {
            const op = view.getUint8(pc);
            if (op >= 0x02 && op <= 0x08) pushInt(op - 3);
            else if (op === 0x10) pushInt(view.getInt8(pc + 1));
            else if (op === 0x11) pushInt(view.getInt16(pc + 1));
            else if (op === 0x12) pushConst(view.getUint8(pc + 1));
            else if (op === 0x13 || op === 0x14) pushConst(view.getUint16(pc + 1));
            else if (op >= 0x0b && op <= 0x0d) events.push({ kind: 'num', value: op - 0x0b });
            else if (op === 0x0e || op === 0x0f) events.push({ kind: 'num', value: op - 0x0e });
            else if (op === 0xb2 || op === 0xb4) {
              const ref = pool[view.getUint16(pc + 1)];
              if (ref) events.push({ kind: 'field', owner: className(ref.a), name: nameOf(ref.b) });
            } else if (op >= 0xb6 && op <= 0xb9) {
              const ref = pool[view.getUint16(pc + 1)];
              if (ref) events.push({ kind: 'invoke', owner: className(ref.a), name: nameOf(ref.b), desc: descOf(ref.b) });
            } else if (op === 0xba) {
              const ref = pool[view.getUint16(pc + 1)];
              if (ref) events.push({ kind: 'invoke', owner: 'invokedynamic', name: nameOf(ref.b), desc: descOf(ref.b), bootstrap: ref.a });
            }
            let length: number;
            const fixed = OPERAND_BYTES[op];
            if (fixed === undefined) {
              length = 1;
            } else if (fixed >= 0) {
              length = 1 + fixed;
            } else if (op === 0xc4) {
              length = view.getUint8(pc + 1) === 0x84 ? 6 : 4;
            } else {
              const base = pc + 1 + ((4 - ((pc + 1 - start) % 4)) % 4);
              if (op === 0xaa) {
                const low = view.getInt32(base + 4);
                const high = view.getInt32(base + 8);
                length = base + 12 + (high - low + 1) * 4 - pc;
              } else {
                const pairs = view.getInt32(base + 4);
                length = base + 8 + pairs * 8 - pc;
              }
            }
            pc += length;
          }
        }
        offset = body + attrLength;
      }
      methods.push({ name, desc, events });
    }

    // Class-level attributes: the BootstrapMethods table says which synthetic method each
    // invokedynamic (a lambda or method reference) really calls.
    const classAttrs = view.getUint16(offset);
    offset += 2;
    const targets: string[] = [];
    const owners: string[] = [];
    for (let a = 0; a < classAttrs; a += 1) {
      const attrName = utf(view.getUint16(offset));
      const attrLength = view.getUint32(offset + 2);
      const body = offset + 6;
      if (attrName === 'BootstrapMethods') {
        const total = view.getUint16(body);
        let at = body + 2;
        for (let b = 0; b < total; b += 1) {
          const argc = view.getUint16(at + 2);
          let target = '';
          let targetOwner = '';
          for (let k = 0; k < argc; k += 1) {
            const handle = pool[view.getUint16(at + 4 + k * 2)];
            if (handle?.tag === 15) {
              const ref = pool[handle.b ?? 0];
              if (ref && (ref.tag === 10 || ref.tag === 11)) { target = nameOf(ref.b); targetOwner = className(ref.a); }
            }
          }
          targets[b] = target;
          owners[b] = targetOwner;
          at += 4 + argc * 2;
        }
      }
      offset = body + attrLength;
    }
    for (const method of methods) {
      for (const event of method.events) {
        if (event.kind === 'invoke' && event.bootstrap !== undefined) { event.target = targets[event.bootstrap]; event.targetOwner = owners[event.bootstrap]; }
      }
    }
    return methods;
  } catch {
    return null;
  }
}

/** This class's own name and its superclass, read from the class header. */
export function readClassNames(data: Uint8Array): { name: string; superName: string } | null {
  if (data.length < 24) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  try {
    if (view.getUint32(0) !== 0xcafebabe) return null;
    const parsed = readPool(view, data);
    if (!parsed) return null;
    const { pool } = parsed;
    const nameAt = (index: number) => pool[pool[index]?.a ?? 0]?.text ?? '';
    return { name: nameAt(view.getUint16(parsed.end + 2)), superName: nameAt(view.getUint16(parsed.end + 4)) };
  } catch {
    return null;
  }
}

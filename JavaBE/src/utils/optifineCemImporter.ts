import type { IRCube } from '@/utils/javaModelIR';
import type { SourceBoneGroup } from '@/utils/universalBoneGraph';
import { indexCemParts, type CemBoneInfo } from '@/utils/optifineAnimationImporter';
import { anatomyFamily } from '@/utils/boneAnatomy';
import { boxCube, num, vec2, vec3, writeSourceGeometry, type SourceGeometryWrite } from '@/utils/boxGeometryBuilder';

/**
 * OptiFine CEM (Custom Entity Model) importer.
 *
 * `.jem` (entity) and `.jpm` (player) documents are how a very large share of Java resource
 * packs and many mods ship custom creature shapes. The engine never opened them: every such
 * mob exported with a generic rig, an invisible body or a frozen T-pose. CEM declares a real
 * part tree with `part` roles, per-part translation/rotation and boxes with their own UV
 * origin, which is everything Bedrock geometry needs.
 *
 * `invertAxis` (default `xy`) is honoured per part, so a document authored against vanilla's
 * top-down model space lands upright instead of mirrored. Part roles are carried into the bone
 * names (`left_leg`, `head`, …), so a wrapped CEM animation still finds its bones.
 */

export interface CemConversion extends SourceGeometryWrite {
  notes: string[];
  /** Texture path the document declares, when it names one. */
  texture: string | null;
  /** True for `.jpm` player models. */
  player: boolean;
}

interface RawCemBox {
  coordinates?: unknown;
  origin?: unknown;
  pos?: unknown;
  size?: unknown;
  dimensions?: unknown;
  dim?: unknown;
  uvOrigin?: unknown;
  uv?: unknown;
  inflate?: unknown;
  sizeAdd?: unknown;
  textureOffset?: unknown;
  uvNorth?: unknown;
  uvEast?: unknown;
  uvSouth?: unknown;
  uvWest?: unknown;
  uvUp?: unknown;
  uvDown?: unknown;
  mirror?: unknown;
}

interface RawCemPart {
  id?: unknown;
  part?: unknown;
  name?: unknown;
  invertAxis?: unknown;
  translate?: unknown;
  position?: unknown;
  offset?: unknown;
  rotate?: unknown;
  rotation?: unknown;
  boxes?: unknown;
  submodels?: unknown;
  children?: unknown;
}

const PART_NAMES =
  /^(head|body|torso|left_arm|right_arm|left_leg|right_leg|left_wing|right_wing|left_foot|right_foot|tail|beak|nose|ear|ears|horn|horns|mane|snout|jaw|cloak|cape|hat|halo|left_foreleg|right_foreleg|left_hindleg|right_hindleg|left_forearm|right_forearm|left_shin|right_shin)$/i;

/** True for an OptiFine CEM document (entity or player model). */
export function looksLikeCemModel(text: string): boolean {
  if (!/"models"\s*:/.test(text)) return false;
  return /"(submodels|invertAxis|textureSize|texture)"\s*:/.test(text);
}

interface CollectedPart {
  name: string;
  parent?: string;
  parentIndex?: number;
  part: RawCemPart;
}

function partNameOf(part: RawCemPart, fallback: string): string {
  const raw = part.part ?? part.id ?? part.name;
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) return fallback;
  // A CEM `part` is a role (`left_leg`), which is exactly the bone name an animation needs.
  return PART_NAMES.test(name) ? name.toLowerCase() : name;
}

function collectParts(parts: unknown, parent: string | undefined, out: CollectedPart[], depth: number, parentIndex?: number): void {
  if (!parts || depth > 12) return;
  if (!Array.isArray(parts)) return;
  for (const entry of parts) {
    if (!entry || typeof entry !== 'object') continue;
    const part = entry as RawCemPart;
    const name = partNameOf(part, `part_${out.length + 1}`);
    const index = out.length;
    out.push({ name, parent, parentIndex, part });
    collectParts(part.submodels ?? part.children, name, out, depth + 1, index);
  }
}

function axisMask(value: unknown): [number, number, number] {
  const flags = String(value ?? 'xy').toLowerCase();
  return [flags.includes('x') ? -1 : 1, flags.includes('y') ? -1 : 1, flags.includes('z') ? -1 : 1];
}

function buildGroups(parts: CollectedPart[], notes: string[], sheet: [number, number]): {
  groups: SourceBoneGroup[];
  rotations: Record<string, [number, number, number]>;
} {
  const groups: SourceBoneGroup[] = [];
  const rotations: Record<string, [number, number, number]> = {};
  let inverted = 0;
  let missingUv = 0;
  let mirrored = 0;
  let perFace = 0;

  // Placement convention (checked against vanilla-shaped packs: cow legs 0-12, body 12-22, head 16-24):
  // - a top-level part's boxes are absolute model coordinates and its own `translate` does not feed
  //   its children;
  // - a submodel's `translate` is its pivot in its parent's frame, and its boxes are relative to it;
  // - `invertAxis` x mirrors left/right, while an inverted y means the file is already y-up.
  const frames: Array<[number, number, number]> = [];
  for (const { name, parent, parentIndex, part } of parts) {
    const [sx, sy, sz] = axisMask(part.invertAxis);
    if (sx < 0 || sy < 0) inverted += 1;
    const translate = vec3(part.translate ?? part.position ?? part.offset) ?? [0, 0, 0];
    const fx = sx;
    const fy = -sy;
    const fz = sz;
    const nested = parentIndex !== undefined;
    const base = nested ? frames[parentIndex as number] ?? [0, 0, 0] : [0, 0, 0];
    const origin: [number, number, number] = nested
      ? [base[0] + translate[0] * fx, base[1] + translate[1] * fy, base[2] + translate[2] * fz]
      : [0, 0, 0];
    frames.push(origin);
    let pivot: [number, number, number] = origin;

    const rotate = vec3(part.rotate ?? part.rotation);
    if (rotate && (rotate[0] !== 0 || rotate[1] !== 0 || rotate[2] !== 0)) {
      rotations[name] = [rotate[0] * sx, rotate[1] * sy, rotate[2] * sz];
    }

    const cubes: IRCube[] = [];
    const rawBoxes = Array.isArray(part.boxes) ? (part.boxes as RawCemBox[]) : [];
    for (const raw of rawBoxes) {
      if (!raw || typeof raw !== 'object') continue;
      // OptiFine's box format packs the corner and the size into one six-number
      // `coordinates` array: [x, y, z, width, height, depth]. The separate-size spelling stays supported.
      const packed = Array.isArray(raw.coordinates) && raw.coordinates.length >= 6 ? (raw.coordinates as unknown[]).map((v) => num(v)) : null;
      const corner = packed ? ([packed[0], packed[1], packed[2]] as [number, number, number]) : vec3(raw.coordinates ?? raw.origin ?? raw.pos);
      const size = packed ? ([packed[3], packed[4], packed[5]] as [number, number, number]) : vec3(raw.size ?? raw.dimensions ?? raw.dim);
      if (!corner || !size) continue;
      const inflate = Math.max(0, num(raw.inflate ?? raw.sizeAdd));
      const width = Math.max(0.1, Math.abs(size[0]));
      const height = Math.max(0.1, Math.abs(size[1]));
      const depth = Math.max(0.1, Math.abs(size[2]));
      const uv = vec2(raw.uvOrigin ?? raw.textureOffset ?? raw.uv);
      if (!uv) missingUv += 1;
      // An inverted axis means the coordinate names the far corner, so the box grows back
      // toward the origin instead of away from it.
      const x0 = origin[0] + corner[0] * fx;
      const y0 = origin[1] + corner[1] * fy;
      const z0 = origin[2] + corner[2] * fz;
      // Per-face rectangles (`uvNorth` …) are authored in sheet pixels; the cube's face table
      // holds them in the 16-unit model space the UV engine rescales, so they are normalised here.
      const faceKeys: Array<[string, 'north' | 'east' | 'south' | 'west' | 'up' | 'down']> = [
        ['uvNorth', 'north'], ['uvEast', 'east'], ['uvSouth', 'south'], ['uvWest', 'west'], ['uvUp', 'up'], ['uvDown', 'down'],
      ];
      const faceRects: Record<string, { textureKey: string; uv: [number, number, number, number]; rotation: 0 }> = {};
      for (const [key, face] of faceKeys) {
        const rect = (raw as Record<string, unknown>)[key];
        if (!Array.isArray(rect) || rect.length < 4) continue;
        const [a, b, c, d] = rect.map((v) => num(v));
        faceRects[face] = { textureKey: 'layer0', uv: [(a * 16) / sheet[0], (b * 16) / sheet[1], (c * 16) / sheet[0], (d * 16) / sheet[1]], rotation: 0 };
      }
      const hasFaceRects = Object.keys(faceRects).length > 0;
      if (hasFaceRects) perFace += 1;
      const built = boxCube({
          from: [fx < 0 ? x0 - width - inflate : x0 - inflate, fy < 0 ? y0 - height - inflate : y0 - inflate, fz < 0 ? z0 - depth - inflate : z0 - inflate],
          to: [fx < 0 ? x0 + inflate : x0 + width + inflate, fy < 0 ? y0 + inflate : y0 + height + inflate, fz < 0 ? z0 + inflate : z0 + depth + inflate],
          uvOrigin: uv ?? [0, 0],
        });
      if (hasFaceRects) {
        built.faces = faceRects;
        if (!uv) missingUv -= 1;
      }
      cubes.push(built);
      if (raw.mirror === true) mirrored += 1;
    }

    // A top-level part keeps the rotation point of the part it replaces, which the file does not
    // state, so it pivots where it visibly attaches: limbs at the top of their boxes, heads at the
    // bottom of theirs (the neck) and anything else at the middle.
    if (!nested && cubes.length > 0) {
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (const cube of cubes) {
        for (let axis = 0; axis < 3; axis += 1) {
          lo[axis] = Math.min(lo[axis], cube.from[axis]);
          hi[axis] = Math.max(hi[axis], cube.to[axis]);
        }
      }
      const family = anatomyFamily(name);
      const hangs = family === 'arm' || family === 'leg' || family === 'wing' || family === 'tail';
      pivot = [(lo[0] + hi[0]) / 2, hangs ? hi[1] : family === 'head' ? lo[1] : (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    }

    groups.push({ name, cubes, pivot, parentHint: parent || undefined });
  }

  if (inverted > 0) {
    notes.push(
      `${inverted} part(s) declare an inverted axis mask, which was applied to their boxes, pivots and rotations so the model lands upright (ADAPTED, reported)`,
    );
  }
  if (perFace > 0) {
    notes.push(`${perFace} box(es) declare per-face UV rectangles, which were carried onto their faces`);
  }
  if (missingUv > 0) {
    notes.push(
      `${missingUv} box(es) declare no UV origin; faces are expanded from the sheet origin so the part still renders (ADAPTED, reported)`,
    );
  }
  if (mirrored > 0) {
    notes.push(
      `${mirrored} box(es) request a mirrored UV unwrap, which Bedrock geometry has no flag for — the box renders with its authored UV origin`,
    );
  }
  return { groups, rotations };
}

/**
 * Converts an OptiFine CEM document into Bedrock geometry.
 * Returns null only when the document declares no readable box at all.
 */
export function convertCemModel(input: {
  modId: string;
  assetId: string;
  text: string;
  textureWidth?: number;
  textureHeight?: number;
  player?: boolean;
}): CemConversion | null {
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(input.text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object') return null;

  const parts: CollectedPart[] = [];
  collectParts(doc.models, undefined, parts, 0);
  if (parts.length === 0) return null;
  if (parts.every((entry) => !Array.isArray(entry.part.boxes) || entry.part.boxes.length === 0)) return null;

  const notes: string[] = [];
  const declared = vec2(doc.textureSize ?? doc.texture_size);
  const { groups, rotations } = buildGroups(parts, notes, [
    Math.round(declared?.[0] ?? input.textureWidth ?? 64) || 64,
    Math.round(declared?.[1] ?? input.textureHeight ?? 64) || 64,
  ]);
  const texture = typeof doc.texture === 'string' ? doc.texture : null;
  if (typeof doc.texture === 'string' && !/\.(png|jpe?g)$/i.test(doc.texture)) {
    notes.push(`document declares texture "${doc.texture}" without an image extension`);
  }

  const written = writeSourceGeometry({
    modId: input.modId,
    assetId: input.assetId,
    textureWidth: Math.round(declared?.[0] ?? input.textureWidth ?? 64) || 64,
    textureHeight: Math.round(declared?.[1] ?? input.textureHeight ?? 64) || 64,
    groups,
    rotations,
  });
  if (!written) return null;

  notes.push('CEM part roles were carried into the bone names, so a wrapped CEM animation still finds its bones');
  return { ...written, notes, texture, player: input.player === true };
}
/** Bone name and axis mask of every part id in a CEM document, for the animation translator. */
export function cemPartIndex(doc: Record<string, unknown>): Map<string, CemBoneInfo> {
  return indexCemParts(doc.models, (part, fallback) => partNameOf(part as RawCemPart, fallback));
}

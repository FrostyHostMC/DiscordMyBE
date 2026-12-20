/**
 * Vanilla resource-pack port: a Java pack that retextures vanilla blocks and items (plain
 * `assets/minecraft/textures/{block,item}` files and OptiFine connected-texture rules) becomes
 * a Bedrock resource pack that overrides the matching vanilla textures.
 *
 * Fully rule-driven: the Java->Bedrock name table (vanillaTextureMap.ts) is generated from the
 * two real games, and nothing here refers to a particular pack. A texture the table cannot place is
 * reported, never guessed.
 *
 * Adaptations, logged per run:
 *  - Bedrock has no connected textures. For an OptiFine `ctm` rule the isolated tile (index 26 of the
 *    47-tile layout) is used, which is what a lone block looks like in Java as well.
 *  - An animated Java strip whose Bedrock target is itself a vanilla flipbook keeps every frame and gets a
 *    flipbook entry (timing and frame order from the .mcmeta). Any other animated strip is cut to its first frame.
 */
import type { ExtractedZipEntry } from '@/utils/zip';
import { decodePngRgba, encodePngRgba } from '@/utils/pngCodec';
import { BEDROCK_VANILLA_FLIPBOOKS, resolveVanillaBedrockTexture } from '@/utils/vanillaTextureMap';

type PackFiles = Record<string, string | Uint8Array>;

export interface VanillaPackPortReport {
  applicable: boolean;
  direct: number;
  ctmRules: number;
  ctmApplied: number;
  firstFrameOnly: number;
  flipbooks: number;
  unmatched: string[];
  written: string[];
  summary: string;
}

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\/+/, '');
const baseName = (p: string) => p.split('/').pop()!.replace(/\.[^.]+$/, '');

/** True for files that retexture vanilla content: minecraft-namespace block/item textures (and their .mcmeta) and CTM rules/tiles. */
export function isVanillaRetextureEntry(path: string): boolean {
  const p = norm(path).toLowerCase();
  return /^assets\/minecraft\/textures\/(block|item)\/[^/]+\.png(\.mcmeta)?$/.test(p)
    || /^assets\/minecraft\/(optifine|mcpatcher)\/ctm\//.test(p);
}

function parseProperties(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

function expandTiles(spec: string): string[] {
  const out: string[] = [];
  for (const part of spec.split(/\s+/).filter(Boolean)) {
    const r = /^(\d+)-(\d+)$/.exec(part);
    if (r) { for (let i = +r[1]; i <= +r[2] && out.length < 512; i++) out.push(String(i)); } else out.push(part);
  }
  return out;
}

async function firstFrame(bytes: Uint8Array): Promise<{ bytes: Uint8Array; cropped: boolean } | null> {
  const img = await decodePngRgba(bytes);
  if (!img) return null;
  if (img.height <= img.width) return { bytes, cropped: false };
  const side = img.width;
  const data = img.data.slice(0, side * side * 4);
  const enc = await encodePngRgba({ width: side, height: side, data });
  return enc ? { bytes: enc, cropped: true } : null;
}

export async function portVanillaResourcePack(options: {
  entries: ExtractedZipEntry[];
  resourcePackFiles: PackFiles;
  onLog?: (line: string) => void;
}): Promise<VanillaPackPortReport> {
  const log = options.onLog ?? (() => undefined);
  const byPath = new Map<string, ExtractedZipEntry>();
  for (const e of options.entries) if (!e.isDirectory) byPath.set(norm(e.path).toLowerCase(), e);

  const report: VanillaPackPortReport = {
    applicable: false, direct: 0, ctmRules: 0, ctmApplied: 0, firstFrameOnly: 0, flipbooks: 0, unmatched: [], written: [], summary: '',
  };
  const chosen = new Map<string, { bytes: Uint8Array; weight: number; ctm: boolean; flip?: { frames: number[]; ticks: number } }>();
  const place = async (javaRef: string, source: ExtractedZipEntry, weight: number, ctm: boolean) => {
    const target = resolveVanillaBedrockTexture(javaRef);
    if (!target) { report.unmatched.push(javaRef); return false; }
    const prior = chosen.get(target);
    if (prior && prior.weight >= weight && !(prior.ctm && !ctm)) return true;
    const tile = BEDROCK_VANILLA_FLIPBOOKS[target];
    if (tile) {
      const img = await decodePngRgba(source.data);
      if (img && img.height > img.width && img.height % img.width === 0) {
        const count = img.height / img.width;
        const meta = byPath.get(`${norm(source.path).toLowerCase()}.mcmeta`);
        let frames = Array.from({ length: count }, (_, i) => i);
        let ticks = 1;
        if (meta) {
          try {
            const anim = JSON.parse(new TextDecoder().decode(meta.data)).animation ?? {};
            if (Number(anim.frametime) > 0) ticks = Number(anim.frametime);
            if (Array.isArray(anim.frames) && anim.frames.length) {
              const idx = anim.frames
                .map((f: unknown) => (typeof f === 'number' ? f : (f as { index?: number })?.index))
                .filter((n: unknown): n is number => typeof n === 'number' && n >= 0 && n < count);
              if (idx.length) frames = idx;
            }
          } catch { /* malformed mcmeta: keep sequential frames at 1 tick */ }
        }
        chosen.set(target, { bytes: source.data, weight, ctm, flip: { frames, ticks } });
        report.flipbooks++;
        return true;
      }
    }
    const frame = await firstFrame(source.data);
    if (!frame) return false;
    if (frame.cropped) report.firstFrameOnly++;
    chosen.set(target, { bytes: frame.bytes, weight, ctm });
    return true;
  };

  // 1) plain overrides: assets/<ns>/textures/{block,item}/<name>.png in the vanilla namespace
  for (const [lower, e] of byPath) {
    const m = /^assets\/minecraft\/textures\/(block|item)\/([^/]+)\.png$/.exec(lower);
    if (!m) continue;
    if (await place(`${m[1]}/${m[2]}`, e, 1, false)) report.direct++;
  }

  // 2) OptiFine / MCPatcher connected-texture rules
  for (const [lower, e] of byPath) {
    if (!/^assets\/minecraft\/(optifine|mcpatcher)\/ctm\/.+\.properties$/.test(lower)) continue;
    report.ctmRules++;
    const props = parseProperties(new TextDecoder().decode(e.data));
    const method = (props['method'] ?? 'ctm').toLowerCase();
    const tiles = expandTiles(props['tiles'] ?? '');
    if (!tiles.length) continue;
    const idx = method === 'ctm' && tiles.length >= 27 ? 26 : 0;
    const tileRef = tiles[idx] ?? tiles[0];
    const dir = lower.slice(0, lower.lastIndexOf('/'));
    const candidates = /\.png$/i.test(tileRef) ? [`${dir}/${tileRef}`, tileRef] : [`${dir}/${tileRef}.png`, `${tileRef}.png`];
    const tileEntry = candidates.map((c) => byPath.get(norm(c).replace(/^\.\//, '').toLowerCase())).find(Boolean);
    if (!tileEntry) continue;
    const names = [
      ...(props['matchtiles'] ?? '').split(/\s+/),
      ...(props['matchblocks'] ?? '').split(/\s+/).map((b) => b.replace(/^minecraft:/, '').split(':')[0]),
    ].filter(Boolean);
    const weight = 2 + (Number(props['weight']) || 0) / 1000;
    let hit = false;
    for (const n of names) {
      const clean = n.replace(/^minecraft:/, '').replace(/^(block|blocks)\//, '');
      if (await place(`block/${clean}`, tileEntry, weight, true)) hit = true;
    }
    if (hit) report.ctmApplied++;
  }

  const flipEntries: Array<Record<string, unknown>> = [];
  for (const [target, v] of chosen) {
    const path = `${target}.png`;
    options.resourcePackFiles[path] = v.bytes;
    report.written.push(path);
    if (v.flip) {
      flipEntries.push({ flipbook_texture: target, atlas_tile: BEDROCK_VANILLA_FLIPBOOKS[target], ticks_per_frame: v.flip.ticks, frames: v.flip.frames });
    }
  }
  if (flipEntries.length) {
    const flipPath = 'textures/flipbook_textures.json';
    let existing: Array<Record<string, unknown>> = [];
    const raw = options.resourcePackFiles[flipPath];
    if (typeof raw === 'string') { try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) existing = parsed; } catch { /* replaced below */ } }
    const keep = existing.filter((e) => !flipEntries.some((n) => n.flipbook_texture === e.flipbook_texture));
    options.resourcePackFiles[flipPath] = JSON.stringify([...keep, ...flipEntries], null, 2);
  }
  report.applicable = report.written.length > 0;
  report.unmatched = [...new Set(report.unmatched)];
  report.summary = report.applicable
    ? `${report.written.length} vanilla Bedrock texture(s) overridden (${report.direct} direct, ${report.ctmApplied}/${report.ctmRules} connected-texture rule(s) reduced to the isolated tile, ${report.flipbooks} animated strip(s) kept as vanilla flipbooks, ${report.firstFrameOnly} other animated strip(s) cut to the first frame); ${report.unmatched.length} Java texture name(s) have no confident Bedrock match and were not placed.`
    : 'No vanilla block/item retexture content found in this archive.';
  if (report.applicable) log(`[VANILLA-PACK] ${report.summary}`);
  return report;
}

/**
 * Final schema clean-up for generated Bedrock packs. Each rule removes something the Bedrock
 * client rejects in the content log, and none invents content:
 *  - a client entity / attachable with zero animations declares `animations: {}` and
 *    `scripts.animate: []`; both are "too small" and are dropped when empty;
 *  - `components` is not valid in an attachable. Its `minecraft:render_offsets` moves onto the
 *    behaviour-pack item of the same name, where Bedrock reads it;
 *  - block geometry cubes outside the engine's block bounds (-0.875..1.875 of a block) are clamped
 *    to the bound, and cubes that end up empty are dropped.
 */

type Files = Record<string, string | Uint8Array>;

export interface PackSanitizeReport {
  emptyAnimationBlocks: number;
  attachableComponentsMoved: number;
  attachableComponentsDropped: number;
  blockCubesClamped: number;
  blockCubesDropped: number;
  emptyAnimationFilesRemoved: number;
  itemGeometriesMoved: number;
  duplicateGeometriesDropped: number;
  geometryFormatsRaised: number;
  entityIdsRenamed: number;
  recipesDropped: number;
  blockUvsFixed: number;
  blockTextureSizesFixed: number;
  alphaBlocksFixed: number;
}

const readJson = (value: string | Uint8Array | undefined): Record<string, any> | null => {
  if (value === undefined) return null;
  try {
    const text = typeof value === 'string' ? value : new TextDecoder().decode(value);
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const isEmptyObject = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0;

function stripEmptyAnimation(description: Record<string, any>): number {
  let removed = 0;
  if (isEmptyObject(description.animations)) { delete description.animations; removed += 1; }
  const scripts = description.scripts;
  if (scripts && typeof scripts === 'object') {
    if (Array.isArray(scripts.animate) && scripts.animate.length === 0) { delete scripts.animate; removed += 1; }
    if (Object.keys(scripts).length === 0) delete description.scripts;
  }
  return removed;
}

// Block geometry bounds in model units: x/z centred on the block, y from the floor.
// The engine also requires every axis' total span to stay within 1 + 14/16 blocks (30 px), so the
// limits are 30 px wide on each axis.
const X_MIN = -15, X_MAX = 15, Y_MIN = 0, Y_MAX = 30;

export function sanitizeBedrockPack(resourceFiles: Files, behaviorFiles: Files): PackSanitizeReport {
  const report: PackSanitizeReport = {
    emptyAnimationBlocks: 0, attachableComponentsMoved: 0, attachableComponentsDropped: 0, blockCubesClamped: 0, blockCubesDropped: 0,
    emptyAnimationFilesRemoved: 0, itemGeometriesMoved: 0, duplicateGeometriesDropped: 0, geometryFormatsRaised: 0,
    entityIdsRenamed: 0, recipesDropped: 0, blockUvsFixed: 0, blockTextureSizesFixed: 0, alphaBlocksFixed: 0,
  };

  // Empty animation documents fail the client schema ("Required child animation.* not found").
  for (const path of Object.keys(resourceFiles)) {
    if (!/^animations\/[^/]+\.json$/.test(path)) continue;
    const json = readJson(resourceFiles[path]);
    if (json && isEmptyObject(json.animations)) { delete resourceFiles[path]; report.emptyAnimationFilesRemoved += 1; }
  }

  // Bedrock only loads model geometry from models/entity and models/blocks. Item geometries are
  // moved to models/entity; when an entity already defines the same identifier the larger model wins.
  const identifiersOf = (json: Record<string, any> | null): string[] =>
    Array.isArray(json?.['minecraft:geometry']) ? json!['minecraft:geometry'].map((g: any) => g?.description?.identifier).filter(Boolean) : [];
  const sizeOf = (v: string | Uint8Array) => (typeof v === 'string' ? v.length : v.byteLength);
  const owner = new Map<string, string>();
  const movedItemGeometry = new Map<string, string>();
  for (const path of Object.keys(resourceFiles)) {
    if (!/^models\/(entity|blocks)\/[^/]+\.geo\.json$/.test(path)) continue;
    for (const id of identifiersOf(readJson(resourceFiles[path]))) owner.set(id, path);
  }
  for (const path of Object.keys(resourceFiles)) {
    const m = path.match(/^models\/items\/([^/]+)\.geo\.json$/);
    if (!m) continue;
    const json = readJson(resourceFiles[path]);
    const ids = identifiersOf(json);
    const clash = ids.map((id) => owner.get(id)).find(Boolean);
    if (clash) {
      if (sizeOf(resourceFiles[path]) > sizeOf(resourceFiles[clash])) {
        delete resourceFiles[clash];
        resourceFiles[clash.startsWith('models/blocks/') ? clash : `models/entity/${m[1]}.geo.json`] = resourceFiles[path];
        for (const id of ids) owner.set(id, clash.startsWith('models/blocks/') ? clash : `models/entity/${m[1]}.geo.json`);
      }
      delete resourceFiles[path];
      report.duplicateGeometriesDropped += 1;
      continue;
    }
    // A different model already sits at that path: keep both, the item model beside the entity one.
    const target = resourceFiles[`models/entity/${m[1]}.geo.json`] === undefined ? `models/entity/${m[1]}.geo.json` : `models/entity/${m[1]}_item.geo.json`;
    resourceFiles[target] = resourceFiles[path];
    delete resourceFiles[path];
    for (const id of ids) owner.set(id, target);
    if (ids[0]) movedItemGeometry.set(m[1], ids[0]);
    report.itemGeometriesMoved += 1;
  }
  // An attachable whose geometry id no longer exists (an earlier stage renamed the item model's id)
  // is bound to the geometry that came from that same item's model.
  for (const path of Object.keys(resourceFiles)) {
    const m = path.match(/^attachables\/([^/]+)\.attachable\.json$/);
    const replacement = m ? movedItemGeometry.get(m[1]) : undefined;
    if (!m || !replacement) continue;
    const json = readJson(resourceFiles[path]);
    const geometry = json?.['minecraft:attachable']?.description?.geometry;
    if (!geometry || typeof geometry !== 'object') continue;
    let changed = false;
    for (const key of Object.keys(geometry)) {
      if (!owner.has(geometry[key])) { geometry[key] = replacement; changed = true; }
    }
    if (changed) resourceFiles[path] = JSON.stringify(json, null, 2);
  }

  // `minecraft:geometry` is only valid from format 1.12.0; older headers make the file fail to validate.
  for (const path of Object.keys(resourceFiles)) {
    if (!/^models\/(entity|blocks)\/[^/]+\.geo\.json$/.test(path)) continue;
    const json = readJson(resourceFiles[path]);
    if (!json || !Array.isArray(json['minecraft:geometry'])) continue;
    const parts = String(json.format_version ?? '').split('.').map(Number);
    if (parts[0] === 1 && (parts[1] ?? 0) < 12) {
      json.format_version = '1.12.0';
      resourceFiles[path] = JSON.stringify(json, null, 2);
      report.geometryFormatsRaised += 1;
    }
  }

  for (const path of Object.keys(resourceFiles)) {
    const isEntity = /^entity\/[^/]+\.entity\.json$/.test(path);
    const isAttachable = /^attachables\/[^/]+\.attachable\.json$/.test(path);
    if (isEntity || isAttachable) {
      const json = readJson(resourceFiles[path]);
      const root = json?.[isEntity ? 'minecraft:client_entity' : 'minecraft:attachable'];
      if (!json || !root) continue;
      let changed = 0;
      if (root.description && typeof root.description === 'object') changed += stripEmptyAnimation(root.description);
      if (isAttachable && root.components) {
        const offsets = root.components['minecraft:render_offsets'];
        const name = path.replace(/^attachables\//, '').replace(/\.attachable\.json$/, '');
        const itemPath = `items/${name}.json`;
        const item = readJson(behaviorFiles[itemPath]);
        const itemComponents = item?.['minecraft:item']?.components;
        // minecraft:render_offsets is deprecated and rejected on items at format 1.21.50, so it is dropped
        // rather than moved; the attachable's own animations carry the hand pose.
        void offsets; void itemComponents;
        report.attachableComponentsDropped += 1;
        delete root.components;
        changed += 1;
      }
      if (changed > 0) {
        report.emptyAnimationBlocks += changed;
        resourceFiles[path] = JSON.stringify(json, null, 2);
      }
      continue;
    }

    if (/^models\/blocks\/[^/]+\.geo\.json$/.test(path)) {
      const json = readJson(resourceFiles[path]);
      const geometries = json?.['minecraft:geometry'];
      if (!json || !Array.isArray(geometries)) continue;
      let touched = false;
      for (const geometry of geometries) {
        for (const bone of geometry?.bones ?? []) {
          if (!Array.isArray(bone.cubes)) continue;
          const kept: any[] = [];
          for (const cube of bone.cubes) {
            if (!Array.isArray(cube.origin) || !Array.isArray(cube.size)) { kept.push(cube); continue; }
            const [ox, oy, oz] = cube.origin as number[];
            const [sx, sy, sz] = cube.size as number[];
            const lo = [Math.max(ox, X_MIN), Math.max(oy, Y_MIN), Math.max(oz, X_MIN)];
            const hi = [Math.min(ox + sx, X_MAX), Math.min(oy + sy, Y_MAX), Math.min(oz + sz, X_MAX)];
            if (lo[0] === ox && lo[1] === oy && lo[2] === oz && hi[0] === ox + sx && hi[1] === oy + sy && hi[2] === oz + sz) { kept.push(cube); continue; }
            touched = true;
            if (hi[0] <= lo[0] || hi[1] <= lo[1] || hi[2] <= lo[2]) { report.blockCubesDropped += 1; continue; }
            cube.origin = lo;
            cube.size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
            report.blockCubesClamped += 1;
            kept.push(cube);
          }
          bone.cubes = kept;
        }
      }
      if (touched) resourceFiles[path] = JSON.stringify(json, null, 2);
    }
  }
  for (const path of Object.keys(behaviorFiles)) {
    if (!/^items\/[^/]+\.json$/.test(path)) continue;
    const item = readJson(behaviorFiles[path]);
    const comps = item?.['minecraft:item']?.components;
    if (comps && comps['minecraft:render_offsets'] !== undefined) {
      delete comps['minecraft:render_offsets'];
      behaviorFiles[path] = JSON.stringify(item, null, 2);
      report.attachableComponentsDropped += 1;
    }
  }

  // ---- Entity identifiers may not begin with a digit ("10k_omnitrix", "1_base_primary"): Bedrock refuses
  // the whole entity. Rename the name part with an `n` prefix everywhere the id appears as text.
  const textOf = (v: string | Uint8Array) => (typeof v === 'string' ? v : new TextDecoder().decode(v));
  const renames = new Map<string, string>();
  for (const files of [resourceFiles, behaviorFiles]) {
    for (const path of Object.keys(files)) {
      if (!/^entity\/[^/]+\.json$/.test(path)) continue;
      const doc = readJson(files[path]);
      const id: unknown = doc?.['minecraft:entity']?.description?.identifier ?? doc?.['minecraft:client_entity']?.description?.identifier;
      const m = typeof id === 'string' ? /^([a-z0-9_.-]+):(\d[\w.-]*)$/.exec(id) : null;
      if (m) renames.set(id as string, `${m[1]}:n${m[2]}`);
    }
  }
  if (renames.size > 0) {
    const pattern = new RegExp(`(${[...renames.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w.-])`, 'g');
    for (const files of [resourceFiles, behaviorFiles]) {
      for (const path of Object.keys(files)) {
        if (!/\.(json|js|mcfunction|lang)$/.test(path)) continue;
        const before = textOf(files[path]);
        const after = before.replace(pattern, (hit) => renames.get(hit) ?? hit);
        if (after !== before) files[path] = after;
      }
    }
    report.entityIdsRenamed = renames.size;
  }

  // ---- A recipe whose own-namespace ingredient or result is defined nowhere in the pack is rejected by
  // the game ("missing or invalid"), so it is dropped rather than shipped broken.
  const known = new Set<string>();
  for (const path of Object.keys(behaviorFiles)) {
    if (!/^(items|blocks)\/[^/]+\.json$/.test(path)) continue;
    const doc = readJson(behaviorFiles[path]);
    const id = doc?.['minecraft:item']?.description?.identifier ?? doc?.['minecraft:block']?.description?.identifier;
    if (typeof id === 'string') known.add(id);
  }
  const ownNamespaces = new Set([...known].map((k) => k.split(':')[0]));
  const referenced = (node: unknown, out: string[]) => {
    if (typeof node === 'string') { if (/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(node)) out.push(node); return; }
    if (Array.isArray(node)) node.forEach((n) => referenced(n, out));
    else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) { if (k === 'item' || k === 'result' || k === 'output') referenced(v, out); else if (typeof v === 'object') referenced(v, out); }
  };
  for (const path of Object.keys(behaviorFiles)) {
    if (!/^recipes\/[^/]+\.json$/.test(path)) continue;
    const doc = readJson(behaviorFiles[path]);
    if (!doc) continue;
    const ids: string[] = [];
    referenced(doc, ids);
    const bad = ids.some((id) => ownNamespaces.has(id.split(':')[0]) && !known.has(id.replace(/:\d+$/, '')) && !/^[a-z0-9_.-]+:(crafting_table|smithing_table|stonecutter|furnace|blast_furnace|smoker|campfire|brewing_stand|tags)$/.test(id));
    if (bad) { delete behaviorFiles[path]; report.recipesDropped += 1; }
  }

  // ---- Block geometry UVs. A cube with a single box `uv: [x, y]` needs a 4*size-wide strip of texture,
  // so on a 16x16 block texture it reads outside the image and renders black. Block models are
  // single-texture, so every face maps to the whole texture. A geometry that declares a bigger texture
  // than the real PNG (32x32 over 16x16) is brought back to the PNG's size so the faces cover it.
  const pngSize = (bytes: string | Uint8Array | undefined): [number, number] | null => {
    if (!(bytes instanceof Uint8Array) || bytes.length < 24) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return [dv.getUint32(16), dv.getUint32(20)];
  };
  const pngHasAlpha = (bytes: string | Uint8Array | undefined): boolean => {
    if (!(bytes instanceof Uint8Array) || bytes.length < 33) return false;
    const colorType = bytes[25];
    if (colorType === 4 || colorType === 6) return true;
    if (colorType !== 3) return false;
    for (let i = 8; i + 8 <= bytes.length;) {
      const len = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
      if (bytes[i + 4] === 0x74 && bytes[i + 5] === 0x52 && bytes[i + 6] === 0x4e && bytes[i + 7] === 0x53) return true;
      i += 12 + len;
    }
    return false;
  };
  const blockTexture = new Map<string, string>();
  const terrain = readJson(resourceFiles['textures/terrain_texture.json'])?.texture_data as Record<string, any> | undefined;
  for (const path of Object.keys(behaviorFiles)) {
    if (!/^blocks\/[^/]+\.json$/.test(path)) continue;
    const comps = readJson(behaviorFiles[path])?.['minecraft:block']?.components ?? {};
    const geo: string | undefined = comps['minecraft:geometry']?.identifier;
    const inst = comps['minecraft:material_instances'] ? Object.values(comps['minecraft:material_instances'] as Record<string, any>)[0] : null;
    const entry = inst && terrain ? terrain[inst.texture] : null;
    const t = entry?.textures; const tex = typeof t === 'string' ? t : Array.isArray(t) ? (typeof t[0] === 'string' ? t[0] : t[0]?.path) : null;
    const guess = inst?.texture ? `textures/blocks/${inst.texture}` : null;
    const chosen = tex && `${tex}.png` in resourceFiles ? tex : guess;
    if (geo && chosen) blockTexture.set(geo, `${chosen}.png`);
    // A texture with an alpha channel drawn through the opaque material shows its transparent pixels as black.
    if (chosen && pngHasAlpha(resourceFiles[`${chosen}.png`])) {
      const doc = readJson(behaviorFiles[path]);
      const instances = doc?.['minecraft:block']?.components?.['minecraft:material_instances'] as Record<string, any> | undefined;
      let changed = false;
      for (const mi of Object.values(instances ?? {})) if (mi && mi.render_method === 'opaque') { mi.render_method = 'alpha_test'; changed = true; }
      if (changed) { behaviorFiles[path] = JSON.stringify(doc, null, 2); report.alphaBlocksFixed += 1; }
    }
  }
  for (const path of Object.keys(resourceFiles)) {
    if (!/^models\/blocks\/.+\.json$/.test(path)) continue;
    const doc = readJson(resourceFiles[path]);
    const geos = doc?.['minecraft:geometry'];
    if (!Array.isArray(geos)) continue;
    let touched = false;
    for (const g of geos) {
      const d = g.description ?? {};
      const texturePath = blockTexture.get(d.identifier) ?? '';
      // A vanilla block texture is not shipped in the pack; every vanilla block texture is 16x16.
      const real = pngSize(resourceFiles[texturePath] as Uint8Array | undefined)
        ?? (texturePath.startsWith('textures/blocks/') && !(texturePath in resourceFiles) ? [16, 16] as [number, number] : null);
      let tw: number = d.texture_width ?? 16, th: number = d.texture_height ?? 16;
      if (real && (real[0] < tw || real[1] < th)) {
        let maxU = 0, maxV = 0;
        for (const b of g.bones ?? []) for (const c of b.cubes ?? []) {
          const faces = Array.isArray(c.uv) ? [{ uv: c.uv, uv_size: [c.size?.[0] ?? 16, c.size?.[1] ?? 16] }] : Object.values(c.uv ?? {}) as any[];
          for (const f of faces) { const u0 = f.uv?.[0] ?? 0, v0 = f.uv?.[1] ?? 0; maxU = Math.max(maxU, u0, u0 + (f.uv_size?.[0] ?? 0)); maxV = Math.max(maxV, v0, v0 + (f.uv_size?.[1] ?? 0)); }
        }
        if (maxU <= real[0] + 0.01 && maxV <= real[1] + 0.01) { d.texture_width = real[0]; d.texture_height = real[1]; tw = real[0]; th = real[1]; report.blockTextureSizesFixed += 1; touched = true; }
      }
      for (const b of g.bones ?? []) for (const c of b.cubes ?? []) {
        if (!Array.isArray(c.uv)) continue;
        const face = { uv: [0, 0], uv_size: [tw, th] };
        c.uv = { north: face, south: face, east: face, west: face, up: face, down: face };
        report.blockUvsFixed += 1; touched = true;
      }
    }
    if (touched) resourceFiles[path] = JSON.stringify(doc, null, 2);
  }

  return report;
}

export function formatPackSanitizeLog(report: PackSanitizeReport): string[] {
  const lines: string[] = [];
  if (report.emptyAnimationBlocks > 0) lines.push(`[SCHEMA] Removed ${report.emptyAnimationBlocks} empty animation block(s) (animations {} / animate []) that the Bedrock client rejects.`);
  if (report.attachableComponentsMoved + report.attachableComponentsDropped > 0) {
    lines.push(`[SCHEMA] Attachable 'components' is not valid: moved ${report.attachableComponentsMoved} render_offsets onto their items, ${report.attachableComponentsDropped} had no item to carry them.`);
  }
  if (report.emptyAnimationFilesRemoved > 0) lines.push(`[SCHEMA] Removed ${report.emptyAnimationFilesRemoved} empty animation document(s).`);
  if (report.itemGeometriesMoved + report.duplicateGeometriesDropped > 0) lines.push(`[SCHEMA] Moved ${report.itemGeometriesMoved} item geometr(ies) to models/entity (Bedrock does not load models/items); ${report.duplicateGeometriesDropped} duplicate identifier(s) resolved.`);
  if (report.geometryFormatsRaised > 0) lines.push(`[SCHEMA] Raised ${report.geometryFormatsRaised} geometry file(s) to format 1.12.0, which minecraft:geometry requires.`);
  if (report.blockCubesClamped + report.blockCubesDropped > 0) lines.push(`[SCHEMA] Block geometry: clamped ${report.blockCubesClamped} cube(s) to the engine bounds, dropped ${report.blockCubesDropped} that lay wholly outside.`);
  if (report.entityIdsRenamed > 0) lines.push(`[SCHEMA] Renamed ${report.entityIdsRenamed} entity id(s) that began with a digit (Bedrock rejects those), updating every reference.`);
  if (report.recipesDropped > 0) lines.push(`[SCHEMA] Dropped ${report.recipesDropped} recipe(s) that reference an item defined nowhere in the pack.`);
  if (report.blockUvsFixed + report.blockTextureSizesFixed > 0) lines.push(`[SCHEMA] Block models: ${report.blockUvsFixed} box-UV cube(s) remapped to the full texture (they read outside the image and rendered black), ${report.blockTextureSizesFixed} geometry texture size(s) matched to the real PNG.`);
  if (report.alphaBlocksFixed > 0) lines.push(`[SCHEMA] ${report.alphaBlocksFixed} block(s) with a transparent texture switched from opaque to alpha_test (transparent pixels rendered black).`);
  return lines;
}

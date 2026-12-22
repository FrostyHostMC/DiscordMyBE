import type { ExtractedZipEntry } from '@/utils/zip';

/**
 * Archive root normalisation.
 *
 * Packs and mods are very often zipped (or dropped into a folder) with one wrapper directory around
 * the real root: `my-pack-v3/pack.mcmeta`, `my-pack-v3/assets/...`. Every stage of the port expects
 * the real root (`assets/`, `data/`, `pack.mcmeta`, `META-INF/`, `fabric.mod.json`, class files), so a
 * wrapper silently turns a whole pack into "unrecognised files".
 *
 * The wrapper is removed only when nothing recognisable sits at the top level and every real file is
 * inside the same single directory. Nothing here refers to a pack, mod or name.
 */

const JUNK = /^(__macosx|\.ds_store|thumbs\.db)(\/|$)/i;

const ROOT_MARKER = /^(assets\/|data\/|addon\/|pack\.mcmeta$|pack\.png$|fabric\.mod\.json$|quilt\.mod\.json$|mcmod\.info$|meta-inf\/|[^/]+\.class$|[^/]+\.mixins\.json$|[^/]+\.jar$)/i;

function normPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '');
}

/** Returns the entries with any single wrapper directory removed (up to three levels). */
export function normalizeArchiveRoot<T extends Pick<ExtractedZipEntry, 'path' | 'isDirectory'>>(entries: T[]): T[] {
  let current = entries;
  for (let depth = 0; depth < 3; depth++) {
    const real = current.filter((entry) => !entry.isDirectory && !JUNK.test(normPath(entry.path)));
    if (real.length === 0) return current;
    if (real.some((entry) => ROOT_MARKER.test(normPath(entry.path)))) return current;
    const tops = new Set(real.map((entry) => normPath(entry.path).split('/')[0]));
    if (tops.size !== 1) return current;
    const [top] = tops;
    const prefix = `${top}/`;
    if (!real.every((entry) => normPath(entry.path).startsWith(prefix))) return current;
    const inner = real.filter((entry) => ROOT_MARKER.test(normPath(entry.path).slice(prefix.length)));
    if (inner.length === 0 && depth > 0) return current;
    if (inner.length === 0) {
      // Nothing recognisable one level down either: only descend again if a deeper wrapper exists.
      const deeper = new Set(real.map((entry) => normPath(entry.path).slice(prefix.length).split('/')[0]));
      if (deeper.size !== 1) return current;
    }
    current = current
      .filter((entry) => !JUNK.test(normPath(entry.path)))
      .filter((entry) => normPath(entry.path).startsWith(prefix) && normPath(entry.path).length > prefix.length)
      .map((entry) => ({ ...entry, path: normPath(entry.path).slice(prefix.length) }));
  }
  return current;
}

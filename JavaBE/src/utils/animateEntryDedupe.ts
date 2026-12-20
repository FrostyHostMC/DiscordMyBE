/**
 * Final `scripts.animate` de-duplication by RESOLVED target.
 *
 * Several stages register a controller or clip under both a short alias ("ctrl") and its full
 * identifier, then each one appends its own key to `scripts.animate`. Bedrock starts one instance
 * per entry, so the same controller/clip runs twice and its bone motion is added twice: every
 * rotation plays at double amplitude and state machines fight each other. De-duplicating by key
 * cannot see this; the entries must be compared by the identifier each alias resolves to.
 *
 * The first entry for a target wins. If a later duplicate carries a Molang condition while the
 * first is unconditional, the unconditional entry already covers it. If both are conditional with
 * different conditions they are merged into one entry gated by `(a) || (b)`, so neither activation
 * path is lost.
 */
export interface AnimateDedupeReport {
  entitiesChanged: number;
  entriesRemoved: number;
  details: string[];
}

type AnimateEntry = string | Record<string, string>;

export function dedupeAnimateEntries(resourcePackFiles: Record<string, string | Uint8Array>): AnimateDedupeReport {
  const report: AnimateDedupeReport = { entitiesChanged: 0, entriesRemoved: 0, details: [] };
  for (const [path, content] of Object.entries(resourcePackFiles)) {
    if (typeof content !== 'string' || !/^entity\/.+\.json$/i.test(path)) continue;
    let document: any;
    try { document = JSON.parse(content); } catch { continue; }
    const description = document?.['minecraft:client_entity']?.description;
    const animate: AnimateEntry[] | undefined = description?.scripts?.animate;
    const aliases: Record<string, string> = description?.animations ?? {};
    if (!Array.isArray(animate) || animate.length < 2) continue;

    const resolve = (key: string) => (typeof aliases[key] === 'string' ? aliases[key] : key);
    const output: AnimateEntry[] = [];
    const indexByTarget = new Map<string, number>();
    let removed = 0;
    for (const entry of animate) {
      const key = typeof entry === 'string' ? entry : Object.keys(entry)[0];
      if (!key) continue;
      const condition = typeof entry === 'string' ? null : entry[key];
      const target = resolve(key);
      const existingIndex = indexByTarget.get(target);
      if (existingIndex === undefined) {
        indexByTarget.set(target, output.length);
        output.push(entry);
        continue;
      }
      removed += 1;
      const existing = output[existingIndex];
      if (typeof existing === 'string' || condition === null) {
        // An unconditional entry already plays the target (or the duplicate is unconditional:
        // promote the kept entry to unconditional so no activation path is narrowed).
        if (condition === null && typeof existing !== 'string') output[existingIndex] = Object.keys(existing)[0];
        continue;
      }
      const existingKey = Object.keys(existing)[0];
      const existingCondition = existing[existingKey];
      if (existingCondition !== condition) output[existingIndex] = { [existingKey]: `(${existingCondition}) || (${condition})` };
    }
    if (removed === 0) continue;
    description.scripts.animate = output;
    resourcePackFiles[path] = JSON.stringify(document, null, 2);
    report.entitiesChanged += 1;
    report.entriesRemoved += removed;
    report.details.push(`${path}: ${removed} duplicate scripts.animate entr${removed === 1 ? 'y' : 'ies'} resolving to an already-animated target removed`);
  }
  return report;
}

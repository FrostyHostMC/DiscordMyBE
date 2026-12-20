/**
 * Merges every top-level `import { ... } from 'module'` of a script into one statement per module.
 *
 * Several pipeline stages append their own script text to `scripts/main.js`, and each one starts
 * with its own import line. Two `import { system }` lines in one module are a SyntaxError
 * ("Identifier 'system' has already been declared"), so Bedrock refuses to load the whole script
 * and nothing in it runs. Merging by local binding name makes the concatenated script valid
 * without touching any of the code below the imports.
 */
const IMPORT_LINE = /^[ \t]*import\s*\{([^}]*)\}\s*from\s*(['"])([^'"]+)\2\s*;?[ \t]*$/gm;

export function mergeScriptImports(code: string): { code: string; merged: number } {
  const byModule = new Map<string, Map<string, string>>();
  let count = 0;
  const body = code.replace(IMPORT_LINE, (_match, specifiers: string, _quote: string, module: string) => {
    count += 1;
    const map = byModule.get(module) ?? new Map<string, string>();
    for (const raw of specifiers.split(',')) {
      const spec = raw.trim();
      if (!spec) continue;
      const local = spec.split(/\s+as\s+/i).pop() as string;
      if (!map.has(local)) map.set(local, spec);
    }
    byModule.set(module, map);
    return '';
  });
  if (count <= byModule.size) return { code, merged: 0 };
  const header = [...byModule.entries()]
    .map(([module, specs]) => `import { ${[...specs.values()].join(', ')} } from '${module}';`)
    .join('\n');
  return { code: `${header}\n${body.replace(/^\s*\n/, '')}`, merged: count - byModule.size };
}

/**
 * Appends `block` to `existing` inside its own block scope. Every stage that adds script text
 * declares its own top-level constants (`PORTED_CLIPS`, helper functions, ...); two of them in one
 * module scope is a SyntaxError that stops the whole script. A block keeps each stage's names to
 * itself, and `mergeScriptImports` hoists the imports back to the top.
 */
export function appendScriptBlock(existing: string, block: string): string {
  const trimmed = block.trim();
  if (!trimmed) return existing;
  if (!existing.trim()) return trimmed;
  return `${existing}\n\n{\n${trimmed}\n}\n`;
}

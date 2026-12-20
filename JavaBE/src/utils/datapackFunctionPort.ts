import type { ExtractedZipEntry } from '@/utils/zip';
import { translateJavaCommand } from '@/utils/javaCommandTranslator';

/**
 * Universal datapack function port.
 *
 * Java mods ship `data/<namespace>/function(s)/**.mcfunction` scripts. Each file is ported to
 * `functions/java/<namespace>/**.mcfunction` with every command that has a known Bedrock form
 * translated. A command with no Bedrock equivalent is kept as a visible `# [not ported]`
 * comment carrying its reason, never dropped and never guessed. The `minecraft:tick` function
 * tag becomes `functions/tick.json`.
 */

const decoder = new TextDecoder();
const FUNCTION_PATH = /(?:^|\/)data\/([^/]+)\/functions?\/(.+)\.mcfunction$/i;
const TICK_TAG_PATH = /(?:^|\/)data\/minecraft\/tags\/functions?\/tick\.json$/i;

export interface FunctionPortReport {
  files: number;
  commands: number;
  translated: number;
  notPorted: number;
  /** Not-ported reasons, most frequent first. */
  reasons: Array<{ reason: string; count: number }>;
  tickFunctions: string[];
}

function bedrockName(namespace: string, path: string): string {
  const clean = (value: string) => value.toLowerCase().replace(/[^a-z0-9_/.-]/g, '_');
  return `java/${clean(namespace)}/${clean(path)}`;
}

function joinContinuations(text: string): string[] {
  const lines: string[] = [];
  let pending = '';
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (raw.endsWith('\\')) { pending += raw.slice(0, -1); continue; }
    lines.push(pending + raw);
    pending = '';
  }
  if (pending) lines.push(pending);
  return lines;
}

export function portDatapackFunctions(entries: ExtractedZipEntry[]): { files: Record<string, string>; report: FunctionPortReport } {
  const files: Record<string, string> = {};
  const reasons = new Map<string, number>();
  const report: FunctionPortReport = { files: 0, commands: 0, translated: 0, notPorted: 0, reasons: [], tickFunctions: [] };
  const ported = new Set<string>();

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const path = entry.path.replace(/\\/g, '/');
    const match = path.match(FUNCTION_PATH);
    if (!match) continue;
    const name = bedrockName(match[1], match[2]);
    const out: string[] = [`# Ported by JavaBE from ${match[1]}:${match[2]}`];
    for (const line of joinContinuations(decoder.decode(entry.data))) {
      const trimmed = line.trim();
      if (!trimmed) { out.push(''); continue; }
      if (trimmed.startsWith('#')) { out.push(trimmed); continue; }
      report.commands += 1;
      if (trimmed.startsWith('$')) {
        report.notPorted += 1;
        reasons.set('macro lines ($) need Java function arguments', (reasons.get('macro lines ($) need Java function arguments') ?? 0) + 1);
        out.push(`# [not ported: macro line] ${trimmed}`);
        continue;
      }
      const result = translateJavaCommand(trimmed);
      if (result.ok && result.bedrock !== undefined) {
        report.translated += 1;
        out.push(result.bedrock);
      } else {
        report.notPorted += 1;
        const reason = result.reason ?? 'unknown';
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
        out.push(`# [not ported: ${reason}] ${trimmed}`);
      }
    }
    files[`functions/${name}.mcfunction`] = `${out.join('\n')}\n`;
    ported.add(name);
    report.files += 1;
  }

  for (const entry of entries) {
    if (entry.isDirectory || !TICK_TAG_PATH.test(entry.path.replace(/\\/g, '/'))) continue;
    try {
      const doc = JSON.parse(decoder.decode(entry.data)) as { values?: unknown[] };
      for (const value of Array.isArray(doc.values) ? doc.values : []) {
        const id = typeof value === 'string' ? value : (value as { id?: string })?.id;
        if (!id || id.startsWith('#')) continue;
        const parts = id.match(/^([^:]+):(.+)$/);
        if (!parts) continue;
        const name = bedrockName(parts[1], parts[2]);
        if (ported.has(name) && !report.tickFunctions.includes(name)) report.tickFunctions.push(name);
      }
    } catch {
      // A malformed tag file is skipped, never guessed at.
    }
  }
  if (report.tickFunctions.length > 0) files['functions/tick.json'] = JSON.stringify({ values: report.tickFunctions }, null, 2);

  report.reasons = Array.from(reasons, ([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
  return { files, report };
}

export function formatFunctionPortLog(report: FunctionPortReport): string[] {
  if (report.files === 0) return [];
  const lines = [
    `[FUNCTIONS] ${report.files} datapack function file(s) ported: ${report.translated}/${report.commands} command(s) translated to Bedrock, ${report.notPorted} kept as visible "not ported" comments${report.tickFunctions.length ? `; ${report.tickFunctions.length} tick function(s) registered` : ''}.`,
  ];
  for (const { reason, count } of report.reasons.slice(0, 6)) lines.push(`[FUNCTIONS:WARN] ${count}x not ported: ${reason}`);
  return lines;
}

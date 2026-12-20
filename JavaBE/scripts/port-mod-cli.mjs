// Ports a Java mod / resource pack archive through the full JavaBE converter,
// exactly like the Activity does, and writes the .mcaddon plus a JSON log.
// Usage: node scripts/port-mod-cli.mjs <input.jar|zip> <output-dir> [extra-source-files...]
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [inputPath, outDir = path.join(root, '..', 'port-output')] = process.argv.slice(2);
if (!inputPath) throw new Error('usage: port-mod-cli.mjs <input> [outDir]');
fs.mkdirSync(outDir, { recursive: true });

const server = await createServer({ configFile: path.join(root, 'vite.config.ts'), root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
try {
  const { readZipArchive } = await server.ssrLoadModule('/src/utils/zip.ts');
  const { decompileAndInspectJarAsync } = await server.ssrLoadModule('/src/utils/javaDecompiler.ts');
  const { autoConfigureExperimentsForMod } = await server.ssrLoadModule('/src/utils/bedrockCapabilityQuery.ts');
  const { convertJavaToBedrockAddon } = await server.ssrLoadModule('/src/utils/bedrockGenerator.ts');
  const limits = { maxEntries: 20000, maxEntryBytes: 256 * 1024 * 1024, maxTotalBytes: 1024 * 1024 * 1024 };
  const entries = await readZipArchive(new Uint8Array(fs.readFileSync(inputPath)), limits);
  const fileName = path.basename(inputPath);
  const brief = `Port ${fileName} to Bedrock.`;
  const logs = [];
  const inspection = await decompileAndInspectJarAsync(entries, fileName, {});
  const automatic = autoConfigureExperimentsForMod(brief, entries, '1.26.63');
  const t0 = Date.now();
  let result;
  try { result = await convertJavaToBedrockAddon({
    brief, fileName, entries, decompileData: inspection, enableUpscaling: false,
    targetVersion: automatic.targetVersion, experimentConfig: automatic.config,
    enableGeyser: false, geyserVersion: '2.6.0',
    onLog: (line) => logs.push(line), onAutoRepairTrigger: () => logs.push('auto-repair requested'),
  }); } finally { fs.writeFileSync(path.join(outDir, 'logs.txt'), logs.join('\n')); }
  const bytes = result.zipBytes instanceof Uint8Array ? result.zipBytes : new Uint8Array(result.zipBytes);
  const outName = fileName.replace(/\.(jar|zip)$/i, '') + '.mcaddon';
  fs.writeFileSync(path.join(outDir, outName), Buffer.from(bytes));
  fs.writeFileSync(path.join(outDir, 'logs.txt'), logs.join('\n'));
  const { zipBytes, ...rest } = result;
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(rest, (k, v) => (v instanceof Uint8Array ? `<bytes ${v.byteLength}>` : typeof v === 'bigint' ? v.toString() : v), 1));
  console.log(`ported ${fileName} -> ${outName} (${bytes.byteLength} bytes) in ${Date.now() - t0}ms; ${logs.length} log lines`);
} finally {
  await server.close();
}

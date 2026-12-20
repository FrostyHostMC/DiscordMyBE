// Headless JavaBE run (no Discord UI):
//   node --experimental-transform-types --import ./scripts/headless/register.mjs scripts/headless/run.mjs <mod file or folder> <out dir>
import fs from 'node:fs';
import path from 'node:path';
globalThis.window ??= globalThis;
const { readZipArchive } = await import('@/utils/zip');
const { decompileAndInspectJarAsync } = await import('@/utils/javaDecompiler');
const { convertJavaToBedrockAddon } = await import('@/utils/bedrockGenerator');
const { autoConfigureExperimentsForMod } = await import('@/utils/bedrockCapabilityQuery');
function walk(dir, base = dir, out = []) {
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n); const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, base, out);
    else { const data = new Uint8Array(fs.readFileSync(p)); out.push({ path: path.relative(base, p).split(path.sep).join('/'), data, isDirectory: false, uncompressedSize: data.length }); }
  }
  return out;
}
const [src, outDir] = process.argv.slice(2);
const name = path.basename(src);
const t0 = Date.now();
const logs = [];
const summary = { mod: name, ok: false };
try {
  let entries;
  if (fs.statSync(src).isDirectory()) entries = walk(src);
  else entries = await readZipArchive(new Uint8Array(fs.readFileSync(src)));
  summary.entries = entries.length;
  const auto = autoConfigureExperimentsForMod('', entries, undefined);
  const inspection = await decompileAndInspectJarAsync(entries, name, {});
  const result = await convertJavaToBedrockAddon({ brief: '', fileName: name, entries, decompileData: inspection, enableUpscaling: false, targetVersion: auto.targetVersion, experimentConfig: auto.config, onLog: l => logs.push(String(l)) });
  summary.ok = true;
  summary.files = Object.keys(result.behaviorPackFiles || {}).length + Object.keys(result.resourcePackFiles || {}).length;
  summary.zipBytes = result.zipBytes?.length;
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, name + '.mcaddon'), result.zipBytes);
} catch (e) { summary.error = String(e?.stack || e).split('\n').slice(0, 6).join(' | '); }
summary.seconds = ((Date.now() - t0) / 1000).toFixed(1);
summary.logLines = logs.length;
summary.warn = logs.filter(l => /WARN|ERROR|UNRESOLVED|FAIL|missing/i.test(l)).slice(0, 25);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, name + '.log.txt'), logs.join('\n'));
fs.writeFileSync(path.join(outDir, name + '.summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary).slice(0, 1500));

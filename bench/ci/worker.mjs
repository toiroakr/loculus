import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {cpus, platform, arch, tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {median, orderedEntries} from './metrics.mjs';

const [manifestFile, outputFile, passText, entryKey] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
const pass = Number(passText);
assert.ok(Number.isInteger(pass) && pass >= 0 && pass < manifest.protocol.processes, 'Invalid benchmark pass');
const runtime = process.versions.bun ? 'bun' : 'node';
const environment = {runtime, version: runtime === 'bun' ? process.versions.bun : process.version, cpu: cpus()[0].model, platform: platform(), arch: arch()};
assert.equal(environment.version, manifest.environment[runtime], 'Runtime version differs from preparation');
function consume(value) {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'string') return value.length + 1;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 1;
  if (typeof value === 'boolean') return value ? 2 : 1;
  if (value instanceof Date) return value.getTime();
  let sum = 1;
  for (const key of Object.keys(value)) sum += consume(value[key]);
  return sum;
}
// Entries run in sequence in one process made results depend on earlier entries. Giving consume and the batch loop separate code per entry did not help, so each entry gets its own process.
async function measureEntry(entry) {
  const output = {};
  const module = await import(pathToFileURL(entry.file));
  output[entry.key] = {};
  for (const mode of manifest.protocol.modes) {
    const data = mode === 'invalid' ? module.bad : module.good;
    assert.ok(data.length);
    let checksum = 0;
    const batch = iterations => {
      for (let i = 0; i < iterations; i++) {
        const schema = mode === 'construct' ? module.createSchema() : module.schema;
        const result = schema['~standard'].validate(data[i % data.length]);
        checksum += result.issues ? result.issues.length : consume(result.value);
      }
    };
    const start = performance.now();
    let warmup = 0;
    do { batch(256); warmup += 256; } while (performance.now() - start < manifest.protocol.warmupMs);
    const iterations = Math.max(128, Math.min(1000000, Math.ceil(warmup * manifest.protocol.roundMs / (performance.now() - start))));
    const samples = [];
    for (let round = 0; round < manifest.protocol.rounds; round++) {
      const start = performance.now();
      batch(iterations);
      samples.push((performance.now() - start) * 1e6 / iterations);
    }
    assert.ok(Number.isFinite(checksum) && checksum !== 0);
    output[entry.key][mode] = {median: median(samples), samples, checksum, iterations, warmup};
  }
  return output;
}
const write = measurements => writeFileSync(outputFile, JSON.stringify({fingerprint: manifest.fingerprint, pass, environment, measurements}));
if (entryKey !== undefined) {
  const entry = manifest.entries.find(item => item.key === entryKey);
  assert.ok(entry, `Unknown benchmark entry ${entryKey}`);
  write(await measureEntry(entry));
} else {
  const directory = mkdtempSync(join(tmpdir(), 'loculus-bench-'));
  try {
    const measurements = {};
    for (const [index, entry] of orderedEntries(manifest.entries, pass).entries()) {
      const partial = join(directory, `${index}.json`);
      const child = spawnSync(process.execPath, [process.argv[1], manifestFile, partial, passText, entry.key], {stdio: 'inherit'});
      assert.equal(child.status, 0, `Benchmark entry ${entry.key} failed (status=${child.status}, signal=${child.signal}, error=${child.error?.message})`);
      const result = JSON.parse(readFileSync(partial, 'utf8'));
      assert.equal(result.fingerprint, manifest.fingerprint);
      Object.assign(measurements, result.measurements);
    }
    write(measurements);
  } finally { rmSync(directory, {recursive: true, force: true}); }
}

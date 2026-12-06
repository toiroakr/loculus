import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {cpus, platform, arch} from 'node:os';
import {resolve, relative} from 'node:path';
import {inspect, isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {rolldown} from 'rolldown';
import {loculusPlugin} from '../../packages/rolldown/dist/index.js';
import {profiles as allProfiles, prelude} from '../fixtures/index.mjs';
import {collect} from './collect.mjs';

const selection = {
  'scalar-string-basic': 'scalars', 'scalar-string-trim': 'scalars',
  'scalar-number-inclusive': 'scalars', 'scalar-boolean': 'scalars',
  'scalar-presence-target-both': 'scalars', 'array-strict': 'arrays', 'array-wrap': 'arrays',
  'object-strict': 'objects', 'object-passthrough': 'objects',
  'cli-git-clone-full': 'CLI', 'cli-cf-deploy-sparse': 'CLI', 'supplement-rhf-items-10': 'forms',
};
const profiles = Object.keys(selection).map(id => {
  const profile = allProfiles.find(item => item.id === id);
  assert.ok(profile && !profile.format && !profile.method, id);
  return profile;
});
const prepareOnly = process.argv.includes('--prepare-only');
const quick = process.argv.includes('--quick');
const protocol = {version: 1, processes: quick ? 1 : 5, rounds: quick ? 2 : 7, warmupMs: quick ? 5 : 50, roundMs: quick ? 3 : 20, modes: ['construct', 'valid', 'invalid'], typeCopies: quick ? 1 : 20, typePasses: quick ? 1 : 3};
const dir = resolve('bench/ci/generated');
rmSync(dir, {recursive: true, force: true});
mkdirSync(dir, {recursive: true});
const json = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const hash = value => createHash('sha256').update(value).digest('hex');
const literal = value => inspect(value, {depth: null, compact: true, breakLength: Infinity, maxArrayLength: null, maxStringLength: null});
const versions = Object.fromEntries(['zod', 'valibot', 'arktype', 'rolldown', 'typescript'].map(name => [name, JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')).version]));
const bun = process.env.BUN_BIN ?? 'bun';
const runtimes = {node: process.execPath, bun};
const sourceHashes = Object.fromEntries(['src/index.ts', 'packages/rolldown/src/index.ts', 'dist/index.js', 'dist/index.d.ts'].map(file => [file, hash(readFileSync(file))]));
const environment = {node: process.version, bun: execFileSync(bun, ['--version'], {encoding: 'utf8'}).trim(), versions, cpu: cpus()[0].model, platform: platform(), arch: arch(), commit: execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim()};
const harnessHashes = Object.fromEntries(['bench/ci/run.mjs', 'bench/ci/worker.mjs', 'bench/ci/metrics.mjs', 'bench/ci/collect.mjs', 'bench/ci/summary.mjs'].map(file => [file, hash(readFileSync(file))]));
const fingerprint = hash(literal({protocol, profiles, prelude, versions, harnessHashes, node: environment.node, bun: environment.bun})).slice(0, 12);
const report = {completed: false, environment, protocol, fingerprint, sourceHashes, harnessHashes, cases: [], types: {}};
const entries = [];
const imports = {loculus: "import * as l from 'loculus';", generated: "import * as l from 'loculus';", zod: "import {z} from 'zod';", valibot: "import * as v from 'valibot';", arktype: "import {type} from 'arktype';"};
const expressionIndex = {loculus: 0, generated: 0, zod: 1, valibot: 2, arktype: 3};
async function bundle(source, library, filename) {
  const entry = resolve(dir, filename + '.ts');
  const build = await rolldown({input: entry, platform: 'browser', plugins: [
    {name: 'benchmark-entry', resolveId(id) {if (id === entry) return entry; if (id === 'loculus') return resolve('dist/index.js');}, load(id) {if (id === entry) return source;}},
    ...(library === 'generated' ? [loculusPlugin()] : []),
  ]});
  try {return (await build.generate({format: 'esm', minify: true})).output[0].code;} finally {await build.close();}
}
for (const profile of profiles) {
  const item = {id: profile.id, group: selection[profile.id], bundle: {}, runtime: {node: {}, bun: {}}};
  const peers = {};
  for (const [library, imported] of Object.entries(imports)) {
    const expression = profile.expressions[expressionIndex[library]];
    assert.ok(expression, `${profile.id}/${library} expression`);
    const source = `${imported}\n${prelude}\nexport const createSchema=()=>${expression};\nexport const schema=createSchema();\n`;
    const file = resolve(dir, `${profile.id}-${library}.mjs`);
    const code = await bundle(source + `export const good=${literal(profile.valid)};export const bad=${literal(profile.invalid)};`, library, profile.id + '-' + library);
    writeFileSync(file, code);
    const module = await import(pathToFileURL(file));
    peers[library] = profile.probes.map(input => module.schema['~standard'].validate(input));
    for (const input of module.good) assert.ok(!module.schema['~standard'].validate(input).issues, `${profile.id}/${library} valid`);
    for (const input of module.bad) assert.ok(module.schema['~standard'].validate(input).issues, `${profile.id}/${library} invalid`);
    const consumer = await bundle(`${imported}\n${prelude}\nexport const schema=${expression};export const validate=input=>schema['~standard'].validate(input);`, library, profile.id + '-' + library + '-consumer');
    const consumed = await import('data:text/javascript;base64,' + Buffer.from(consumer).toString('base64'));
    assert.deepEqual(consumed.validate(profile.valid[0]), module.schema['~standard'].validate(profile.valid[0]));
    writeFileSync(resolve(dir, `${profile.id}-${library}-consumer.mjs`), consumer);
    item.bundle[library] = {bytes: Buffer.byteLength(consumer), gzipBytes: gzipSync(consumer).length};
    item.runtime.node[library] = {}; item.runtime.bun[library] = {};
    entries.push({id: profile.id, key: profile.id + '/' + library, file: relative(process.cwd(), file)});
  }
  assert.deepEqual(peers.generated, peers.loculus, profile.id + '/generated parity');
  for (let i = 0; i < peers.loculus.length; i++) {
    const actual = peers.loculus[i];
    const arktype = peers.arktype[i];
    assert.ok(actual.issues ? !!arktype.issues : !arktype.issues && isDeepStrictEqual(actual.value, arktype.value), `${profile.id}/probe ${i} arktype`);
    assert.ok([peers.zod[i], peers.valibot[i]].some(peer => actual.issues ? !!peer.issues : !peer.issues && isDeepStrictEqual(actual.value, peer.value)), `${profile.id}/probe ${i}`);
  }
  report.cases.push(item);
}
const manifest = dir + '/manifest.json';
json(manifest, {protocol, entries, fingerprint, environment});
const typeLibraries = ['loculus', 'zod', 'valibot', 'arktype'];
for (const [index, library] of typeLibraries.entries()) {
  let source = (library === 'loculus' ? "import * as l from '../../../dist/index.js';" : imports[library]) + '\n' + prelude.replace('(value)=>', '(value:string)=>') + '\n';
  const ordinary = await import(pathToFileURL(resolve('dist/index.js')));
  for (let copy = 0; copy < protocol.typeCopies; copy++) for (const profile of profiles) {
    const id = profile.id.replaceAll('-', '_') + '_' + copy;
    const out = new Function('l', prelude + '\nreturn ' + profile.expressions[0])(ordinary)['~standard'].validate(profile.valid[0]).value;
    source += `export const ${id}=${profile.expressions[index]};export type I_${id}=${library === 'arktype' ? `typeof ${id}.inferIn` : `${['l.Input', 'z.input', 'v.InferInput'][index]}<typeof ${id}>`};export type O_${id}=${library === 'arktype' ? `typeof ${id}.infer` : `${['l.Output', 'z.output', 'v.InferOutput'][index]}<typeof ${id}>`};export const input_${id}:I_${id}=${literal(profile.valid[0])};export const value_${id}:O_${id}=${literal(out)};\n`;
  }
  const path = `${dir}/types-${library}.ts`;
  writeFileSync(path, source);
  json(path + '.json', {compilerOptions: {strict: true, skipLibCheck: true, noEmit: true, types: [], target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext'}, files: [path]});
  report.types[library] = [];
}
for (let pass = 0; pass < protocol.typePasses; pass++) for (let offset = 0; offset < typeLibraries.length; offset++) {
  const library = typeLibraries[(offset + pass) % typeLibraries.length];
  const start = performance.now();
  const diagnostics = execFileSync(resolve('node_modules/.bin/tsc'), ['-p', `${dir}/types-${library}.ts.json`, '--extendedDiagnostics'], {encoding: 'utf8', timeout: 90000});
  writeFileSync(`${dir}/diagnostics-${library}-${pass}.txt`, diagnostics);
  const value = key => {
    const match = diagnostics.match(new RegExp('^' + key + ':\\s+([\\d.]+)', 'm'));
    assert.ok(match, diagnostics);
    return Number(match[1]);
  };
  report.types[library].push({wallMs: performance.now() - start, checkSeconds: value('Check time'), instantiations: value('Instantiations'), memoryKiB: value('Memory used')});
}
for (const [file, expected] of Object.entries({...sourceHashes, ...harnessHashes})) assert.equal(hash(readFileSync(file)), expected);
json(dir + '/prepared.json', report);
if (!prepareOnly) {
  for (const [runtime, bin] of Object.entries(runtimes)) for (let pass = 0; pass < protocol.processes; pass++) {
    const output = `${dir}/${runtime}-${pass}.json`;
    execFileSync(bin, ['bench/ci/worker.mjs', manifest, output, String(pass)], {stdio: 'inherit', timeout: 180000});
    console.log(`${runtime}: process ${pass + 1}/${protocol.processes}`);
  }
  collect(dir);
}

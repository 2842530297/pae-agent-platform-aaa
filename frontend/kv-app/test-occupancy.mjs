/** 与 occupancy.ts 同一套激活 / HCCL / 合计公式的回归。 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(root, '.tmp-occ');
mkdirSync(outDir, { recursive: true });
const tsc = spawnSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['tsc', '-p', 'tsconfig.occupancy.json', '--pretty', 'false', '--outDir', outDir],
  { cwd: root, encoding: 'utf8' },
);
if (tsc.status !== 0) {
  console.error(tsc.stdout || tsc.stderr);
  process.exit(tsc.status || 1);
}

const occ = await import(pathToFileURL(path.join(outDir, 'occupancy.js')).href);
const { epSizeOf, computeOccupancy, bytesToGiB, DEFAULT_INPUTS, GIB } = occ;

function eq(a, b, msg) {
  if (a !== b) {
    console.error('FAIL', msg, a, '!=', b);
    process.exitCode = 1;
  } else {
    console.log('ok', msg);
  }
}

eq(epSizeOf(4, 8), 32, 'EP = TP × DP');
eq(epSizeOf(0, 8), 1, 'TP=0 时 EP 下限为 1');
eq(epSizeOf(1, 1), 1, '单卡 EP=1');

const empty = computeOccupancy({
  inputs: DEFAULT_INPUTS,
  struct: null,
  weightResult: null,
  kvCacheBreakdown: null,
  weightReady: false,
});
eq(empty.total, 0, '无权重不报合计');
eq(empty.weight, 0, '无权重不报权重');
eq(empty.kvCache, 0, '无权重不报 KV');

const ready = computeOccupancy({
  inputs: { ...DEFAULT_INPUTS, maxBatchedTokens: 4096, dpSize: 8, tpSize: 4, maxBS: 128, graphCount: 5, cannGB: 1 },
  struct: { hiddenSize: 7168, topK: 8, expertCount: 256 },
  weightResult: { perDeviceWeight: 10 * GIB, fullWeight: 80 * GIB },
  kvCacheBreakdown: { total: 5 * GIB },
  weightReady: true,
});
eq(ready.weight, 10 * GIB, '权重大小透传');
eq(ready.kvCache, 5 * GIB, 'KV 大小透传');
eq(ready.epSize, 32, '就绪时 EP=32');
eq(ready.localExperts, 8, '256 / 32 本地专家');
if (!(ready.total > ready.weight + ready.kvCache)) {
  console.error('FAIL 合计应包含激活/HCCL/运行时');
  process.exitCode = 1;
} else {
  console.log('ok 合计大于权重+KV');
}
eq(bytesToGiB(GIB), 1, '1 GiB');
eq(typeof ready.activation, 'number', '激活为数字');

if (process.exitCode) {
  console.error('occupancy tests failed');
  process.exit(1);
}
console.log('occupancy tests passed');

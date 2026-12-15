/* 指纹单测：底层存储记录区分「真实换数据」与「页面刷新/同源激活」，同名重挂载可辨识。 */
import { group, ok, eq, summary } from '../../../test/agent/lib/harness.mjs';
import { schedRecordFingerprint, hostRecordFingerprint } from '../src/revise.js';

group('schedRecordFingerprint：同内容稳定，同名换数据变化');
{
  const a = { log: { name: 'svc.log', nParsed: 100 }, plot: { name: 'p.html', nParsed: 8124, requests: new Array(8124).fill(1) }, stats: null, logP: null, logD: null, pdMode: 'colocated' };
  const b = { log: { name: 'svc.log', nParsed: 100 }, plot: { name: 'p.html', nParsed: 8124, requests: new Array(8124).fill(1) }, stats: null, logP: null, logD: null, pdMode: 'colocated' };
  eq(schedRecordFingerprint(a), schedRecordFingerprint(b), '页面刷新/同源激活：同一记录指纹稳定');
  const remount = { ...a, plot: { name: 'p.html', nParsed: 9000, requests: new Array(9000).fill(1) } };
  ok(schedRecordFingerprint(a) !== schedRecordFingerprint(remount), '同名重挂载（nParsed/请求数变化）指纹不同');
  const cleared = { ...a, plot: null };
  ok(schedRecordFingerprint(a) !== schedRecordFingerprint(cleared), '清除后指纹变化');
}

group('hostRecordFingerprint：换文件/清空可辨识，同一载荷稳定');
{
  const h1 = { name: 'syn.ftrace', result: { threads: [{ t: 1 }, { t: 2 }], summary: { threadCount: 2, totalUs: 80000 } } };
  const h1b = { name: 'syn.ftrace', result: { threads: [{ t: 1 }, { t: 2 }], summary: { threadCount: 2, totalUs: 80000 } } };
  eq(hostRecordFingerprint(h1), hostRecordFingerprint(h1b), '同一 Host 载荷指纹稳定（页面刷新不误判）');
  const remount = { name: 'syn.ftrace', result: { threads: [{ t: 1 }, { t: 2 }, { t: 3 }], summary: { threadCount: 3, totalUs: 90000 } } };
  ok(hostRecordFingerprint(h1) !== hostRecordFingerprint(remount), '同名换 Host 文件（线程数变化）指纹不同');
  ok(hostRecordFingerprint(null) === '', '无 Host 载荷指纹为空');
}

summary('fingerprint.test');

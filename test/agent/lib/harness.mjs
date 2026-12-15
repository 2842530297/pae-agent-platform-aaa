/* 轻量断言/统计，供 test/agent 下 Node 单测与浏览器脚本共用。 */
let total = 0;
let failed = 0;
const failures = [];

export function ok(cond, msg, extra) {
  total += 1;
  if (cond) {
    console.log('  \u2713 ' + msg);
  } else {
    failed += 1;
    failures.push(msg + (extra != null ? ' \u2014 ' + safe(extra) : ''));
    console.error('  \u2717 ' + msg + (extra != null ? ' \u2014 ' + safe(extra) : ''));
  }
}

export function eq(actual, expected, msg) {
  ok(Object.is(actual, expected), msg + ' (实际=' + safe(actual) + ' 期望=' + safe(expected) + ')');
}

export function group(name) {
  console.log('\n== ' + name + ' ==');
}

function safe(v) {
  try {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s != null && s.length > 400 ? s.slice(0, 400) + '…' : s;
  } catch (e) {
    return String(v);
  }
}

export function summary(name) {
  console.log('\n' + (failed ? '\u2717 ' : '\u2713 ') + name + '：' + (total - failed) + '/' + total + ' 通过');
  if (failed) {
    for (const f of failures) console.error('   - ' + f);
    process.exitCode = 1;
  }
  return failed === 0;
}

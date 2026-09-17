#!/usr/bin/env node
'use strict';

var path = require('path');
var store = require(path.join(__dirname, '..', '..', 'frontend', 'workload-analysis', 'js', 'store.js'));
var group = require(path.join(__dirname, '..', '..', 'frontend', 'query', 'group.js'));

var pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) pass++;
  else { fail++; console.error('  ✗ ' + msg); }
}

function wipe() {
  var mem = store._mem;
  Object.keys(mem).forEach(function (k) { delete mem[k]; });
  group._resetForTest();
}

wipe();
ok(typeof group.create === 'function', 'create exists');
ok(group.activeId() == null, 'no default group');
ok(group.snapshotMeta().ready === false, 'snapshot not ready without group');
ok(group.requireError() && group.requireError().error.indexOf('数据组') >= 0, 'tools refuse without group');

group.create('组A').then(function (a) {
  ok(!!a && !!a.id, 'create 组A');
  ok(group.activeId() === a.id, 'create sets unique active');
  ok(group.snapshotMeta().group_name === '组A', 'snapshot name');
  ok(group.snapshotMeta().missing.indexOf('plot') >= 0, 'plot missing in empty group');
  return group.create('组B').then(function (b) {
    ok(group.activeId() === b.id, 'second create becomes active');
    ok(group.schedKey(a.id, 'plot') !== group.schedKey(b.id, 'plot'), 'sched keys isolated');
    var fatA = { name: 'a.html', requests: [{ id: 1 }], nParsed: 1 };
    var fatB = { name: 'b.html', requests: [{ id: 2 }], nParsed: 1 };
    return store.kvSet(group.schedKey(a.id, 'plot'), fatA)
      .then(function () { return store.kvSet(group.schedKey(b.id, 'plot'), fatB); })
      .then(function () { return group.patchMembers(a.id, { scheduler: { plot: 'a.html' }, profiling: 'ds-a' }); })
      .then(function () { return group.patchMembers(b.id, { scheduler: { plot: 'b.html' }, profiling: 'ds-b' }); })
      .then(function () { return group.setActive(a.id); })
      .then(function () {
        var snapA = group.snapshotMeta();
        ok(snapA.group_id === a.id, 'switch to A');
        ok(snapA.members.plot === 'a.html', 'A snapshot has A plot name');
        ok(snapA.members.plot !== 'b.html', 'A snapshot does not include B plot');
        ok(snapA.members.profiling === 'ds-a', 'A profiling pointer');
        ok(snapA.precision && snapA.precision.tier === 'hybrid', 'A hybrid when plot+profiling');
        ok(snapA.precision.deviceTable === false, 'device table not yet wired');
        return store.kvGet(group.schedKey(group.activeId(), 'plot'));
      })
      .then(function (plot) {
        ok(plot && plot.name === 'a.html', 'active group fat key is A');
        ok(!(plot.requests && plot.requests[0] && plot.requests[0].id === 2), 'does not read B requests');
        return group.setActive(b.id);
      })
      .then(function () { return store.kvGet(group.schedKey(group.activeId(), 'plot')); })
      .then(function (plotB) {
        ok(plotB && plotB.name === 'b.html', 'switch loads B fat key');
        var snapB = group.snapshotMeta();
        ok(snapB.members.plot === 'b.html', 'B snapshot plot');
        ok(JSON.stringify(snapB).indexOf('a.html') < 0, 'B snapshot JSON omits A filename');
        return group.findProfilingOwner('ds-a');
      })
      .then(function (owner) {
        ok(owner && owner.id === a.id, 'profiling owned by A');
        return group.remove(b.id);
      })
      .then(function () {
        ok(group.activeId() === a.id, 'deleting active B falls back to A');
        return store.kvGet(group.schedKey(b.id, 'plot'));
      })
      .then(function (gone) {
        ok(!gone, 'delete group drops its sched key');
        return store.kvGet(group.schedKey(a.id, 'plot'));
      })
      .then(function (keep) {
        ok(keep && keep.name === 'a.html', 'other group sched intact');
      });
  });
}).then(function () {
  wipe();
  var decided = [];
  globalThis.PA._groupConfirm = function (msg) {
    decided.push(msg);
    return true;
  };
  return store.kvSet('pa:sched:plot', { name: 'legacy.html', requests: [{ id: 9 }] })
    .then(function () { return store.kvSet('pa:last', 'old-ds'); })
    .then(function () { return group.maybeMigrate(); })
    .then(function (rec) {
      ok(decided.length === 1, 'migrate asks once');
      ok(rec && rec.name === '原工作台', 'migrate creates 原工作台');
      ok(group.activeId() === rec.id, 'migrated group is active');
      return store.kvGet(group.schedKey(rec.id, 'plot'));
    })
    .then(function (plot) {
      ok(plot && plot.name === 'legacy.html', 'legacy plot copied to group key');
      return group.get(group.activeId());
    })
    .then(function (rec) {
      ok(rec.members.profiling === 'old-ds', 'legacy pa:last bound as profiling');
      return group.maybeMigrate();
    })
    .then(function (again) {
      ok(again == null, 'second migrate is no-op');
      ok(decided.length === 1, 'does not ask again');
      wipe();
      globalThis.PA._groupConfirm = function () { return false; };
      return store.kvSet('pa:sched:log', { name: 'x.log', found: { a: 1 } });
    })
    .then(function () { return group.maybeMigrate(); })
    .then(function (rec) {
      ok(rec == null, 'refuse does not auto-create default group');
      ok(group.activeId() == null, 'still no active group after refuse');
      return group.list();
    })
    .then(function (ls) {
      ok(!ls.length, 'refuse leaves list empty');
    });
}).then(function () {
  delete globalThis.PA._groupConfirm;
  console.log(fail ? ('FAIL ' + fail + '  pass ' + pass) : ('ok  ' + pass + ' pass'));
  process.exit(fail ? 1 : 0);
}).catch(function (err) {
  console.error(err);
  process.exit(1);
});

#!/usr/bin/env node
'use strict';

var path = require('path');
var bus = require(path.join(__dirname, '..', '..', 'frontend', 'query', 'core.js'));

var pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) pass++;
  else { fail++; console.error('  ✗ ' + msg); }
}

function fresh() {
  bus.list().slice().forEach(function (id) { bus.unregister(id); });
}

fresh();
ok(typeof bus.register === 'function', 'register exists');
ok(bus.list().length === 0, 'starts empty');

var profiling = { get_overview: function () { return { name: 'x' }; } };
ok(bus.register('profiling', profiling) === true, 'register profiling');
ok(bus.has('profiling'), 'has profiling');
ok(bus.get('profiling') === profiling, 'get returns same object');
ok(bus.profiling === profiling, 'id also on bus.profiling');
ok(bus.get('profiling').get_overview().name === 'x', 'call through get');
ok(bus.register('register', {}) === false, 'reserved id rejected');
ok(bus.register('', {}) === false, 'empty id rejected');
ok(bus.register('profiling', { v: 2 }) === true, 'replace allowed');
ok(bus.get('profiling').v === 2, 'replace updates');

var memory = { estimate: function () { return { gib: 1 }; } };
ok(bus.register('memory', memory), 'register memory');
ok(bus.list().sort().join(',') === 'memory,profiling', 'list both');
ok(bus.unregister('profiling') === true, 'unregister');
ok(!bus.has('profiling'), 'gone after unregister');
ok(bus.profiling === undefined, 'property removed');
ok(bus.has('memory'), 'memory remains');

ok(typeof globalThis.PA.query.register === 'function', 'dual-mount on PA.query');
ok(globalThis.PA.query === bus, 'PA.query is the bus');

require(path.join(__dirname, '..', '..', 'frontend', 'query', 'profiling.js'));
ok(typeof globalThis.PA.query.register === 'function', 'profiling.js does not clobber bus');
ok(typeof globalThis.PA.profiling.get_hot_ops === 'function', 'PA.profiling set');
ok(globalThis.PA.query.has('profiling'), 'profiling registered on bus');
ok(globalThis.PA.query.get('profiling').get_overview().error, 'unbound overview returns error');

require(path.join(__dirname, '..', '..', 'frontend', 'query', 'vllm_scheduler.js'));
ok(typeof globalThis.PA.query.register === 'function', 'vllm_scheduler.js does not clobber bus');
ok(typeof globalThis.PA.scheduler === 'undefined' || typeof globalThis.PA.scheduler.get_context === 'function',
  'scheduler api optional until VPA exists');

var scanner = require(path.join(__dirname, '..', '..', 'frontend', 'workload-analysis', 'js', 'scanner.js'));
ok(typeof scanner.virtualRootFromFiles === 'function', 'scanner.virtualRootFromFiles defined (HTTP 挂载回退)');
ok(typeof scanner.pickAndScan === 'function', 'scanner.pickAndScan defined');
require(path.join(__dirname, '..', '..', 'frontend', 'query', 'pipeline.js'));
ok(typeof globalThis.PA.pipeline.targetsFromScan === 'function', 'pipeline.targetsFromScan');
ok(typeof globalThis.PA.pipeline.run === 'function', 'pipeline.run');

console.log(fail ? ('FAIL ' + fail + '  pass ' + pass) : ('ok  ' + pass + ' pass'));
process.exit(fail ? 1 : 0);

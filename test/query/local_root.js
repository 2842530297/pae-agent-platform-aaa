#!/usr/bin/env node
'use strict';

var fs = require('fs');
var fsp = fs.promises;
var os = require('os');
var path = require('path');
var store = require(path.join(__dirname, '..', '..', 'frontend', 'workload-analysis', 'js', 'store.js'));
var localRoot = require(path.join(__dirname, '..', '..', 'frontend', 'query', 'local_root.js'));

var pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) pass++;
  else { fail++; console.error('  ✗ ' + msg); }
}

function perm(initial) {
  return { state: initial || 'granted', failWrite: null, requestable: true };
}

function makeFileHandle(filePath, name, permission) {
  function allowed() {
    if (permission.state !== 'granted') {
      var e = new Error('Permission denied');
      e.name = 'NotAllowedError';
      throw e;
    }
  }
  return {
    kind: 'file',
    name: name,
    queryPermission: async function () { return permission.state; },
    requestPermission: async function () {
      if (permission.requestable) permission.state = 'granted';
      return permission.state;
    },
    getFile: async function () {
      allowed();
      var stat = await fsp.stat(filePath);
      return new File([await fsp.readFile(filePath)], name, { lastModified: stat.mtimeMs });
    },
    createWritable: async function () {
      allowed();
      var chunks = [];
      return {
        write: async function (part) {
          var buf = typeof part === 'string' ? Buffer.from(part) : Buffer.from(await part.arrayBuffer());
          chunks.push(buf);
        },
        close: async function () {
          if (permission.failWrite && name.indexOf(permission.failWrite) >= 0) {
            var e = new Error('模拟写入失败');
            e.name = 'NoModificationAllowedError';
            throw e;
          }
          await fsp.writeFile(filePath, Buffer.concat(chunks));
        },
        abort: async function () { chunks = []; }
      };
    }
  };
}

function makeDirHandle(dirPath, name, permission) {
  function allowed() {
    if (permission.state !== 'granted') {
      var e = new Error('Permission denied');
      e.name = 'NotAllowedError';
      throw e;
    }
  }
  function notFound() {
    var e = new Error('Not found');
    e.name = 'NotFoundError';
    return e;
  }
  return {
    kind: 'directory',
    name: name,
    queryPermission: async function () { return permission.state; },
    requestPermission: async function () {
      if (permission.requestable) permission.state = 'granted';
      return permission.state;
    },
    getDirectoryHandle: async function (child, opts) {
      allowed();
      var p = path.join(dirPath, child);
      try {
        var st = await fsp.stat(p);
        if (!st.isDirectory()) throw new TypeError('不是目录');
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        if (!opts || !opts.create) throw notFound();
        await fsp.mkdir(p, { recursive: true });
      }
      return makeDirHandle(p, child, permission);
    },
    getFileHandle: async function (child, opts) {
      allowed();
      var p = path.join(dirPath, child);
      try {
        var st = await fsp.stat(p);
        if (st.isDirectory()) throw new TypeError('不是文件');
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        if (!opts || !opts.create) throw notFound();
        await fsp.writeFile(p, '');
      }
      return makeFileHandle(p, child, permission);
    },
    removeEntry: async function (child, opts) {
      allowed();
      var p = path.join(dirPath, child);
      try {
        await fsp.rm(p, { recursive: Boolean(opts && opts.recursive), force: false });
      } catch (e) {
        if (e.code === 'ENOENT') throw notFound();
        throw e;
      }
    },
    entries: async function* () {
      allowed();
      var names = await fsp.readdir(dirPath);
      for (var i = 0; i < names.length; i++) {
        var p = path.join(dirPath, names[i]);
        var st = await fsp.stat(p);
        yield [names[i], st.isDirectory()
          ? makeDirHandle(p, names[i], permission)
          : makeFileHandle(p, names[i], permission)];
      }
    },
    values: async function* () {
      for await (var pair of this.entries()) yield pair[1];
    }
  };
}

var groups = new Map();
var rootPerm = perm('granted');
var profilePerm = perm('granted');
var hostPerm = perm('granted');
var tempDir;
var rootDir;
var rootHandle;
var basePA;

function addGroup(id, name, members) {
  groups.set(id, { id: id, name: name, createdAt: 1, members: JSON.parse(JSON.stringify(members)) });
}

function setMember(id, patch) {
  var rec = groups.get(id);
  var next = JSON.parse(JSON.stringify(rec.members || {}));
  Object.keys(patch).forEach(function (k) {
    if (patch[k] && typeof patch[k] === 'object') {
      next[k] = Object.assign({}, next[k] || {}, patch[k]);
    } else {
      next[k] = patch[k];
    }
  });
  rec.members = next;
  return rec;
}

async function putDataset(id, name, form, ranks, handles) {
  await store.putRecord({ id: id, name: name, form: form, ranks: ranks, model: null, layers: 1, confidence: null });
  await store.putHandles(id, handles);
}

async function writeFile(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, text);
}

function readManifest(id) {
  return JSON.parse(fs.readFileSync(path.join(rootDir, id, 'pae-group.json'), 'utf8'));
}

function versionDirs(id) {
  return fs.readdirSync(path.join(rootDir, id)).filter(function (n) { return n.indexOf('src-') === 0; });
}

async function main() {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pae-local-root-test-'));
  rootDir = path.join(tempDir, 'root');
  await fsp.mkdir(rootDir, { recursive: true });
  var srcDir = path.join(tempDir, 'sources');
  var profADir = path.join(srcDir, 'rankA');
  var profB0 = path.join(srcDir, 'rank0');
  var profB1 = path.join(srcDir, 'rank1');
  await writeFile(path.join(profADir, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv'), 'op,du\r\nA,11\r\n');
  await writeFile(path.join(profADir, 'ASCEND_PROFILER_OUTPUT', 'api_statistic.csv'), 'api,time\r\nCast,3\r\n');
  await writeFile(path.join(profB0, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv'), 'op,du\r\nB0,22\r\n');
  await writeFile(path.join(profB1, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv'), 'op,du\r\nB1,33\r\n');
  var hostA = path.join(srcDir, 'traceA.csv');
  await writeFile(hostA, 'ts,pid,cpu\r\n1,10,0\r\n');

  Object.keys(store._mem).forEach(function (k) { delete store._mem[k]; });
  basePA = globalThis.PA = { store: store };
  basePA.group = {
    get: async function (id) { return groups.get(id) || null; },
    list: async function () {
      return Array.from(groups.values()).map(function (g) {
        return { id: g.id, name: g.name, createdAt: g.createdAt };
      });
    }
  };
  rootHandle = makeDirHandle(rootDir, 'root', rootPerm);

  var init = await localRoot.init();
  ok(init.status === 'unsupported', '无 showDirectoryPicker 时初始化返回 unsupported');

  addGroup('g-alpha1', '组阿尔法', {
    profiling: 'dsA', host: 'traceA.csv',
    scheduler: { plot: 'plotA.html', pdMode: 'colocated' }
  });
  addGroup('g-beta2', '同名组', {
    profiling: 'dsB', scheduler: { log: 'serveB.log', pdMode: 'disagg' }
  });
  await putDataset('dsA', '模型甲', 'whole', [{ key: 'w0', dir: 'rankA' }],
    { root: makeDirHandle(profADir, 'rankA', profilePerm), byKey: { w0: makeDirHandle(profADir, 'rankA', profilePerm) } });
  await putDataset('dsB', '模型乙', 'run', [
    { key: 'r0', dir: 'rank0' }, { key: 'r1', dir: 'rank1' }
  ], {
    root: makeDirHandle(srcDir, 'sources', profilePerm),
    byKey: {
      r0: makeDirHandle(profB0, 'rank0', profilePerm),
      r1: makeDirHandle(profB1, 'rank1', profilePerm)
    }
  });
  await store.kvSet('pa:g:g-alpha1:raw:host', makeFileHandle(hostA, 'traceA.csv', hostPerm));
  await store.kvSet('pa:g:g-alpha1:raw:sched:plot', new File(['plot-a'], 'plotA.html', { lastModified: 11 }));
  await store.kvSet('pa:g:g-beta2:raw:sched:log', new File(['log-b'], 'serveB.log', { lastModified: 22 }));

  ok(localRoot.statusOf('g-alpha1').status === 'unsupported', '未授权根时组状态 unsupported');
  globalThis.showDirectoryPicker = async function () { return rootHandle; };
  var authorized = await localRoot.authorize({ choose: true });
  ok(authorized.status === 'ready', '选择数据根后进入 ready');
  ok(fs.existsSync(path.join(rootDir, '.pae-mcp-root.json')), '授权根内写入标记文件');
  var marker = JSON.parse(fs.readFileSync(path.join(rootDir, '.pae-mcp-root.json'), 'utf8'));
  ok(typeof marker.root_id === 'string' && marker.root_id.length > 0, '根标记包含稳定 root_id');
  ok(localRoot.rootInfo().root_id === marker.root_id, 'rootInfo 暴露 root_id');
  ok(JSON.stringify(localRoot.statusOf('g-alpha1')).indexOf(rootDir) < 0, '组状态不泄露绝对路径');

  var stA = localRoot.statusOf('g-alpha1');
  var stB = localRoot.statusOf('g-beta2');
  ok(stA.status === 'ready' && stA.registered === true, '组 A 登记 ready/registered');
  ok(stB.status === 'ready' && stB.registered === true, '组 B 登记 ready/registered');
  ok(stA.local_group === 'g-alpha1' && stB.local_group === 'g-beta2', '组状态带稳定本地组 id');
  ok(stA.root_id === stB.root_id && stA.root_id === marker.root_id, '两个组共享同一 root_id');

  var mA = readManifest('g-alpha1');
  var mB = readManifest('g-beta2');
  ok(mA.web_group_id === 'g-alpha1' && mB.web_group_id === 'g-beta2', '清单以稳定组 id 关联网页组');
  ok(mA.name === '组阿尔法' && mB.name === '同名组', '清单名称区分两组');
  var rawA = JSON.stringify(mA);
  ok(rawA.indexOf(rootDir) < 0 && rawA.indexOf(tempDir) < 0, '清单不写绝对路径');
  function insideRel(rel) {
    return typeof rel === 'string' && rel.length > 0 && rel[0] !== '/' && rel[0] !== '\\'
      && rel.indexOf('..') < 0 && !/^[A-Za-z]:/.test(rel);
  }
  ok(insideRel(mA.profiling && mA.profiling.path), 'Profiling 清单使用组内相对路径');
  ok(insideRel(mA.host && mA.host.path), 'Host 清单使用组内相对路径');
  ok(insideRel(mA.serviceLog && mA.serviceLog.plot && mA.serviceLog.plot.path), '调度 plot 使用组内相对路径');
  ok(insideRel(mB.serviceLog && mB.serviceLog.log && mB.serviceLog.log.path), '调度 log 使用组内相对路径');
  ok(fs.existsSync(path.join(rootDir, 'g-alpha1', mA.profiling.path, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv')),
    'whole Profiling CSV 复制到根内');
  ok(fs.existsSync(path.join(rootDir, 'g-alpha1', mA.profiling.path, 'ASCEND_PROFILER_OUTPUT', 'api_statistic.csv')),
    'Profiling Host API CSV 一并复制');
  ok(fs.existsSync(path.join(rootDir, 'g-beta2', mB.profiling.path, 'rank0', 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv')),
    'run Profiling 保留 rank0 目录');
  ok(fs.existsSync(path.join(rootDir, 'g-beta2', mB.profiling.path, 'rank1', 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv')),
    'run Profiling 保留 rank1 目录');
  var aHost = path.join(rootDir, 'g-alpha1', mA.host.path);
  ok(fs.existsSync(aHost), 'Host 原始文件已复制到根内');
  ok(fs.readFileSync(path.join(rootDir, 'g-alpha1', mA.serviceLog.plot.path), 'utf8') === 'plot-a', '调度 plot 内容正确');
  ok(fs.readFileSync(path.join(rootDir, 'g-beta2', mB.serviceLog.log.path), 'utf8') === 'log-b', '调度 log 内容正确');
  ok(mA.serviceLog.pdMode === 'colocated' && mB.serviceLog.pdMode === 'disagg', '调度 pdMode 保留');
  ok(fs.existsSync(path.join(profADir, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv')), '源 Profiling 文件未被移动');

  var versionA1 = versionDirs('g-alpha1').sort().join(',');
  setMember('g-alpha1', { name: undefined });
  groups.get('g-alpha1').name = '重命名后的甲组';
  var afterRename = await localRoot.syncGroup('g-alpha1');
  ok(afterRename.status === 'ready', '重命名后仍 ready');
  var mA2 = readManifest('g-alpha1');
  ok(mA2.name === '重命名后的甲组', '重命名同步清单 name');
  ok(mA2.web_group_id === 'g-alpha1', '重命名不改变稳定组 id');
  ok(versionDirs('g-alpha1').sort().join(',') === versionA1, '签名未变时复用数据版本目录');

  setMember('g-alpha1', { host: null, scheduler: { plot: null } });
  await store.kvDel('pa:g:g-alpha1:raw:host');
  await store.kvDel('pa:g:g-alpha1:raw:sched:plot');
  var afterRemoveHost = await localRoot.syncGroup('g-alpha1');
  ok(afterRemoveHost.status === 'ready', '移除 Host/plot 后仍 ready');
  var mA3 = readManifest('g-alpha1');
  ok(!mA3.host && !(mA3.serviceLog && mA3.serviceLog.plot), '移除数据源后清单同步删除对应项');
  ok(mA3.profiling && mA3.profiling.path, '移除其他源不影响 Profiling');
  ok(fs.existsSync(hostA), '移除挂载不删除 Host 原始文件');

  var concurrent = await Promise.all([localRoot.syncGroup('g-alpha1'), localRoot.syncGroup('g-beta2')]);
  ok(concurrent.every(function (s) { return s.status === 'ready'; }), '并发同步两个组均 ready');
  ok(readManifest('g-alpha1').web_group_id !== readManifest('g-beta2').web_group_id, '并发同步不串组');

  rootPerm.state = 'prompt';
  await localRoot.refreshPermission();
  ok(localRoot.rootInfo().status === 'needs_auth', '根权限被撤销后 rootInfo 为 needs_auth');
  ok(localRoot.statusOf('g-alpha1').status === 'needs_auth', '根权限撤销后组降级 needs_auth');
  ok(localRoot.statusOf('g-alpha1').registered === false, '根权限撤销后 registered=false');
  await localRoot.authorize();
  ok(localRoot.rootInfo().status === 'ready', '重新授权根后恢复 ready');
  ok(localRoot.statusOf('g-alpha1').status === 'ready', '重新授权后组重新登记 ready');

  profilePerm.state = 'prompt';
  var waitAuth = await localRoot.syncGroup('g-alpha1');
  ok(waitAuth.status === 'needs_auth' && waitAuth.registered === false, 'Profiling 源无授权时 needs_auth');
  await localRoot.authorize();
  ok(localRoot.statusOf('g-alpha1').status === 'ready', '补授权后 Profiling 组恢复 ready');
  ok(profilePerm.state === 'granted', '补授权请求了源目录权限');

  var groupsBeforeFailure = groups.get('g-alpha1').members;
  ok(groupsBeforeFailure.profiling === 'dsA', '源仍保留');
  var manifestBeforeFailure = fs.readFileSync(path.join(rootDir, 'g-alpha1', 'pae-group.json'), 'utf8');
  var target = path.join(profADir, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv');
  await writeFile(target, 'op,du\r\nA,99\r\n');
  await putDataset('dsA', '模型甲', 'whole', [{ key: 'w0', dir: 'rankA' }],
    { root: makeDirHandle(profADir, 'rankA', profilePerm), byKey: { w0: makeDirHandle(profADir, 'rankA', profilePerm) } });
  rootPerm.failWrite = 'kernel_details.csv';
  var failed = await localRoot.syncGroup('g-alpha1');
  ok(failed.status === 'failed' && failed.registered === false, '复制中断时组状态 failed/registered=false');
  ok(fs.readFileSync(path.join(rootDir, 'g-alpha1', 'pae-group.json'), 'utf8') === manifestBeforeFailure,
    '复制失败保留旧清单');
  rootPerm.failWrite = null;
  var retried = await localRoot.syncGroup('g-alpha1');
  ok(retried.status === 'ready', '清除故障后重试恢复 ready');

  addGroup('g-legacy3', '遗留组', { host: 'legacy.csv' });
  var legacy = await localRoot.syncGroup('g-legacy3');
  ok(legacy.status === 'needs_source' && legacy.registered === false, '缺少原始文件的老组标记 needs_source');

  addGroup('g-remove4', '待删除组', { scheduler: { plot: 'x.html' } });
  await store.kvSet('pa:g:g-remove4:raw:sched:plot', new File(['x'], 'x.html', { lastModified: 1 }));
  await localRoot.syncGroup('g-remove4');
  groups.delete('g-remove4');
  rootPerm.state = 'prompt';
  await localRoot.removeGroup('g-remove4');
  ok(fs.existsSync(path.join(rootDir, 'g-remove4')), '根不可用时删除组暂挂清理');
  rootPerm.state = 'granted';
  await localRoot.authorize();
  ok(!fs.existsSync(path.join(rootDir, 'g-remove4')), '根授权后补删待清理组目录');
  ok(fs.existsSync(profADir), '删除组不影响源目录');

  var nextRootDir = path.join(tempDir, 'next-root');
  await fsp.mkdir(nextRootDir);
  globalThis.showDirectoryPicker = async function () { return makeDirHandle(nextRootDir, 'next-root', rootPerm); };
  var listGroups = basePA.group.list;
  basePA.group.list = async function () {
    var switching = localRoot.statusOf('g-alpha1');
    ok(switching.root_id !== marker.root_id && !switching.registered,
      '新根完成组登记前不报告旧根的 ready 状态');
    return listGroups();
  };
  var nextRoot = await localRoot.authorize({ choose: true });
  basePA.group.list = listGroups;
  ok(nextRoot.root_id !== marker.root_id && localRoot.statusOf('g-alpha1').registered
    && fs.existsSync(path.join(nextRootDir, 'g-alpha1', 'pae-group.json')), '新根完成重新登记后才标记 ready');

  var badRootDir = path.join(tempDir, 'bad-root');
  await fsp.mkdir(badRootDir, { recursive: true });
  await fsp.writeFile(path.join(badRootDir, '.pae-mcp-root.json'), '{bad');
  globalThis.showDirectoryPicker = async function () { return makeDirHandle(badRootDir, 'bad-root', perm('granted')); };
  var bad = await localRoot.authorize({ choose: true });
  ok(bad.status === 'failed', '非法根标记拒绝授权');
  ok(fs.readFileSync(path.join(badRootDir, '.pae-mcp-root.json'), 'utf8') === '{bad', '非法根标记不被覆盖');
}

main().then(function () {
  console.log(fail ? ('FAIL ' + fail + '  pass ' + pass) : ('ok  ' + pass + ' pass'));
  localRoot.stop().then(function () {
    fs.rmSync(tempDir, { recursive: true, force: true });
    process.exit(fail ? 1 : 0);
  }, function () {
    fs.rmSync(tempDir, { recursive: true, force: true });
    process.exit(1);
  });
}).catch(function (err) {
  console.error(err);
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(1);
});

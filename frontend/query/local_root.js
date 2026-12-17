(function (root, factory) {
  var api = factory(root);
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  else {
    root.PA = root.PA || {};
    root.PA.localRoot = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function (root) {
  'use strict';

  var ROOT_KEY = 'pa:mcp:root-handle';
  var PENDING_KEY = 'pa:mcp:pending-removals';
  var MARKER_NAME = '.pae-mcp-root.json';
  var MANIFEST_NAME = 'pae-group.json';
  var GROUP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var SLOTS = ['log', 'logP', 'logD', 'plot', 'stats'];
  var PERM_READ = { mode: 'read' };
  var PERM_RW = { mode: 'readwrite' };

  var state = {
    inited: false,
    rootHandle: null,
    rootStatus: null,
    rootId: null,
    rootName: '',
    rootError: null,
    groups: Object.create(null)
  };
  var queue = Promise.resolve();
  var inFlight = null;
  var watcher = null;

  function storeApi() {
    return root.PA && root.PA.store ? root.PA.store : null;
  }

  function groupApi() {
    return root.PA && root.PA.group ? root.PA.group : null;
  }

  function fail(code, message) {
    var err = new Error(message);
    err.code = code;
    err.userMessage = message;
    return err;
  }

  function wrapError(error) {
    if (error && error.userMessage) return error;
    if (error && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
      return fail('needs_auth', '本机数据授权不足，请在网页重新授权或重新选择数据源');
    }
    if (error && error.name === 'NotFoundError') {
      return fail('needs_source', '本地数据源文件缺失，请在网页重新选择数据源');
    }
    if (error && error.name === 'QuotaExceededError') {
      return fail('failed', '本机数据根空间不足，无法完成登记');
    }
    if (error && (error.name === 'NoModificationAllowedError' || error.name === 'InvalidModificationError')) {
      return fail('failed', '本机数据根不可写入，请重新授权或更换数据根');
    }
    return fail('failed', '本地数据登记失败，请重试');
  }

  function isNotFound(error) {
    return Boolean(error && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError'));
  }

  function messageOf(error) {
    return wrapError(error).userMessage;
  }

  function statusFromError(error) {
    var wrapped = wrapError(error);
    if (wrapped.code === 'needs_auth' || wrapped.code === 'needs_source') return wrapped.code;
    return 'failed';
  }

  function randomToken() {
    if (root.crypto && typeof root.crypto.randomUUID === 'function') {
      return root.crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function newRootId() {
    if (root.crypto && typeof root.crypto.randomUUID === 'function') {
      return root.crypto.randomUUID();
    }
    return 'root-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function cleanLabel(text, fallback) {
    var out = String(text == null ? '' : text).replace(/[\u0000-\u001f]/g, ' ').trim();
    return out ? out.slice(0, 120) : fallback;
  }

  function safeSegment(text, fallback) {
    var out = String(text == null ? '' : text).replace(/[\\/]+/g, '_').replace(/[\u0000-\u001f]/g, '').trim();
    if (!out || out === '.' || out === '..') out = fallback;
    return out.slice(0, 80);
  }

  function safeFileName(text, fallback) {
    var out = String(text == null ? '' : text).split(/[\\/]/).pop().replace(/[\u0000-\u001f]/g, '').trim();
    if (!out || out === '.' || out === '..') out = fallback;
    return out.slice(0, 120);
  }

  function permissionOf(handle, modeOptions, request) {
    if (!handle || typeof handle.queryPermission !== 'function') return Promise.resolve('granted');
    var query;
    try {
      query = Promise.resolve(handle.queryPermission(modeOptions));
    } catch (error) {
      return Promise.resolve('denied');
    }
    return query.catch(function () { return 'denied'; }).then(function (current) {
      if (current === 'granted' || !request || typeof handle.requestPermission !== 'function') {
        return current;
      }
      try {
        return Promise.resolve(handle.requestPermission(modeOptions)).catch(function () { return 'denied'; });
      } catch (error) {
        return 'denied';
      }
    });
  }

  function readTextFile(dirHandle, name) {
    return Promise.resolve(dirHandle.getFileHandle(name)).then(function (fh) {
      return fh.getFile();
    }).then(function (file) {
      return file.text();
    });
  }

  function writeTextFile(dirHandle, name, text) {
    return Promise.resolve(dirHandle.getFileHandle(name, { create: true })).then(function (fh) {
      return fh.createWritable();
    }).then(function (writable) {
      return Promise.resolve(writable.write(text)).then(function () {
        return writable.close();
      }).catch(function (error) {
        return Promise.resolve().then(function () { return writable.abort(); }).catch(function () { return null; })
          .then(function () { throw error; });
      });
    });
  }

  function ensureMarker(rootHandle) {
    return Promise.resolve(rootHandle.getFileHandle(MARKER_NAME)).then(function (fh) {
      return fh.getFile();
    }).then(function (file) {
      return file.text().then(function (text) {
        if (text.length > 4096) {
          throw fail('invalid_root_marker', '数据根标记文件过大，请选择其他目录或修复该标记');
        }
        var data;
        try { data = JSON.parse(text); } catch (error) {
          throw fail('invalid_root_marker', '数据根标记文件无法解析，为避免破坏已有文件已停止，请选择其他目录或修复该标记');
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)
            || typeof data.root_id !== 'string' || !data.root_id.trim()) {
          throw fail('invalid_root_marker', '数据根标记缺少 root_id，请选择其他目录或修复该标记');
        }
        return {
          version: Number(data.version) || 1,
          root_id: data.root_id.trim(),
          name: typeof data.name === 'string' ? data.name : ''
        };
      });
    }, function (error) {
      if (!isNotFound(error)) throw wrapError(error);
      var marker = {
        version: 1,
        root_id: newRootId(),
        name: rootHandle.name || 'data-root',
        created_at: new Date().toISOString()
      };
      return writeTextFile(rootHandle, MARKER_NAME, JSON.stringify(marker, null, 2) + '\n').then(function () {
        return marker;
      }, function (writeError) {
        throw wrapError(writeError);
      });
    });
  }

  function emit() {
    try {
      if (root && typeof root.dispatchEvent === 'function' && typeof root.CustomEvent === 'function') {
        root.dispatchEvent(new root.CustomEvent('pae-local-root-change'));
      }
    } catch (error) { /* 监听者异常不影响登记 */ }
  }

  function rootStatusFor() {
    if (state.rootStatus) return state.rootStatus;
    if (state.rootHandle) return 'needs_auth';
    return typeof root.showDirectoryPicker === 'function' ? 'needs_root' : 'unsupported';
  }

  function rootInfo() {
    return {
      status: rootStatusFor(),
      root_id: state.rootId || null,
      root_name: state.rootName || '',
      error: state.rootError || null
    };
  }

  function groupState(gid, status, error) {
    var next = {
      status: status,
      registered: status === 'ready',
      local_group: gid,
      root_id: state.rootId || null,
      root_name: state.rootName || '',
      error: status === 'ready' ? null : (error || null)
    };
    state.groups[gid] = next;
    return next;
  }

  function statusOf(gid) {
    var status = rootStatusFor();
    if (status !== 'ready') {
      return {
        status: status,
        registered: false,
        local_group: gid,
        root_id: state.rootId || null,
        root_name: state.rootName || '',
        error: state.rootError || null
      };
    }
    var current = state.groups[gid];
    if (current) {
      return {
        status: current.status,
        registered: current.registered,
        local_group: gid,
        root_id: state.rootId || null,
        root_name: state.rootName || '',
        error: current.error
      };
    }
    return {
      status: 'registering',
      registered: false,
      local_group: gid,
      root_id: state.rootId || null,
      root_name: state.rootName || '',
      error: null
    };
  }

  function runExclusive(task) {
    function execute() { return Promise.resolve().then(task); }
    var nav = root.navigator;
    if (nav && nav.locks && typeof nav.locks.request === 'function') {
      return nav.locks.request('pae-mcp-local-root', execute);
    }
    var next = queue.then(execute, execute);
    queue = next.then(function () { return null; }, function () { return null; });
    return next;
  }

  function rawHostKey(gid) { return 'pa:g:' + gid + ':raw:host'; }
  function rawSchedKey(gid, slot) { return 'pa:g:' + gid + ':raw:sched:' + slot; }

  function hasFileSource(rec) {
    var members = rec && rec.members ? rec.members : {};
    if (members.profiling || members.host) return true;
    var scheduler = members.scheduler;
    if (!scheduler || typeof scheduler !== 'object') return false;
    for (var i = 0; i < SLOTS.length; i++) {
      if (scheduler[SLOTS[i]]) return true;
    }
    return false;
  }

  function ensureReadable(handle, label) {
    return permissionOf(handle, PERM_READ, false).then(function (value) {
      if (value !== 'granted') {
        throw fail('needs_auth', '数据源“' + label + '”需要重新授权，请在网页选择数据根或重新选择该数据源');
      }
      return handle;
    });
  }

  function materializeRaw(raw, label) {
    if (!raw) {
      throw fail('needs_source', '数据组缺少“' + label + '”的原始文件，请在网页中重新选择该数据源');
    }
    if (typeof raw.getFile === 'function') {
      return ensureReadable(raw, label).then(function (handle) {
        return handle.getFile();
      }).catch(function (error) {
        throw wrapError(error);
      });
    }
    if (typeof raw.arrayBuffer === 'function') return Promise.resolve(raw);
    throw fail('needs_source', '数据组缺少“' + label + '”的原始文件，请在网页中重新选择该数据源');
  }

  function collectProfiling(rec, gid, plan, parts) {
    var store = storeApi();
    var dsId = rec.members.profiling;
    var dataset = null;
    var handles = null;
    return Promise.resolve(store.getRecord(dsId)).then(function (record) {
      dataset = record;
      if (!dataset) throw fail('needs_source', 'Profiling 数据集记录缺失，请在网页中重新导入 Profiling');
      return store.getHandles(dsId);
    }).then(function (value) {
      handles = value;
      if (!handles || !handles.byKey) {
        throw fail('needs_source', 'Profiling 数据组缺少本机目录句柄，请在网页中重新选择 Profiling 目录');
      }
      var ranks = Array.isArray(dataset.ranks) ? dataset.ranks : [];
      if (!ranks.length) throw fail('needs_source', 'Profiling 数据集缺少 rank 记录');
      var meta = store.getMeta ? store.getMeta(dsId) : Promise.resolve(null);
      return Promise.resolve(meta).then(function (info) {
        plan.profilingName = cleanLabel(info && info.name, 'Profiling');
        parts.push('p|' + dsId + '|' + (dataset.form || '') + '|' + (handles.root && handles.root.name || ''));
        var usedRankDirs = Object.create(null);
        var chain = Promise.resolve();
        ranks.forEach(function (rank, index) {
          chain = chain.then(function () {
            var handle = handles.byKey[rank.key];
            if (!handle) {
              throw fail('needs_source', 'Profiling 数据组缺少 rank 目录句柄，请在网页中重新选择 Profiling 目录');
            }
            return ensureReadable(handle, plan.profilingName).then(function () {
              return handle.getDirectoryHandle('ASCEND_PROFILER_OUTPUT');
            }).then(function (ascend) {
              var names = [];
              var walk = ascend.values();
              function next() {
                return walk.next().then(function (step) {
                  if (step.done) return names;
                  var entry = step.value;
                  if (entry && entry.kind === 'file' && typeof entry.name === 'string') names.push(entry.name);
                  return next();
                });
              }
              return next().then(function () {
                var kernels = names.filter(function (name) { return /^kernel_detail.*\.csv$/i.test(name); });
                if (!kernels.length) {
                  throw fail('needs_source', 'Profiling 数据缺少 kernel_detail*.csv，请在网页中重新选择 Profiling 目录');
                }
                var apis = names.filter(function (name) { return /^api_statistic.*\.csv$/i.test(name); });
                var fileFingerprints = [];
                var metadataChain = Promise.resolve();
                kernels.concat(apis).forEach(function (name) {
                  metadataChain = metadataChain.then(function () {
                    return ascend.getFileHandle(name).then(function (fileHandle) {
                      return fileHandle.getFile();
                    }).then(function (file) {
                      fileFingerprints.push(name + ':' + file.size + ':' + file.lastModified);
                    });
                  });
                });
                return metadataChain.then(function () {
                  var rankDir = safeSegment(rank.dir || rank.key || ('rank' + (index + 1)), 'rank' + (index + 1));
                  if (usedRankDirs[rankDir]) rankDir = rankDir + '-' + safeSegment(rank.key || String(index), 'r');
                  usedRankDirs[rankDir] = true;
                  var base = dataset.form === 'run' ? ['profiling', rankDir] : ['profiling'];
                  var dirs = base.concat(['ASCEND_PROFILER_OUTPUT']);
                  kernels.concat(apis).forEach(function (name) {
                    plan.entries.push({ dirs: dirs, name: name, dirHandle: ascend });
                  });
                  parts.push('r|' + rank.key + '|' + (rank.dir || '') + '|' + (handle.name || '') + '|'
                    + fileFingerprints.join(','));
                });
              });
            });
          });
        });
        return chain;
      });
    }).catch(function (error) {
      throw wrapError(error);
    });
  }

  function collectPlan(rec, gid) {
    var members = rec.members || {};
    var plan = {
      signature: '',
      entries: [],
      profilingName: null,
      host: null,
      serviceLog: { slots: {}, pdMode: null }
    };
    var parts = [];
    var chain = Promise.resolve();
    if (members.profiling) {
      chain = chain.then(function () { return collectProfiling(rec, gid, plan, parts); });
    }
    if (members.host) {
      chain = chain.then(function () {
        var label = cleanLabel(members.host, 'Host trace');
        return Promise.resolve(storeApi().kvGet(rawHostKey(gid))).then(function (raw) {
          return materializeRaw(raw, label);
        }).then(function (file) {
          var fileName = safeFileName(file.name || members.host, 'host-trace');
          plan.host = { fileName: fileName, label: label };
          plan.entries.push({ dirs: ['host'], name: fileName, file: file });
          parts.push('h|' + fileName + '|' + file.size + '|' + file.lastModified);
        }).catch(function (error) {
          throw wrapError(error);
        });
      });
    }
    if (members.scheduler && typeof members.scheduler === 'object') {
      chain = chain.then(function () {
        var scheduler = members.scheduler;
        var used = false;
        var step = Promise.resolve();
        SLOTS.forEach(function (slot) {
          if (!scheduler[slot]) return;
          step = step.then(function () {
            var label = cleanLabel(scheduler[slot], '调度数据');
            return Promise.resolve(storeApi().kvGet(rawSchedKey(gid, slot))).then(function (raw) {
              return materializeRaw(raw, label);
            }).then(function (file) {
              var fileName = safeFileName(file.name || scheduler[slot], slot);
              plan.serviceLog.slots[slot] = { fileName: fileName, label: label };
              plan.entries.push({ dirs: ['service-log', slot], name: fileName, file: file });
              parts.push('s|' + slot + '|' + fileName + '|' + file.size + '|' + file.lastModified);
              used = true;
            }).catch(function (error) {
              throw wrapError(error);
            });
          });
        });
        return step.then(function () {
          if (used) {
            plan.serviceLog.pdMode = scheduler.pdMode === 'disagg' ? 'disagg' : 'colocated';
            parts.push('pd|' + plan.serviceLog.pdMode);
          }
        });
      });
    }
    return chain.then(function () {
      if (!plan.entries.length) {
        throw fail('needs_source', '数据组缺少可登记的本机数据源');
      }
      plan.signature = parts.join('||');
      return plan;
    }).catch(function (error) {
      throw wrapError(error);
    });
  }

  function readManifestSafe(groupDir) {
    return Promise.resolve(groupDir.getFileHandle(MANIFEST_NAME)).then(function (fh) {
      return fh.getFile();
    }).then(function (file) {
      return file.text();
    }).then(function (text) {
      if (text.length > 256 * 1024) return null;
      var data = JSON.parse(text);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
      return data;
    }).catch(function () {
      return null;
    });
  }

  function directoryExists(dirHandle, name) {
    return Promise.resolve(dirHandle.getDirectoryHandle(name)).then(function () { return true; }, function () { return false; });
  }

  function copyPlan(versionDir, plan) {
    var chain = Promise.resolve();
    plan.entries.forEach(function (entry) {
      chain = chain.then(function () {
        var dir = Promise.resolve(versionDir);
        entry.dirs.forEach(function (part) {
          dir = dir.then(function (handle) {
            return handle.getDirectoryHandle(part, { create: true });
          });
        });
        return dir.then(function (handle) {
          return handle.getFileHandle(entry.name, { create: true }).then(function (fh) {
            return fh.createWritable();
          }).then(function (writable) {
            var filePromise = entry.file ? Promise.resolve(entry.file)
              : Promise.resolve(entry.dirHandle.getFileHandle(entry.name)).then(function (fh) { return fh.getFile(); });
            return filePromise.then(function (file) {
              return writable.write(file);
            }).then(function () {
              return writable.close();
            }).catch(function (error) {
              return Promise.resolve().then(function () { return writable.abort(); }).catch(function () { return null; })
                .then(function () { throw error; });
            });
          });
        });
      });
    });
    return chain.catch(function (error) {
      throw wrapError(error);
    });
  }

  function cleanupVersions(groupDir, keepVersion) {
    return Promise.resolve().then(function () {
      return groupDir.values();
    }).then(function (entries) {
      var chain = Promise.resolve();
      function step() {
        return entries.next().then(function (item) {
          if (item.done) return null;
          var entry = item.value;
          if (entry && entry.kind === 'directory' && /^src-/.test(entry.name)
              && entry.name !== 'src-' + keepVersion) {
            chain = chain.then(function () {
              return groupDir.removeEntry(entry.name, { recursive: true }).catch(function () { return null; });
            });
          }
          return step();
        });
      }
      return step().then(function () { return chain; });
    }).catch(function () { return null; });
  }

  function buildManifest(rec, plan, version, signature) {
    var manifest = {
      version: 1,
      name: cleanLabel(rec.name, rec.id),
      description: '由 PAE 网页工作台自动登记',
      web_group_id: rec.id,
      _sync: {
        version: version,
        signature: signature,
        updated_at: new Date().toISOString()
      }
    };
    var base = 'src-' + version;
    if (plan.profilingName) {
      manifest.profiling = { path: base + '/profiling', name: plan.profilingName };
    }
    if (plan.host) {
      manifest.host = { path: base + '/host/' + plan.host.fileName, name: plan.host.label };
    }
    var serviceLog = {};
    SLOTS.forEach(function (slot) {
      var item = plan.serviceLog.slots[slot];
      if (item) serviceLog[slot] = { path: base + '/service-log/' + slot + '/' + item.fileName, name: item.label };
    });
    if (plan.serviceLog.pdMode) serviceLog.pdMode = plan.serviceLog.pdMode;
    if (Object.keys(serviceLog).length) manifest.serviceLog = serviceLog;
    return manifest;
  }

  function addPending(gid) {
    if (!GROUP_RE.test(gid)) return Promise.resolve();
    var store = storeApi();
    if (!store) return Promise.resolve();
    return Promise.resolve(store.kvGet(PENDING_KEY)).then(function (list) {
      list = Array.isArray(list) ? list.slice() : [];
      if (list.indexOf(gid) < 0) list.push(gid);
      return store.kvSet(PENDING_KEY, list);
    }).catch(function () { return null; });
  }

  function processPending() {
    var store = storeApi();
    if (!store || rootStatusFor() !== 'ready') return Promise.resolve();
    return Promise.resolve(store.kvGet(PENDING_KEY)).then(function (list) {
      if (!Array.isArray(list) || !list.length) return null;
      var remain = [];
      var chain = Promise.resolve();
      list.forEach(function (gid) {
        chain = chain.then(function () {
          if (!GROUP_RE.test(gid)) return null;
          return state.rootHandle.removeEntry(gid, { recursive: true }).catch(function (error) {
            if (!isNotFound(error)) remain.push(gid);
          });
        });
      });
      return chain.then(function () {
        return remain.length ? store.kvSet(PENDING_KEY, remain) : store.kvDel(PENDING_KEY);
      });
    }).catch(function () { return null; });
  }

  function removeGroupDir(gid) {
    if (!state.rootHandle || rootStatusFor() !== 'ready') {
      throw fail('needs_auth', '本机数据根需要重新授权');
    }
    return state.rootHandle.removeEntry(gid, { recursive: true }).catch(function (error) {
      if (isNotFound(error)) return null;
      throw wrapError(error);
    });
  }

  function syncGroupInner(gid) {
    if (!GROUP_RE.test(String(gid || ''))) {
      return Promise.resolve(statusOf(gid));
    }
    if (rootStatusFor() !== 'ready') return Promise.resolve(statusOf(gid));
    var group = groupApi();
    var store = storeApi();
    if (!group || typeof group.get !== 'function' || !store) return Promise.resolve(statusOf(gid));
    groupState(gid, 'registering', null);
    emit();
    return Promise.resolve(group.get(gid)).then(function (rec) {
      if (!rec) {
        return removeGroupDir(gid).then(function () {
          delete state.groups[gid];
          emit();
          return statusOf(gid);
        }, function (error) {
          if (error && error.code === 'needs_auth') {
            state.rootStatus = 'needs_auth';
            state.rootError = '本机数据根需要重新授权';
            emit();
            return statusOf(gid);
          }
          return addPending(gid).then(function () {
            groupState(gid, statusFromError(error), messageOf(error));
            emit();
            return statusOf(gid);
          });
        });
      }
      if (!hasFileSource(rec)) {
        return removeGroupDir(gid).then(function () {
          groupState(gid, 'needs_source', null);
          emit();
          return statusOf(gid);
        }, function (error) {
          groupState(gid, statusFromError(error), messageOf(error));
          emit();
          return statusOf(gid);
        });
      }
      return permissionOf(state.rootHandle, PERM_RW, false).then(function (permission) {
        if (permission !== 'granted') {
          state.rootStatus = 'needs_auth';
          state.rootError = '本机数据根需要重新授权';
          emit();
          return statusOf(gid);
        }
        return collectPlan(rec, gid).then(function (plan) {
          return Promise.resolve(state.rootHandle.getDirectoryHandle(gid, { create: true })).then(function (groupDir) {
            return readManifestSafe(groupDir).then(function (previous) {
              var version = null;
              var reuse = false;
              if (previous && previous._sync && previous._sync.signature === plan.signature
                  && previous._sync.version) {
                version = String(previous._sync.version);
                return directoryExists(groupDir, 'src-' + version).then(function (exists) {
                  reuse = exists;
                  return { groupDir: groupDir, version: reuse ? version : null, reuse: reuse };
                });
              }
              return { groupDir: groupDir, version: null, reuse: false };
            });
          }).then(function (found) {
            var groupDir = found.groupDir;
            if (found.reuse) {
              var reusedManifest = buildManifest(rec, plan, found.version, plan.signature);
              return writeTextFile(groupDir, MANIFEST_NAME, JSON.stringify(reusedManifest, null, 2) + '\n')
                .then(function () {
                  return cleanupVersions(groupDir, found.version);
                });
            }
            var version = randomToken();
            var versionDir = null;
            return Promise.resolve(groupDir.getDirectoryHandle('src-' + version, { create: true })).then(function (dir) {
              versionDir = dir;
              return copyPlan(versionDir, plan);
            }).then(function () {
              var manifest = buildManifest(rec, plan, version, plan.signature);
              return writeTextFile(groupDir, MANIFEST_NAME, JSON.stringify(manifest, null, 2) + '\n');
            }).then(function () {
              return cleanupVersions(groupDir, version);
            }).catch(function (error) {
              var cleanup = versionDir
                ? Promise.resolve(groupDir.removeEntry('src-' + version, { recursive: true })).catch(function () { return null; })
                : Promise.resolve();
              return cleanup.then(function () { throw wrapError(error); });
            });
          });
        });
      }).then(function () {
        groupState(gid, 'ready', null);
        emit();
        return statusOf(gid);
      }).catch(function (error) {
        var wrapped = wrapError(error);
        if (wrapped.code === 'needs_auth') {
          state.rootStatus = 'needs_auth';
          state.rootError = wrapped.userMessage;
        }
        groupState(gid, statusFromError(wrapped), wrapped.userMessage);
        emit();
        return statusOf(gid);
      });
    }).catch(function (error) {
      var wrapped = wrapError(error);
      groupState(gid, statusFromError(wrapped), wrapped.userMessage);
      emit();
      return statusOf(gid);
    });
  }

  function syncGroup(gid) {
    return runExclusive(function () { return syncGroupInner(gid); });
  }

  function syncAll() {
    if (rootStatusFor() !== 'ready') return Promise.resolve([]);
    return processPending().then(function () {
      var group = groupApi();
      if (!group || typeof group.list !== 'function') return [];
      return Promise.resolve(group.list()).then(function (list) {
        var results = [];
        var chain = Promise.resolve();
        (list || []).forEach(function (item) {
          chain = chain.then(function () {
            return syncGroup(item.id).then(function (groupStateResult) {
              results.push(groupStateResult);
            });
          });
        });
        return chain.then(function () { return results; });
      }, function () { return []; });
    });
  }

  function removeGroup(gid) {
    if (!GROUP_RE.test(String(gid || ''))) return Promise.resolve();
    delete state.groups[gid];
    if (rootStatusFor() !== 'ready') {
      return (state.rootHandle ? addPending(gid) : Promise.resolve()).then(function () { emit(); });
    }
    return runExclusive(function () {
      return state.rootHandle.removeEntry(gid, { recursive: true }).catch(function (error) {
        if (isNotFound(error)) return null;
        var wrapped = wrapError(error);
        if (wrapped.code === 'needs_auth') {
          state.rootStatus = 'needs_auth';
          state.rootError = wrapped.userMessage;
        }
        return addPending(gid);
      }).then(function () { emit(); });
    });
  }

  function requestSourcePermissions() {
    var group = groupApi();
    var store = storeApi();
    if (!group || !store || typeof group.list !== 'function') return Promise.resolve();
    var seen = [];
    function ask(handle) {
      if (!handle || typeof handle.queryPermission !== 'function' || seen.indexOf(handle) >= 0) {
        return Promise.resolve();
      }
      seen.push(handle);
      return permissionOf(handle, PERM_READ, true).then(function () { return null; }, function () { return null; });
    }
    return Promise.resolve(group.list()).then(function (list) {
      var chain = Promise.resolve();
      (list || []).forEach(function (item) {
        chain = chain.then(function () {
          return Promise.resolve(group.get(item.id)).then(function (rec) {
            if (!rec || !rec.members) return null;
            var members = rec.members;
            var sub = Promise.resolve();
            if (members.profiling) {
              sub = sub.then(function () {
                return Promise.resolve(store.getHandles(members.profiling)).then(function (handles) {
                  if (!handles) return null;
                  return ask(handles.root).then(function () {
                    return Promise.all(Object.keys(handles.byKey || {}).map(function (key) {
                      return ask(handles.byKey[key]);
                    })).then(function () { return null; });
                  });
                });
              });
            }
            if (members.host) {
              sub = sub.then(function () {
                return Promise.resolve(store.kvGet(rawHostKey(item.id))).then(ask);
              });
            }
            if (members.scheduler && typeof members.scheduler === 'object') {
              SLOTS.forEach(function (slot) {
                if (!members.scheduler[slot]) return;
                sub = sub.then(function () {
                  return Promise.resolve(store.kvGet(rawSchedKey(item.id, slot))).then(ask);
                });
              });
            }
            return sub;
          });
        }).catch(function () { return null; });
      });
      return chain;
    }).catch(function () { return null; });
  }

  function startWatcher() {
    if (watcher || !root.document || typeof root.setInterval !== 'function') return;
    watcher = root.setInterval(function () {
      refreshPermission().catch(function () { return null; });
    }, 2500);
  }

  function doInit() {
    var store = storeApi();
    return Promise.resolve(store ? store.kvGet(ROOT_KEY) : null).catch(function () { return null; }).then(function (saved) {
      if (saved && !state.rootHandle) state.rootHandle = saved;
      state.inited = true;
      if (!state.rootHandle) {
        state.rootStatus = typeof root.showDirectoryPicker === 'function' ? 'needs_root' : 'unsupported';
        state.rootError = null;
        emit();
        startWatcher();
        return rootInfo();
      }
      return permissionOf(state.rootHandle, PERM_RW, false).then(function (permission) {
        if (permission !== 'granted') {
          state.rootStatus = 'needs_auth';
          state.rootError = '本机数据根需要重新授权，请在网页点击授权';
          emit();
          startWatcher();
          return rootInfo();
        }
        return ensureMarker(state.rootHandle).then(function (marker) {
          state.rootId = marker.root_id;
          state.rootName = marker.name || state.rootHandle.name || '';
          state.rootStatus = 'ready';
          state.rootError = null;
          startWatcher();
          emit();
        }, function (error) {
          state.rootStatus = 'failed';
          state.rootError = messageOf(error);
          emit();
        }).then(function () {
          if (rootStatusFor() !== 'ready') return rootInfo();
          return syncAll().then(function () { return rootInfo(); });
        });
      });
    });
  }

  function init() {
    if (state.inited) return Promise.resolve(rootInfo());
    if (inFlight) return inFlight;
    inFlight = doInit().then(function (value) { inFlight = null; return value; },
      function (error) { inFlight = null; throw error; });
    return inFlight;
  }

  function doAuthorize(options) {
    var choose = Boolean(options && options.choose);
    var target = state.rootHandle;
    var picked = false;
    var step = Promise.resolve();
    if (!target || choose) {
      if (typeof root.showDirectoryPicker !== 'function') {
        state.rootStatus = 'unsupported';
        state.rootError = '当前浏览器不支持选择本地数据根';
        state.inited = true;
        emit();
        return Promise.resolve(rootInfo());
      }
      step = Promise.resolve(root.showDirectoryPicker({ mode: 'readwrite', id: 'pae-mcp-data-root' })).then(function (handle) {
        target = handle;
        picked = true;
        return handle;
      }, function (error) {
        if (error && error.name === 'AbortError') return null;
        if (!state.rootHandle) {
          state.rootStatus = 'failed';
          state.rootError = '无法打开本地数据根选择器，请重试';
          emit();
        }
        return null;
      });
    } else {
      step = Promise.resolve(target);
    }
    return step.then(function (handle) {
      if (!handle) return rootInfo();
      return permissionOf(target, PERM_RW, true).then(function (permission) {
        if (permission !== 'granted') {
          throw fail('needs_auth', '本机数据根需要重新授权');
        }
        return ensureMarker(target);
      }).then(function (marker) {
        return runExclusive(function () {
          if (state.rootId !== marker.root_id) state.groups = Object.create(null);
          state.rootHandle = target;
          state.rootId = marker.root_id;
          state.rootName = marker.name || target.name || '';
          state.rootStatus = 'ready';
          state.rootError = null;
          state.inited = true;
          emit();
          return Promise.resolve(storeApi().kvSet(ROOT_KEY, target)).catch(function () { return null; });
        });
      }).then(function () {
        return requestSourcePermissions();
      }).then(function () {
        startWatcher();
        return syncAll();
      }).then(function () {
        return rootInfo();
      });
    }, function (error) {
      var wrapped = wrapError(error);
      state.rootHandle = target;
      state.rootStatus = wrapped.code === 'invalid_root_marker' || wrapped.code === 'failed' ? 'failed' : statusFromError(wrapped);
      state.rootError = wrapped.userMessage;
      state.inited = true;
      if (!picked && !state.rootHandle) state.rootStatus = 'needs_root';
      emit();
      return rootInfo();
    }).catch(function (error) {
      var wrapped = wrapError(error);
      state.rootHandle = target;
      state.rootStatus = wrapped.code === 'needs_auth' ? 'needs_auth' : 'failed';
      state.rootError = wrapped.userMessage;
      state.inited = true;
      emit();
      return rootInfo();
    });
  }

  function authorize(options) {
    if (inFlight) return inFlight;
    inFlight = doAuthorize(options).then(function (value) { inFlight = null; return value; },
      function (error) { inFlight = null; throw error; });
    return inFlight;
  }

  function refreshPermission() {
    if (!state.rootHandle) return Promise.resolve(rootInfo());
    return permissionOf(state.rootHandle, PERM_RW, false).then(function (permission) {
      if (permission !== 'granted') {
        if (state.rootStatus === 'ready') {
          state.rootStatus = 'needs_auth';
          state.rootError = '本机数据根授权已失效，请在网页点击重新授权';
          emit();
        }
        return rootInfo();
      }
      if (state.rootStatus === 'needs_auth') {
        return ensureMarker(state.rootHandle).then(function (marker) {
          state.rootId = marker.root_id;
          state.rootName = marker.name || state.rootHandle.name || '';
          state.rootStatus = 'ready';
          state.rootError = null;
          emit();
          return syncAll();
        }, function (error) {
          state.rootStatus = 'failed';
          state.rootError = messageOf(error);
          emit();
          return null;
        }).then(function () { return rootInfo(); });
      }
      return rootInfo();
    });
  }

  function stop() {
    if (watcher) {
      root.clearInterval(watcher);
      watcher = null;
    }
    return Promise.resolve();
  }

  return {
    ROOT_KEY: ROOT_KEY,
    MARKER_NAME: MARKER_NAME,
    MANIFEST_NAME: MANIFEST_NAME,
    init: init,
    authorize: authorize,
    refreshPermission: refreshPermission,
    statusOf: statusOf,
    rootInfo: rootInfo,
    syncGroup: syncGroup,
    syncAll: syncAll,
    removeGroup: removeGroup,
    stop: stop
  };
});

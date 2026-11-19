'use strict';

// 从图上的算子边导出每条模型的路径。权重、张量、cache、shape 不写入。
// 融合的 inner 仍挂在同一次调用上。相邻层的算子路径完全相同才收成一段。

var fs = require('fs');
var path = require('path');
var vm = require('vm');

var ROOT = __dirname;
var MODEL_FILES = [
  'models/glm52.js',
  'models/qwen3_x_27B.js',
  'models/qwen3_x_35b.js',
  'models/qwen3_5_397B.js',
  'models/qwen3_8_2.4T.js',
  'models/deepseek_v4.js',
  'models/deepseek_v41.js'
];

function loadModels(rel) {
  var code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  var sandbox = { window: {}, console: console };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.window.PAE_VLLM_MODELS || [];
}

function isOp(node) {
  return node && (node.kind === 'op' || node.kind === 'fusion');
}

function card(node) {
  var step = { id: node.id, name: node.name };
  if (Array.isArray(node.profile)) {
    var profile = [];
    for (var i = 0; i < node.profile.length; i++) profile.push(node.profile[i]);
    step.profile = profile;
  }
  if (node.inner && node.inner.nodes) {
    var inner = stepsOf(node.inner.nodes, node.inner.edges || []);
    if (inner.length) step.inner = inner;
  }
  return step;
}

function stepsOf(nodes, edges) {
  var byId = {};
  (nodes || []).forEach(function (n) { byId[n.id] = n; });
  var ops = [];
  Object.keys(byId).forEach(function (id) {
    if (isOp(byId[id])) ops.push(id);
  });
  if (!ops.length) return [];

  var opSet = {};
  ops.forEach(function (id) { opSet[id] = true; });
  var incoming = {};
  var outgoing = {};
  Object.keys(byId).forEach(function (id) {
    incoming[id] = [];
    outgoing[id] = [];
  });
  (edges || []).forEach(function (e) {
    if (!byId[e[0]] || !byId[e[1]]) return;
    outgoing[e[0]].push(e[1]);
    incoming[e[1]].push(e[0]);
  });

  function operatorPreds(id) {
    var found = {};
    var seen = {};
    var stack = (incoming[id] || []).slice();
    while (stack.length) {
      var cur = stack.pop();
      if (seen[cur]) continue;
      seen[cur] = true;
      if (opSet[cur]) found[cur] = true;
      else (incoming[cur] || []).forEach(function (p) { stack.push(p); });
    }
    return Object.keys(found).sort();
  }

  var preds = {};
  var succs = {};
  ops.forEach(function (id) {
    preds[id] = operatorPreds(id);
    succs[id] = [];
  });
  ops.forEach(function (id) {
    preds[id].forEach(function (p) {
      if (succs[p]) succs[p].push(id);
    });
  });
  ops.forEach(function (id) { succs[id].sort(); });

  return serialize(ops, preds, succs, byId);
}

function serialize(ids, preds, succs, byId) {
  var set = {};
  ids.forEach(function (id) { set[id] = true; });
  if (!ids.length) return [];

  function predsIn(id) {
    return (preds[id] || []).filter(function (p) { return set[p]; });
  }
  function succsIn(id) {
    return (succs[id] || []).filter(function (s) { return set[s]; });
  }
  function reachable(start, block) {
    var seen = {};
    var stack = [start];
    while (stack.length) {
      var cur = stack.pop();
      if (seen[cur] || cur === block || !set[cur]) continue;
      seen[cur] = true;
      succsIn(cur).forEach(function (s) { stack.push(s); });
    }
    return seen;
  }
  function earliestCommon(entries) {
    var common = null;
    entries.forEach(function (id) {
      var desc = reachable(id, null);
      if (!common) {
        common = desc;
        return;
      }
      Object.keys(common).forEach(function (k) {
        if (!desc[k]) delete common[k];
      });
    });
    // 汇合点可以就是某一条支路的终点，例如 cache 写完再进 attention。
    // 只有「别人都到不了它」的起点才从公共后继里拿掉。
    entries.forEach(function (id) {
      if (!common) return;
      var reachedByAll = entries.every(function (other) {
        return reachable(other, null)[id];
      });
      if (!reachedByAll) delete common[id];
    });
    if (!common) return null;
    var keys = Object.keys(common);
    if (!keys.length) return null;
    var earliest = keys.filter(function (id) {
      return predsIn(id).every(function (p) { return !common[p]; });
    });
    if (earliest.length !== 1) return null;
    return earliest[0];
  }
  function reachableBefore(start, join) {
    var after = reachable(join, null);
    var raw = reachable(start, join);
    var region = {};
    Object.keys(raw).forEach(function (id) {
      if (!after[id]) region[id] = true;
    });
    return region;
  }

  var sources = ids.filter(function (id) { return predsIn(id).length === 0; }).sort();
  if (!sources.length) return afterForm(ids, predsIn, byId, set);

  if (sources.length === 1) {
    var src = sources[0];
    var next = succsIn(src);
    if (next.length === 0) return [card(byId[src])];
    if (next.length === 1) {
      var rest = ids.filter(function (id) { return id !== src; });
      var downstream = reachable(next[0], null);
      var ok = rest.every(function (id) { return downstream[id]; });
      if (!ok) return afterForm(ids, predsIn, byId, set);
      return [card(byId[src])].concat(serialize(rest, preds, succs, byId));
    }
    var forked = placeFork(src, next, ids, set, preds, succs, byId, earliestCommon, reachable, reachableBefore, succsIn);
    if (forked) return forked;
    return afterForm(ids, predsIn, byId, set);
  }

  var rooted = placeFork(null, sources, ids, set, preds, succs, byId, earliestCommon, reachable, reachableBefore, succsIn);
  if (rooted) return rooted;
  return afterForm(ids, predsIn, byId, set);
}

function placeFork(head, entries, ids, set, preds, succs, byId, earliestCommon, reachable, reachableBefore, succsIn) {
  var outer = earliestCommon(entries);
  var parent = {};
  entries.forEach(function (id) { parent[id] = id; });
  function find(id) {
    while (parent[id] !== id) {
      parent[id] = parent[parent[id]];
      id = parent[id];
    }
    return id;
  }
  function unite(a, b) {
    a = find(a);
    b = find(b);
    if (a !== b) parent[b] = a;
  }
  for (var i = 0; i < entries.length; i++) {
    for (var j = i + 1; j < entries.length; j++) {
      var meet = earliestCommon([entries[i], entries[j]]);
      if (meet && meet !== outer) unite(entries[i], entries[j]);
    }
  }
  var groups = {};
  entries.forEach(function (id) {
    var g = find(id);
    if (!groups[g]) groups[g] = [];
    groups[g].push(id);
  });
  var rest = {};
  if (outer) {
    rest = reachable(outer, null);
  }
  var regions = [];
  Object.keys(groups).sort().forEach(function (g) {
    var region = {};
    groups[g].forEach(function (id) {
      var part = outer ? reachableBefore(id, outer) : reachable(id, null);
      Object.keys(part).forEach(function (k) { region[k] = true; });
    });
    var list = Object.keys(region).sort();
    if (list.length) regions.push(list);
  });
  if (regions.length === 0) return null;

  var covered = {};
  if (head) covered[head] = true;
  var overlap = false;
  regions.forEach(function (list) {
    list.forEach(function (id) {
      if (covered[id] || rest[id]) overlap = true;
      covered[id] = true;
    });
  });
  Object.keys(rest).forEach(function (id) { covered[id] = true; });
  var missing = ids.filter(function (id) { return !covered[id]; });
  regions.forEach(function (list) {
    if (list.length >= ids.length) overlap = true;
  });
  if (overlap || missing.length) return null;

  regions.sort(function (a, b) {
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  var branches = regions.map(function (list) {
    return serialize(list, preds, succs, byId);
  });
  var out = [];
  if (head) out.push(card(byId[head]));
  if (branches.length === 1) out = out.concat(branches[0]);
  else out.push({ parallel: branches });
  if (outer) out = out.concat(serialize(Object.keys(rest), preds, succs, byId));
  return out;
}

function afterForm(ids, predsIn, byId, set) {
  var indeg = {};
  ids.forEach(function (id) { indeg[id] = predsIn(id).length; });
  var ready = ids.filter(function (id) { return indeg[id] === 0; }).sort();
  var out = [];
  var left = ids.length;
  while (ready.length) {
    var id = ready.shift();
    var step = card(byId[id]);
    var after = predsIn(id).slice().sort();
    if (after.length) step.after = after;
    out.push(step);
    var next = [];
    Object.keys(set).forEach(function (sid) {
      if (predsIn(sid).indexOf(id) >= 0) next.push(sid);
    });
    next.forEach(function (sid) {
      indeg[sid] -= 1;
      if (indeg[sid] === 0) ready.push(sid);
    });
    ready.sort();
    left -= 1;
  }
  if (left !== 0) {
    throw new Error('算子图有环: ' + ids.join(','));
  }
  return out;
}

function opStep(mod, id) {
  var node = null;
  mod.nodes.forEach(function (n) {
    if (n.id === id) node = n;
  });
  if (!node) throw new Error('缺少算子 ' + id);
  return card(node);
}

function withIndexer(graph, layer) {
  var attn = graph.modules[layer.attn];
  var li = graph.modules.li;
  if (!attn || !li) return attn;
  var side = false;
  var index = graph.layers.indexOf(layer);
  (graph.sections || []).forEach(function (sec) {
    if (sec.attn === layer.attn && sec.li === 'all' && index >= sec.from && index <= sec.to) side = true;
  });
  if (!side) return attn;
  var have = {};
  var nodes = attn.nodes.slice();
  nodes.forEach(function (n) { have[n.id] = true; });
  li.nodes.forEach(function (n) {
    if (!have[n.id]) nodes.push(n);
  });
  return { nodes: nodes, edges: attn.edges.concat(li.edges) };
}

function layerSteps(graph, layer) {
  var mods = graph.modules;
  var attnMod = withIndexer(graph, layer);
  var attn = stepsOf(attnMod.nodes, attnMod.edges);
  var mlpMod = mods[layer.mlp];
  var mlp = stepsOf(mlpMod.nodes, mlpMod.edges);
  if (mods.hc_pre && mods.hc_post) {
    return [
      opStep(mods.hc_pre, 'pre'),
      opStep(mods.resid, 'nin')
    ].concat(attn, [
      opStep(mods.hc_post, 'op'),
      opStep(mods.hc_pre, 'pre'),
      opStep(mods.resid, 'npost')
    ], mlp, [
      opStep(mods.hc_post, 'op')
    ]);
  }
  return [opStep(mods.resid, 'nin')].concat(
    attn,
    [opStep(mods.resid, 'npost')],
    mlp
  );
}

function bookend(graph, ref) {
  var mod = graph.modules[ref.id];
  return {
    id: ref.id,
    name: ref.label,
    steps: stepsOf(mod.nodes, mod.edges)
  };
}

function buildModel(model) {
  var graph = model.graphs[model.versions[0].graph];
  var order = [];
  graph.bookends.head.forEach(function (ref) {
    order.push(bookend(graph, ref));
  });
  var prev = null;
  var seg = null;
  graph.layers.forEach(function (layer, i) {
    var steps = layerSteps(graph, layer);
    var engram = !!layer.engram;
    var key = JSON.stringify({
      attn: layer.attn,
      mlp: layer.mlp,
      engram: engram,
      steps: steps
    });
    var n = i + 1;
    if (seg && key === prev) {
      seg.to = n;
    } else {
      seg = { from: n, to: n, attn: layer.attn, mlp: layer.mlp };
      if (engram) seg.engram = true;
      seg.steps = steps;
      order.push(seg);
      prev = key;
    }
  });
  graph.bookends.tail.forEach(function (ref) {
    order.push(bookend(graph, ref));
  });
  return { id: model.id, order: order };
}

function loadAll() {
  var models = [];
  MODEL_FILES.forEach(function (rel) {
    loadModels(rel).forEach(function (model) { models.push(model); });
  });
  return models;
}

var CATALOG_ID = {
  glm5: 'GLM5.2',
  qwen3_x_27B: 'Qwen3.6-27B',
  qwen3_x_35b: 'Qwen3.5-35B',
  qwen3_5: 'Qwen3.5-397B',
  qwen3_8: 'Qwen3.8-2.4T',
  deepseek_v4_flash: 'DeepSeek-V4-Flash',
  deepseek_v4_pro: 'DeepSeek-V4-Pro',
  deepseek_v41_flash: 'DeepSeek-V4.1-Flash'
};

var CHAIN_OF = {
  glm5: 'glm',
  qwen3_x_27B: 'qwen',
  qwen3_x_35b: 'qwen',
  qwen3_5: 'qwen',
  qwen3_8: 'qwen',
  deepseek_v4_flash: 'hc',
  deepseek_v4_pro: 'hc',
  deepseek_v41_flash: 'hc'
};

/** 层边界 = 该层第一个算子。同一层里这个算子再出现一次，就是注意和 MoE 的分界。 */
function boundOf(steps) {
  var first = (steps || [])[0];
  if (!first || first.parallel || !first.profile || !first.profile.length) return null;
  var again = 0;
  for (var i = 1; i < steps.length; i++) {
    var step = steps[i];
    if (step && (step.name === first.name || step.id === first.id)) again++;
  }
  return { profiles: first.profile.slice(), split: again > 0 };
}

/** 一层顶层步骤的全部 profile，按配置里的先后。同一步的多个名字是候选，parallel 的分支也是同一步。 */
function anchorsOf(steps) {
  var out = [];
  function take(node, into) {
    if (node && node.profile) node.profile.forEach(function (p) { uniqPush(into, p); });
  }
  (steps || []).forEach(function (step) {
    var alts = [];
    if (step.parallel) {
      step.parallel.forEach(function (branch) { take(branch && branch[0], alts); });
    } else {
      take(step, alts);
    }
    if (alts.length) out.push(alts);
  });
  return out;
}

/** 第 1 层顶层步骤的 profile，按配置里的先后排。parallel 的各分支是同一步的候选。 */
function spineOf(doc) {
  var seg = null;
  (doc.order || []).forEach(function (item) {
    if (!seg && item.from) seg = item;
  });
  if (!seg) return [];
  var spine = [];
  (seg.steps || []).forEach(function (step) {
    var alts = [];
    if (step.parallel) {
      step.parallel.forEach(function (branch) {
        var head = branch && branch[0];
        if (head && head.profile && head.profile[0]) uniqPush(alts, head.profile[0]);
      });
    } else if (step.profile && step.profile[0]) {
      uniqPush(alts, step.profile[0]);
    }
    if (alts.length) spine.push(alts);
  });
  return spine;
}

/** 别的链里已经有的短名字丢掉，只留这条链按顺序才出现的算子。 */
function keepChainSpines(sigs) {
  var raw = sigs.map(function (sig) { return sig.spine || []; });
  function sharedWithOther(chain, text) {
    var p = String(text).toLowerCase();
    for (var i = 0; i < sigs.length; i++) {
      if (sigs[i].chain === chain) continue;
      var sp = raw[i];
      for (var s = 0; s < sp.length; s++) {
        for (var a = 0; a < sp[s].length; a++) {
          var q = String(sp[s][a]).toLowerCase();
          if (q === p) return true;
          if (p.length <= q.length && q.indexOf(p) >= 0) return true;
        }
      }
    }
    return false;
  }
  sigs.forEach(function (sig, idx) {
    sig.spine = raw[idx].map(function (alts) {
      return alts.filter(function (p) { return !sharedWithOther(sig.chain, p); });
    }).filter(function (alts) { return alts.length; });
    (sig.segments || []).forEach(function (seg) {
      seg.anchors = (seg.anchors || []).map(function (alts) {
        return alts.filter(function (p) { return String(p).length >= 8 && !sharedWithOther(sig.chain, p); });
      }).filter(function (alts) { return alts.length; });
    });
  });
}

function uniqPush(list, text) {
  if (!text || String(text).length < 4) return;
  var s = String(text);
  if (list.indexOf(s) < 0) list.push(s);
}

/** 融合算子的外层 profile 和点开后的 profile 合成一组：命中其中任一名字即算这个算子出现。 */
function groupsOf(steps, out) {
  (steps || []).forEach(function (step) {
    if (step.parallel) {
      step.parallel.forEach(function (branch) { groupsOf(branch, out); });
      return;
    }
    var profiles = [];
    function take(node) {
      if (node.profile) node.profile.forEach(function (p) { uniqPush(profiles, p); });
      if (node.inner) {
        node.inner.forEach(function (inner) {
          if (inner.parallel) inner.parallel.forEach(function (branch) {
            branch.forEach(take);
          });
          else take(inner);
        });
      }
    }
    take(step);
    if (!profiles.length) return;
    out.push({ key: profiles[0], profiles: profiles });
  });
}

function profilesAt(sig, layerNo) {
  var segs = sig.segments;
  for (var i = 0; i < segs.length; i++) {
    if (layerNo >= segs[i].from && layerNo <= segs[i].to) return segs[i].profiles || [];
  }
  return [];
}

/** 和本层算子最像的另一模型，多出来的 profile 就是区分标记（Pro 第 1 层的 Compressor）。 */
function applyMarkers(sigs) {
  sigs.forEach(function (sig) {
    sig.segments.forEach(function (seg) {
      var nearest = null;
      var best = -1;
      sigs.forEach(function (other) {
        if (other.id === sig.id || seg.from > other.layers) return;
        var theirs = profilesAt(other, seg.from);
        var overlap = 0;
        for (var i = 0; i < seg.profiles.length; i++) {
          if (theirs.indexOf(seg.profiles[i]) >= 0) overlap++;
        }
        if (overlap > best) { best = overlap; nearest = theirs; }
      });
      var markers = [];
      if (nearest) {
        seg.profiles.forEach(function (p) {
          if (nearest.indexOf(p) < 0) uniqPush(markers, p);
        });
      }
      seg.markers = markers;
    });
  });
  sigs.forEach(function (sig) {
    sig.segments.forEach(function (seg) { delete seg.profiles; });
  });
  return sigs;
}

function buildSignatures(docs) {
  var sigs = (docs || []).map(function (doc) {
    var segments = doc.order.filter(function (item) { return item.from; }).map(function (seg) {
      var groups = [];
      groupsOf(seg.steps, groups);
      var seen = {};
      var compact = [];
      groups.forEach(function (g) {
        if (seen[g.key]) return;
        seen[g.key] = true;
        compact.push(g);
      });
      return {
        from: seg.from,
        to: seg.to,
        attn: seg.attn,
        mlp: seg.mlp,
        engram: !!seg.engram,
        anchors: anchorsOf(seg.steps),
        bound: boundOf(seg.steps),
        groups: compact
      };
    });
    var keyAt = {};
    segments.forEach(function (seg, si) {
      seg.groups.forEach(function (g) {
        if (!keyAt[g.key]) keyAt[g.key] = [];
        keyAt[g.key].push(si);
      });
    });
    var shared = [];
    segments.forEach(function (seg) {
      var buckets = {};
      seg.groups.forEach(function (g) {
        var members = keyAt[g.key] || [];
        if (members.length >= segments.length) {
          g.profiles.forEach(function (p) { uniqPush(shared, p); });
          return;
        }
        var id = members.join(',');
        if (!buckets[id]) buckets[id] = [];
        g.profiles.forEach(function (p) { uniqPush(buckets[id], p); });
      });
      seg.features = Object.keys(buckets).map(function (id) { return buckets[id]; });
      var profiles = [];
      seg.groups.forEach(function (g) {
        g.profiles.forEach(function (p) { uniqPush(profiles, p); });
      });
      seg.profiles = profiles;
      delete seg.groups;
    });
    return {
      id: doc.id,
      modelId: CATALOG_ID[doc.id] || doc.id,
      chain: CHAIN_OF[doc.id] || null,
      layers: segments.length ? segments[segments.length - 1].to : 0,
      spine: spineOf(doc),
      shared: shared,
      segments: segments
    };
  });
  keepChainSpines(sigs);
  return applyMarkers(sigs);
}

function writeSignatures(docs, file) {
  var sigs = buildSignatures(docs);
  var body = '/* structure-sig.js — 由 export-structure.js 从 structure/*.json 生成。\n'
    + ' * 每个层段的 features 是「不是全层都有」的 profile 组。同组名字命中任一即算这个特征出现。 */\n'
    + '(function (root) {\n'
    + "  'use strict';\n"
    + '  var SIGS = ' + JSON.stringify(sigs) + ';\n'
    + '  root.PA = root.PA || {};\n'
    + '  root.PA.structureSig = SIGS;\n'
    + "  if (typeof module !== 'undefined' && module.exports) module.exports = SIGS;\n"
    + '})(typeof globalThis !== \'undefined\' ? globalThis\n'
    + '  : typeof window !== \'undefined\' ? window\n'
    + '  : typeof self !== \'undefined\' ? self\n'
    + '  : this);\n';
  fs.writeFileSync(file, body);
  return sigs;
}

function writeAll(dir) {
  var outDir = dir || path.join(ROOT, 'structure');
  fs.mkdirSync(outDir, { recursive: true });
  var written = [];
  loadAll().forEach(function (model) {
    var doc = buildModel(model);
    var file = path.join(outDir, doc.id + '.json');
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
    written.push(doc);
  });
  writeSignatures(written, path.join(ROOT, '../workload-analysis/js/structure-sig.js'));
  return written;
}

module.exports = {
  loadAll: loadAll,
  buildModel: buildModel,
  stepsOf: stepsOf,
  buildSignatures: buildSignatures,
  writeSignatures: writeSignatures,
  writeAll: writeAll
};

if (require.main === module) {
  var docs = writeAll(process.argv[2]);
  docs.forEach(function (doc) {
    var segs = doc.order.filter(function (item) { return item.from; });
    var brief = segs.map(function (s) {
      return 'L' + s.from + (s.to === s.from ? '' : '–L' + s.to) + ' ' + s.attn + '+' + s.mlp + (s.engram ? ' engram' : '');
    }).join(' | ');
    console.log(doc.id + '  ' + brief);
  });
}

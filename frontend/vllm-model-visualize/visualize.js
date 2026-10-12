(function () {
  'use strict';

  var KIND = { tensor: 'TENSOR', weight: 'WEIGHT', op: 'OP', fusion: 'FUSION' };
  var FILL = {
    tensor: { fill: '#e7f6df', stroke: '#c5e0b4', ink: '#2f6b45' },
    weight: { fill: '#f6ead2', stroke: '#e4cf9e', ink: '#7a5a22' },
    op: { fill: '#fff2ac', stroke: '#ead56a', ink: '#6a5a16' },
    fusion: { fill: '#fbe7e6', stroke: '#f0c9c7', ink: '#8a4548' },
    fusionMoe: { fill: '#e7f6df', stroke: '#b7d7a8', ink: '#2f6b45' },
    plus: { fill: '#ffffff', stroke: '#d5ddd6', ink: '#8b948c' }
  };

  var paperGraph = null;

  function models() {
    return (window.PAE_VLLM_MODELS || []).slice();
  }

  function cmpVer(a, b) {
    var as = String(a).split('.');
    var bs = String(b).split('.');
    var n = Math.max(as.length, bs.length);
    for (var i = 0; i < n; i++) {
      var av = parseInt(as[i] || '0', 10);
      var bv = parseInt(bs[i] || '0', 10);
      if (av !== bv) return bv - av;
    }
    return 0;
  }

  function versionsOf(family) {
    return (family.versions || []).slice().sort(function (a, b) {
      return cmpVer(a.id, b.id);
    });
  }

  function resolve(family, versionId) {
    var versions = versionsOf(family);
    var version = versions[0] || null;
    for (var i = 0; i < versions.length; i++) {
      if (versions[i].id === versionId) version = versions[i];
    }
    var graph = version && family.graphs ? family.graphs[version.graph] : null;
    return { family: family, version: version, versions: versions, graph: graph };
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  var state = {
    modelId: '',
    versionId: '',
    section: 0,
    module: null,
    node: null,
    attn: null
  };

  function current() {
    var list = models();
    var family = list[0] || null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === state.modelId) family = list[i];
    }
    if (!family) return null;
    return resolve(family, state.versionId);
  }

  function sectionAt(graph) {
    var sections = graph && graph.sections || [];
    if (!sections.length) return null;
    if (state.section == null || state.section < 0 || state.section >= sections.length) state.section = 0;
    return sections[state.section];
  }

  function attnId(sec) {
    if (state.attn && sec.attnAlt && state.attn === sec.attnAlt) return sec.attnAlt;
    return sec.attn;
  }

  function findNode(mod, id) {
    if (!mod) return null;
    for (var i = 0; i < mod.nodes.length; i++) {
      if (mod.nodes[i].id === id) return mod.nodes[i];
    }
    return mod.nodes[0];
  }

  function layerSpan(sec) {
    var a = sec.from + 1;
    var b = sec.to + 1;
    return a === b ? 'L' + a : 'L' + a + '–L' + b;
  }

  function pipe(cur) {
    var g = cur.graph;
    var html = '<div class="pipe">';
    html += '<span class="book">Embedding</span><span class="chev">›</span>';
    g.sections.forEach(function (sec, i) {
      var on = i === state.section ? ' is-on' : '';
      html += '<button type="button" class="pill' + on + '" data-section="' + i + '"><b>' + layerSpan(sec) + '</b><small>' + esc(sec.title) + ' · ' + esc(sec.note) + '</small></button>';
      html += '<span class="chev">›</span>';
    });
    html += '<span class="book">Final Norm</span><span class="chev">›</span><span class="book">LM Head</span>';
    html += '</div>';
    return html;
  }

  function legend() {
    return '<div class="legend"><span><i class="t"></i>TENSOR</span><span><i class="w"></i>WEIGHT</span><span><i class="o"></i>OP</span><span><i class="f"></i>FUSION</span></div>';
  }

  function box(id, kind, rec, modId, x, y, w, h, title) {
    return {
      id: id,
      kind: kind,
      rec: rec,
      modId: modId,
      x: x,
      y: y,
      w: w,
      h: h,
      title: title || (rec ? rec.name : ''),
      sub: rec ? rec.shape : ''
    };
  }

  function sceneFor(cur, sec) {
    var g = cur.graph;
    var attnKey = attnId(sec);
    var attn = g.modules[attnKey];
    var mlp = g.modules[sec.mlp];
    var nodes = [];
    var edges = [];
    var W = 150;
    var H = 62;
    var CX = 280;
    var LX = 820;
    var dsa = attnKey === 'dsa';

    function rec(mod, id) {
      for (var i = 0; i < mod.nodes.length; i++) {
        if (mod.nodes[i].id === id) return mod.nodes[i];
      }
      return null;
    }
    function add(id, kind, record, modId, x, yy, w, h, title) {
      var hh = h;
      if (kind === 'tensor' && record && shapeLines(record.shape, w).length > 1) hh = Math.max(h, 80);
      nodes.push(box(id, kind, record, modId, x, yy, w, hh, title));
    }
    function link(a, b, route, land) {
      edges.push({ a: a, b: b, route: route || 'down', land: land || '' });
    }
    function label(id, text, x, yy) {
      add(id, 'label', null, null, x, yy, 280, 20, text);
    }
    function cx(center, w) {
      return center - w / 2;
    }

    var y = 8;
    label('lab-attn', attn.title, 40, y);
    if (dsa) label('lab-li', 'Lightning Indexer 外挂', 700, y);
    y = 34;
    add('a-h', 'tensor', rec(attn, 'h'), attnKey, cx(CX - 120, W), y, W, H);
    add('a-w', 'weight', rec(attn, 'w_mla'), attnKey, cx(CX + 120, W), y, W, H);
    link('a-h', 'a-prolog');
    link('a-w', 'a-prolog');
    y += 108;
    add('a-prolog', 'fusion', rec(attn, 'prolog'), attnKey, cx(CX, 210), y, 210, H);
    if (dsa) {
      add('a-qc', 'tensor', rec(attn, 'qc'), attnKey, 700, y, W, H);
      add('a-wk', 'weight', rec(attn, 'wk'), attnKey, 860, y, W, H);
      link('a-prolog', 'a-qc', 'right');
      link('a-qc', 'a-qli');
      link('a-wk', 'a-qli');
      link('a-wk', 'a-kli');
    }
    y += 108;
    add('a-ql', 'tensor', rec(attn, 'ql'), attnKey, 36, y, W, H);
    add('a-qpe', 'tensor', rec(attn, 'qpe'), attnKey, 198, y, W, H);
    add('a-kv', 'tensor', rec(attn, 'kv'), attnKey, 360, y, W, H);
    link('a-prolog', 'a-ql');
    link('a-prolog', 'a-qpe');
    link('a-prolog', 'a-kv');
    link('a-ql', 'a-sfa', 'down', 'src');
    link('a-qpe', 'a-sfa', 'down', 'src');
    link('a-kv', 'a-sfa', 'down', 'src');
    if (dsa) {
      add('a-qli', 'tensor', rec(attn, 'qli'), attnKey, 700, y, W, H);
      add('a-kli', 'tensor', rec(attn, 'kli'), attnKey, 860, y, W, H);
      link('a-qli', 'a-li', 'down', 'src');
      link('a-kli', 'a-li', 'down', 'src');
      y += 108;
      add('a-li', 'fusion', rec(attn, 'li'), attnKey, cx(840, 220), y, 220, H);
      link('a-li', 'a-topk');
    }
    y += 108;
    add('a-sfa', 'op', rec(attn, 'sfa'), attnKey, 36, y, 474, H);
    add('a-topk', 'tensor', rec(attn, 'topk'), attnKey, dsa ? cx(840, W) : 700, y, W, H);
    link('a-topk', 'a-sfa', 'left');
    link('a-sfa', 'a-ao');
    y += 108;
    add('a-ao', 'tensor', rec(attn, 'ao'), attnKey, cx(CX - 120, W), y, W, H);
    add('a-wo', 'weight', rec(attn, 'wo'), attnKey, cx(CX + 120, W), y, W, H);
    link('a-ao', 'a-vup');
    link('a-wo', 'a-vup');
    y += 108;
    add('a-vup', 'op', rec(attn, 'vup'), attnKey, cx(CX, 230), y, 230, H);
    link('a-vup', 'a-o');
    y += 108;
    add('a-o', 'op', rec(attn, 'o'), attnKey, cx(CX, 180), y, 180, H);
    link('a-o', 'p1');
    y += 86;
    var plusX = CX - 13;
    add('p1', 'plus', null, null, plusX, y, 26, 26);
    link('p1', 'm-h');
    y += 56;
    label('lab-mlp', mlp.title, 40, y);
    y += 28;

    if (sec.mlp === 'moe') {
      add('m-h', 'tensor', rec(mlp, 'h'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-wg', 'weight', rec(mlp, 'wg'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-h', 'm-gate');
      link('m-wg', 'm-gate');
      y += 108;
      add('m-gate', 'op', rec(mlp, 'topk'), sec.mlp, cx(CX, 210), y, 210, H);
      link('m-gate', 'm-ids');
      link('m-gate', 'm-wts');
      y += 108;
      add('m-ids', 'tensor', rec(mlp, 'ids'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-wts', 'tensor', rec(mlp, 'wts'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-ids', 'm-gmm1');
      y += 108;
      add('m-h2', 'tensor', rec(mlp, 'h'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-w1', 'weight', rec(mlp, 'w1'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-h2', 'm-gmm1');
      link('m-w1', 'm-gmm1');
      y += 108;
      add('m-gmm1', 'op', rec(mlp, 'gmm1'), sec.mlp, cx(CX, 210), y, 210, H);
      link('m-gmm1', 'm-up');
      y += 108;
      add('m-up', 'tensor', rec(mlp, 'up'), sec.mlp, cx(CX, W), y, W, H);
      link('m-up', 'm-swiglu');
      y += 108;
      add('m-swiglu', 'op', rec(mlp, 'swiglu'), sec.mlp, cx(CX, 180), y, 180, H);
      link('m-swiglu', 'm-act');
      y += 108;
      add('m-act', 'tensor', rec(mlp, 'act'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-w2', 'weight', rec(mlp, 'w2'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-act', 'm-gmm2');
      link('m-w2', 'm-gmm2');
      y += 108;
      add('m-gmm2', 'op', rec(mlp, 'gmm2'), sec.mlp, cx(CX, 210), y, 210, H);
      link('m-gmm2', 'm-fuse');
      y += 108;
      add('m-fuse', 'fusionMoe', rec(mlp, 'fuse'), sec.mlp, 70, y, 420, H);
      link('m-fuse', 'p2');
    } else {
      add('m-h', 'tensor', rec(mlp, 'h'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-wgu', 'weight', rec(mlp, 'wgu'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-h', 'm-gu');
      link('m-wgu', 'm-gu');
      y += 108;
      add('m-gu', 'op', rec(mlp, 'gu'), sec.mlp, cx(CX, 220), y, 220, H);
      link('m-gu', 'm-swiglu');
      y += 108;
      add('m-swiglu', 'op', rec(mlp, 'swiglu'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-wd', 'weight', rec(mlp, 'wd'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-swiglu', 'm-down');
      link('m-wd', 'm-down');
      y += 108;
      add('m-down', 'op', rec(mlp, 'down'), sec.mlp, cx(CX, 220), y, 220, H);
      link('m-down', 'p2');
    }
    y += 86;
    add('p2', 'plus', null, null, plusX, y, 26, 26);
    link('p2', 'm-out');
    y += 52;
    add('m-out', 'tensor', rec(mlp, 'out'), sec.mlp, cx(CX, W), y, W, H);
    y += H + 28;

    return { nodes: nodes, edges: edges, height: y, width: 1040, attn: attn, mlp: mlp };
  }

  function lineBudget(w) {
    return Math.max(8, Math.floor((w - 20) / 5.8));
  }

  function shapeLines(text, w) {
    var rest = text || '';
    var max = lineBudget(w);
    var lines = [];
    while (rest.length > max) {
      var cut = rest.lastIndexOf(',', max);
      if (cut < 4) cut = rest.lastIndexOf(' ', max);
      if (cut < 4) cut = max;
      var take = rest.charAt(cut) === ',' ? cut + 1 : cut;
      lines.push(rest.slice(0, take).trim());
      rest = rest.slice(take).trim();
    }
    if (rest) lines.push(rest);
    return lines.length ? lines : [''];
  }

  function fitLine(s, w) {
    var text = s || '';
    var max = lineBudget(w);
    if (text.length <= max) return text;
    return text.slice(0, max - 1) + '…';
  }

  function draw(scene) {
    if (paperGraph) {
      paperGraph.dispose();
      paperGraph = null;
    }
    var el = document.getElementById('paper');
    if (!el || !window.X6) return;
    el.style.height = scene.height + 'px';
    var width = scene.width || 760;
    el.style.width = width + 'px';
    paperGraph = new window.X6.Graph({
      container: el,
      width: width,
      height: scene.height,
      background: { color: 'transparent' },
      interacting: { nodeMovable: false, edgeMovable: false, arrowheadMovable: false },
      connecting: { router: 'normal' },
      mousewheel: { enabled: false },
      panning: false
    });
    scene.nodes.forEach(function (n) {
      var tone = FILL[n.kind] || FILL.op;
      var selected = state.node && n.rec && state.module === n.modId && state.node === n.rec.id;
      if (n.kind === 'label') {
        paperGraph.addNode({
          id: n.id,
          shape: 'rect',
          x: n.x,
          y: n.y,
          width: n.w,
          height: n.h,
          attrs: {
            body: { fill: 'transparent', stroke: 'transparent' },
            label: {
              text: n.title,
              fill: '#5c6b63',
              fontSize: 13,
              fontWeight: 650,
              textAnchor: 'start',
              refX: 0
            }
          }
        });
        return;
      }
      if (n.kind === 'plus') {
        paperGraph.addNode({
          id: n.id,
          shape: 'circle',
          x: n.x,
          y: n.y,
          width: n.w,
          height: n.h,
          attrs: {
            body: { fill: tone.fill, stroke: tone.stroke, strokeWidth: 1 },
            label: { text: '+', fill: tone.ink, fontSize: 16, fontWeight: 500 }
          },
          data: { plus: true }
        });
        return;
      }
      paperGraph.addNode({
        id: n.id,
        shape: 'rect',
        x: n.x,
        y: n.y,
        width: n.w,
        height: n.h,
        markup: [
          { tagName: 'rect', selector: 'body' },
          { tagName: 'text', selector: 'kicker' },
          { tagName: 'text', selector: 'title' },
          { tagName: 'text', selector: 'sub' },
          { tagName: 'text', selector: 'sub2' }
        ],
        attrs: {
          body: {
            fill: tone.fill,
            stroke: selected ? '#7c6bb5' : tone.stroke,
            strokeWidth: selected ? 2 : 1,
            rx: 10,
            ry: 10
          },
          kicker: {
            text: KIND[n.kind === 'fusionMoe' ? 'fusion' : n.kind] || '',
            fill: tone.ink,
            fontSize: 10,
            fontWeight: 700,
            letterSpacing: 0.4,
            refX: 12,
            refY: 16,
            textAnchor: 'start'
          },
          title: {
            text: n.title || '',
            fill: '#243028',
            fontSize: 13,
            fontWeight: 650,
            refX: 12,
            refY: 34,
            textAnchor: 'start'
          },
          sub: {
            text: n.kind === 'tensor' ? (shapeLines(n.sub, n.w)[0] || '') : fitLine(n.sub, n.w),
            fill: '#7d8b82',
            fontSize: 11,
            refX: 12,
            refY: 50,
            textAnchor: 'start'
          },
          sub2: {
            text: n.kind === 'tensor' ? (shapeLines(n.sub, n.w)[1] || ' ') : ' ',
            fill: '#7d8b82',
            fontSize: 11,
            refX: 12,
            refY: 66,
            textAnchor: 'start'
          }
        },
        data: { rec: n.rec, modId: n.modId }
      });
    });
    var FLOW = '#3e6554';
    var WEIGHT_LINE = '#927042';
    var RESID = '#8a938c';
    function arrow(color) {
      return { name: 'block', width: 9, height: 7, fill: color, stroke: color };
    }
    function kindOf(id) {
      for (var i = 0; i < scene.nodes.length; i++) {
        if (scene.nodes[i].id === id) return scene.nodes[i].kind;
      }
      return '';
    }
    scene.edges.forEach(function (e) {
      var a = paperGraph.getCellById(e.a);
      var b = paperGraph.getCellById(e.b);
      if (!a || !b) return;
      var fromKind = kindOf(e.a);
      var toKind = kindOf(e.b);
      var weightIn = false;
      var tensorIn = false;
      scene.edges.forEach(function (other) {
        if (other.b !== e.b || (other.route || 'down') !== 'down') return;
        var k = kindOf(other.a);
        if (k === 'weight') weightIn = true;
        if (k === 'tensor') tensorIn = true;
      });
      var fromWeight = fromKind === 'weight';
      var color = fromWeight ? WEIGHT_LINE : FLOW;
      var ab = a.getBBox();
      var bb = b.getBBox();
      var route = e.route || 'down';
      var source;
      var target;
      var vertices = [];
      var straight = false;
      if (route === 'down') {
        var ax = ab.x + ab.width / 2;
        var dx = 0;
        if (e.land === 'src') dx = ax - (bb.x + bb.width / 2);
        else if (weightIn && tensorIn && (toKind === 'op' || toKind === 'fusion')) dx = fromWeight ? 26 : -26;
        var bx = bb.x + bb.width / 2 + dx;
        straight = Math.abs(ax - bx) < 1.5;
        if (!straight) {
          var bus = ab.y + ab.height + Math.max(16, (bb.y - (ab.y + ab.height)) / 2);
          vertices = [{ x: ax, y: bus }, { x: bx, y: bus }];
        }
        source = { cell: e.a, anchor: { name: 'bottom' } };
        target = { cell: e.b, anchor: { name: 'top', args: { dx: dx } } };
      } else {
        var ay = ab.y + ab.height / 2;
        var by = bb.y + bb.height / 2;
        straight = Math.abs(ay - by) < 1.5;
        var x1 = route === 'right' ? ab.x + ab.width : ab.x;
        var x2 = route === 'right' ? bb.x : bb.x + bb.width;
        if (!straight) {
          var mid = (x1 + x2) / 2;
          vertices = [{ x: mid, y: ay }, { x: mid, y: by }];
        }
        source = { cell: e.a, anchor: { name: route === 'right' ? 'right' : 'left' } };
        target = { cell: e.b, anchor: { name: route === 'right' ? 'left' : 'right' } };
      }
      paperGraph.addEdge({
        source: source,
        target: target,
        vertices: vertices,
        router: { name: 'normal' },
        connector: straight ? { name: 'normal' } : { name: 'rounded', args: { radius: 6 } },
        attrs: {
          line: {
            stroke: color,
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            strokeDasharray: fromWeight ? '6 4' : 0,
            targetMarker: arrow(color),
            sourceMarker: null
          }
        }
      });
    });
    function nodeById(id) {
      for (var i = 0; i < scene.nodes.length; i++) {
        if (scene.nodes[i].id === id) return scene.nodes[i];
      }
      return null;
    }
    function bracket(fromId, plusId) {
      var from = nodeById(fromId);
      var plus = nodeById(plusId);
      if (!from || !plus) return;
      var railX = from.x - 44;
      var yTop = from.y + from.h / 2;
      var yBot = plus.y + plus.h / 2;
      paperGraph.addEdge({
        source: { x: from.x, y: yTop },
        target: { x: plus.x, y: yBot },
        vertices: [{ x: railX, y: yTop }, { x: railX, y: yBot }],
        router: { name: 'normal' },
        connector: { name: 'rounded', args: { radius: 8 } },
        attrs: {
          line: {
            stroke: RESID,
            strokeWidth: 1.6,
            strokeLinecap: 'round',
            strokeDasharray: '5 4',
            targetMarker: null,
            sourceMarker: null
          }
        }
      });
    }
    bracket('a-h', 'p1');
    bracket('m-h', 'p2');
    paperGraph.on('node:click', function (args) {
      var data = args.node.getData() || {};
      if (!data.rec) return;
      state.module = data.modId;
      state.node = data.rec.id;
      paintSide(current());
      paint();
    });
  }

  function headHtml(sec) {
    return '<div class="ghead"><div><h2>' + layerSpan(sec) + ' 同构</h2><p>' + esc(sec.title) + ' · ' + esc(sec.note) + '</p></div>' + legend() + '</div>';
  }

  function detailHtml(cur) {
    if (!state.module || !state.node || !cur) {
      return '<p class="kicker">MODULE DETAIL</p><div class="empty-side">尚未选择模块<br>点击左侧色块查看 shape、文件和函数。</div>';
    }
    var mod = cur.graph.modules[state.module];
    var picked = null;
    if (mod) {
      for (var i = 0; i < mod.nodes.length; i++) {
        if (mod.nodes[i].id === state.node) picked = mod.nodes[i];
      }
    }
    if (!picked) {
      return '<p class="kicker">MODULE DETAIL</p><div class="empty-side">尚未选择模块<br>点击左侧色块查看 shape、文件和函数。</div>';
    }
    var kindName = { tensor: '张量', weight: '权重', op: '算子', fusion: '融合' }[picked.kind] || picked.kind;
    return '<p class="kicker">MODULE DETAIL</p><h2>' + esc(picked.name) + '</h2><p>' + esc(kindName) + '</p>' +
      (picked.shape ? '<p class="shape">' + esc(picked.shape) + '</p>' : '') +
      '<dl><dt>文件</dt><dd>' + esc(picked.file) + '</dd><dt>函数</dt><dd>' + esc(picked.symbol) + '</dd></dl>' +
      (picked.detail ? '<p>' + esc(picked.detail) + '</p>' : '');
  }

  function paintSide(cur) {
    document.getElementById('side').innerHTML = detailHtml(cur);
  }

  function paint() {
    var cur = current();
    var stage = document.getElementById('stage');
    if (!cur || !cur.graph) {
      stage.innerHTML = '';
      paintSide(null);
      return;
    }
    var sec = sectionAt(cur.graph);
    if (paperGraph) {
      paperGraph.dispose();
      paperGraph = null;
    }
    var scene = sceneFor(cur, sec);
    stage.innerHTML = pipe(cur) + headHtml(sec) + '<div class="paper-wrap"><div id="paper"></div></div>';
    draw(scene);
    paintSide(cur);
  }

  function fillSelects() {
    var list = models();
    var modelSel = document.getElementById('modelSel');
    var verSel = document.getElementById('verSel');
    modelSel.innerHTML = list.map(function (m) {
      return '<option value="' + esc(m.id) + '">' + esc(m.label) + '</option>';
    }).join('');
    if (!state.modelId && list[0]) state.modelId = list[0].id;
    modelSel.value = state.modelId;
    var family = null;
    for (var i = 0; i < list.length; i++) if (list[i].id === state.modelId) family = list[i];
    var versions = family ? versionsOf(family) : [];
    verSel.innerHTML = versions.map(function (v) {
      return '<option value="' + esc(v.id) + '">' + esc(v.id) + '</option>';
    }).join('');
    if (!state.versionId || !versions.some(function (v) { return v.id === state.versionId; })) {
      state.versionId = versions[0] ? versions[0].id : '';
    }
    verSel.value = state.versionId;
  }

  function bind() {
    document.getElementById('modelSel').addEventListener('change', function (e) {
      state.modelId = e.target.value;
      state.versionId = '';
      state.section = 0;
      state.module = null;
      state.node = null;
      state.attn = null;
      fillSelects();
      paint();
    });
    document.getElementById('verSel').addEventListener('change', function (e) {
      state.versionId = e.target.value;
      state.module = null;
      state.node = null;
      paint();
    });
    document.getElementById('stage').addEventListener('click', function (e) {
      var secBtn = e.target.closest('[data-section]');
      if (secBtn) {
        state.section = parseInt(secBtn.getAttribute('data-section'), 10);
        state.module = null;
        state.node = null;
        state.attn = null;
        paint();
        return;
      }
      var attnBtn = e.target.closest('[data-attn]');
      if (attnBtn) {
        state.attn = attnBtn.getAttribute('data-attn');
        state.module = null;
        state.node = null;
        paint();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    fillSelects();
    bind();
    paint();
  });
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.type !== 'pae-theme') return;
    paint();
  });
})();

(function () {
  'use strict';

  var KIND = { tensor: 'TENSOR', weight: 'WEIGHT', op: 'OP', fusion: 'FUSION', cache: 'CACHE' };
  var FILL = {
    tensor: { fill: '#e7f6df', stroke: '#c5e0b4', ink: '#2f6b45' },
    weight: { fill: '#f6ead2', stroke: '#e4cf9e', ink: '#7a5a22' },
    op: { fill: '#fff2ac', stroke: '#ead56a', ink: '#6a5a16' },
    fusion: { fill: '#fbe7e6', stroke: '#f0c9c7', ink: '#8a4548' },
    cache: { fill: '#e3eef8', stroke: '#b5cbe4', ink: '#2a5278' },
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
    attn: null,
    open: null,
    focus: null,
    end: null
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

  function opLine(mod) {
    if (!mod) return '';
    return mod.nodes.filter(function (n) { return n.kind === 'op'; }).map(function (n) { return n.name; }).join(' · ');
  }

  function bookCaption(mod) {
    var summary = mod && mod.summary ? mod.summary : '';
    var ops = opLine(mod);
    if (summary && ops) return summary + ' ' + ops;
    return summary || ops;
  }

  function bookBtn(b) {
    var on = state.end === b.id ? ' is-on' : '';
    return '<button type="button" class="book' + on + '" data-end="' + esc(b.id) + '"><b>' + esc(b.label) + '</b></button>';
  }

  function pipe(cur) {
    var g = cur.graph;
    var html = '<div class="pipe">';
    (g.bookends && g.bookends.head || []).forEach(function (b) {
      html += bookBtn(b) + '<span class="chev">›</span>';
    });
    g.sections.forEach(function (sec, i) {
      var on = !state.end && i === state.section ? ' is-on' : '';
      html += '<button type="button" class="pill' + on + '" data-section="' + i + '"><b>' + layerSpan(sec) + '</b></button>';
      html += '<span class="chev">›</span>';
    });
    (g.bookends && g.bookends.tail || []).forEach(function (b, i) {
      if (i) html += '<span class="chev">›</span>';
      html += bookBtn(b);
    });
    html += '</div>';
    return html;
  }

  function legend() {
    return '<div class="legend"><span><i class="t"></i>TENSOR</span><span><i class="w"></i>WEIGHT</span><span><i class="o"></i>OP</span><span><i class="f"></i>FUSION</span><span><i class="c"></i>CACHE</span></div>';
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

  function columnScene(pack, modId, prefix) {
    var H = 62;
    var pitchY = 112;
    var maxCol = 0;
    var maxRow = 0;
    pack.nodes.forEach(function (n) {
      maxCol = Math.max(maxCol, n.col || 0);
      maxRow = Math.max(maxRow, n.row || 0);
    });
    var cols = maxCol + 1;
    var pitchX = Math.min(260, Math.floor((1040 - 32) / cols));
    var W = pitchX - 14;
    var x0 = Math.max(16, Math.floor((1040 - cols * pitchX) / 2));
    var nodes = [];
    var byId = {};
    pack.nodes.forEach(function (n) {
      var hh = cardHeight(n.kind, n.name, n.shape, W, H);
      var b = box(prefix + n.id, n.kind, n, modId, x0 + (n.col || 0) * pitchX, 16 + (n.row || 0) * pitchY, W, hh);
      nodes.push(b);
      byId[n.id] = b;
    });
    var edges = [];
    pack.edges.forEach(function (e) {
      var a = byId[e[0]];
      var b = byId[e[1]];
      var route = e[2] || '';
      var land = e[3] || '';
      if (!route) {
        if (Math.abs(a.y - b.y) < 8) route = a.x < b.x ? 'right' : 'left';
        else route = 'down';
      }
      edges.push({ a: a.id, b: b.id, route: route, land: land, sdx: 0, tdx: e[4] || 0 });
    });
    return { nodes: nodes, edges: edges, height: 16 + (maxRow + 1) * pitchY + 28, width: 1040 };
  }

  function fusionScene(fusion) {
    return columnScene(fusion.inner, 'fusion-inner', 'i-');
  }

  function sceneFor(cur, sec) {
    if (state.end && cur.graph.modules[state.end]) {
      return columnScene(cur.graph.modules[state.end], state.end, 'e-');
    }
    if (state.open) {
      var opened = findNode(cur.graph.modules[state.open.modId], state.open.id);
      if (opened && opened.inner) return fusionScene(opened);
      state.open = null;
      state.focus = null;
    }
    var g = cur.graph;
    var attnKey = attnId(sec);
    var attn = g.modules[attnKey];
    var mlp = g.modules[sec.mlp];
    var nodes = [];
    var edges = [];
    var W = 150;
    var H = 62;
    var CX = 280;
    var li = sec.li ? g.modules.li : null;
    var resid = g.modules.resid;

    function rec(mod, id) {
      for (var i = 0; i < mod.nodes.length; i++) {
        if (mod.nodes[i].id === id) return mod.nodes[i];
      }
      return null;
    }
    function add(id, kind, record, modId, x, yy, w, h, title) {
      var name = title || (record ? record.name : '');
      var shape = record ? record.shape : '';
      nodes.push(box(id, kind, record, modId, x, yy, w, cardHeight(kind, name, shape, w, h), title));
    }
    function link(a, b, route, land, sdx) {
      edges.push({ a: a, b: b, route: route || 'down', land: land || '', sdx: sdx || 0 });
    }
    function label(id, text, x, yy, w) {
      var lines = String(text).split('\n').length;
      add(id, 'label', null, null, x, yy, w || 280, lines > 1 ? 36 : 20, text);
    }
    function cx(center, w) {
      return center - w / 2;
    }

    var y = 8;
    add('h-prev', 'tensor', rec(resid, 'hprev'), 'resid', cx(CX - 120, W), y, W, H);
    add('r-prev', 'tensor', rec(resid, 'rprev'), 'resid', cx(CX + 120, W), y, W, H);
    link('h-prev', 'n-in');
    link('r-prev', 'n-in');
    y += 108;
    add('n-in', 'op', rec(resid, 'nin'), 'resid', cx(CX, 250), y, 250, H);
    add('n-in-w', 'weight', rec(resid, 'ninw'), 'resid', cx(CX + 250, W), y, W, H);
    link('n-in-w', 'n-in');
    link('n-in', 'a-h');
    y += 108;
    add('a-h', 'tensor', rec(attn, 'h'), attnKey, cx(CX - 120, W), y, W, H);
    add('a-w', 'weight', rec(attn, 'w_mla'), attnKey, cx(CX + 120, W), y, W, H);
    link('a-h', 'a-prolog');
    link('a-w', 'a-prolog');
    y += 108;
    add('a-prolog', 'fusion', rec(attn, 'prolog'), attnKey, cx(CX, 210), y, 210, H);
    if (li) {
      add('a-qc', 'tensor', rec(li, 'qc'), 'li', 700, y, W, H);
      add('a-wk', 'weight', rec(li, 'wk'), 'li', 860, y, W, H);
      link('a-prolog', 'a-qc', 'right');
      link('a-qc', 'a-qli');
      link('a-wk', 'a-kli');
    }
    y += 108;
    add('a-ql', 'tensor', rec(attn, 'ql'), attnKey, 36, y, W, H);
    add('a-qpe', 'tensor', rec(attn, 'qpe'), attnKey, 198, y, W, H);
    add('a-kv', 'cache', rec(attn, 'kv'), attnKey, 360, y, W, H);
    link('a-prolog', 'a-ql', 'down', '', -80);
    link('a-prolog', 'a-qpe', 'down', '', -7);
    link('a-prolog', 'a-kv', 'down', '', 80);
    link('a-ql', 'a-sfa', 'down', 'src');
    link('a-qpe', 'a-sfa', 'down', 'src');
    link('a-kv', 'a-sfa', 'down', 'src');
    if (li) {
      add('a-qli', 'tensor', rec(li, 'qli'), 'li', 700, y, W, H);
      add('a-kli', 'tensor', rec(li, 'kli'), 'li', 860, y, W, H);
      link('a-qli', 'a-li', 'down', 'src');
      link('a-kli', 'a-kcache', 'down', 'src');
      y += 108;
      add('a-kcache', 'cache', rec(li, 'kcache'), 'li', 860, y, W, H);
      link('a-kcache', 'a-li', 'down', 'src');
      y += 108;
      add('a-li', rec(li, 'li').kind, rec(li, 'li'), 'li', cx(840, 220), y, 220, H);
      link('a-li', 'a-topk');
    }
    y += 108;
    add('a-sfa', 'op', rec(attn, 'sfa'), attnKey, 36, y, 474, H);
    add('a-topk', 'tensor', li ? rec(li, 'topk') : rec(attn, 'topk'), li ? 'li' : attnKey, li ? cx(840, W) : 700, y, W, H);
    link('a-topk', 'a-sfa', 'left');
    link('a-sfa', 'a-ao');
    y += 108;
    add('a-ao', 'tensor', rec(attn, 'ao'), attnKey, cx(CX - 120, W), y, W, H);
    add('a-wo', 'weight', rec(attn, 'wo'), attnKey, cx(CX + 120, W), y, W, H);
    link('a-ao', 'a-vup');
    link('a-wo', 'a-vup');
    y += 108;
    add('a-vup', 'op', rec(attn, 'vup'), attnKey, cx(CX, 230), y, 230, H);
    link('a-vup', 'a-vu');
    y += 108;
    add('a-vu', 'tensor', rec(attn, 'vu'), attnKey, cx(CX - 120, W), y, W, H);
    add('a-ow', 'weight', rec(attn, 'ow'), attnKey, cx(CX + 120, W), y, W, H);
    link('a-vu', 'a-o');
    link('a-ow', 'a-o');
    y += 108;
    add('a-o', 'op', rec(attn, 'o'), attnKey, cx(CX, 220), y, 220, H);
    link('a-o', 'n-post');
    y += 108;
    add('n-post', 'op', rec(resid, 'npost'), 'resid', cx(CX, 250), y, 250, H);
    add('n-post-w', 'weight', rec(resid, 'npostw'), 'resid', cx(CX + 250, W), y, W, H);
    link('n-post-w', 'n-post');
    link('n-post', 'm-h', 'down', 'low');
    y += 132;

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
      link('m-ids', 'm-gmm1', 'skirt', 'card');
      link('m-ids', 'm-fuse', 'skirt', 'out');
      link('m-wts', 'm-fuse', 'skirt', 'right');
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
      add('m-fuse', 'fusion', rec(mlp, 'fuse'), sec.mlp, 70, y, 420, H);
      link('m-fuse', 'm-out');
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
      link('m-down', 'm-out');
    }
    y += 108;
    add('m-out', 'tensor', rec(mlp, 'out'), sec.mlp, cx(CX, W), y, W, H);
    add('m-res', 'tensor', rec(mlp, 'res'), sec.mlp, 36, y, W, H);
    y += H + 28;

    return {
      nodes: nodes,
      edges: edges,
      height: y,
      width: 1040,
      attn: attn,
      mlp: mlp,
      liCaption: li ? (sec.li === 'some' ? 'Lightning Indexer · 仅 LI 层' : 'Lightning Indexer') : ''
    };
  }

  function lineBudget(w) {
    return Math.max(8, Math.floor((w - 20) / 5.8));
  }

  function titleLines(text, w) {
    var s = text || '';
    var max = Math.max(8, Math.floor((w - 24) / 7.2));
    if (s.length <= max) return [s];
    var cut = s.lastIndexOf('_', max);
    if (cut < 4) cut = max;
    else cut += 1;
    var rest = s.slice(cut);
    if (rest.length > max) rest = rest.slice(0, max - 1) + '…';
    return [s.slice(0, cut), rest];
  }

  function cardHeight(kind, title, shape, w, h) {
    var title2 = titleLines(title || '', w).length > 1;
    var shape2 = (kind === 'tensor' || kind === 'weight') && shapeLines(shape || '', w).length > 1;
    if (title2 && shape2) return Math.max(h, 94);
    if (shape2) return Math.max(h, 80);
    if (title2) return Math.max(h, 78);
    return h;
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
    function addFrame(ids, title) {
      var box = null;
      ids.forEach(function (id) {
        var n = null;
        for (var i = 0; i < scene.nodes.length; i++) {
          if (scene.nodes[i].id === id) n = scene.nodes[i];
        }
        if (!n) return;
        if (!box) box = { x: n.x, y: n.y, r: n.x + n.w, b: n.y + n.h };
        else {
          box.x = Math.min(box.x, n.x);
          box.y = Math.min(box.y, n.y);
          box.r = Math.max(box.r, n.x + n.w);
          box.b = Math.max(box.b, n.y + n.h);
        }
      });
      if (!box) return;
      var pad = 12;
      var head = 32;
      paperGraph.addNode({
        id: 'frame-' + ids[0],
        shape: 'rect',
        x: box.x - pad,
        y: box.y - head,
        width: box.r - box.x + pad * 2,
        height: box.b - box.y + head + pad,
        zIndex: -1,
        markup: [
          { tagName: 'rect', selector: 'body' },
          { tagName: 'text', selector: 'caption' }
        ],
        attrs: {
          body: {
            fill: 'none',
            stroke: document.documentElement.classList.contains('pae-theme-dark') ? '#3a453f' : '#d5ddd6',
            strokeWidth: 1,
            strokeDasharray: '6 4',
            rx: 14,
            ry: 14,
            pointerEvents: 'none'
          },
          caption: {
            text: title,
            fill: '#5c6b63',
            fontSize: 13,
            fontWeight: 650,
            textAnchor: 'start',
            refX: 14,
            refY: 18
          }
        }
      });
    }
    var liMember = { 'a-qc': 1, 'a-wk': 1, 'a-qli': 1, 'a-kli': 1, 'a-kcache': 1, 'a-li': 1, 'a-topk': 1 };
    var attnIds = [];
    var liIds = [];
    var mlpIds = [];
    scene.nodes.forEach(function (n) {
      if (liMember[n.id]) liIds.push(n.id);
      else if (n.id.indexOf('a-') === 0) attnIds.push(n.id);
      if (n.id.indexOf('m-') === 0 && n.id !== 'm-out' && n.id !== 'm-res') mlpIds.push(n.id);
    });
    addFrame(attnIds, 'Attention');
    addFrame(liIds, scene.liCaption || 'Lightning Indexer');
    addFrame(mlpIds, scene.mlp && scene.mlp.label === 'MoE' ? 'MoE' : 'FFN');
    scene.nodes.forEach(function (n) {
      var tone = FILL[n.kind] || FILL.op;
      var selected = state.focus ? (n.modId === 'fusion-inner' && state.focus === n.rec.id) : (state.node && n.rec && state.module === n.modId && state.node === n.rec.id);
      if (n.kind === 'label') {
        var lines = String(n.title || '').split('\n');
        var attrs = { body: { fill: 'transparent', stroke: 'transparent' } };
        var markup = [{ tagName: 'rect', selector: 'body' }];
        lines.forEach(function (line, i) {
          markup.push({ tagName: 'text', selector: 'l' + i });
          attrs['l' + i] = {
            text: line,
            fill: '#5c6b63',
            fontSize: 13,
            fontWeight: 650,
            textAnchor: 'start',
            refX: 0,
            refY: 14 + i * 16
          };
        });
        paperGraph.addNode({
          id: n.id,
          shape: 'rect',
          x: n.x,
          y: n.y,
          width: n.w,
          height: n.h,
          markup: markup,
          attrs: attrs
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
      var titles = titleLines(n.title, n.w);
      var two = titles.length > 1;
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
          { tagName: 'text', selector: 'title2' },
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
            text: KIND[n.kind] || '',
            fill: tone.ink,
            fontSize: 10,
            fontWeight: 700,
            letterSpacing: 0.4,
            refX: 12,
            refY: 16,
            textAnchor: 'start'
          },
          title: {
            text: titles[0] || '',
            fill: '#243028',
            fontSize: two ? 12 : ((n.title || '').length > 26 ? 11 : 13),
            fontWeight: 650,
            refX: 12,
            refY: 32,
            textAnchor: 'start'
          },
          title2: {
            text: two ? titles[1] : ' ',
            fill: '#243028',
            fontSize: 12,
            fontWeight: 650,
            refX: 12,
            refY: 46,
            textAnchor: 'start'
          },
          sub: {
            text: (n.kind === 'tensor' || n.kind === 'weight') ? (shapeLines(n.sub, n.w)[0] || '') : fitLine(n.sub, n.w),
            fill: '#7d8b82',
            fontSize: 11,
            refX: 12,
            refY: two ? 64 : 50,
            textAnchor: 'start'
          },
          sub2: {
            text: (n.kind === 'tensor' || n.kind === 'weight') ? (shapeLines(n.sub, n.w)[1] || ' ') : ' ',
            fill: '#7d8b82',
            fontSize: 11,
            refX: 12,
            refY: two ? 80 : 66,
            textAnchor: 'start'
          }
        },
        data: { rec: n.rec, modId: n.modId }
      });
    });
    var FLOW = '#3e6554';
    var WEIGHT_LINE = '#927042';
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
      if (route === 'skirt') {
        var leaveDx = e.land === 'right' ? 40 : (e.land === 'out' ? -40 : 0);
        var sax = ab.x + ab.width / 2 + leaveDx;
        var sbx = bb.x + bb.width / 2;
        var yLeave = ab.y + ab.height + 16;
        var yEnter = bb.y - 16;
        var channel = e.land === 'gutter' ? 14 : (e.land === 'right' ? ab.x + ab.width + 18 : (e.land === 'out' ? ab.x - 42 : ab.x - 18));
        var enterX = e.land === 'gutter' ? sbx : (e.land === 'right' ? bb.x + bb.width - 48 : (e.land === 'out' ? bb.x + 22 : bb.x + 36));
        vertices = [
          { x: sax, y: yLeave },
          { x: channel, y: yLeave },
          { x: channel, y: yEnter },
          { x: enterX, y: yEnter }
        ];
        source = { cell: e.a, anchor: { name: 'bottom', args: { dx: leaveDx } } };
        target = { cell: e.b, anchor: { name: 'top', args: { dx: enterX - sbx } } };
      } else if (route === 'down') {
        var ax = ab.x + ab.width / 2 + (e.sdx || 0);
        var dx = 0;
        if (e.land === 'src') dx = ax - (bb.x + bb.width / 2);
        else if (e.tdx) dx = e.tdx;
        else if (weightIn && tensorIn && (toKind === 'op' || toKind === 'fusion')) dx = fromWeight ? 26 : -26;
        var bx = bb.x + bb.width / 2 + dx;
        straight = Math.abs(ax - bx) < 1.5;
        if (!straight) {
          var gapTop = ab.y + ab.height;
          var bus = e.land === 'low' ? bb.y - 18 : gapTop + Math.max(18, (bb.y - gapTop) / 2);
          vertices = [{ x: ax, y: bus }, { x: bx, y: bus }];
        }
        source = { cell: e.a, anchor: { name: 'bottom', args: { dx: e.sdx || 0 } } };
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
    function residualArrow(fromId, toId, into) {
      var from = nodeById(fromId);
      var to = nodeById(toId);
      if (!from || !to) return;
      var railX = 14;
      var yLeave = from.y + from.h / 2;
      var yEnter = into === 'left' ? to.y + to.h / 2 : to.y - 16;
      var xEnter = into === 'left' ? to.x : to.x + to.w / 2;
      var yTarget = into === 'left' ? yEnter : to.y;
      var vertices = [
        { x: railX, y: yLeave },
        { x: railX, y: yEnter }
      ];
      if (into !== 'left') vertices.push({ x: xEnter, y: yEnter });
      paperGraph.addEdge({
        source: { x: from.x, y: yLeave },
        target: { x: xEnter, y: yTarget },
        vertices: vertices,
        router: { name: 'normal' },
        connector: { name: 'rounded', args: { radius: 8 } },
        attrs: {
          line: {
            stroke: FLOW,
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            strokeDasharray: 0,
            targetMarker: arrow(FLOW),
            sourceMarker: null
          }
        }
      });
    }
    residualArrow('n-post', 'm-res', 'top');
    paperGraph.on('node:click', function (args) {
      var data = args.node.getData() || {};
      if (!data.rec) return;
      if (data.modId === 'fusion-inner') {
        state.focus = data.rec.id;
        state.module = 'fusion-inner';
        state.node = data.rec.id;
        paint();
        return;
      }
      if (data.rec.inner) {
        state.open = { modId: data.modId, id: data.rec.id };
        state.focus = null;
        state.module = data.modId;
        state.node = data.rec.id;
        paint();
        return;
      }
      state.module = data.modId;
      state.node = data.rec.id;
      paint();
    });
  }

  function headHtml(sec, cur) {
    if (state.open && cur) {
      var fusion = findNode(cur.graph.modules[state.open.modId], state.open.id);
      var name = fusion ? fusion.name : '';
      return '<div class="ghead"><div><button type="button" class="back" data-back>返回</button><h2>' + esc(name) + '</h2><p>这一次调用内部的算子。外面的色块仍是这一整个核。</p></div>' + legend() + '</div>';
    }
    if (state.end && cur && cur.graph.modules[state.end]) {
      var endMod = cur.graph.modules[state.end];
      return '<div class="ghead"><div><h2>' + esc(endMod.title) + '</h2><p>' + esc(bookCaption(endMod)) + '</p></div>' + legend() + '</div>';
    }
    return '<div class="ghead"><div><h2>' + layerSpan(sec) + ' 同构</h2><p>' + esc(sec.title) + ' · ' + esc(sec.note) + '</p></div>' + legend() + '</div>';
  }

  function detailHtml(cur) {
    if (state.open && cur) {
      var fusion = findNode(cur.graph.modules[state.open.modId], state.open.id);
      var picked = fusion;
      if (state.focus && fusion && fusion.inner) {
        for (var j = 0; j < fusion.inner.nodes.length; j++) {
          if (fusion.inner.nodes[j].id === state.focus) picked = fusion.inner.nodes[j];
        }
      }
      if (!picked) {
        return '<p class="kicker">MODULE DETAIL</p><div class="empty-side">尚未选择模块<br>点击左侧色块查看 shape、文件和函数。</div>';
      }
      return nodeDetail(picked);
    }
    if (state.end && cur && !state.node) {
      var endMod = cur.graph.modules[state.end];
      if (endMod) {
        return '<p class="kicker">MODULE DETAIL</p><h2>' + esc(endMod.title) + '</h2><p>' + esc(bookCaption(endMod)) + '</p>';
      }
    }
    if (!state.module || !state.node || !cur) {
      return '<p class="kicker">MODULE DETAIL</p><div class="empty-side">尚未选择模块<br>点击 FUSION 色块查看内部算子，点击其他色块查看 shape、文件和函数。</div>';
    }
    var mod = cur.graph.modules[state.module];
    var pickedOuter = null;
    if (mod) {
      for (var i = 0; i < mod.nodes.length; i++) {
        if (mod.nodes[i].id === state.node) pickedOuter = mod.nodes[i];
      }
    }
    if (!pickedOuter) {
      return '<p class="kicker">MODULE DETAIL</p><div class="empty-side">尚未选择模块<br>点击 FUSION 色块查看内部算子，点击其他色块查看 shape、文件和函数。</div>';
    }
    return nodeDetail(pickedOuter);
  }

  function nodeDetail(picked) {
    var kindName = { tensor: '张量', weight: '权重', op: '算子', fusion: '融合', cache: 'KV Cache' }[picked.kind] || picked.kind;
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
    stage.innerHTML = pipe(cur) + headHtml(sec, cur) + '<div class="paper-wrap"><div id="paper"></div></div>';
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
      state.open = null;
      state.focus = null;
      state.end = null;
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
      var back = e.target.closest('[data-back]');
      if (back) {
        state.open = null;
        state.focus = null;
        state.module = null;
        state.node = null;
        paint();
        return;
      }
      var endBtn = e.target.closest('[data-end]');
      if (endBtn) {
        state.end = endBtn.getAttribute('data-end');
        state.module = null;
        state.node = null;
        state.open = null;
        state.focus = null;
        paint();
        return;
      }
      var secBtn = e.target.closest('[data-section]');
      if (secBtn) {
        state.section = parseInt(secBtn.getAttribute('data-section'), 10);
        state.module = null;
        state.node = null;
        state.attn = null;
        state.open = null;
        state.focus = null;
        state.end = null;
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

/* ui.js — 可视化渲染层（纯浏览器；window.PA.ui）
 *
 * 职责：三区布局内容渲染 —— 顶部摘要、左树（结构层/遍/卡）、
 * 右侧算子条带 canvas（含利用率色带）+ 详情抽屉 + 三作用域统计表；
 * 以及通用对话框 / 进度模态 / 吐司。所有文案中文。
 *
 * 视图模型 vm（由 main.js 构建）：
 *   { id, rec, meta, segs: Map<rankKey, seg> }，seg 为完整解析结果
 *   （含 rows/map/minStart/windows/passes/markers，seg.js parse 输出）。
 * 选中描述 sel：{ rk: 数据来源 rankKey, kind:'file'|'pre'|'post'|'pass'|'layer',
 *                 passIdx, w0, w1, st? }（st = stage 下标，run 显示用）
 * run 下 pass/layer 经「第 k 个模型遍」换算到该卡 seg.passes 下标。
 */
(function (root, factory) {
  var api = factory();
  root.PA = root.PA || {};
  root.PA.ui = api;
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self
  : this,
function () {
  'use strict';

  var g = typeof globalThis !== 'undefined' ? globalThis
        : typeof window !== 'undefined' ? window
        : typeof self !== 'undefined' ? self : this;
  var U = g.PA.util, SEM = g.PA.models.SEMANTICS, D = g.PA.dataset;
  var MODELS = g.PA.models.MODELS;
  if (!U || !SEM || !D) throw new Error('ui.js: 请先加载 util/models/seg/stats/dataset.js');
  var $ = function (id) { return document.getElementById(id); };
  var app = null;             // main.js 注入的应用回调
  var vm = null;              // 当前数据集视图模型
  var sel = null;             // 当前选中描述
  var scopeChoice = 'A';      // 统计表作用域按钮
  var kernRects = [];         // 条带命中缓存 [rect]
  var rowH = 13, utilH = 7;

  /* ---------------- 通用 DOM ---------------- */
  function h(tag, cls, txt) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (txt != null) el.textContent = txt;
    return el;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  /* ---------------- 吐司 ---------------- */
  function toast(text, kind) {
    var t = h('div', 'toast ' + (kind || ''), text);
    $('toasts').appendChild(t);
    setTimeout(function () { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; }, 3600);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 4000);
  }

  /* ---------------- 对话框 / 进度模态 ---------------- */
  function dialog() { return { mask: $('mask'), title: $('dgTitle'), body: $('dgBody'), foot: $('dgFoot') }; }
  function showDlg(title, bodyEl, footEl) {
    var d = dialog();
    clear(d.title); clear(d.body); clear(d.foot);
    d.title.appendChild(document.createTextNode(title));
    if (bodyEl) d.body.appendChild(bodyEl);
    if (footEl) d.foot.appendChild(footEl);
    d.mask.classList.add('show');
    return d;
  }
  function hideDlg() { dialog().mask.classList.remove('show'); }
  function btnRow(btns) {
    var f = h('div', '');
    btns.forEach(function (b) {
      var el = h('button', b.cls || '', b.label);
      el.onclick = function () { if (b.fn) b.fn(el); };
      if (b.danger) el.classList.add('danger');
      if (b.primary) el.classList.add('primary');
      f.appendChild(el);
    });
    return f;
  }
  /** 确认框 → Promise<bool> */
  function confirmBox(title, bodyHtml, opts) {
    opts = opts || {};
    return new Promise(function (res) {
      var body = h('div', '');
      body.innerHTML = bodyHtml || '';
      var foot = btnRow([
        { label: opts.okLabel || '确定', primary: true, fn: function () { hideDlg(); res(true); } },
        { label: '取消', fn: function () { hideDlg(); res(false); } }
      ]);
      showDlg(title, body, foot);
    });
  }
  /** 进度模态：update(pct,msg) / fail(msg) / done(msg)；opts.log=true 时返回
   * log(cls, text)：cls ∈ 'ok'|'err'|'warn'|'dim'，追加到模态内滚动日志（导入回显用）。
   * opts.title：对话框标题（默认「解析进度」）。 */
  function progressBox(title, opts) {
    opts = opts || {};
    var body = h('div', '');
    body.appendChild(h('div', '', title));
    var bar = h('div'); bar.id = 'prog';
    var fill = h('i');
    bar.appendChild(fill);
    var msgEl = h('div', '', '准备中…');
    msgEl.style.marginTop = '6px'; msgEl.style.color = 'var(--fg2)'; msgEl.style.fontSize = '12px';
    body.appendChild(bar); body.appendChild(msgEl);
    var warnEl = h('div', 'warnbox');
    warnEl.style.display = 'none';
    body.appendChild(warnEl);
    var logBox = null;
    if (opts.log) { logBox = h('div', ''); logBox.id = 'prog-log'; body.appendChild(logBox); }
    showDlg(opts.title || '解析进度', body, null);
    var done = false;
    return {
      update: function (pct, msg) {
        if (done) return;
        fill.style.width = Math.round((pct || 0) * 100) + '%';
        msgEl.textContent = msg || '';
      },
      warn: function (msg) {
        warnEl.style.display = 'block';
        warnEl.appendChild(h('div', '', msg));
      },
      log: function (cls, text) {
        if (!logBox || done) return;
        var d = h('div', 'il' + (cls ? ' il-' + cls : ''), text);
        logBox.appendChild(d);
        logBox.scrollTop = logBox.scrollHeight;
      },
      fail: function (err) {
        done = true;
        clear(dialog().foot);
        dialog().foot.appendChild(btnRow([{ label: '关闭', fn: hideDlg }]));
        var eb = h('div', 'errbox');
        eb.textContent = (err && err.message) ? err.message : String(err);
        body.insertBefore(eb, warnEl);
        fill.style.width = '100%';
        msgEl.textContent = '导入失败';
      },
      done: function (msg) {
        done = true;
        fill.style.width = '100%';
        msgEl.textContent = msg || '完成';
        clear(dialog().foot);
        dialog().foot.appendChild(btnRow([{ label: '完成', primary: true, fn: hideDlg }]));
      }
    };
  }

  /* ---------------- 算子类型/颜色 ---------------- */
  var COMM_KW = ['hccl', 'rccl', 'allreduce', 'allgather', 'reducescatter', 'hccs',
    'receive', 'notify', 'remote', 'sendrecv', 'comm_', 'memcpyasync'];
  var SWA_KW = [], C4A_KW = [], C128A_KW = [], MOE_KW = [];
  MODELS.forEach(function (m) {
    (m.typeHints.SWA || []).forEach(function (k) { if (SWA_KW.indexOf(k) < 0) SWA_KW.push(k); });
    (m.typeHints.C4A || []).forEach(function (k) { if (C4A_KW.indexOf(k) < 0) C4A_KW.push(k); });
    (m.typeHints.C128A || []).forEach(function (k) { if (C128A_KW.indexOf(k) < 0) C128A_KW.push(k); });
    (m.typeHints.MoE || []).forEach(function (k) { if (MOE_KW.indexOf(k) < 0) MOE_KW.push(k); });
  });
  function hasAny(name, kws) {
    for (var i = 0; i < kws.length; i++) {
      var k = kws[i];
      if (k.length >= 3 && name.indexOf(k) >= 0) return true;
    }
    return false;
  }
  var CAT = { SWA: 'c-swa', C4A: 'c-c4a', C128A: 'c-c128', MoE: 'c-moe', comm: 'c-comm', cast: 'c-cast',
              argmax: 'c-arg', marker: 'c-mark', other: 'c-other' };
  function catOf(name) {
    if (!name) return 'other';
    if (name.indexOf('HcPre') === 0 || name.indexOf('HcPost') === 0) return 'marker';
    if (name.indexOf('Cast') >= 0 && name.indexOf('ArgMax') < 0) return 'cast';
    if (name.indexOf('ArgMax') >= 0) return 'argmax';
    if (hasAny(name, COMM_KW)) return 'comm';
    if (hasAny(name, MOE_KW)) return 'MoE';       // MegaMoe… 含 Moe；先于注意层判定
    if (hasAny(name, SWA_KW)) return 'SWA';
    if (hasAny(name, C4A_KW)) return 'C4A';
    if (hasAny(name, C128A_KW)) return 'C128A';
    return 'other';
  }
  function catColor(cat) {
    var v = CAT[cat] || 'c-other';
    var css = getComputedStyle(document.documentElement).getPropertyValue('--' + v).trim();
    return css || '#6e8296';
  }
  function themeColor(name, fallback) {
    var css = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return css || fallback;
  }
  /** 模型展开表第 j 层类型（1 起），未命中返回 null */
  function modelLayerType(model, j) {
    if (model && model._expanded && model._expanded[j]) return model._expanded[j].type;
    return null;
  }
  /** 注意层类型 → 颜色（仅模型库已知类型；未知返回 null） */
  function tyColorOf(ty) {
    return ty === 'SWA' ? catColor('SWA') : ty === 'C4A' ? catColor('C4A')
      : ty === 'C128A' ? catColor('C128A') : null;
  }
  /** 半层窗的阶段名（kind 未知返回 null） */
  function nameOfPhase(w) {
    return w.kind === 'moe' ? 'MoE 阶段' : w.kind === 'attn' ? '注意力阶段' : null;
  }
  /** 半层窗阶段短名（树 tag / 采样窗副标题用） */
  function winKindName(w) {
    return w.kind === 'attn' ? '注意' : w.kind === 'moe' ? 'MoE' : null;
  }
  /** 半层窗颜色：MoE 半层 → MoE 色；注意半层 → 层型色；
   *  kind 未知但模型库层型已知时按「层 = 注意力半层 + MoE 半层」架构假设
   *  （同单位第 2 窗（order=1）视为 MoE 半层），否则灰（other）。 */
  function halfColorOf(model, j, w, order) {
    if (w && w.kind === 'moe') return catColor('MoE');
    if (w && w.kind === 'attn') return tyColorOf(modelLayerType(model, j)) || catColor('other');
    if (!w || !model) return catColor('other');
    var tyC = tyColorOf(modelLayerType(model, j));
    return tyC ? (order === 1 ? catColor('MoE') : tyC) : catColor('other');
  }
  /** 层单位 → 双色 {c1, c2, ty}：左半 = w0 半层色，右半 = w1 半层色 */
  function unitColors(model, g, u) {
    var ty = modelLayerType(model, g);
    var w0 = u.w0, w1 = u.w1;
    var c1 = halfColorOf(model, g, w0, 0);
    var c2 = w1 ? halfColorOf(model, g, w1, 1) : null;
    return { c1: c1, c2: c2, ty: ty };
  }
  /** 层的阶段子行（「注意力阶段」「MoE 阶段」两行，各自窗口/耗时/颜色/可选中）。
   *  base: { rk, passIdx, layerJ, st?, chunkK? } —— 行 sel 复用该基础字段。
   *  kind 未识别时退化为「子窗 1/2」行；单窗层（非 pair）返回空（无细分阶段）。 */
  function phaseRowsOf(model, u, base) {
    var out = [];
    if (!u.w1) return out;
    var g = base.layerJ;
    var named = [u.w0, u.w1].map(function (w) {
      return { w: w, nm: nameOfPhase(w) };
    });
    var list;
    if (named[0].nm && named[1].nm) {
      list = named[0].nm === '注意力阶段' ? named : [named[1], named[0]]; // 注意先行展示
    } else if (named[0].nm || named[1].nm) {
      var known = named[0].nm ? 0 : 1, other = 1 - known;
      list = [named[known], { w: named[other].w, nm: null }];
    } else {
      list = named;
    }
    list.forEach(function (it, i) {
      var w = it.w;
      var sel = {
        rk: base.rk, kind: 'layer', passIdx: base.passIdx,
        w0: w.k, w1: null, phase: true, layerJ: g
      };
      if (base.st != null) { sel.st = base.st; sel.chunkK = base.chunkK; }
      out.push({
        label: it.nm || (i === 0 ? '子窗 1（未识别）' : '子窗 2（未识别）'),
        sub: U.fmtUs(w.e - w.s),
        bw: halfColorOf(model, g, w, i),
        sel: sel
      });
    });
    return out;
  }

  /* ---------------- 层/遍换算（与 dataset.js 同口径） ---------------- */
  function modelPassIndexes(seg) { // seg.passes 中非采样遍的下标序列
    var out = [];
    for (var i = 0; i < seg.passes.length; i++) if (!seg.passes[i].sampling) out.push(i);
    return out;
  }
  function passWindowsOf(seg, pass) { // 模型窗（短窗剔除）
    var out = [];
    for (var i = pass.winLo; i <= pass.winHi; i++) {
      if (!seg.windows[i].short) out.push(seg.windows[i]);
    }
    return out;
  }
  /** 遍 → 层单位 [{w0,w1|null}]；直接复用 dataset.unitsOfWindows（pair 交替校验同口径） */
  function unitsOf(ws) {
    var u = D.unitsOfWindows(ws);
    return u.units.map(function (x) {
      return x.kind === 'pair' ? { w0: x.w0, w1: x.w1 } : { w0: x.w0, w1: null };
    });
  }
  function unitDur(u) {
    return u.w1 ? (u.w1.e - u.w0.s) : (u.w0.e - u.w0.s);
  }
  /** 层单位 → 统计/条带作用域：窗口对（时间域） */
  function pairSpan(u) { return { s: u.w0.s, e: u.w1 ? u.w1.e : u.w0.e }; }

  /* 选中描述对应 (seg, pass, unit, t0, t1)。sel.kind:
   *   file: 全文件；pre/post: 前/后处理时间带；
   *   pass: 该遍 [p.s, p.e]；layer: 该层窗口对。 */
  function resolveSel(vm, sel, seg) {
    var out = { seg: seg, t0: null, t1: null, passIdx: -1, unit: null };
    if (!seg) return out;
    var rk = sel.rk;
    if (sel.kind === 'file') { out.t0 = -Infinity; out.t1 = Infinity; return out; }
    var primaryIdx = 0;
    if (vm.rec.form === 'whole') {
      primaryIdx = vm.rec.primaryIdx || 0;
      var prim = seg.passes[primaryIdx];
      var ws = passWindowsOf(seg, prim);
      if (sel.kind === 'pre') {
        var first = prim && seg.windows[prim.winLo];
        out.t0 = 0; out.t1 = first ? first.s : 0;
      } else if (sel.kind === 'post') {
        var lastW = ws.length ? ws[ws.length - 1] : null;
        out.t0 = lastW ? lastW.e : 0;
        out.t1 = vm.rec.summary ? vm.rec.summary.modelEndUs : (lastW ? lastW.e : 0);
      }
    }
    if (sel.kind === 'pass' || sel.kind === 'layer') {
      var pi = sel.passIdx;
      if (pi == null) pi = primaryIdx;
      if (pi < 0 || pi >= seg.passes.length) return out;
      var p = seg.passes[pi];
      out.passIdx = pi;
      if (sel.kind === 'pass') { out.t0 = p.s; out.t1 = p.e; }
      else if (sel.kind === 'layer' && sel.w0 != null) {
        out.unit = { w0: seg.windows[sel.w0], w1: sel.w1 != null ? seg.windows[sel.w1] : null };
        var sp = pairSpan(out.unit);
        out.t0 = sp.s; out.t1 = sp.e;
      }
    }
    if (sel.kind === 'file' || out.t0 === null) { out.t0 = -Infinity; out.t1 = Infinity; }
    return out;
  }

  /* ---------------- 摘要条 ---------------- */
  function renderSummary() {
    var bar = $('summbar'); clear(bar);
    var rec = vm.rec, meta = vm.meta || {};
    var name = h('span', 'sc-tag', meta.name || rec.name || '未命名数据集');
    name.style.marginRight = '4px';
    bar.appendChild(name);
    kv(bar, '形态', rec.form === 'run' ? 'PP 分卡 run' : '整模型 whole');
    kv(bar, '置信', rec.confidence === 'exact' ? 'exact' : rec.confidence);
    if (rec.model) kv(bar, '模型', rec.model.id);
    if (rec.layers) kv(bar, '层数', String(rec.layers));
    if (rec.form === 'whole') {
      var s = rec.summary || {};
      if (s.modelStartUs != null) kv(bar, '主模型', U.fmtUs(s.modelEndUs - s.modelStartUs));
      if (s.preUs != null) kv(bar, '前处理', U.fmtUs(s.preUs));
      if (s.postUs != null) kv(bar, '后处理', U.fmtUs(s.postUs));
      if (s.specCount != null) kv(bar, '投机推理', s.specCount + ' 次');
      kv(bar, '主遍', String(rec.passes.length ? (rec.primaryIdx + 1) : 0) + '/' + rec.passes.length);
    } else {
      var s2 = rec.summary || {};
      kv(bar, 'Stage', String(s2.nStage || 0));
      kv(bar, 'chunk 切分', (s2.chunkN || 0) + ' 段');
      if (rec.ranges && rec.ranges.length) {
        var rs = rec.ranges.filter(function (r) { return r[1] > 0; })
          .map(function (r) { return r[0] + '-' + r[1]; });
        if (rs.length) kv(bar, '层区间', rs.join(' / '));
      }
    }
    if (rec.warnings && rec.warnings.length) {
      var wb = h('button', 'danger', '警告 ×' + rec.warnings.length);
      wb.style.fontSize = '11px'; wb.style.padding = '1px 8px';
      wb.onclick = function () {
        var body = h('div', '');
        var wb2 = h('div', 'warnbox');
        rec.warnings.forEach(function (w) { wb2.appendChild(h('div', '', w)); });
        body.appendChild(wb2);
        var foot = btnRow([{ label: '关闭', fn: hideDlg }]);
        showDlg('解析警告（' + rec.warnings.length + '）', body, foot);
      };
      bar.appendChild(wb);
    }
    // 数据来源（多卡代表）
    if (rec.form === 'run') {
      var src = h('span', '', '');
      src.style.marginLeft = 'auto'; src.style.color = 'var(--fg3)'; src.style.fontSize = '11px';
      src.textContent = (rec.ranks || []).filter(function (r) { return !r.err; }).length
        + '/' + (rec.ranks || []).length + ' 卡解析成功 · 统计来源：选中卡';
      bar.appendChild(src);
    }
  }
  function kv(bar, k, v) {
    var el = h('span', 'kv');
    el.appendChild(h('span', 'k', k));
    el.appendChild(h('span', 'v', v));
    bar.appendChild(el);
  }

  /* ---------------- 左树 ---------------- */
  /* 树数据节点：{ label, sub, cls?, sel?, cat?, cat2?, children?, nodeCls } */
  function nodeRow(n) {
    var wrap = h('div', 't-node');
    var row = h('div', 't-row');
    if (n.children && n.children.length) {
      var ar = h('span', 'ar', n.closed ? '▸' : '▾');
      row.appendChild(ar);
      n._ar = ar;
      wrap._open = !n.closed;
    } else {
      row.appendChild(h('span', 'ar', ''));
    }
    if (n.bw) {
      var bw = h('i', 'bw');
      bw.style.background = n.bw2
        ? 'linear-gradient(90deg,' + n.bw + ' 50%,' + n.bw2 + ' 50%)'
        : n.bw;
      row.appendChild(bw);
    }
    row.appendChild(h('span', 'lb', n.label));
    if (n.tag) row.appendChild(h('span', 'tag', n.tag));
    if (n.sub) {
      var s = h('span', 'sub', n.sub);
      if (n.subWarn) { s.style.color = 'var(--warn)'; }
      row.appendChild(s);
    }
    if (n.sel) {
      row.onclick = function () {
        if (!sel || !sameSel(sel, n.sel)) { setSel(n.sel); }
      };
      if (sel && sameSel(sel, n.sel)) row.classList.add('sel');
    }
    if (n.rowCls) row.classList.add(n.rowCls);
    wrap.appendChild(row);
    if (n.children && n.children.length) {
      var kids = h('div', 't-children');
      n.children.forEach(function (c) { kids.appendChild(nodeRow(c)); });
      wrap.appendChild(kids);
      if (!wrap._open) kids.style.display = 'none';
      // 箭头区域 = 仅收展；其余行区域：有 sel 先选中（同目标时再收展），无 sel 直接收展
      var toggle = function (forceOpen) {
        var open = forceOpen != null ? forceOpen : kids.style.display === 'none';
        kids.style.display = open ? '' : 'none';
        ar.textContent = open ? '▾' : '▸';
        wrap._open = open;
      };
      row.onclick = function (ev) {
        if (ev.target === ar) { toggle(); return; }
        if (n.sel) {
          var same = sel && sameSel(sel, n.sel);
          var isChunk = n.sel.kind === 'pass' && n.sel.chunkK != null;
          if (!same) { setSel(n.sel); return; }
          // 当前 chunk 再点：保持展开（同级其它项由重绘合拢）；箭头仍可单独收展
          if (isChunk) {
            if (!wrap._open) toggle(true);
            return;
          }
          toggle();
          return;
        }
        toggle();
      };
    }
    return wrap;
  }
  function sameSel(a, b) {
    return a && b && a.kind === b.kind && a.rk === b.rk && a.passIdx === b.passIdx
      && a.w0 === b.w0 && a.w1 === b.w1;
  }

  /** whole：逐遍 → 层单位叶子 + 前/后处理叶 */
  function wholeTree(rec, seg) {
    var rk = sel.rk; // 唯一 rank
    var root = [];
    var model = rec.model;
    // 前处理 / 后处理 / 整份文件
    var fs = [];
    if (rec.summary && rec.summary.preUs > 0) {
      fs.push({ label: '前处理', sub: U.fmtUs(rec.summary.preUs), sel: { rk: rk, kind: 'pre' }, bw: catColor('cast') });
    }
    if (rec.summary && rec.summary.postUs > 0) {
      fs.push({ label: '后处理 / 投机锚', sub: U.fmtUs(rec.summary.postUs), sel: { rk: rk, kind: 'post' }, bw: catColor('argmax') });
    }
    if (fs.length) {
      root.push({ label: '整模型边界', children: fs.concat([
        { label: '整份文件', sel: { rk: rk, kind: 'file' }, bw: '#8b949e' }
      ]) });
    } else {
      root.push({ label: '整份文件', sel: { rk: rk, kind: 'file' }, bw: '#8b949e' });
    }
    if (seg.mode !== 'layered') {
      root.push({ label: '无 HcPre/HcPost 层标记', sub: '退化视图', rowCls: 't1', subWarn: true });
      return root;
    }
    // 各遍
    var per = [];
    for (var pi = 0; pi < seg.passes.length; pi++) {
      var p = seg.passes[pi];
      var ws = passWindowsOf(seg, p);
      var units = unitsOf(ws);
      var rmeta = rec.passes && rec.passes[pi];
      var isPrimary = rmeta && rmeta.isPrimary;
      var label = '遍 ' + (pi + 1) + (p.sampling ? ' · 采样' : (isPrimary ? ' · 主模型' : ' · 模型遍'));
      var sub = p.sampling ? (p.nWin + ' 采样窗 · ' + U.fmtUs(p.d)) : (units.length + ' 层 · ' + U.fmtUs(p.d));
      var pNode = {
        label: label, sub: sub, rowCls: 't1',
        closed: !isPrimary, // 默认只展开主遍的层叶子
        children: [],
        sel: { rk: rk, kind: 'pass', passIdx: pi }
      };
      if (p.sampling) {
        // 采样窗逐窗列出
        for (var w = p.winLo; w <= p.winHi; w++) {
          var ww = seg.windows[w];
          var wNode = {
            label: '采样窗 ' + (w - p.winLo + 1),
            sub: U.fmtUs(ww.e - ww.s) + (ww.kind ? ' · ' + winKindName(ww) : ''),
            sel: { rk: rk, kind: 'layer', passIdx: pi, w0: ww.k, w1: null },
            bw: catColor('marker')
          };
          pNode.children.push(wNode);
        }
        if (!pNode.children.length) pNode.children.push({ label: '（空采样遍）' });
      } else {
        var seen = 0;
        units.forEach(function (u, j) {
          var dur = unitDur(u);
          var isPair = !!u.w1;
          var g = j + 1;
          var col = unitColors(model, g, u);
          // 类型标注：模型库命中 → 层型；否则窗口类型猜测（注意/MoE）
          var w0t = winKindName(u.w0), w1t = u.w1 ? winKindName(u.w1) : null;
          var tagTxt = col.ty || (isPair ? ((w0t || '?') + '+' + (w1t || '?')) : (w0t || '?')) || null;
          var n = {
            label: (isPair ? '层 ' + g : '窗 ' + g),
            tag: tagTxt,
            sub: U.fmtUs(dur),
            bw: col.c1, bw2: col.c2,
            sel: { rk: rk, kind: 'layer', passIdx: pi, w0: u.w0.k, w1: u.w1 ? u.w1.k : null, layerJ: g }
          };
          if (isPair) {
            // 每层可展开出「注意力阶段 / MoE 阶段」两半层行（默认收起）
            n.closed = true;
            n.children = phaseRowsOf(model, u, { rk: rk, passIdx: pi, layerJ: g });
          }
          pNode.children.push(n);
          seen++;
          if (seen >= 300) { pNode.children.push({ label: '…（截断显示）' }); return; }
        });
      }
      per.push(pNode);
    }
    root.push({ label: '遍序列（' + seg.passes.length + '）', rowCls: 't1', children: per });
    return root;
  }

  /** run：stage →（该卡 chunk 遍 → 层叶子） */
  function runTree(rec, segsByKey) {
    var root = [];
    root.push({
      label: '总览', children: [
        { label: '整份文件 · ' + (rec.ranks[0] ? rec.ranks[0].dir : ''), sub: rec.layers ? rec.layers + ' 层' : '',
          sel: { rk: rec.ranks[0].key, kind: 'file' }, bw: '#8b949e' }
      ]
    });
    rec.stages.forEach(function (st, so) {
      var seg = segsByKey.get(st.repKey);
      var rep = (rec.ranks || []).filter(function (r) { return r.key === st.repKey; })[0];
      // 层标签基准：非 weak 时 stage 切片对应全局层号 [lo..hi]（1 起），chunk 内第 j 单位 → 全局 lo+j
      var lo = (st.layerRange && st.layerRange[0] > 0 && rec.confidence !== 'weak') ? st.layerRange[0] : 0;
      var hi = lo ? st.layerRange[1] : 0;
      var okN = 1 + (st.altKeys || []).filter(function (a) { return a.mode !== 'error'; }).length;
      var sNode = {
        label: 'pp' + st.pp + ' · ' + (rep ? rep.dir : st.repKey),
        sub: lo ? ('层 ' + lo + '-' + hi) : (st.modalLayers ? st.modalLayers + ' 层' : ''),
        closed: so > 0, // 默认展开首个 stage
        rowCls: 't1', children: []
      };
      if (okN < st.nRank) sNode.sub = (sNode.sub ? sNode.sub + ' · ' : '') + okN + '/' + st.nRank + ' 卡成功';
      if (st.commOnly) { sNode.label += '（通信卡）'; sNode.subWarn = true; }
      if (seg && seg.mode === 'layered') {
        var mpis = modelPassIndexes(seg);
        for (var k = 0; k < mpis.length; k++) {
          var pi = mpis[k];
          var p = seg.passes[pi];
          var ws = passWindowsOf(seg, p);
          var units = unitsOf(ws);
          var kNode = {
            label: 'chunk ' + (k + 1) + ' · 模型遍',
            sub: units.length + ' 层 · ' + U.fmtUs(p.d),
            closed: k > 0, // 只展开该 stage 首 chunk 的层叶子
            sel: { rk: st.repKey, kind: 'pass', passIdx: pi, st: st.pp, chunkK: k + 1 },
            children: []
          };
          for (var j = 0; j < units.length; j++) {
            var u = units[j];
            var g = lo ? (lo + j) : (j + 1); // 全局层号（展示 + 层型标注用）
            var col = unitColors(rec.model, g, u);
            var isPair = !!u.w1;
            var w0t = winKindName(u.w0), w1t = u.w1 ? winKindName(u.w1) : null;
            var ln = {
              label: (isPair ? '层 ' + g : '窗 ' + g),
              tag: col.ty || (isPair ? ((w0t || '?') + '+' + (w1t || '?')) : (w0t || '?')) || null,
              sub: U.fmtUs(unitDur(u)),
              bw: col.c1, bw2: col.c2,
              sel: { rk: st.repKey, kind: 'layer', passIdx: pi, w0: u.w0.k, w1: u.w1 ? u.w1.k : null,
                     st: st.pp, chunkK: k + 1, layerJ: g }
            };
            if (isPair) {
              // 每层可展开出「注意力阶段 / MoE 阶段」两半层行（默认收起）
              ln.closed = true;
              ln.children = phaseRowsOf(rec.model, u, {
                rk: st.repKey, passIdx: pi, st: st.pp, chunkK: k + 1, layerJ: g
              });
            }
            kNode.children.push(ln);
          }
          sNode.children.push(kNode);
        }
      } else {
        sNode.children.push({ label: '（该卡解析无层标记）', subWarn: true });
      }
      root.push(sNode);
    });
    return root;
  }

  function isChunkNode(n) {
    return n && n.sel && n.sel.kind === 'pass' && n.sel.chunkK != null
      && n.children && n.children.length;
  }
  function matchesSelChunk(n, target) {
    if (!isChunkNode(n) || !target) return false;
    if (target.kind === 'pass') return sameSel(n.sel, target);
    return n.sel.rk === target.rk && n.sel.passIdx === target.passIdx
      && (target.st == null || n.sel.st === target.st)
      && (target.chunkK == null || n.sel.chunkK === target.chunkK);
  }
  /** 展开选中项及其祖先；同一 stage 下只打开当前 chunk，其它合拢 */
  function applyTreeOpenState(list, target) {
    if (!target) return;
    function walk(nodes) {
      var any = false;
      var hasChunks = false;
      for (var i = 0; i < nodes.length; i++) {
        if (isChunkNode(nodes[i])) hasChunks = true;
      }
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        var childHit = n.children && n.children.length ? walk(n.children) : false;
        var selfHit = n.sel && sameSel(n.sel, target);
        if (hasChunks && isChunkNode(n)) n.closed = !matchesSelChunk(n, target);
        if (selfHit || childHit) {
          n.closed = false;
          any = true;
        }
      }
      return any;
    }
    walk(list);
  }

  function renderTree() {
    var tree = $('tree'); clear(tree);
    var rec = vm.rec;
    var segsByKey = vm.segs;
    var nodes;
    if (rec.form === 'whole') {
      var seg0 = segsByKey.get(rec.ranks[0].key);
      nodes = wholeTree(rec, seg0);
    } else {
      nodes = runTree(rec, segsByKey);
    }
    // 树顶层汇总
    var head = [];
    var modelTxt = rec.model ? rec.model.id + ' · ' + rec.layers + ' 层' : '未知模型（实测 ' + rec.layers + ' 层）';
    head.push({ label: modelTxt, rowCls: 't1', sub: rec.form === 'run' ? 'run' : 'whole' });
    nodes.forEach(function (n) { head.push(n); });
    if (sel) applyTreeOpenState(head, sel);
    head.forEach(function (n) { tree.appendChild(nodeRow(n)); });
    var hw = $('treeHint');
    hw.textContent = (rec.form === 'run' ? '卡 → chunk → 层' : '层 / 前/后处理 / 遍');
    renderArch();
  }

  /* ---------------- 模块耗时画像 + 架构示意图 + 模块汇总条 ---------------- */
  /* 展示元信息（渲染顺序即此表顺序；实际按耗时降序排布，最高者高亮） */
  var MOD_DEFS = [
    { key: 'SWA',   label: 'SWA 注意',  cat: 'SWA' },
    { key: 'C4A',   label: 'C4A 注意',  cat: 'C4A' },
    { key: 'C128A', label: 'C128A 注意', cat: 'C128A' },
    { key: 'attn?', label: '注意(未知)', cat: 'other' },
    { key: 'MoE',   label: 'MoE 阶段',  cat: 'MoE' },
    { key: 'gap',   label: '窗间/未归属', cat: 'other' },
    { key: 'pre',   label: '前处理',    cat: 'cast' },
    { key: 'post',  label: '后处理',    cat: 'argmax' }
  ];
  function modColor(key) {
    for (var i = 0; i < MOD_DEFS.length; i++) if (MOD_DEFS[i].key === key) return catColor(MOD_DEFS[i].cat);
    return catColor('other');
  }
  /** 利用率 ratio 列族色（HSL 色相）：aic_*（cube 核引擎族）统一暖橙、aiv_*
   * （vector 核引擎族）统一冷青 —— 专用于看 cube / vector 核利用率；单元格底色
   * ∝ 占比、表头同色淡染、行内占比最高者实底加亮。 */
  var RATIO_HUE = { aic: 10, aiv: 195 };
  function isRatioKey(k) { return typeof k === 'string' && k.slice(-6) === '_ratio'; }
  function ratioHue(key) {
    return key.indexOf('aiv_') === 0 ? RATIO_HUE.aiv
      : key.indexOf('aic_') === 0 ? RATIO_HUE.aic : 300;
  }
  /** ratio 值归一化占比（实测 0–1 或 0–100 两域） */
  function ratioNorm(v) { return v > 1 ? v / 100 : v; }
  /** 统计表 ratio 单元格着色：分色底 ∝ 占比；top=该行占比最高 → 实底加亮 */
  function paintRatio(td, key, v, top) {
    var hh = ratioHue(key);
    if (top) {
      td.classList.add('ut', 'top');
      td.style.background = 'hsla(' + hh + ',90%,58%,.95)';
    } else {
      td.classList.add('ut');
      var rn = ratioNorm(v);
      td.style.background = 'hsla(' + hh + ',80%,62%,'
        + (0.07 + 0.55 * Math.min(1, Math.max(0, rn))).toFixed(3) + ')';
    }
  }
  /** 窗 → 模块桶：MoE 窗 → MoE；注意窗 → 模型库层型（未知 → attn?）。
   *  kind 未识别时按「层 = 注意力半层 + MoE 半层」架构假设（order 1 = 后半窗）。 */
  function windowKeyOf(model, g, w, order) {
    if (w && w.kind === 'moe') return 'MoE';
    var ty = modelLayerType(model, g);
    if (w && w.kind === 'attn') return ty || 'attn?';
    if (!w || !model) return 'attn?';
    return ty ? (order === 1 ? 'MoE' : ty) : 'attn?';
  }
  /** 单遍扫描 rows：行 start∈[wins[w].s, wins[w].e) 记入对应窗；窗内扫描采用
   *  指针推进（rows 按时间升序的实测形态；乱序行回退窗口再比对兜底）。 */
  function busyOnWindows(seg, wins) {
    var per = [], i;
    for (i = 0; i < wins.length; i++) per.push(0);
    if (!seg.rows || seg.rows.length < 2 || !wins.length) return per;
    var map = seg.map, minStart = seg.minStart || 0, n = wins.length;
    var idx = 0;
    for (i = 1; i < seg.rows.length; i++) {
      var row = seg.rows[i];
      if (!row) continue;
      var v = g.PA.csv.num(map.get(row, 'start'));
      if (v === null) continue;
      var s = v - minStart;
      var dur = g.PA.csv.num(map.get(row, 'dur'));
      if (dur === null || dur <= 0) continue;
      while (idx > 0 && idx < n && s < wins[idx].s) idx--;  // 乱序兜底：回退
      while (idx < n && s >= wins[idx].e) idx++;            // 越过当前窗
      if (idx < n && s >= wins[idx].s) per[idx] += dur;
    }
    return per;
  }
  /** 构建「模块耗时画像」（缓存于 vm._prof）。数据不齐返回 null（调用方占位）。
   * whole：主模型遍窗内算子 Σ Duration + 前处理 + 后处理(至投机锚)；gap = 主模型内
   * 未落窗行；主模型结束锚之后的投机解码行不计量（次数另计）。
   * run：各 stage 全部 chunk（层遍，代表卡）窗内 Σ 相加 → 全局层号模块（跨卡非同一
   * 时间轴）；整体 = Σ 全部 chunk，另按 chunk k 单列汇总（stage 遍号不齐按实有相加）。 */
  function profileRowsReady() {
    var rec = vm.rec;
    if (rec.form === 'whole') {
      var s0 = vm.segs.get(rec.ranks[0].key);
      if (!s0) return false;                    // seg 未就绪 → 占位等待
      if (s0.mode !== 'layered') return true;   // 无层结构 → 交给 buildProfile 判死
      return !!(s0.rows && s0.rows.length > 1);
    }
    // run：每个参与统计的 stage（有代表卡）需完整行；无层结构 stage 不阻塞
    for (var i = 0; i < rec.stages.length; i++) {
      var st = rec.stages[i];
      if (!st.repKey) continue;
      var sg = vm.segs.get(st.repKey);
      if (!sg) return false;
      if (sg.mode !== 'layered') continue;
      if (!sg.rows || sg.rows.length < 2) return false;
    }
    return true;
  }
  function buildProfile() {
    var rec = vm.rec;
    var model = rec.model;
    var modUs = {}, modN = {};
    var perLayer = new Array((rec.layers || 0) + 1);
    var total = 0, pre = 0, post = 0, gap = 0;
    for (var mi = 0; mi < perLayer.length; mi++) perLayer[mi] = 0;
    function addInto(mu, mn, key, us, cnt) {
      if (!(key in mu)) { mu[key] = 0; mn[key] = 0; }
      mu[key] += us; mn[key] += cnt;
    }
    function addMod(key, us, cnt) { addInto(modUs, modN, key, us, cnt); }
    function scan(seg, passIdx, gBase /* 该遍首个单位全局层号或 0=本地序号 */, loUsed,
                  cMod, cN /* 可选：分 chunk 累计桶（与整体桶同步写入） */) {
      var pass = seg.passes[passIdx];
      var ws = passWindowsOf(seg, pass);
      if (!ws.length) return { firstE: 0, firstS: 0, busySum: 0 };
      var us = unitsOf(ws);
      var wl = [], gl = [], ol = [];
      us.forEach(function (u, j) {
        var g = loUsed ? (gBase + j) : (j + 1);
        wl.push(u.w0); gl.push(g); ol.push(0);
        if (u.w1) { wl.push(u.w1); gl.push(g); ol.push(1); }
      });
      var per = busyOnWindows(seg, wl);
      var busySum = 0;
      for (var i2 = 0; i2 < wl.length; i2++) {
        var busy = per[i2];
        if (!busy) continue;
        busySum += busy;
        var key = windowKeyOf(model, gl[i2], wl[i2], ol[i2]);
        addMod(key, busy, 1);
        if (cMod) addInto(cMod, cN, key, busy, 1);
        if (gl[i2] <= rec.layers) perLayer[gl[i2]] += busy;
      }
      return { firstE: ws[ws.length - 1].e, firstS: ws[0].s, busySum: busySum };
    }
    if (rec.form === 'whole') {
      var s0 = vm.segs.get(rec.ranks[0].key);
      if (!s0 || s0.mode !== 'layered' || !s0.passes.length) return null;
      var pi = rec.primaryIdx != null ? rec.primaryIdx : 0;
      var p0 = s0.passes[pi];
      if (!p0) return null;
      var span = scan(s0, pi, 0, false);
      if (!span.firstE) return null;              // 主遍无层窗 → 无法按层汇总
      var mk = rec.summary || {};
      var mStart = mk.modelStartUs, mEnd = mk.modelEndUs;
      if (mStart == null || mEnd == null) return null;
      // 前/后处理与主模型内未落窗行（gap）：一次扫描补齐
      var map = s0.map, minStart = s0.minStart || 0;
      var mainT = 0;
      for (var ri = 1; ri < s0.rows.length; ri++) {
        var row = s0.rows[ri];
        if (!row) continue;
        var vv = g.PA.csv.num(map.get(row, 'start'));
        if (vv === null) continue;
        var s2 = vv - minStart;
        var dd = g.PA.csv.num(map.get(row, 'dur'));
        if (dd === null || dd <= 0) continue;
        if (s2 < mStart) pre += dd;                          // 前处理段
        else if (s2 < span.firstE) mainT += dd;              // 主模型首窗前的行 + 各窗间隙行
        else if (s2 < mEnd) post += dd;                      // 后处理段（至投机锚）
      }
      var gap = Math.max(0, mainT - span.busySum);
      return {
        whole: true, layers: rec.layers,
        modUs: modUs, modN: modN, perLayer: perLayer,
        pre: pre, post: post, gap: gap, specN: mk.specCount || 0,
        total: 0
      };
    }
    // run：整体 = 全部 chunk（层遍）跨 stage 代表卡 Σ；再逐 chunk 单独累计
    // （chunk k = 各 stage 第 k 个层遍相加，对应同一全局层序；stage 缺该遍号时跳过）
    if (rec.confidence === 'weak') return null;
    var stSets = [];                          // 参与统计的 stage（含模型遍下标序列）
    for (var si = 0; si < rec.stages.length; si++) {
      var st = rec.stages[si];
      if (!st.repKey || !st.layerRange || st.layerRange[0] <= 0) continue;
      var sg = vm.segs.get(st.repKey);
      if (!sg || sg.mode !== 'layered') continue;
      var mpis = modelPassIndexes(sg);
      if (!mpis.length) continue;
      stSets.push({ st: st, sg: sg, mpis: mpis });
    }
    var kMax = 0;
    stSets.forEach(function (sc) { if (sc.mpis.length > kMax) kMax = sc.mpis.length; });
    var chunks = [];
    for (var ck = 1; ck <= kMax; ck++) {
      var cMod = {}, cN = {}, sel1 = null;
      stSets.forEach(function (sc) {
        if (ck > sc.mpis.length) return;      // 该 stage 无此遍号（遍数不齐）
        scan(sc.sg, sc.mpis[ck - 1], sc.st.layerRange[0], true, cMod, cN);
        if (!sel1) sel1 = { rk: sc.st.repKey, passIdx: sc.mpis[ck - 1], st: sc.st.pp, chunkK: ck };
      });
      if (sel1 && Object.keys(cMod).length) chunks.push({ k: ck, modUs: cMod, modN: cN, sel: sel1 });
    }
    return {
      whole: false, layers: rec.layers,
      modUs: modUs, modN: modN, perLayer: perLayer,
      pre: 0, post: 0, gap: 0, specN: 0,
      total: 0, chunks: chunks
    };
  }
  function ensureProfile() {
    if (!vm) return null;
    if (vm._prof) return vm._prof;
    if (vm._profDead) return null;
    if (!profileRowsReady()) return null;      // 算子明细未齐 → 占位
    var p = buildProfile();
    if (p) { vm._prof = p; return p; }
    vm._profDead = true;                       // 结构上不可汇总
    return null;
  }

  /** #2 模型架构示意图（最左列顶部）：每层 1 格按注意类型上色，点击定位到树对应层 */
  function layerTargetSel(g) {
    var rec = vm.rec;
    if (rec.form === 'whole') {
      var s0 = vm.segs.get(rec.ranks[0].key);
      if (!s0 || s0.mode !== 'layered' || !s0.passes.length) return null;
      var pi = rec.primaryIdx != null ? rec.primaryIdx : 0;
      var ws = passWindowsOf(s0, s0.passes[pi]);
      var us = unitsOf(ws);
      if (g < 1 || g > us.length) return null;
      var u0 = us[g - 1];
      return { rk: rec.ranks[0].key, kind: 'layer', passIdx: pi,
               w0: u0.w0.k, w1: u0.w1 ? u0.w1.k : null, layerJ: g };
    }
    for (var si = 0; si < rec.stages.length; si++) {
      var st = rec.stages[si];
      if (!st.repKey || !st.layerRange || st.layerRange[0] <= 0) continue;
      var lo = st.layerRange[0], hi = st.layerRange[1];
      if (g < lo || g > hi) continue;
      var sg = vm.segs.get(st.repKey);
      if (!sg || sg.mode !== 'layered') return null;
      var mpi = modelPassIndexes(sg);
      if (!mpi.length) return null;
      var ws2 = passWindowsOf(sg, sg.passes[mpi[0]]);
      var us2 = unitsOf(ws2);
      var j = g - lo;
      if (j < 0 || j >= us2.length) return null;
      var u1 = us2[j];
      return { rk: st.repKey, kind: 'layer', passIdx: mpi[0],
               w0: u1.w0.k, w1: u1.w1 ? u1.w1.k : null,
               st: st.pp, chunkK: 1, layerJ: g };
    }
    return null;
  }
  function renderArch() {
    var rec = vm && vm.rec;
    var box = $('archBox'), arch = $('arch'), meta = $('archMeta'), note = $('archNote');
    clear(arch); clear(note);
    var show = !!(rec && rec.layers > 0 && !(rec.mode === 'degraded')
                  && rec.confidence !== 'weak' && rec.model);
    if (!show) { box.style.display = 'none'; return; }
    box.style.display = '';
    var model = rec.model;
    var countBy = {};
    var cells = [];
    for (var g = 1; g <= rec.layers; g++) {
      var ty = modelLayerType(model, g);
      countBy[ty || '?'] = (countBy[ty || '?'] || 0) + 1;
      var tgt = layerTargetSel(g);
      cells.push({ g: g, ty: ty, tgt: tgt });
    }
    meta.textContent = model.id + ' · ' + rec.layers + ' 层';
    // 计数行（结构来源）
    var parts = [];
    ['SWA', 'C4A', 'C128A'].forEach(function (k) {
      if (countBy[k]) parts.push(k + '×' + countBy[k]);
    });
    if (!parts.length) parts.push('注意结构未知');
    note.appendChild(document.createTextNode(parts.join(' · ') + ' · 每层含注意力+MoE 两阶段'));
    var selG = (sel && sel.kind === 'layer' && sel.layerJ > 0) ? sel.layerJ : 0;
    var prevTy = null;
    var p = ensureProfile() || null;
    cells.forEach(function (c) {
      var el = h('div', 'arch-cell' + (c.g === selG ? ' on' : '') + (c.tgt ? '' : ' no'));
      el.style.background = tyColorOf(c.ty) || catColor('other');
      // 结构分组间隔：仅在跨类型段（SWA 段结束 / 未知段）留缝，C4A/C128A 交替不留缝
      if (prevTy && c.ty && prevTy !== c.ty &&
          !((c.ty === 'C4A' && prevTy === 'C128A') || (c.ty === 'C128A' && prevTy === 'C4A'))) {
        el.style.marginLeft = '3px';
      }
      var tip = '层 ' + c.g + (c.ty ? ' · ' + c.ty + ' 注意' : ' · 注意(未知)');
      if (p && p.perLayer && p.perLayer[c.g]) tip += ' · 算子繁忙 ' + U.fmtUs(p.perLayer[c.g]);
      el.title = tip + (c.tgt ? '（点击定位）' : '');
      el.onclick = function () {
        if (!c.tgt) return;
        var t = JSON.parse(JSON.stringify(c.tgt));
        t.src = 'arch';
        setSel(t);
      };
      arch.appendChild(el);
      prevTy = c.ty;
    });
  }

  /** #4 模块分层耗时汇总（大字，置于最上方）：模块耗时按降序排布 + 比例条 */
  function renderModBar() {
    var mb = $('modbar'); clear(mb);
    var rec = vm && vm.rec;
    if (!rec || rec.layers <= 0 || rec.mode === 'degraded' || rec.confidence === 'weak') {
      mb.className = 'mb-none';
      return;
    }
    var p = ensureProfile();
    mb.className = '';
    var mh = h('div', 'mb-head');
    mh.appendChild(h('span', '', '模块分层耗时汇总'));
    if (p) {
      var cap = h('span', 'mb-cap', p.whole
        ? '口径：主模型遍各模块窗内算子 Σ Duration，附前/后处理；投机解码不计量'
        : (p.chunks && p.chunks.length > 1 ? '整体 = 全部 ' + p.chunks.length + ' 个 chunk（层遍）各 stage 代表卡相加 · 卡间时间轴独立，占比仅供参考；逐 chunk 明细见下'
          : '口径：各 stage 层遍（代表卡）相加 · 卡间时间轴独立，占比仅供参考'));
      mh.appendChild(cap);
      mb.appendChild(mh);
      // 组装（未命中模块不展示）
      var list = [];
      Object.keys(p.modUs).forEach(function (key) {
        var def = null;
        for (var di = 0; di < MOD_DEFS.length; di++) if (MOD_DEFS[di].key === key) { def = MOD_DEFS[di]; break; }
        if (!def) return;
        list.push({ key: key, label: def.label, cat: def.cat, us: p.modUs[key], n: p.modN[key] });
      });
      if (p.whole) {
        if (p.pre > 0) list.push({ key: 'pre', label: '前处理', cat: 'cast', us: p.pre, n: 0 });
        if (p.gap > 0) list.push({ key: 'gap', label: '窗间/未归属', cat: 'other', us: p.gap, n: 0 });
        if (p.post > 0) list.push({ key: 'post', label: '后处理', cat: 'argmax', us: p.post, n: 0 });
      }
      list.sort(function (a, b) { return b.us - a.us; });
      var total = 0;
      list.forEach(function (m) { total += m.us; });
      var chips = h('div', 'mb-chips');
      list.forEach(function (m, i) {
        var c = h('div', 'mc' + (i === 0 ? ' hi' : ''));
        var dot = h('i', 'dot'); dot.style.background = modColor(m.key);
        c.appendChild(dot);
        var nm = m.label + (m.n ? ' ×' + m.n : '');
        c.appendChild(h('span', 'n', nm));
        var ub = h('b', 'u', U.fmtUs(m.us));
        c.appendChild(ub);
        c.appendChild(h('span', 'p', total > 0 ? (m.us / total * 100).toFixed(1) + '%' : ''));
        if (i === 0) c.appendChild(h('span', 'badge', '耗时最高'));
        c.title = nm + '：' + U.fmtUs(m.us) + (m.n ? '（' + m.n + ' 个半层窗/段）' : '');
        chips.appendChild(c);
      });
      mb.appendChild(chips);
      var tr = h('div', 'mb-track');
      list.forEach(function (m) {
        var i2 = h('i');
        if (total > 0) i2.style.width = Math.max(0.4, m.us / total * 100) + '%';
        i2.style.background = modColor(m.key);
        tr.appendChild(i2);
      });
      mb.appendChild(tr);
      if (!p.whole && p.chunks && p.chunks.length > 1) mb.appendChild(chunkSection(p));
      if (p.specN) mb.appendChild(h('div', 'mb-loading', '主遍结束锚后投机推理 ×' + p.specN + '（未计入占比）'));
      return;
    }
    mb.appendChild(mh);
    mb.appendChild(h('div', 'mb-loading',
      vm._profDead ? '该数据集无分层窗结构，模块汇总不可用'
                   : '正在统计模块分层耗时（算子明细解析中）…'));
  }

  /** 模块耗时 → 降序 [{key,label,us,n}]（0 耗时不展示） */
  function modListOf(mu, mn) {
    var out = [];
    Object.keys(mu || {}).forEach(function (key) {
      if (!(mu[key] > 0)) return;
      var def = null;
      for (var di = 0; di < MOD_DEFS.length; di++) if (MOD_DEFS[di].key === key) { def = MOD_DEFS[di]; break; }
      if (!def) return;
      out.push({ key: key, label: def.label, us: mu[key], n: (mn && mn[key]) || 0 });
    });
    out.sort(function (a, b) { return b.us - a.us; });
    return out;
  }

  var chunkOpen = null;   // 分 chunk 汇总折叠状态：null=≤6 个自动展开
  /** run 多 chunk：整体汇总条下方逐 chunk 模块耗时明细；点行选中该 chunk（联动树/条带） */
  function chunkSection(p) {
    var sec = h('div', 'mb-sec');
    var isOpen = chunkOpen != null ? chunkOpen : p.chunks.length <= 6;
    var fold = h('div', 'mb-fold');
    var ar = h('span', '', isOpen ? '▾' : '▸');
    fold.appendChild(ar);
    fold.appendChild(h('span', '',
      '分 chunk（层遍）模块耗时 · ' + p.chunks.length + ' 个 · 每行 = 该遍号各 stage 代表卡相加；点行定位树/条带'));
    sec.appendChild(fold);
    var list = h('div', 'mb-chklist');
    if (!isOpen) list.style.display = 'none';
    fold.onclick = function () {
      chunkOpen = !isOpen;
      list.style.display = chunkOpen ? '' : 'none';
      ar.textContent = chunkOpen ? '▾' : '▸';
    };
    p.chunks.forEach(function (ck) {
      var items = modListOf(ck.modUs, ck.modN);
      var tot = 0;
      items.forEach(function (m) { tot += m.us; });
      var on = !!(sel && ck.sel && sameSel(sel, ck.sel));
      var crow = h('div', 'mb-crow' + (on ? ' on' : ''));
      crow.title = 'chunk ' + ck.k + '：各 stage 第 ' + ck.k + ' 个层遍（代表卡）模块耗时相加 · 单击选中该 chunk';
      var line = h('div', 'mb-cline');
      line.appendChild(h('span', 'ck', 'chunk ' + ck.k));
      line.appendChild(h('b', 'cku', U.fmtUs(tot)));
      var chips = h('div', 'mb-cchips');
      items.forEach(function (m) {
        var c = h('span', 'mc2');
        var dot = h('i', 'dot'); dot.style.background = modColor(m.key);
        c.appendChild(dot);
        c.appendChild(h('span', 'n', m.label + (m.n > 1 ? ' ×' + m.n : '')));
        c.appendChild(h('b', 'u', U.fmtUs(m.us)));
        c.appendChild(h('span', 'p', tot > 0 ? (m.us / tot * 100).toFixed(1) + '%' : ''));
        chips.appendChild(c);
      });
      line.appendChild(chips);
      crow.appendChild(line);
      var tr2 = h('div', 'mb-track mini');
      items.forEach(function (m) {
        var i2 = h('i');
        if (tot > 0) i2.style.width = Math.max(0.4, m.us / tot * 100) + '%';
        i2.style.background = modColor(m.key);
        tr2.appendChild(i2);
      });
      crow.appendChild(tr2);
      if (ck.sel) {
        crow.onclick = function () {
          var s2 = { rk: ck.sel.rk, kind: 'pass', passIdx: ck.sel.passIdx, st: ck.sel.st, chunkK: ck.sel.chunkK };
          s2.src = 'chunk';
          if (!sel || !sameSel(sel, s2)) setSel(s2);
        };
      }
      list.appendChild(crow);
    });
    sec.appendChild(list);
    return sec;
  }

  /* ---------------- 算子条带 ---------------- */
  function rowsInRange(seg, t0, t1) {
    var out = [];
    if (!seg || !seg.rows) return out;
    var map = seg.map, minStart = seg.minStart || 0;
    var nameK = map.has('name'), startK = map.has('start'), durK = map.has('dur');
    for (var i = 1; i < seg.rows.length; i++) {
      var row = seg.rows[i];
      if (!row) continue;
      var s = null;
      if (startK) {
        var v = g.PA.csv.num(map.get(row, 'start'));
        if (v !== null) s = v - minStart;
      }
      if (t1 === Infinity || t1 === -Infinity) {
        // file：全收
      } else if (s === null || s < t0 || s > t1) continue;
      var dur = durK ? g.PA.csv.num(map.get(row, 'dur')) : null;
      var nm = nameK ? map.getTrim(row, 'name') : null;
      if (nm === null || nm === undefined) continue;
      out.push({ i: i, nm: nm, s: s, dur: dur, dnull: dur === null });
    }
    return out;
  }

  function utilVals(seg, row, map) {
    var defs = SEM.utilCols.tableCols, out = {};
    for (var i = 0; i < defs.length; i++) {
      var c = defs[i];
      if (!c.kind || !map.has(c.key)) continue;
      var v = g.PA.csv.num(map.get(row, c.key));
      if (v !== null) out[c.key] = { v: v, kind: c.kind };
    }
    return out;
  }

  function renderBand() {
    var cvs = $('band'), axis = $('axis');
    var res = resolveSel(vm, sel, sel.rk ? vm.segs.get(sel.rk) : null);
    var seg = res.seg;
    if (!seg || !seg.rows) {
      // 结构已秒开、算子明细未解析完成：占位
      $('bandTitle').textContent = selLabel();
      clear($('bandStat'));
      var cW = $('bandWrap').clientWidth || 800;
      cvs.width = cW; cvs.height = 30;
      var cx2 = cvs.getContext('2d');
      cx2.clearRect(0, 0, cW, 30);
      cx2.fillStyle = themeColor('--canvas-muted', 'rgba(140,160,180,.55)');
      cx2.font = '12px sans-serif';
      cx2.textAlign = 'center';
      cx2.fillText(seg ? '解析算子明细中…' : '该卡数据不可用', cW / 2, 20);
      return;
    }
    var W = Math.max(160, ($('bandWrap').clientWidth || $('band').clientWidth || 800)) - 2;
    var kerns = rowsInRange(seg, res.t0, res.t1);
    var label = selLabel();
    $('bandTitle').textContent = label;
    $('bandMeta').textContent = (sel.rk === segDirKey() ? '' : '') + '耗时 ' + U.fmtUs(
      kerns.reduce(function (a, x) { return a + (x.dur || 0); }, 0));
    // t0/t1 可视化界（含 dur 延展；t 未定义统一 = 界为内核范围）
    var t0 = res.t0 === -Infinity ? 0 : res.t0;
    var ks = kerns.filter(function (k) { return k.s !== null; })
      .sort(function (a, b) { return a.s - b.s; });
    var lastEnd = 0;
    if (!isFinite(res.t1) && ks.length) t0 = ks[0].s;
    var t1 = res.t1;
    if (ks.length) {
      if (!isFinite(t1) || res.t1 === Infinity) {
        t1 = ks[0].s;
        ks.forEach(function (k) { t1 = Math.max(t1, k.s + (k.dur || 0)); });
      } else {
        ks.forEach(function (k) { lastEnd = Math.max(lastEnd, k.s + (k.dur || 0)); });
      }
    } else if (res.t1 === Infinity || res.t1 === -Infinity) { t1 = t0 + 1; }
    if (!(t1 > t0)) t1 = t0 + 1;
    var span = t1 - t0;
    var dpr = (window.devicePixelRatio || 1);
    var lane = []; var laneEnd = [];
    kerns.forEach(function (k) {
      if (k.s === null) { k._lane = -1; return; }
      var end = k.s + (k.dur || 0);
      var l = 0;
      for (; l < laneEnd.length; l++) if (k.s >= laneEnd[l]) break;
      laneEnd[l] = Math.max(end, laneEnd[l] || 0);
      k._lane = l;
    });
    var lanes = laneEnd.length;
    var Hpx = Math.max(24, lanes * rowH + 6);
    cvs.width = W * dpr; cvs.height = Hpx * dpr;
    cvs.style.height = Hpx + 'px';
    var cx = cvs.getContext('2d');
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx.clearRect(0, 0, W, Hpx);
    var x0 = function (s) { return ((s - t0) / span) * W; };
    kernRects = [];
    var utilKeys = [];
    SEM.utilCols.tableCols.forEach(function (c) { if (c.kind && seg.map.has(c.key)) utilKeys.push(c.key); });
    var ratioKeys = utilKeys.filter(function (k) { return SEM.utilCols.kindOf(k) === 'ratio'; });
    var utilYs = Hpx - utilH - 2;
    kerns.forEach(function (k) {
      var c1 = catColor(catOf(k.nm));
      if (k.s === null) { // 无时间行：文件尾部按序排列在最底独立 lane
        cx.fillStyle = c1; cx.globalAlpha = .35;
        cx.fillRect(1, Hpx - utilH - rowH - 1, 2, rowH);
        cx.globalAlpha = 1;
        kernRects.push({ x0: 0, x1: 2, y: Hpx - utilH - rowH - 1, h: rowH, k: k, fake: true });
        return;
      }
      var xx = x0(k.s), ww = Math.max(1, (k.dur || 0) / span * W);
      var yy = k._lane * rowH + 1;
      cx.fillStyle = c1;
      cx.fillRect(xx, yy, Math.max(1.4, ww), rowH - 2);
      // 利用率色带（比值域 0-1；取主导 ratio）
      if (ratioKeys.length) {
        var best = null;
        for (var ui = 0; ui < ratioKeys.length; ui++) {
          var vv = g.PA.csv.num(seg.map.get(seg.rows[k.i], ratioKeys[ui]));
          if (vv !== null && (best === null || vv > best.v)) best = { v: vv, key: ratioKeys[ui] };
        }
        if (best) {
          // ratio 值域 0-1 或 0-100（实测两种都有）；>1 按百分比折算
          var uv = best.v > 1 ? best.v / 100 : best.v;
          uv = Math.min(1, Math.max(0, uv));
          cx.globalAlpha = .28 + .72 * uv;
          cx.fillStyle = themeColor('--util-bar', '#37e0c3');
          cx.fillRect(xx, utilYs, Math.max(1.4, ww), utilH);
          cx.globalAlpha = 1;
          k._ur = best;
        }
      }
      kernRects.push({ x0: xx, x1: xx + ww, y: yy, h: rowH - 2, k: k });
    });
    // 空态
    if (!kerns.length) {
      cx.fillStyle = themeColor('--canvas-muted', 'rgba(140,160,180,.5)');
      cx.font = '12px sans-serif';
      cx.textAlign = 'center';
      cx.fillText('该范围内无算子行', W / 2, Hpx / 2);
    }
    // 时间轴
    axis.width = W * dpr; axis.height = 18 * dpr;
    axis.style.height = '18px';
    var ax = axis.getContext('2d');
    ax.setTransform(dpr, 0, 0, dpr, 0, 0);
    ax.clearRect(0, 0, W, 18);
    ax.strokeStyle = themeColor('--canvas-axis', '#2d4054');
    ax.fillStyle = themeColor('--canvas-axis-text', '#9fb2c3');
    ax.font = '10px Cascadia Mono, Consolas, monospace';
    var nTick = Math.max(2, Math.floor(W / 130));
    for (var ti = 0; ti <= nTick; ti++) {
      var f = ti / nTick;
      var xv = f * W;
      var tv = t0 + f * span;
      ax.beginPath(); ax.moveTo(xv, 0); ax.lineTo(xv, 5); ax.stroke();
      ax.fillText(U.fmtUs(tv), xv + 3, 13);
    }
    // 命中统计
    var stat = $('bandStat'); clear(stat);
    stat.appendChild(h('span', '', '算子 ' + h2b(kerns.length) + ' 个'));
    stat.appendChild(h('span', '', '总耗时 ' + U.fmtUs(kerns.reduce(function (a, k) { return a + (k.dur || 0); }, 0))));
    stat.appendChild(h('span', '', '时间轴 ' + U.fmtUs(t0) + ' → ' + U.fmtUs(t1)));
    var byC = {};
    kerns.forEach(function (k) { var c = catOf(k.nm); byC[c] = (byC[c] || 0) + 1; });
    ['SWA', 'C4A', 'C128A', 'MoE', 'comm', 'cast', 'argmax', 'marker', 'other'].forEach(function (c) {
      if (byC[c]) {
        var sp = h('span', '');
        var i = h('i'); i.style.background = catColor(c);
        i.style.display = 'inline-block'; i.style.width = '7px'; i.style.height = '7px';
        i.style.borderRadius = '2px'; i.style.marginRight = '3px';
        sp.appendChild(i);
        sp.appendChild(document.createTextNode(c + ' ' + byC[c]));
        stat.appendChild(sp);
      }
    });
    // tooltip 命中缓存绑定
    kernRects = kernRects.filter(function (r) { return r.k.s !== null; });
  }
  function h2b(n) { return n; }
  function segDirKey() { return sel.rk; }

  function selLabel() {
    var rec = vm.rec;
    if (!sel) return '—';
    var base = sel.rk && sel.rk !== rec.ranks[0].key && rec.form === 'run'
      ? '[' + (sel.rk) + '] ' : '';
    if (sel.kind === 'file') return base + '整份文件';
    if (sel.kind === 'pre') return base + '前处理段';
    if (sel.kind === 'post') return base + '后处理段（至投机锚）';
    var pi = sel.passIdx != null ? sel.passIdx : 0;
    var label;
    if (rec.form === 'whole') {
      var rp = rec.passes[pi];
      var isSampling = rp && rp.sampling;
      label = base + (isSampling ? '采样遍 ' + (pi + 1) : '模型遍 ' + (pi + 1));
    } else {
      label = base + 'pp' + (sel.st != null ? sel.st : '?') + ' · chunk ' + (sel.chunkK || (pi + 1));
    }
    if (sel.kind === 'pass') return label;
    if (sel.kind === 'layer') {
      var j = sel.layerJ != null ? sel.layerJ : ((sel.w0 != null && sel.w1 != null) ? '对' : sel.w0 + 1);
      var ltxt = label + ' · 层 ' + j;
      if (sel.phase) { // 阶段子行：附「注意力阶段 / MoE 阶段」
        var sgs = sel.rk ? vm.segs.get(sel.rk) : null;
        var ww = sgs && sgs.windows ? sgs.windows[sel.w0] : null;
        ltxt += ' · ' + (ww ? (nameOfPhase(ww) || '子窗') : '子窗');
      }
      return ltxt;
    }
    return label;
  }

  /* ---------------- 命中交互（tip / 详情抽屉） ---------------- */
  function attachBandEvents() {
    var wrap = $('bandWrap'), cvs = $('band'), tip = $('tip');
    cvs.addEventListener('mousemove', function (ev) {
      var rect = cvs.getBoundingClientRect();
      var mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
      var hit = null;
      for (var i = 0; i < kernRects.length; i++) {
        var r = kernRects[i];
        if (mx >= r.x0 && mx <= r.x1 && my >= r.y && my <= r.y + r.h) { hit = r; break; }
      }
      if (!hit) { tip.style.display = 'none'; cvs.style.cursor = 'default'; return; }
      cvs.style.cursor = 'pointer';
      var k = hit.k, seg = sel.rk ? vm.segs.get(sel.rk) : null;
      var htm = '<div class="tip-n">' + esc(k.nm) + '</div>';
      htm += '<div class="tip-r">' + (k.s !== null ? '起 ' + U.fmtUs(k.s) : '起 —') +
             ' · 长 ' + (k.dnull ? '—(N/A)' : U.fmtUs(k.dur)) + '</div>';
      if (k._ur) htm += '<div class="tip-r">' + esc(k._ur.key) + ' = ' + U.fmtRatio(k._ur.v) + '</div>';
      tip.innerHTML = htm;
      tip.style.display = 'block';
      var tx = ev.clientX - rect.left + 14, ty = ev.clientY - rect.top - 6;
      if (tx + 240 > rect.width) tx = ev.clientX - rect.left - 250;
      tip.style.left = tx + 'px'; tip.style.top = ty + 'px';
      wrap._cur = k;
    });
    cvs.addEventListener('mouseleave', function () { tip.style.display = 'none'; wrap._cur = null; });
    cvs.addEventListener('click', function () {
      if (!wrap._cur) return;
      showDrawer(wrap._cur);
    });
  }

  function showDrawer(k) {
    var seg = sel.rk ? vm.segs.get(sel.rk) : null;
    if (!seg) return;
    $('drwTitle').textContent = k.nm;
    var body = $('drwBody'); clear(body);
    var map = seg.map;
    var row = seg.rows[k.i];
    var headers = seg.rows[0];
    var added = false;
    function addRow(kk, vv, mono) {
      var d = h('div', 'drow');
      d.appendChild(h('div', 'k', kk));
      var v = h('div', mono ? 'v' : '', String(vv == null ? '' : vv));
      d.appendChild(v);
      body.appendChild(d);
      added = true;
    }
    // 派生语义字段
    var s0 = k.s !== null ? k.s : null;
    if (s0 !== null) addRow('归零后 Start(us)', U.fmtNum(s0, 4), true);
    if (k.dur != null) addRow('归零后 Duration(us)', U.fmtNum(k.dur, 4), true);
    else if (!k.dnull) { }
    var nms = k.nm;
    addRow('类别', catOf(nms) + (catOf(nms) === 'other' ? '（未识别）' : ''), false);
    addRow('所属 rank', sel.rk, true);
    // util 键
    var u = utilVals(seg, row, map);
    Object.keys(u).forEach(function (key) {
      var c = u[key];
      addRow(key, c.kind === 'ratio' ? U.fmtRatio(c.v) : U.fmtUs(c.v), true);
    });
    // 原始列
    var mapRaw = map._idx || null;
    for (var ci = 0; ci < headers.length; ci++) {
      if (!headers[ci]) continue;
      var val = row[ci] == null ? '' : String(row[ci]).replace(/\s+$/, '');
      if (val !== '') addRow(String(headers[ci]).trim(), val, true);
    }
    if (!added) body.appendChild(h('div', 'loading-hint', '无明细'));
    $('drawer').classList.add('open');
  }
  $('drwClose').onclick = function () { $('drawer').classList.remove('open'); };
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { $('drawer').classList.remove('open'); hideDlg(); }
  });

  /* ---------------- 统计表 ---------------- */
  var tblSort = { key: null, dir: 0 };   // 表排序：key（lead 或 util key）、dir 1=升 -1=降、0=取消
  var tblFilt = '';                      // 表筛选：Name / Input Shapes 子串（不区分大小写）
  var chunkOpen = null;                  // 分 chunk 模块汇总折叠状态：null=≤6 个自动展开
  function tableAgg(seg, rng) {
    var rows = seg.rows, map = seg.map;
    var ft = tblFilt ? String(tblFilt).trim().toLowerCase() : '';
    var sub;
    if ((!isFinite(rng.t0) && !isFinite(rng.t1) || (rng.t0 === -Infinity && rng.t1 === Infinity)) && !ft) {
      sub = null; // 整文件且无筛选：直接用原 rows + all scope
    } else {
      var canF = ft && map.has('name');
      sub = [rows[0]];
      for (var i = 1; i < rows.length; i++) {
        var row = rows[i];
        if (canF) {
          var nm = String(map.get(row, 'name') || '').toLowerCase();
          var ok = nm.indexOf(ft) >= 0;
          if (!ok && map.has('shapes')) {
            var shp = String(map.get(row, 'shapes') || '').toLowerCase();
            ok = shp.indexOf(ft) >= 0;
          }
          if (!ok) continue;
        }
        var s0 = null;
        if (map.has('start')) {
          var v = g.PA.csv.num(map.get(row, 'start'));
          if (v !== null) s0 = v - (seg.minStart || 0);
        }
        if (s0 !== null && s0 >= rng.t0 && s0 <= rng.t1) sub.push(row);
      }
    }
    var agg = g.PA.stats.aggregate({
      rows: sub || rows, map: map, minStart: sub ? 0 : (seg.minStart || 0),
      scope: sub ? g.PA.stats.scopeAll() : g.PA.stats.scopeAll(), sem: SEM
    });
    return agg;
  }
  /** 排序状态循环：未排 → 升序 → 降序 → 取消 */
  function cycleSort(key) {
    if (!tblSort || tblSort.key !== key) tblSort = { key: key, dir: 1 };
    else if (tblSort.dir === 1) tblSort = { key: key, dir: -1 };
    else tblSort = { key: null, dir: 0 };
    renderTable();
  }
  function tblCell(grp, ckey) {
    switch (ckey) {
      case 'name':    return { v: grp.name, s: true };
      case 'shapes':  return { v: grp.shapes || '', s: true };
      case 'count':   return { v: grp.count, s: false };
      case 'durTotal': return { v: grp.durTotal, s: false };
      case 'durAvg':  return { v: grp.avg ? grp.avg.v : null, s: false };
    }
    var cell = grp.util[ckey];
    return { v: cell ? cell.v : null, s: false };
  }
  function sortGroups(gs) {
    if (!tblSort || !tblSort.key) return gs;
    var k = tblSort.key, dir = tblSort.dir;
    return gs.slice().sort(function (a, b) {
      var av = tblCell(a, k).v, bv = tblCell(b, k).v;
      var aN = av == null, bN = bv == null;
      if (aN && bN) return 0;
      if (aN) return 1;
      if (bN) return -1;
      var r;
      if (typeof av === 'number' && typeof bv === 'number') r = av - bv;
      else { av = String(av); bv = String(bv); r = av < bv ? -1 : av > bv ? 1 : 0; }
      return r * dir;
    });
  }
  function scopeFor(which) {
    // A 当前范围 / B 所在遍/全段 / C 整份文件
    var res = resolveSel(vm, sel, vm.segs.get(sel.rk));
    if (which === 'C') return { t0: -Infinity, t1: Infinity, label: '整份文件' };
    var seg = res.seg;
    if (which === 'A') return { t0: res.t0, t1: res.t1, label: selLabel() };
    // B
    if (vm.rec.form === 'whole') {
      var segB = vm.segs.get(vm.rec.ranks[0].key);
      var pi = sel.passIdx != null ? sel.passIdx : (vm.rec.primaryIdx || 0);
      var p = segB && segB.passes[pi];
      if (sel.kind === 'file') return { t0: -Infinity, t1: Infinity, label: '整份文件' };
      if (p) return { t0: p.s, t1: p.e, label: (sel.kind === 'pre' || sel.kind === 'post') ? '主模型遍全段' : ('遍 ' + (pi + 1) + ' 全段') };
      return { t0: -Infinity, t1: Infinity, label: '整份文件' };
    }
    // run：B = 该卡全部遍段
    if (seg) {
      var ps = seg.passes;
      if (ps && ps.length) {
        var lo = Math.min.apply(null, ps.map(function (x) { return x.s; }));
        var hi = Math.max.apply(null, ps.map(function (x) { return x.e; }));
        return { t0: lo, t1: hi, label: '该卡全遍段' };
      }
    }
    return { t0: -Infinity, t1: Infinity, label: '整份文件' };
  }
  var LAST_AG = null, LAST_AG_SCOPE = null;

  function renderTable() {
    var seg = sel.rk ? vm.segs.get(sel.rk) : null;
    var wrap = $('tabWrap'); clear(wrap);
    var segEl = $('scopeSeg'); clear(segEl);
    if (!seg) {
      wrap.appendChild(h('div', 'loading-hint', '算子数据解析中，请稍候…'));
      return;
    }
    // 作用域按钮
    var A = scopeFor('A'), B = scopeFor('B'), C = scopeFor('C');
    var btnDefs = [
      { key: 'A', label: truncate(A.label, 26) },
      { key: 'B', label: truncate(B.label, 26) },
      { key: 'C', label: '整份文件' }
    ];
    var sameAB = A.t0 === B.t0 && A.t1 === B.t1;
    btnDefs.forEach(function (bd) {
      var b = h('button', scopeChoice === bd.key ? 'on' : '', bd.label);
      if (sameAB && bd.key === 'B') { b.disabled = true; b.title = '与当前范围相同'; }
      b.onclick = function () { scopeChoice = bd.key; renderTable(); };
      segEl.appendChild(b);
    });
    var rng = scopeChoice === 'A' ? A : (scopeChoice === 'B' ? B : C);
    if (scopeChoice === 'A' && !isFinite(A.t0) && A.t0 !== -Infinity) rng = A;
    var t0c = Date.now();
    var ag;
    try { ag = tableAgg(seg, rng); }
    catch (e) {
      var eb = h('div', 'errbox');
      eb.textContent = '统计失败：' + (e && e.message || e);
      wrap.appendChild(eb);
      return;
    }
    // 排序（含筛选结果；空 key 保持原始顺序）
    ag.groups = sortGroups(ag.groups);
    if (ag.groups.length > 400) ag.groups = ag.groups.slice(0, 400);
    var tb = h('table', 'stattbl');
    var thead = h('thead');
    var headRow = h('tr');
    var lead = ['Name', 'Input Shapes', 'Count', 'Duration(us)(总)', 'Duration(us)(平均)'];
    var leadKeys = ['name', 'shapes', 'count', 'durTotal', 'durAvg'];
    var metas = [];
    lead.forEach(function (l, i) {
      metas.push({ key: leadKeys[i], label: l, cls: (i === 0 || i === 1) ? 'l' : '' });
    });
    var cols = [];
    var hasRatio = false;
    ag.cols.forEach(function (c) {
      if (!c.kind || ag.present.indexOf(c.key) < 0) return;
      cols.push(c);
      metas.push({ key: c.key, label: c.label, cls: '' });
      if (c.kind === 'ratio') hasRatio = true;
    });
    metas.forEach(function (m) {
      var th = h('th', m.cls + ' sortable');
      if (isRatioKey(m.key)) {
        th.style.background = 'hsla(' + ratioHue(m.key) + ',85%,60%,.15)';
        th.style.borderBottomColor = 'hsla(' + ratioHue(m.key) + ',85%,65%,.5)';
      }
      var tl = document.createElement('span');
      tl.textContent = m.label;
      th.appendChild(tl);
      if (tblSort && tblSort.key === m.key) {
        var ar = h('span', 'arr', tblSort.dir > 0 ? '▲' : '▼');
        th.appendChild(ar);
      }
      th.title = '点击排序（升序 → 降序 → 取消）';
      th.onclick = function () { cycleSort(m.key); };
      headRow.appendChild(th);
    });
    thead.appendChild(headRow); tb.appendChild(thead);
    var tbody = h('tbody');
    ag.groups.forEach(function (grp) {
      var tr = h('tr');
      var tdN = h('td', 'l gn', grp.name); tdN.title = grp.name;
      tr.appendChild(tdN);
      var tdS = h('td', 'l sh', grp.shapes || ''); tdS.title = grp.shapes || '';
      tr.appendChild(tdS);
      tr.appendChild(h('td', '', String(grp.count)));
      var d1 = h('td', '', U.fmtNum(grp.durTotal));
      if (grp.missDur) {
        var sup = h('sup', '', grp.missDur + ' 缺');
        d1.appendChild(sup);
      }
      tr.appendChild(d1);
      tr.appendChild(h('td', '', grp.avg.v === null ? '<span class=em>—</span>' : U.fmtNum(grp.avg.v)));
      // 行内 ratio 最高 → 该格实底加亮（一眼看出本条算子瓶颈引擎）
      var maxV = null, maxKey = null;
      cols.forEach(function (c) {
        if (c.kind !== 'ratio') return;
        var cv = grp.util[c.key];
        if (cv && cv.v !== null && (maxV === null || cv.v > maxV)) { maxV = cv.v; maxKey = c.key; }
      });
      cols.forEach(function (c) {
        var cell = grp.util[c.key] || { v: null };
        var tv;
        if (cell.v === null) { tv = '<span class="em">—</span>'; }
        else if (c.kind === 'ratio') tv = U.fmtRatio(cell.v);
        else tv = U.fmtNum(cell.v, 3);
        var td = h('td', '', ''); td.innerHTML = tv;
        if (cell.v !== null && c.kind === 'ratio') {
          var isTop = c.key === maxKey;
          paintRatio(td, c.key, cell.v, isTop);
          if (isTop) td.title = '本行占比最高：' + tv;
        }
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    tb.appendChild(tbody);
    // 合计行
    var tf = h('tfoot');
    var trT = h('tr');
    trT.appendChild(h('td', '', '合计 (' + ag.nRows + ' 行)'));
    trT.appendChild(h('td', '', ''));
    trT.appendChild(h('td', '', String(ag.totals.count)));
    trT.appendChild(h('td', '', U.fmtNum(ag.totals.durTotal) + (ag.totals.missDur ? '（' + ag.totals.missDur + ' 行缺）' : '')));
    trT.appendChild(h('td', '', ag.totals.avg.v === null ? '—' : U.fmtNum(ag.totals.avg.v)));
    var tMaxV = null, tMaxKey = null;
    cols.forEach(function (c) {
      if (c.kind !== 'ratio') return;
      var cv = ag.totals.util[c.key];
      if (cv && cv.v !== null && (tMaxV === null || cv.v > tMaxV)) { tMaxV = cv.v; tMaxKey = c.key; }
    });
    cols.forEach(function (c) {
      var cell = ag.totals.util[c.key] || { v: null };
      var tv = cell.v === null ? '—' : (c.kind === 'ratio' ? U.fmtRatio(cell.v) : U.fmtNum(cell.v, 3));
      var td = h('td', '', tv);
      if (cell.v !== null && c.kind === 'ratio') {
        var isTop = c.key === tMaxKey;
        paintRatio(td, c.key, cell.v, isTop);
        if (isTop) td.title = '合计行占比最高：' + tv;
      }
      trT.appendChild(td);
    });
    tf.appendChild(trT); tb.appendChild(tf);
    if (!ag.groups.length) {
      wrap.appendChild(h('div', 'loading-hint',
        tblFilt ? '无匹配算子（筛选：' + truncate(tblFilt, 40) + '）' : '当前范围无算子行'));
      return;
    }
    if (hasRatio) wrap.appendChild(h('div', 'tbl-legend',
      '利用率 ratio：暖橙底 = aic 引擎族（cube 核：mac/scalar/mte1/mte2/fixpipe）、'
      + '冷青底 = aiv 引擎族（vector 核：vec/scalar/mte2/mte3）——分别看 cube/vector 核利用率；'
      + '底色深浅 ∝ 占比，实底加亮格 = 本行占比最高（表头同色淡染）'));
    wrap.appendChild(tb);
    LAST_AG = { ag: ag, cols: cols, lead: lead, rng: rng, label: rng.label };
    var ms = Date.now() - t0c;
    if (ms > 400) toast('统计计算耗时 ' + ms + 'ms（行数较多）', 'warn');
  }
  function truncate(s, n) { s = s || ''; return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  /* ---------------- 导出 ---------------- */
  function exportText(sep, csvMode) {
    if (!LAST_AG) return null;
    var d = LAST_AG;
    var head = d.lead.concat(d.cols.map(function (c) { return c.label; }));
    var lines = [head.join(sep)];
    d.ag.groups.forEach(function (grp) {
      var cells = [grp.name, grp.shapes, grp.count, grp.durTotal, grp.avg.v === null ? '' : grp.avg.v];
      d.cols.forEach(function (c) {
        var cell = grp.util[c.key] || {};
        cells.push(cell.v === null ? '' : cell.v);
      });
      lines.push(cells.join(sep));
    });
    var t = lines.join('\n');
    if (csvMode) return '﻿' + t;
    return t;
  }
  function exportBtn(kind) {
    if (kind === 'csv') {
      var csvTxt = exportText(',', true);
      if (!csvTxt) { toast('没有可导出的统计', 'warn'); return; }
      dl('pa-stats.csv', csvTxt, 'text/csv');
      toast('已下载 CSV', 'ok');
    } else if (kind === 'json') {
      var d = LAST_AG;
      if (!d) { toast('没有可导出的统计', 'warn'); return; }
      dl('pa-stats.json', JSON.stringify({ label: d.label, scope: d.rng, cols: d.cols.map(function (c) { return c.label; }), groups: d.ag.groups }, null, 1), 'application/json');
      toast('已下载 JSON', 'ok');
    } else {
      var tsv = exportText('\t', false);
      if (!tsv) { toast('没有可导出的统计', 'warn'); return; }
      copyText(tsv);
    }
  }
  function dl(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type || 'text/plain' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  }
  function copyText(t) {
    function legacy() {
      var ta = document.createElement('textarea');
      ta.value = t;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('已复制 TSV', 'ok'); }
      catch (e) { toast('复制失败：' + (e && e.message || e), 'err'); }
      ta.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(function () { toast('已复制 TSV', 'ok'); },
        legacy);
    } else legacy();
  }

  /* ---------------- 画廊 / 数据集视图 ---------------- */
  function renderGallery(list, curId) {
    var cards = $('cards'); clear(cards);
    var chips = $('dsChips'); clear(chips);
    (list || []).forEach(function (m) {
      var c = h('div', 'card');
      c.appendChild(h('div', 't', m.name || m.id));
      var mt = h('div', 'meta');
      function mr(k, v) { mt.appendChild(h('b', '', k)); mt.appendChild(h('span', '', v)); }
      mr('形态', m.form === 'run' ? 'PP run' : 'whole');
      mr('模型', m.modelId || ('未知（' + (m.layers || 0) + ' 层）'));
      mr('置信', m.confidence || '');
      var dt = new Date(m.createdAt || 0);
      mr('导入', dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0'));
      c.appendChild(mt);
      var acts = h('div', 'row-act');
      var bOpen = h('button', 'primary', '打开');
      bOpen.onclick = function (ev) { ev.stopPropagation(); app.open(m.id); };
      var bDel = h('button', '', '删除');
      bDel.onclick = function (ev) {
        ev.stopPropagation();
        app.del(m.id, m.name || m.id); // delById 内部带确认框
      };
      acts.appendChild(bOpen); acts.appendChild(bDel);
      c.appendChild(acts);
      if (curId === m.id) c.style.borderColor = 'var(--acc)';
      cards.appendChild(c);
      // chips
      var chip = h('div', 'chip' + (curId === m.id ? ' on' : ''), m.name || m.id);
      chip.onclick = function () { app.open(m.id); };
      chips.appendChild(chip);
    });
    var hero = $('heroEmpty');
    hero.style.display = (list || []).length ? 'none' : '';
    var btnDel = $('btnDel');
    btnDel.disabled = !curId;
  }
  function setStatus(text, kind) {
    var sb = $('statusbar');
    if (!text) { sb.classList.remove('show', 'bad'); sb.textContent = ''; return; }
    sb.textContent = text;
    sb.classList.toggle('bad', kind === 'bad');
    sb.classList.add('show');
  }

  function queryApi() {
    if (g.PA && g.PA.profiling && g.PA.profiling.bind) return g.PA.profiling;
    if (g.PA && g.PA.query && g.PA.query.bind) return g.PA.query;
    return null;
  }

  /* ---------------- 选择刷新 ---------------- */
  function publishQuery() {
    var api = queryApi();
    if (api) {
      api.bind(function () {
        return {
          rec: vm && vm.rec,
          segs: vm && vm.segs,
          sel: sel,
          label: sel ? selLabel() : '',
          profile: vm ? vm._prof : null
        };
      });
    }
    if (g.PA && g.PA.agent) {
      if (g.PA.agent.setReady) g.PA.agent.setReady(!!(vm && vm.rec));
      if (g.PA.agent.setScope) g.PA.agent.setScope(sel ? selLabel() : '');
    }
    try {
      if (window.parent && window.parent !== window) {
        var rec = vm && vm.rec;
        var par = g.PA.scanner && g.PA.scanner.summarizeParallel
          ? g.PA.scanner.summarizeParallel(rec && rec.ranks)
          : { dp: null, tp: null, pp: null, ep: null };
        window.parent.postMessage({
          type: 'pae-profiling',
          ready: !!(vm && vm.rec),
          label: sel ? selLabel() : '',
          model: rec && rec.model ? rec.model.id : null,
          layers: rec ? rec.layers : null,
          form: rec ? rec.form : null,
          dp: par.dp,
          tp: par.tp,
          pp: par.pp,
          ep: par.ep
        }, window.location.origin);
      }
    } catch (e) {}
  }
  function setSel(s) {
    sel = s;
    scopeChoice = 'A';
    renderTree();
    renderSummary();
    renderModBar();
    renderBand();
    renderTable();
    publishQuery();
  }
  function sameSelDeep(a, b) { return a === b || (a && b && JSON.stringify(a) === JSON.stringify(b)); }
  function currentSel() { return sel; }

  /** 记录内持久化的模型快照来自导入时刻；模型库更新后旧数据集结构过时
   *  （如引入 C128A 前为 SWA×2+C4A×41），按 id 重链当前库实例再渲染。 */
  function liveModelOf(m) {
    if (!m || !m.id) return m;
    for (var i = 0; i < MODELS.length; i++) if (MODELS[i] && MODELS[i].id === m.id) return MODELS[i];
    return m;
  }
  /** 数据集挂载：重建全部面板。由 main.js 在 segs 有更新时调用。 */
  function mount(vmIn, opts) {
    vm = vmIn;
    // 旧缓存数据集的 rec.model = 导入时刻序列化快照（store 结构化克隆）
    if (vm && vm.rec && vm.rec.model) vm.rec.model = liveModelOf(vm.rec.model);
    chunkOpen = null;   // 新数据集按 chunk 数自动决定折叠
    opts = opts || {};
    $('app').classList.add('show');
    $('gallery').style.display = 'none';
    renderGallery(app._list, vm.id);
    renderSummary();
    if (opts.select) { setSel(opts.select); }
    else {
      // 默认选中：degraded/无层 → file；whole → 主模型遍；run → 首 stage 首 chunk
      var rec = vm.rec;
      if (rec.form === 'whole') {
        var rk0 = rec.ranks[0].key;
        var seg0 = vm.segs.get(rk0);
        if (!seg0 || seg0.mode !== 'layered' || !seg0.passes.length) {
          setSel({ rk: rk0, kind: 'file' });
        } else {
          var pi = rec.primaryIdx != null ? rec.primaryIdx : 0;
          setSel({ rk: rk0, kind: 'pass', passIdx: pi });
        }
      } else {
        var st0 = rec.stages && rec.stages[0];
        if (!st0) {
          setSel({ rk: rec.ranks[0].key, kind: 'file' });
        } else {
          var s0 = vm.segs.get(st0.repKey);
          if (s0 && s0.mode === 'layered') {
            var mpi = modelPassIndexes(s0)[0];
            if (mpi != null) setSel({ rk: st0.repKey, kind: 'pass', passIdx: mpi, st: st0.pp, chunkK: 1 });
            else setSel({ rk: st0.repKey, kind: 'file', st: st0.pp });
          } else setSel({ rk: st0.repKey, kind: 'file', st: st0.pp });
        }
      }
    }
  }
  /** seg 到达/新增后局部刷新（不重置选中） */
  function refreshVm() {
    if (!vm) return;
    vm._prof = null; vm._profDead = false;      // 算子明细就位 → 重建模块画像
    renderSummary();
    renderTree();
    renderModBar();
    renderArch();                               // 画像就绪后补每层 tooltip 耗时
    if (sel) { renderBand(); renderTable(); }
    publishQuery();
  }
  function viewGallery() {
    $('app').classList.remove('show');
    $('gallery').style.display = '';
    vm = null; sel = null;
    renderGallery(app._list, null);
    publishQuery();
  }
  function exposeApp(a) { app = a; }

  /* ---------------- 初始化 ---------------- */
  function init(cb) {
    exposeApp(cb);
    $('btnAdd').onclick = function () { app.add(); };
    $('heroBtn').onclick = function () { app.add(); };
    $('btnRefresh').onclick = function () { if (app.refresh) app.refresh(); };
    $('btnDel').onclick = function () { app.delCurrent(); };
    $('btnCopyTsv').onclick = function () { exportBtn('tsv'); };
    $('btnDlCsv').onclick = function () { exportBtn('csv'); };
    $('btnDlJson').onclick = function () { exportBtn('json'); };
    // 算子表筛选输入（300ms 防抖；tblFilt 供 tableAgg/renderTable 读取）
    var filtTimer = null;
    var filtApply = function () {
      tblFilt = String($('tblFilter').value || '');
      $('tblFilterX').style.display = tblFilt ? '' : 'none';
      if (vm && sel && vm.segs.get(sel.rk)) renderTable();
    };
    $('tblFilter').addEventListener('input', function () {
      clearTimeout(filtTimer);
      filtTimer = setTimeout(filtApply, 300);
    });
    $('tblFilter').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { clearTimeout(filtTimer); filtApply(); }
      if (e.key === 'Escape') { $('tblFilter').value = ''; filtApply(); }
    });
    $('tblFilterX').onclick = function () { $('tblFilter').value = ''; filtApply(); };
    attachBandEvents();
    window.addEventListener('resize', function () {
      if (vm && sel) renderBand();
    });
    window.addEventListener('pae-theme-change', function () {
      if (vm && sel) renderBand();
    });
    // store 事件透传
    if (g.PA.store) {
      g.PA.store.on('quota', function (d) {
        setStatus('存储配额已用 ' + Math.round((d.pct || 0) * 100) + '%，建议删除旧数据集后重新导入。', 'bad');
      });
      g.PA.store.on('warn', function (m) { toast(String(m), 'warn'); });
    }
  }

  return {
    init: init, mount: mount, refreshVm: refreshVm, viewGallery: viewGallery,
    renderGallery: renderGallery, setStatus: setStatus, setSel: setSel,
    currentSel: currentSel, selectBy: setSel,
    toast: toast, confirmBox: confirmBox, progressBox: progressBox,
    dialog: dialog, hideDlg: hideDlg, showDlg: showDlg,
    catOf: catOf, catColor: catColor, selLabel: selLabel,
    modelPassIndexes: modelPassIndexes, passWindowsOf: passWindowsOf, unitsOf: unitsOf
  };
});

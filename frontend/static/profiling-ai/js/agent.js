/* agent.js — 浏览器内 Completions 循环（不装 Node 包、不上传 CSV）
 * 模型只看到 PA.query 的聚合 JSON。maxTurns=4。
 */
(function (root, factory) {
  var api = factory(root);
  root.PA = root.PA || {};
  root.PA.agentRuntime = api;
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', api.mount);
    else api.mount();
  }
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self
  : this,
function (root) {
  'use strict';

  var MAX_TURNS = 4;
  var SNAP_HOT = 8;
  var SNAP_BYTES = 12 * 1024;
  var SYSTEM =
    '你是昇腾 Profiling 负载分析助手。用中文回答。只根据快照或工具结果里的数字，不要编造算子或耗时。' +
    '每轮提问都会附上「当前快照」：数据集概览、当前树选中范围的模块/热算子、整份文件热算子、以及各 chunk 模块合计。' +
    '用户问整体 / 全文件 / 整份 Profiling 时，用 overview、modules（未指定 chunk 的合计）、hotOpsFile、chunkModules，不要只用当前层或当前 chunk。' +
    '能直接根据快照回答就不要调用工具。' +
    '仅在快照不够时用工具：更多热算子 get_hot_ops（整体传 scope=file）；按名/shape 搜 search_ops（整体同样传 scope=file）；其它 chunk/层 get_module_breakdown 或 get_hot_ops；chunk 对比 compare_chunks。' +
    '不要调用 get_overview。引用数字时带上范围（哪个 chunk / 层）。没有数据就请用户先导入。' +
    '用中文 Markdown 回答：可用标题、粗体、列表和表格；算子名用行内代码。';

  var TOOLS = [
    {
      type: 'function',
      function: {
        name: 'get_overview',
        description: '当前数据集概览。提问时已附快照，一般不必再调。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    {
      type: 'function',
      function: {
        name: 'get_module_breakdown',
        description: '模块耗时拆分。当前范围已在快照中；传入 chunkK 可看快照未覆盖的 chunk。',
        parameters: {
          type: 'object',
          properties: { chunkK: { type: 'integer', minimum: 1, description: 'chunk 编号，从 1 起' } },
          additionalProperties: false
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'get_hot_ops',
        description: '耗时最高的算子。当前范围 Top8 与整份文件 Top8 已在快照中。整体 Profiling 传 scope=file。',
        parameters: {
          type: 'object',
          properties: {
            topN: { type: 'integer', minimum: 1, maximum: 50, description: '返回条数，默认 20' },
            scope: { type: 'string', enum: ['current', 'file'], description: 'current=当前树选中；file=整份文件/整体 Profiling' }
          },
          additionalProperties: false
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'search_ops',
        description: '按算子 Name 或 Input Shapes 子串搜索当前范围内的算子。',
        parameters: {
          type: 'object',
          required: ['q'],
          properties: {
            q: { type: 'string', description: '子串' },
            topN: { type: 'integer', minimum: 1, maximum: 50 },
            scope: { type: 'string', enum: ['current', 'file'], description: 'current=当前选中；file=整份文件' }
          },
          additionalProperties: false
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'compare_chunks',
        description: '比较两个 chunk 的模块耗时差。默认比较 chunk 1 与 2。',
        parameters: {
          type: 'object',
          properties: {
            a: { type: 'integer', minimum: 1 },
            b: { type: 'integer', minimum: 1 }
          },
          additionalProperties: false
        }
      }
    }
  ];

  function slimMod(m) {
    if (!m || m.error) return m;
    return {
      scope: m.scope, chunkK: m.chunkK, total: m.total,
      items: (m.items || []).slice(0, 8).map(function (x) {
        return { key: x.key, label: x.label, dur: x.dur, pct: x.pct, n: x.n };
      })
    };
  }

  function slimHot(h) {
    if (!h || h.error) return h;
    return {
      scope: h.scope, nGroups: h.nGroups, totalDur: h.totalDur,
      ops: (h.ops || []).map(function (o) {
        return { name: o.name, shapes: o.shapes, count: o.count, dur: o.durTotal };
      })
    };
  }

  function slimOv(ov) {
    if (!ov || ov.error) return ov;
    var ranges = ov.ranges;
    return {
      name: ov.name, form: ov.form, confidence: ov.confidence, model: ov.model,
      layers: ov.layers, stages: ov.stages, chunks: ov.chunks,
      currentScope: ov.currentScope, selection: ov.selection,
      warnings: (ov.warnings || []).slice(0, 4),
      rangeN: Array.isArray(ranges) ? ranges.length : 0
    };
  }

  function buildSnapshot(api) {
    if (arguments.length < 1) api = queryApi();
    if (!api) return { error: '查询层未加载' };
    var ov = slimOv(api.get_overview({}));
    var snap = {
      overview: ov,
      modules: slimMod(api.get_module_breakdown({})),
      hotOps: slimHot(api.get_hot_ops({ topN: SNAP_HOT })),
      hotOpsFile: slimHot(api.get_hot_ops({ topN: SNAP_HOT, scope: 'file' }))
    };
    var nChunk = ov && ov.chunks ? +ov.chunks : 0;
    if (nChunk > 1) {
      var lim = Math.min(nChunk, 6);
      snap.chunkModules = [];
      for (var k = 1; k <= lim; k++) {
        snap.chunkModules.push(slimMod(api.get_module_breakdown({ chunkK: k })));
      }
      if (nChunk > lim) snap.chunkModulesOmitted = nChunk - lim;
    }
    var s = JSON.stringify(snap);
    while (s.length > SNAP_BYTES && snap.hotOps && snap.hotOps.ops && snap.hotOps.ops.length > 3) {
      snap.hotOps.ops.pop();
      snap.hotOps.truncated = true;
      s = JSON.stringify(snap);
    }
    return snap;
  }

  function systemWithSnap(snap) {
    return SYSTEM + '\n\n## 当前快照\n```json\n' + JSON.stringify(snap) + '\n```';
  }

  function queryApi() {
    return root.PA && root.PA.query;
  }

  function sid() {
    return (root.paeReadSid && root.paeReadSid()) || '';
  }

  function execTool(name, args, api) {
    if (arguments.length < 3) api = queryApi();
    if (!api) return JSON.stringify({ error: '查询层未加载' });
    var fn = api[name];
    if (typeof fn !== 'function') return JSON.stringify({ error: '未知工具: ' + name });
    try {
      var a = args && typeof args === 'object' ? args : {};
      if (name === 'get_hot_ops' && !a.topN) a.topN = 20;
      if (name === 'search_ops' && !a.topN) a.topN = 20;
      if (name === 'compare_chunks') {
        if (!a.a) a.a = 1;
        if (!a.b) a.b = 2;
      }
      return JSON.stringify(fn.call(api, a));
    } catch (err) {
      return JSON.stringify({ error: String(err && err.message ? err.message : err) });
    }
  }

  function parseArgs(raw) {
    if (raw == null || raw === '') return {};
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw); } catch (e) { return {}; }
  }

  function msgText(content) {
    if (content == null) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map(function (p) {
        if (typeof p === 'string') return p;
        if (p && (p.text || p.content)) return p.text || p.content;
        return '';
      }).join('');
    }
    return String(content);
  }

  function errFromBody(d, status) {
    if (!d) return '模型网关错误 ' + status;
    if (typeof d.detail === 'string') return d.detail;
    if (d.error && d.error.message) return d.error.message;
    if (typeof d.message === 'string') return d.message;
    return '模型网关错误 ' + status;
  }

  function mergeToolDeltas(acc, deltas) {
    if (!deltas || !deltas.length) return acc;
    for (var i = 0; i < deltas.length; i++) {
      var d = deltas[i];
      var idx = d.index != null ? d.index : acc.length;
      if (!acc[idx]) acc[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
      var slot = acc[idx];
      if (d.id) slot.id = d.id;
      if (d.type) slot.type = d.type;
      var fn = d.function || {};
      if (fn.name) slot.function.name += fn.name;
      if (fn.arguments) slot.function.arguments += fn.arguments;
    }
    return acc;
  }

  function applyDelta(acc, obj) {
    if (!acc) acc = { content: '', reasoning: '', toolCalls: [], finish: '' };
    if (obj && obj.error) {
      acc.error = errFromBody(obj, 0);
      return acc;
    }
    var ch = obj && obj.choices && obj.choices[0];
    if (!ch) return acc;
    if (ch.finish_reason) acc.finish = ch.finish_reason;
    var d = ch.delta || {};
    if (d.content) acc.content += d.content;
    if (d.reasoning_content) acc.reasoning += d.reasoning_content;
    if (d.tool_calls) mergeToolDeltas(acc.toolCalls, d.tool_calls);
    if (ch.message) {
      if (ch.message.content) acc.content = String(ch.message.content);
      if (ch.message.tool_calls) acc.toolCalls = ch.message.tool_calls;
    }
    return acc;
  }

  function toolCallsOf(msg) {
    if (msg.tool_calls && msg.tool_calls.length) return msg.tool_calls;
    if (msg.function_call && msg.function_call.name) {
      return [{
        id: 'call_legacy',
        type: 'function',
        function: msg.function_call
      }];
    }
    return [];
  }

  function accToMessage(acc) {
    var msg = { role: 'assistant', content: acc.content || null };
    if (acc.toolCalls && acc.toolCalls.length) {
      msg.tool_calls = acc.toolCalls.map(function (c, i) {
        return {
          id: c.id || ('call_' + i),
          type: c.type || 'function',
          function: {
            name: (c.function && c.function.name) || '',
            arguments: (c.function && c.function.arguments) || '{}'
          }
        };
      });
    }
    return msg;
  }

  async function complete(messages, onDelta) {
    var r = await fetch('/api/v1/profiling-openai/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-PAE-Session': sid()
      },
      body: JSON.stringify({
        model: 'profiling',
        messages: messages,
        tools: TOOLS,
        tool_choice: 'auto',
        stream: true
      })
    });
    var ct = (r.headers.get('content-type') || '').toLowerCase();
    if (!r.ok) {
      var d = null;
      try { d = await r.json(); } catch (e) { d = null; }
      throw new Error(errFromBody(d, r.status));
    }
    if (ct.indexOf('event-stream') < 0) {
      var full = await r.json();
      var ch = full && full.choices && full.choices[0];
      if (!ch || !ch.message) throw new Error('模型没有返回 message');
      var acc0 = {
        content: msgText(ch.message.content),
        reasoning: '',
        toolCalls: ch.message.tool_calls || [],
        finish: ch.finish_reason || ''
      };
      if (onDelta) onDelta(acc0);
      return acc0;
    }
    var acc = { content: '', reasoning: '', toolCalls: [], finish: '' };
    var reader = r.body.getReader();
    var dec = new TextDecoder();
    var buf = '';
    function eat(block) {
      var lines = block.split('\n');
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.indexOf('data:') !== 0) continue;
        var data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        var obj;
        try { obj = JSON.parse(data); } catch (e) { continue; }
        applyDelta(acc, obj);
        if (acc.error) throw new Error(acc.error);
        if (onDelta) onDelta(acc);
      }
    }
    while (true) {
      var step = await reader.read();
      if (step.done) break;
      buf += dec.decode(step.value, { stream: true }).replace(/\r\n/g, '\n');
      var parts = buf.split('\n\n');
      buf = parts.pop();
      for (var p = 0; p < parts.length; p++) eat(parts[p]);
    }
    if (buf.trim()) eat(buf);
    return acc;
  }

  async function runLoop(userText, onTool, onDelta) {
    var messages = [
      { role: 'system', content: systemWithSnap(buildSnapshot()) },
      { role: 'user', content: userText }
    ];
    var used = [];
    for (var turn = 0; turn < MAX_TURNS; turn++) {
      var acc = await complete(messages, onDelta);
      var msg = accToMessage(acc);
      var calls = toolCallsOf(msg);
      if (!calls.length) {
        return { text: String(acc.content || '').trim() || '（没有生成回答）', tools: used };
      }
      messages.push(msg);
      for (var i = 0; i < calls.length; i++) {
        var c = calls[i];
        var fn = c.function || c;
        var name = fn.name || 'unknown';
        var args = parseArgs(fn.arguments);
        if (onTool) onTool(name);
        used.push(name);
        messages.push({
          role: 'tool',
          tool_call_id: c.id || ('call_' + i),
          content: execTool(name, args)
        });
      }
    }
    return { text: '已达到查询轮次上限。请把问题缩到单个 chunk 或更具体的算子名。', tools: used };
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function mount() {
    if (typeof document === 'undefined') return;
    var host = document.getElementById('chatMount');
    if (!host || host.getAttribute('data-pae-chat')) return;
    host.setAttribute('data-pae-chat', '1');

    var wrap = el('div', 'pae-chat');
    var hint = el('div', 'pae-chat-hint', '先导入 Profiling，再提问。数据留在本机，模型只看到聚合结果。');
    var log = el('div', 'pae-chat-log');
    var form = el('div', 'pae-chat-form');
    var box = document.createElement('textarea');
    box.placeholder = '例如：当前 chunk 最耗时的 10 个算子？';
    box.disabled = true;
    var send = el('button', 'primary', '发送');
    send.type = 'button';
    send.disabled = true;
    form.appendChild(box);
    form.appendChild(send);
    wrap.appendChild(hint);
    wrap.appendChild(log);
    wrap.appendChild(form);
    host.appendChild(wrap);

    var ready = false;
    var busy = false;
    var configured = null;

    function add(cls, text) {
      var m = el('div', 'pae-chat-msg ' + cls, text);
      log.appendChild(m);
      log.scrollTop = log.scrollHeight;
      return m;
    }

    function syncInput() {
      var on = ready && configured !== false && !busy;
      box.disabled = !on;
      send.disabled = !on;
      if (configured === false) {
        hint.textContent = '未配置 OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL，对话不可用。';
      } else if (!ready) {
        hint.textContent = '先导入 Profiling，再提问。数据留在本机，模型只看到聚合结果。';
      } else {
        hint.textContent = '可询问热算子、模块耗时、chunk 对比。查询在浏览器完成。';
      }
    }

    async function checkCfg() {
      try {
        var r = await fetch('/api/v1/profiling-openai/status', {
          headers: { 'X-PAE-Session': sid() }
        });
        var d = await r.json();
        configured = !!(r.ok && d.configured);
      } catch (e) {
        configured = false;
      }
      syncInput();
    }

    async function ask() {
      var text = String(box.value || '').trim();
      if (!text || busy || !ready) return;
      box.value = '';
      add('user', text);
      busy = true;
      syncInput();
      var pending = add('tool', '正在分析…');
      try {
        var result = await runLoop(text, function (name) {
          log.insertBefore(el('div', 'pae-chat-msg tool', '已查询 ' + name), pending);
        }, function (acc) {
          if (acc.content) {
            pending.className = 'pae-chat-msg stream';
            pending.textContent = acc.content;
          } else if (acc.reasoning && pending.className.indexOf('stream') < 0) {
            pending.className = 'pae-chat-msg tool';
            pending.textContent = '思考中…';
          }
          log.scrollTop = log.scrollHeight;
        });
        pending.className = 'pae-chat-msg md';
        var md = root.PA && root.PA.md;
        if (md && md.render) pending.innerHTML = md.render(result.text);
        else pending.textContent = result.text;
      } catch (err) {
        pending.className = 'pae-chat-msg err';
        pending.textContent = String(err && err.message ? err.message : err);
      } finally {
        busy = false;
        syncInput();
        log.scrollTop = log.scrollHeight;
      }
    }

    send.onclick = function () { ask(); };
    box.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        ask();
      }
    });

    root.PA = root.PA || {};
    root.PA.agent = {
      setReady: function (on) {
        ready = !!on;
        syncInput();
      },
      setScope: function (label) {
        var elScope = document.getElementById('chatScope');
        if (elScope) elScope.textContent = label || '';
      }
    };
    checkCfg();
  }

  return {
    TOOLS: TOOLS,
    SYSTEM: SYSTEM,
    MAX_TURNS: MAX_TURNS,
    execTool: execTool,
    parseArgs: parseArgs,
    toolCallsOf: toolCallsOf,
    mergeToolDeltas: mergeToolDeltas,
    applyDelta: applyDelta,
    buildSnapshot: buildSnapshot,
    runLoop: runLoop,
    mount: mount
  };
});

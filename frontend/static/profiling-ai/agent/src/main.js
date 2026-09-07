import { Agent, OpenAIChatCompletionsModel, run, tool } from '@openai/agents';
import OpenAI from 'openai';
import { z } from 'zod';

function q() {
  return window.PA && window.PA.query;
}

function j(fn, args) {
  const api = q();
  if (!api) return JSON.stringify({ error: '查询层未加载' });
  try {
    return JSON.stringify(fn.call(api, args || {}));
  } catch (err) {
    return JSON.stringify({ error: String(err && err.message ? err.message : err) });
  }
}

function sid() {
  return (window.paeReadSid && window.paeReadSid()) || '';
}

function tools() {
  return [
    tool({
      name: 'get_overview',
      description: '当前已打开 Profiling 数据集的概览：模型、形态、层数、chunk、当前选中范围。',
      parameters: z.object({}),
      execute: async () => j(q().get_overview, {}),
    }),
    tool({
      name: 'get_module_breakdown',
      description: '模块耗时拆分。不传 chunkK 则看合计；传入则只看该 chunk。',
      parameters: z.object({
        chunkK: z.number().int().positive().optional().nullable(),
      }),
      execute: async ({ chunkK }) => j(q().get_module_breakdown, { chunkK }),
    }),
    tool({
      name: 'get_hot_ops',
      description: '当前选中范围（层/chunk/整文件）耗时最高的算子。',
      parameters: z.object({
        topN: z.number().int().min(1).max(50).optional().nullable(),
      }),
      execute: async ({ topN }) => j(q().get_hot_ops, { topN: topN || 20 }),
    }),
    tool({
      name: 'search_ops',
      description: '按算子 Name 或 Input Shapes 子串搜索当前范围内的算子。',
      parameters: z.object({
        q: z.string(),
        topN: z.number().int().min(1).max(50).optional().nullable(),
      }),
      execute: async ({ q: name, topN }) => j(q().search_ops, { q: name, topN: topN || 20 }),
    }),
    tool({
      name: 'compare_chunks',
      description: '比较两个 chunk 的模块耗时差。默认比较 chunk 1 与 2。',
      parameters: z.object({
        a: z.number().int().positive().optional().nullable(),
        b: z.number().int().positive().optional().nullable(),
      }),
      execute: async ({ a, b }) => j(q().compare_chunks, { a: a || 1, b: b || 2 }),
    }),
  ];
}

function makeAgent() {
  const client = new OpenAI({
    apiKey: 'browser',
    baseURL: '/api/v1/profiling-openai',
    dangerouslyAllowBrowser: true,
    defaultHeaders: { 'X-PAE-Session': sid() },
  });
  return new Agent({
    name: 'ProfilingAnalyst',
    instructions:
      '你是昇腾 Profiling 负载分析助手。用中文回答。必须通过工具读取当前浏览器里已解析的数据，不要编造算子或耗时。' +
      '先 get_overview 了解数据集和当前选中范围，再按问题调用 get_hot_ops / get_module_breakdown / search_ops / compare_chunks。' +
      '引用数字时带上范围（哪个 chunk / 层）。没有数据就请用户先导入。',
    model: new OpenAIChatCompletionsModel(client, 'profiling'),
    tools: tools(),
  });
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function mount() {
  const host = document.getElementById('chatMount');
  if (!host || host.getAttribute('data-pae-chat')) return;
  host.setAttribute('data-pae-chat', '1');

  const wrap = el('div', 'pae-chat');
  const hint = el('div', 'pae-chat-hint', '先导入 Profiling，再提问。数据留在本机，模型只看到聚合结果。');
  const log = el('div', 'pae-chat-log');
  const form = el('div', 'pae-chat-form');
  const box = document.createElement('textarea');
  box.placeholder = '例如：当前 chunk 最耗时的 10 个算子？';
  box.disabled = true;
  const send = el('button', 'primary', '发送');
  send.disabled = true;
  form.appendChild(box);
  form.appendChild(send);
  wrap.appendChild(hint);
  wrap.appendChild(log);
  wrap.appendChild(form);
  host.appendChild(wrap);

  let ready = false;
  let busy = false;
  let configured = null;

  function add(cls, text) {
    const m = el('div', 'pae-chat-msg ' + cls, text);
    log.appendChild(m);
    log.scrollTop = log.scrollHeight;
    return m;
  }

  function syncInput() {
    const on = ready && configured !== false && !busy;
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
      const r = await fetch('/api/v1/profiling-openai/status', {
        headers: { 'X-PAE-Session': sid() },
      });
      const d = await r.json();
      configured = !!(r.ok && d.configured);
    } catch (e) {
      configured = false;
    }
    syncInput();
  }

  async function ask() {
    const text = String(box.value || '').trim();
    if (!text || busy || !ready) return;
    box.value = '';
    add('user', text);
    busy = true;
    syncInput();
    const pending = add('tool', '正在分析…');
    try {
      const agent = makeAgent();
      const result = await run(agent, text, { maxTurns: 4 });
      const out = String(result.finalOutput || '').trim() || '（没有生成回答）';
      pending.className = 'pae-chat-msg';
      pending.textContent = out;
      (result.newItems || []).forEach(function (item) {
        const raw = item && item.rawItem;
        if (raw && raw.type === 'function_call') {
          log.insertBefore(el('div', 'pae-chat-msg tool', '已查询 ' + (raw.name || '数据')), pending);
        }
      });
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

  window.PA = window.PA || {};
  window.PA.agent = {
    setReady: function (on) {
      ready = !!on;
      syncInput();
    },
    setScope: function (label) {
      const elScope = document.getElementById('chatScope');
      if (elScope) elScope.textContent = label || '';
    },
  };
  checkCfg();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mount);
} else {
  mount();
}

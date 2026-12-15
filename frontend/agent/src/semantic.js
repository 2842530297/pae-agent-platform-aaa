/**
 * semantic.js — 可选的 Chat Completions 滚动语义摘要。
 * 走与对话相同的同源网关（/chat/completions），单独限额、失败降级回确定性摘要。
 * DOM 无关；fetch 可注入（测试/浏览器）。
 */
export const SEMANTIC_SYSTEM_MARK = '【语义摘要请求】';
export const SEMANTIC_MAX_CHARS = 3000;

export async function semanticSummarize(opts) {
  const o = opts || {};
  const fetchFn = o.fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
  if (!fetchFn || !o.url) return { ok: false, error: 'no fetch/url' };
  const historyText = String(o.historyText || '');
  if (!historyText) return { ok: false, error: 'empty history' };
  const body = {
    model: o.model || 'profiling',
    stream: false,
    messages: [
      {
        role: 'system',
        content: SEMANTIC_SYSTEM_MARK
          + ' 你是对话压缩器。仅依据用户消息中的对话原文生成滚动摘要：保留关键约束、决定、待办、需要验证的事项，'
          + '以及测量事实（算子名/耗时/卡/chunk/GiB/TTFT 等，含原始单位与来源范围）。不要编造原文没有的内容，'
          + '不要超过 ' + SEMANTIC_MAX_CHARS + ' 字。',
      },
      { role: 'user', content: '请压缩以下对话：\n' + historyText },
    ],
  };
  try {
    const timeoutMs = Number(o.timeoutMs || 20000);
    const r = await fetchFn(o.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(o.headers || {}) },
      body: JSON.stringify(body),
      signal: o.signal || (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined),
    });
    if (!r.ok) return { ok: false, error: 'HTTP ' + r.status };
    const d = await r.json();
    const text = d && d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content;
    if (!text || !String(text).trim()) return { ok: false, error: 'empty answer' };
    const capped = String(text).slice(0, SEMANTIC_MAX_CHARS);
    return { ok: true, text: capped };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

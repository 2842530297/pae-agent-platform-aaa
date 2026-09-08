/* md.js — 轻量 Markdown → 安全 HTML（对话气泡用，无第三方依赖） */
(function (root, factory) {
  var api = factory();
  root.PA = root.PA || {};
  root.PA.md = api;
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self
  : this,
function () {
  'use strict';

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function safeUrl(href) {
    var u = String(href || '').trim();
    if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u)) return u.replace(/"/g, '');
    return '';
  }

  function inline(s) {
    var out = escapeHtml(s);
    var codes = [];
    out = out.replace(/`([^`]+)`/g, function (_, body) {
      codes.push('<code>' + body + '</code>');
      return '\u0000C' + (codes.length - 1) + '\u0000';
    });
    out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, function (_, lab, href) {
      var url = safeUrl(href.replace(/&amp;/g, '&'));
      if (!url) return lab;
      return '<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + lab + '</a>';
    });
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    out = out.replace(/\u0000C(\d+)\u0000/g, function (_, n) { return codes[+n]; });
    return out;
  }

  function splitCells(line) {
    var t = line.trim();
    if (t.charAt(0) === '|') t = t.slice(1);
    if (t.charAt(t.length - 1) === '|') t = t.slice(0, -1);
    return t.split('|').map(function (c) { return c.trim(); });
  }

  function isSepRow(line) {
    var cells = splitCells(line);
    if (!cells.length) return false;
    for (var i = 0; i < cells.length; i++) {
      if (!/^:?-{3,}:?$/.test(cells[i].replace(/\s/g, ''))) return false;
    }
    return true;
  }

  function renderTable(lines, start) {
    var header = splitCells(lines[start]);
    var i = start + 2;
    var rows = [];
    while (i < lines.length && /^\s*\|/.test(lines[i])) {
      rows.push(splitCells(lines[i]));
      i++;
    }
    var html = '<table><thead><tr>';
    header.forEach(function (c) { html += '<th>' + inline(c) + '</th>'; });
    html += '</tr></thead><tbody>';
    rows.forEach(function (r) {
      html += '<tr>';
      for (var c = 0; c < header.length; c++) html += '<td>' + inline(r[c] || '') + '</td>';
      html += '</tr>';
    });
    html += '</tbody></table>';
    return { html: html, next: i };
  }

  function renderList(lines, start, ordered) {
    var tag = ordered ? 'ol' : 'ul';
    var re = ordered ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/;
    var items = [];
    var i = start;
    while (i < lines.length && re.test(lines[i])) {
      items.push('<li>' + inline(lines[i].replace(re, '')) + '</li>');
      i++;
    }
    return { html: '<' + tag + '>' + items.join('') + '</' + tag + '>', next: i };
  }

  function render(src) {
    var text = String(src == null ? '' : src).replace(/\r\n/g, '\n');
    if (!text) return '';
    var lines = text.split('\n');
    var html = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (line.trim() === '') { i++; continue; }
      if (/^```/.test(line)) {
        var buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        html.push('<pre><code>' + escapeHtml(buf.join('\n')) + '</code></pre>');
        continue;
      }
      if (/^\s*\|/.test(line) && i + 1 < lines.length && isSepRow(lines[i + 1])) {
        var tb = renderTable(lines, i);
        html.push(tb.html);
        i = tb.next;
        continue;
      }
      if (/^#{1,3} /.test(line)) {
        var lvl = line.replace(/[^#].*/, '').length;
        if (lvl > 3) lvl = 3;
        html.push('<h' + lvl + '>' + inline(line.replace(/^#{1,3} /, '')) + '</h' + lvl + '>');
        i++;
        continue;
      }
      if (/^\s*[-*] /.test(line)) {
        var ul = renderList(lines, i, false);
        html.push(ul.html);
        i = ul.next;
        continue;
      }
      if (/^\s*\d+\. /.test(line)) {
        var ol = renderList(lines, i, true);
        html.push(ol.html);
        i = ol.next;
        continue;
      }
      if (/^>\s?/.test(line)) {
        var q = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          q.push(lines[i].replace(/^>\s?/, ''));
          i++;
        }
        html.push('<blockquote>' + inline(q.join(' ')) + '</blockquote>');
        continue;
      }
      if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
        html.push('<hr>');
        i++;
        continue;
      }
      var para = [line];
      i++;
      while (i < lines.length && lines[i].trim() !== ''
        && !/^```/.test(lines[i])
        && !/^#{1,3} /.test(lines[i])
        && !/^\s*[-*] /.test(lines[i])
        && !/^\s*\d+\. /.test(lines[i])
        && !/^>\s?/.test(lines[i])
        && !(/^\s*\|/.test(lines[i]) && i + 1 < lines.length && isSepRow(lines[i + 1]))) {
        para.push(lines[i]);
        i++;
      }
      html.push('<p>' + para.map(inline).join('<br>') + '</p>');
    }
    return html.join('');
  }

  return { render: render, escapeHtml: escapeHtml };
});

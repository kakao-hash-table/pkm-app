/* 카드 본문·대화와 HTML 사본의 외부 링크. 첨부 문서는 화면에 붙이지 않는다. */
(function (root) {
  'use strict';

  function external(value) {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return null;
    try {
      const url = new URL(value.trim());
      const host = url.hostname.replace(/\.$/, '');
      if (url.username || url.password || !host || /(^|\.)localhost$/.test(host)
          || /^127\./.test(host) || host === '0.0.0.0' || host === '[::]' || host === '[::1]'
          || /^\[::ffff:7f[\da-f]{2}:/.test(host)) return null;
      return url;
    } catch { return null; }
  }

  function category(url) {
    const host = url.hostname.toLowerCase().replace(/\.$/, ''), path = url.pathname;
    if (/(^|\.)agit\./.test(host)) return '아지트';
    if (/(^|\.)(?:wiki|confluence)\./.test(host) || (/\.atlassian\.net$/.test(host) && /^\/wiki(?:\/|$)/i.test(path))) return '위키';
    if (/(^|\.)jira\./.test(host) || (/\.atlassian\.net$/.test(host) && /^\/(?:browse|jira|secure|projects|issues)(?:\/|$)/i.test(path))) return 'Jira';
    if (/(^|\.)github\./.test(host)) return 'GitHub';
    if (/(^|\.)figma\.com$/.test(host)) return 'Figma';
    return '기타';
  }

  const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
  function add(list, href, label) {
    const url = external(href);
    if (url) list.push({ url: url.href, title: clean(label) || url.href });
  }

  function bareEnd(raw) {
    const balance = { ')': 0, ']': 0, '}': 0 }, opener = { '(': ')', '[': ']', '{': '}' };
    for (const c of raw) {
      if (c in opener) balance[opener[c]]++;
      else if (c in balance) balance[c]--;
    }
    let end = raw.length;
    while (end) {
      const c = raw[end - 1];
      if (/[.,;:!?…。，、！？]/u.test(c)) end--;
      else if (c in balance && balance[c] < 0) { balance[c]++; end--; }
      else break;
    }
    return raw.slice(0, end);
  }

  // Markdown 목적지의 괄호는 짝을 지어 읽는다. 제목("…")은 목적지에서 분리한다.
  function destination(line, start) {
    let i = start, depth = 0;
    while (line[i] === ' ' || line[i] === '\t') i++;
    const angle = line[i] === '<';
    if (angle) i++;
    let href = '';
    for (; i < line.length; i++) {
      const c = line[i];
      if (c === '\\' && i + 1 < line.length) { href += line[++i]; continue; }
      if (angle ? c === '>' : (c === ')' && !depth) || /\s/.test(c)) break;
      if (!angle && c === '(') depth++;
      if (!angle && c === ')') depth--;
      href += c;
    }
    if (angle && line[i++] !== '>') return null;
    const tail = /^\s*(?:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))\s*)?\)/.exec(line.slice(i));
    return tail && { href, end: i + tail[0].length };
  }

  function fromText(text) {
    const links = [];
    let fence = '';
    for (const line of String(text || '').split(/\r?\n/)) {
      const marker = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
        continue;
      }
      if (marker) { fence = marker[1]; continue; }
      const token = /(`+)|(!?)\[((?:\\.|[^\]\\])*)\]\s*\(|https?:\/\/[^\s<>"'`]+/gi;
      let m;
      while ((m = token.exec(line))) {
        if (m[1]) {
          const end = line.indexOf(m[1], token.lastIndex);
          if (end >= 0) token.lastIndex = end + m[1].length;
        } else if (m[3] !== undefined) {
          const dest = destination(line, token.lastIndex);
          if (!dest) continue;
          if (!m[2]) add(links, dest.href, m[3].replace(/\\([\[\]\\])/g, '$1'));
          token.lastIndex = dest.end;
        } else add(links, bareEnd(m[0]));
      }
    }
    return links;
  }

  function fromHtml(text) {
    const template = document.createElement('template');
    template.innerHTML = String(text || '');
    const links = [];
    for (const anchor of template.content.querySelectorAll('a[href]')) {
      if (anchor.closest('pre,code,svg,math')) continue;
      const href = anchor.getAttribute('href');
      const label = clean(anchor.textContent) || clean(anchor.getAttribute('aria-label')) || clean(anchor.getAttribute('title'));
      const row = anchor.closest('tr');
      const first = row && Array.from(row.children).find(el => /^(TD|TH)$/.test(el.tagName));
      const firstText = first && !first.contains(anchor) ? clean(first.textContent) : '';
      const ambiguous = !label || /^(?:pageid\s*=\s*\d+|(?:PR\s*)?#\d+|열기|바로가기|링크|원문|https?:\/\/\S+)$/i.test(label);
      add(links, href, ambiguous && firstText ? (/^(?:PR\s*)?#\d+$/i.test(label) ? firstText + ' ' + label : firstText) : label);
    }
    return links;
  }

  function merge(entries) {
    const unique = new Map();
    for (const entry of entries || []) {
      const url = external(entry?.url);
      if (!url) continue;
      const key = url.href, title = clean(entry.title) || key, source = clean(entry.source);
      let item = unique.get(key);
      if (!item) {
        item = { url: key, title, category: category(url), sources: [] };
        unique.set(key, item);
      } else if (external(item.title)?.href === key && !external(title)) item.title = title;
      if (source && !item.sources.includes(source)) item.sources.push(source);
    }
    return Array.from(unique.values());
  }

  const api = { fromText, fromHtml, merge };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PKMRelatedLinks = api;
})(typeof self !== 'undefined' ? self : this);

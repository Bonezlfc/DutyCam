/*
 * The DutyCam Field Manual: page behaviour. No dependencies; works from
 * file:// and any static host. Every feature degrades to plain pages
 * without JavaScript.
 *
 * Source: tools/manual/manual.js (copied to docs/manual/assets/ by
 * tools/build-manual.js).
 */
(function () {
  'use strict';

  var doc = document;
  var root = doc.documentElement;
  var PAGE = doc.body.getAttribute('data-page') || '';

  var store = {
    get: function (k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* private mode: not saved */ } },
    del: function (k) { try { window.localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  var $$ = function (sel, el) { return Array.prototype.slice.call((el || doc).querySelectorAll(sel)); };
  var escHtml = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  var escRe = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
  var isTyping = function (el) { return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)); };

  // ── Night shift ──────────────────────────────────────────────────────────
  var themeBtn = doc.querySelector('[data-action="theme"]');
  function setTheme(t, save) {
    root.setAttribute('data-theme', t);
    if (themeBtn) themeBtn.setAttribute('aria-pressed', String(t === 'night'));
    if (save) store.set('dcfm-theme', t);
  }
  setTheme(root.getAttribute('data-theme') === 'night' ? 'night' : 'day', false);
  if (themeBtn) themeBtn.addEventListener('click', function () { setTheme(root.getAttribute('data-theme') === 'night' ? 'day' : 'night', true); });

  // ── Print ────────────────────────────────────────────────────────────────
  $$('[data-action="print"]').forEach(function (b) { b.addEventListener('click', function () { window.print(); }); });

  // ── Copy buttons on config blocks ────────────────────────────────────────
  function fallbackCopy(text) {
    var ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    doc.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = doc.execCommand('copy'); } catch (e) { ok = false; }
    doc.body.removeChild(ta);
    return ok;
  }
  $$('[data-copy]').forEach(function (btn) {
    var label = btn.querySelector('span');
    btn.addEventListener('click', function () {
      var pre = btn.closest('figure').querySelector('pre');
      var text = pre ? pre.textContent : '';
      var done = function (ok) {
        label.textContent = ok ? 'Copied' : 'Press Ctrl+C';
        btn.classList.toggle('is-done', ok);
        if (!ok && pre) { var r = doc.createRange(); r.selectNodeContents(pre); var s = window.getSelection(); s.removeAllRanges(); s.addRange(r); }
        setTimeout(function () { label.textContent = 'Copy'; btn.classList.remove('is-done'); }, 1800);
      };
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(fallbackCopy(text)); });
      else done(fallbackCopy(text));
    });
  });

  // ── Radio checks and checklists ──────────────────────────────────────────
  var KEY = function (k) { return 'dcfm-check:' + k; };
  $$('section.sec').forEach(function (sec) {
    var boxes = $$('input[data-check]', sec);
    if (!boxes.length) return;
    var stamp = sec.querySelector('[data-stamp]');
    var clear = sec.querySelector('[data-clear]');
    function update(animate) {
      var n = boxes.filter(function (b) { return b.checked; }).length;
      var all = n === boxes.length;
      if (stamp) {
        var was = !stamp.hidden;
        stamp.hidden = !all;
        if (all && !was && animate) { stamp.classList.remove('is-new'); void stamp.offsetWidth; stamp.classList.add('is-new'); }
      }
      if (clear) clear.hidden = n === 0;
    }
    boxes.forEach(function (b) {
      b.checked = store.get(KEY(b.getAttribute('data-check'))) === '1';
      b.addEventListener('change', function () {
        if (b.checked) store.set(KEY(b.getAttribute('data-check')), '1');
        else store.del(KEY(b.getAttribute('data-check')));
        update(true);
      });
    });
    if (clear) clear.addEventListener('click', function () {
      boxes.forEach(function (b) { b.checked = false; store.del(KEY(b.getAttribute('data-check'))); });
      update(false);
      boxes[0].focus();
    });
    update(false);
  });

  // ── "On this page": follow the reader ────────────────────────────────────
  var railLinks = $$('.rail__toc a');
  if (railLinks.length && 'IntersectionObserver' in window) {
    var byId = {};
    railLinks.forEach(function (a) { byId[decodeURIComponent(a.getAttribute('href').slice(1))] = a; });
    var heads = $$('.prose h2[id], .prose h3[id]').filter(function (h) { return byId[h.id]; });
    var visible = {};
    var setActive = function (id) {
      railLinks.forEach(function (a) { a.classList.toggle('is-active', a === byId[id]); });
    };
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { visible[e.target.id] = e.isIntersecting; });
      var first = null;
      for (var i = 0; i < heads.length; i++) if (visible[heads[i].id]) { first = heads[i].id; break; }
      if (!first) {
        // Between headings: the last one above the reading line.
        for (var j = heads.length - 1; j >= 0; j--) if (heads[j].getBoundingClientRect().top < window.innerHeight * 0.3) { first = heads[j].id; break; }
      }
      if (first) setActive(first);
    }, { rootMargin: '-56px 0px -65% 0px' });
    heads.forEach(function (h) { io.observe(h); });
  }

  // ── Mobile: keep the current tab in view ─────────────────────────────────
  var tabs = doc.querySelector('.tabs');
  var current = tabs && tabs.querySelector('[aria-current="page"]');
  if (tabs && current && tabs.scrollWidth > tabs.clientWidth) {
    tabs.scrollLeft = current.offsetLeft - tabs.clientWidth / 2 + current.offsetWidth / 2;
  }

  // ── Turn the page with [ and ] ───────────────────────────────────────────
  doc.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    if (e.key === '/' && searchInput) { e.preventDefault(); searchInput.focus(); searchInput.select(); return; }
    var rel = e.key === '[' ? 'prev' : e.key === ']' ? 'next' : null;
    if (!rel) return;
    var link = doc.querySelector('link[rel="' + rel + '"]');
    if (link) window.location.href = link.getAttribute('href');
  });

  // ── Search ───────────────────────────────────────────────────────────────
  var searchInput = doc.getElementById('q');
  var panel = doc.getElementById('search-results');
  var INDEX = (window.DCFM_INDEX || []).map(function (e, i) {
    return { e: e, o: i, h: e.h.toLowerCase(), t: (e.p + ' ' + e.t).toLowerCase(), x: e.x.toLowerCase() };
  });
  var results = [];
  var active = -1;

  function terms(q) {
    return q.toLowerCase().split(/\s+/).map(function (s) { return s.replace(/^[^\w#./-]+|[^\w#./-]+$/g, ''); }).filter(function (s) { return s.length > 0; }).slice(0, 6);
  }
  function find(q) {
    var ts = terms(q);
    if (!ts.length || ts.join('').length < 2) return [];
    var phrase = q.trim().toLowerCase();
    var out = [];
    INDEX.forEach(function (r) {
      var score = 0;
      for (var i = 0; i < ts.length; i++) {
        var t = ts[i];
        var inH = r.h.indexOf(t) >= 0;
        var inT = r.t.indexOf(t) >= 0;
        var xi = r.x.indexOf(t);
        if (!inH && !inT && xi < 0) return;
        score += (inH ? 12 : 0) + (inT ? 4 : 0) + (xi >= 0 ? 2 : 0);
        if (xi >= 0 && r.x.indexOf(t, xi + t.length) >= 0) score += 1;
      }
      if (ts.length > 1 && (r.h.indexOf(phrase) >= 0 || r.x.indexOf(phrase) >= 0)) score += 8;
      out.push({ r: r, s: score });
    });
    out.sort(function (a, b) { return b.s - a.s || a.r.o - b.r.o; });
    return out.slice(0, 12).map(function (x) { return x.r; });
  }
  function mark(text, ts) {
    var html = escHtml(text);
    if (!ts.length) return html;
    var re = new RegExp('(' + ts.map(function (t) { return escRe(escHtml(t)); }).join('|') + ')', 'gi');
    return html.replace(re, '<mark>$1</mark>');
  }
  function snippet(r, ts) {
    var at = -1;
    for (var i = 0; i < ts.length && at < 0; i++) at = r.x.indexOf(ts[i]);
    var src = r.e.x;
    if (at < 0) return src.slice(0, 140) + (src.length > 140 ? '…' : '');
    var start = Math.max(0, at - 50);
    var end = Math.min(src.length, at + 110);
    return (start > 0 ? '…' : '') + src.slice(start, end) + (end < src.length ? '…' : '');
  }
  function hrefFor(e, q) {
    var hash = e.u.indexOf('#');
    var file = hash >= 0 ? e.u.slice(0, hash) : e.u;
    return file + '?hl=' + encodeURIComponent(q) + (hash >= 0 ? e.u.slice(hash) : '');
  }
  function open(isOpen) {
    panel.hidden = !isOpen;
    searchInput.setAttribute('aria-expanded', String(isOpen));
    if (!isOpen) { active = -1; searchInput.removeAttribute('aria-activedescendant'); }
  }
  function select(i) {
    var items = $$('.sr', panel);
    if (!items.length) return;
    active = (i + items.length) % items.length;
    items.forEach(function (el, k) { el.setAttribute('aria-selected', String(k === active)); });
    searchInput.setAttribute('aria-activedescendant', items[active].id);
    items[active].scrollIntoView({ block: 'nearest' });
  }
  function renderResults() {
    var q = searchInput.value;
    results = find(q);
    var ts = terms(q);
    if (!q.trim()) { open(false); return; }
    if (!results.length) {
      panel.innerHTML = '<p class="sr-empty">Nothing on file for “' + escHtml(q.trim()) + '”. Try fewer or shorter words.</p>';
      open(true);
      return;
    }
    panel.innerHTML = '<p class="sr-count" aria-hidden="true">' + results.length + (results.length === 12 ? '+' : '') + ' match' + (results.length === 1 ? '' : 'es') + '</p>'
      + results.map(function (r, i) {
        var where = r.e.p + (r.e.n ? ' · ' + r.e.n : '') + ' · ' + r.e.t;
        return '<a class="sr" role="option" id="sr-' + i + '" aria-selected="false" href="' + escHtml(hrefFor(r.e, q.trim())) + '">'
          + '<span class="sr__where">' + escHtml(where) + '</span>'
          + '<span class="sr__h">' + mark(r.e.h, ts) + '</span>'
          + '<span class="sr__x">' + mark(snippet(r, ts), ts) + '</span></a>';
      }).join('');
    active = -1;
    open(true);
  }
  if (searchInput && panel) {
    var timer = null;
    searchInput.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(renderResults, 60); });
    searchInput.addEventListener('focus', function () { if (searchInput.value.trim()) renderResults(); });
    searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (panel.hidden) renderResults(); select(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); select(active - 1); }
      else if (e.key === 'Enter') {
        var items = $$('.sr', panel);
        var go = items[active >= 0 ? active : 0];
        if (go) { e.preventDefault(); window.location.href = go.getAttribute('href'); }
      } else if (e.key === 'Escape') {
        if (!panel.hidden) { e.preventDefault(); open(false); } else { searchInput.value = ''; searchInput.blur(); }
      }
    });
    doc.addEventListener('click', function (e) { if (!e.target.closest('.search')) open(false); });
  }

  // ── Arriving from a search: highlight the words in that section ──────────
  (function highlightFromSearch() {
    var q = null;
    try { q = new URLSearchParams(window.location.search).get('hl'); } catch (e) { q = null; }
    if (!q) return;
    var ts = terms(q).filter(function (t) { return t.length > 1; });
    if (!ts.length) return;
    var target = window.location.hash ? doc.getElementById(decodeURIComponent(window.location.hash.slice(1))) : null;
    // Scope: the target heading and what follows it, up to the next heading of the same or higher rank.
    var scopes = [];
    if (target && /^H[2-6]$/.test(target.tagName)) {
      var level = Number(target.tagName.charAt(1));
      scopes.push(target);
      for (var n = target.nextElementSibling; n; n = n.nextElementSibling) {
        if (/^H[1-6]$/.test(n.tagName) && Number(n.tagName.charAt(1)) <= level) break;
        scopes.push(n);
      }
    } else {
      var prose = doc.querySelector('.prose');
      if (prose) scopes.push(prose);
    }
    if (!scopes.length) return;
    var re = new RegExp(ts.map(escRe).join('|'), 'gi');
    var nodes = [];
    scopes.forEach(function (scope) {
      var walker = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
        acceptNode: function (t) { return t.parentNode.closest('script, style, .h-anchor, mark') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; },
      });
      while (walker.nextNode()) nodes.push(walker.currentNode);
    });
    var count = 0;
    nodes.forEach(function (node) {
      if (count >= 40) return;
      var text = node.nodeValue;
      re.lastIndex = 0;
      if (!re.test(text)) return;
      re.lastIndex = 0;
      var frag = doc.createDocumentFragment();
      var last = 0;
      var m;
      while ((m = re.exec(text)) && count < 40) {
        frag.appendChild(doc.createTextNode(text.slice(last, m.index)));
        var el = doc.createElement('mark');
        el.className = 'hl';
        el.textContent = m[0];
        frag.appendChild(el);
        last = m.index + m[0].length;
        count++;
      }
      frag.appendChild(doc.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });
    if (searchInput) searchInput.value = q;
  }());
}());

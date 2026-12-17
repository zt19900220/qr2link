// ==UserScript==
// @name         网页二维码转链接（网盘链接直取）
// @namespace    local.qr2link
// @version      1.5.0
// @updateURL    https://gh-proxy.com/https://raw.githubusercontent.com/zt19900220/qr2link/main/qr2link.user.js
// @downloadURL  https://gh-proxy.com/https://raw.githubusercontent.com/zt19900220/qr2link/main/qr2link.user.js
// @homepageURL  https://github.com/zt19900220/qr2link
// @source       https://github.com/zt19900220/qr2link
// @description  自动扫描网页上的二维码（图片/画布/背景图），解析出百度网盘等分享链接；只采集网盘链接，公众号/微信二维码自动忽略；二维码生成器图片直接从地址参数读取链接兜底；弹窗、Tab 切换、展开层里的二维码点击即自动补扫
// @author       local
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        GM_registerMenuCommand
// @connect      *
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';
  if (window.__qr2link_loaded__) return;
  window.__qr2link_loaded__ = true;

  const LIB_URLS = [
    'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js',
    'https://cdnjs.cloudflare.com/ajax/libs/jsQR/1.4.0/jsQR.min.js',
    'https://lib.baomitu.com/jsQR/1.4.0/jsQR.min.js',
    'https://unpkg.com/jsqr@1.4.0/dist/jsQR.js'
  ];

  let lib = null;
  let detector;
  let busy = false;

  const items = [];
  const seen = new Set();
  const elIds = new WeakMap();
  const imgCache = new Map();          // 图片地址 -> 已识别文本（地址变了自动失效）
  const canvasCache = new Map();       // 画布内容签名 -> 已识别文本（重绘后签名变化，自动重新识别）
  const urlCache = new Map();          // 背景图地址 -> 已识别文本
  let elSeq = 0;

  let badgeLayer = null;
  let panel = null;
  let fab = null;
  let fabBadge = null;
  let panelHidden = true;

  /* ---------------- 识别引擎 ---------------- */

  async function getDetector() {
    if (detector !== undefined) return detector;
    detector = null;
    try {
      if ('BarcodeDetector' in window) {
        const fmts = await window.BarcodeDetector.getSupportedFormats();
        if (fmts && fmts.indexOf('qr_code') > -1) {
          detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        }
      }
    } catch (e) { detector = null; }
    return detector;
  }

  function loadLib() {
    if (lib) return Promise.resolve(lib);
    return new Promise(function (resolve, reject) {
      let i = 0;
      const tryNext = function () {
        if (i >= LIB_URLS.length) return reject(new Error('识别引擎加载失败'));
        const url = LIB_URLS[i++];
        GM_xmlhttpRequest({
          method: 'GET', url: url, timeout: 15000,
          onload: function (res) {
            if (res.status >= 200 && res.status < 300 && res.responseText && res.responseText.length > 2000) {
              try {
                (0, eval)(res.responseText);
                const fn = (window.jsQR) ||
                  (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow.jsQR) ||
                  (typeof jsQR !== 'undefined' && jsQR);
                if (typeof fn === 'function') { lib = fn; return resolve(fn); }
              } catch (e) {}
            }
            tryNext();
          },
          onerror: tryNext,
          ontimeout: tryNext
        });
      };
      tryNext();
    });
  }

  function makeCanvas(img) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return null;
    const scale = Math.min(4, Math.max(1, Math.round(480 / Math.max(w, h))));
    const c = document.createElement('canvas');
    c.width = w * scale;
    c.height = h * scale;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  async function decodeCanvas(canvas) {
    if (!canvas) return null;

    const det = await getDetector();
    if (det) {
      try {
        const codes = await det.detect(canvas);
        if (codes && codes.length) {
          const t = codes.map(function (c) { return c.rawValue; }).filter(Boolean).join('\n');
          if (t) return t;
        }
      } catch (e) {}
    }

    let fn = null;
    try { fn = await loadLib(); } catch (e) { return null; }
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = fn(data.data, data.width, data.height, { inversionAttempts: 'attemptBoth' });
      return code && code.data ? code.data : null;
    } catch (e) { return null; }
  }

  function loadImg(url) {
    return new Promise(function (res, rej) {
      const im = new Image();
      im.onload = function () { res(im); };
      im.onerror = function () { rej(new Error('img')); };
      im.src = url;
    });
  }

  function fetchAsBlobUrl(url) {
    return new Promise(function (resolve) {
      GM_xmlhttpRequest({
        method: 'GET', url: url, responseType: 'blob', timeout: 20000,
        onload: function (r) {
          if (r.status >= 200 && r.status < 300 && r.response) {
            try { resolve(URL.createObjectURL(r.response)); } catch (e) { resolve(null); }
          } else { resolve(null); }
        },
        onerror: function () { resolve(null); },
        ontimeout: function () { resolve(null); }
      });
    });
  }

  async function decodeByUrl(url) {
    if (!url) return null;
    const cached = urlCache.get(url);
    if (cached !== undefined) return cached ? { text: cached, canvas: null } : null;

    let out = null;
    if (/^data:/i.test(url)) {
      try {
        const im = await loadImg(url);
        const c = makeCanvas(im);
        const t = await decodeCanvas(c);
        if (t) out = { text: t, canvas: c };
      } catch (e) {}
    } else {
      const blobUrl = await fetchAsBlobUrl(url);
      if (blobUrl) {
        try {
          const im = await loadImg(blobUrl);
          const c = makeCanvas(im);
          const t = await decodeCanvas(c);
          if (t) out = { text: t, canvas: c };
        } catch (e) {}
        finally { try { URL.revokeObjectURL(blobUrl); } catch (e) {} }
      }
    }
    // 生成器地址参数兜底
    if (!out) {
      const payload = qrPayloadFromUrl(url);
      if (payload) out = { text: payload, canvas: null };
    }
    if (out && out.text) {
      if (urlCache.size > 400) urlCache.clear();
      urlCache.set(url, out.text);
    }
    return out;
  }

  // 懒加载图片的真实地址：src 可能是占位图，真实链接在 data-* 属性里
  function realImgSrc(el) {
    return el.currentSrc || el.src ||
      el.getAttribute('data-src') || el.getAttribute('data-lazy-src') ||
      el.getAttribute('data-original') || el.getAttribute('data-url') || '';
  }

  // 二维码生成器（goqr/qrserver 等）把载荷直接放在图片地址的参数里，像素解码失败时从这里兜底读取
  function qrPayloadFromUrl(src) {
    if (!src || /^data:/i.test(src)) return '';
    try {
      const u = new URL(src, location.href);
      const keys = ['data', 'q', 'text', 'url', 'content'];
      for (let i = 0; i < keys.length; i++) {
        const v = u.searchParams.get(keys[i]);
        if (!v) continue;
        let dec = v;
        try { dec = decodeURIComponent(v); } catch (e) {}
        if (/^https?:\/\//i.test(dec) || /^(bdpan|baiduyun|pans?|wechat|weixin):/i.test(dec)) return dec;
      }
    } catch (e) {}
    return '';
  }

  async function decodeImageEl(img) {
    let canvas = null;
    try {
      canvas = makeCanvas(img);
      const t = await decodeCanvas(canvas);
      if (t) return { text: t, canvas: canvas };
    } catch (e) {}
    // 像素解码没出结果：先试生成器地址参数，再走后台取原图
    const payload = qrPayloadFromUrl(img.currentSrc || img.src || realImgSrc(img));
    if (payload) return { text: payload, canvas: null };
    return decodeByUrl(realImgSrc(img));
  }

  function thumbOf(canvas, el) {
    try {
      const src = canvas || el;
      const s = document.createElement('canvas');
      s.width = 48; s.height = 48;
      const sx = s.getContext('2d');
      sx.imageSmoothingEnabled = false;
      const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
      const side = Math.min(w, h);
      sx.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 48, 48);
      return s.toDataURL('image/png');
    } catch (e) { return ''; }
  }

  /* ---------------- 收集候选 ---------------- */

  function collectTargets() {
    const list = [];
    const local = Object.create(null);
    function push(item) {
      if (!item.key || local[item.key]) return;
      local[item.key] = 1;
      list.push(item);
    }

    document.querySelectorAll('img, canvas').forEach(function (el) {
      if (isOurs(el)) return;
      const w = el.naturalWidth || el.width || 0;
      const h = el.naturalHeight || el.height || 0;
      if (w < 40 || h < 40) return;
      const key = el.tagName === 'IMG' ? (el.currentSrc || el.src) : ('c:' + w + 'x' + h + ':' + (el.className || ''));
      push({ el: el, key: key, square: Math.min(w, h) / Math.max(w, h) > 0.75 });
    });

    document.querySelectorAll('[style*="background-image"], [class*="qr" i], [id*="qr" i], [class*="erweima" i], [class*="code" i]').forEach(function (el) {
      if (isOurs(el)) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 60 || rect.height < 60) return;
      if (rect.width > 800 || rect.height > 800) return;
      let bg = '';
      try { bg = getComputedStyle(el).backgroundImage || ''; } catch (e) {}
      const m = bg.match(/url\(["']?(.+?)["']?\)/);
      if (!m) return;
      push({
        el: null, ctxEl: el, src: m[1], key: m[1],
        square: Math.abs(rect.width - rect.height) < rect.width * 0.25
      });
    });

    list.sort(function (a, b) { return (b.square ? 1 : 0) - (a.square ? 1 : 0); });
    return list;
  }

  // 给画布算一个内容指纹：同一个 canvas 元素被重绘成新二维码时能识别出来
  function canvasSig(c) {
    try {
      const s = document.createElement('canvas');
      s.width = 16; s.height = 16;
      const sx = s.getContext('2d', { willReadFrequently: true });
      sx.drawImage(c, 0, 0, 16, 16);
      const d = sx.getImageData(0, 0, 16, 16).data;
      let h = 2166136261;
      for (let i = 0; i < d.length; i += 4) {
        h ^= (d[i] > 127 ? 1 : 0) | (d[i + 1] > 127 ? 2 : 0);
        h = Math.imul(h, 16777619) >>> 0;
      }
      return (c.width || 0) + 'x' + (c.height || 0) + ':' + h;
    } catch (e) { return ''; }
  }

  async function decodeTarget(t) {
    if (t.el && t.el.tagName === 'IMG') {
      const src = realImgSrc(t.el);
      if (src && imgCache.has(src)) {
        const c = imgCache.get(src);
        return c ? { text: c, canvas: null, el: t.el } : null;
      }
      // 图片还没加载出来：本轮跳过，不记失败，等下次扫描重试
      if (!t.el.complete || (!t.el.naturalWidth && !t.el.naturalHeight)) return null;
      const r = await decodeImageEl(t.el);
      if (src) {
        if (r && r.text) {
          if (imgCache.size > 500) imgCache.clear();
          imgCache.set(src, r.text);
        } else if (t.el.complete) {
          imgCache.set(src, '');
        }
      }
      return r ? { text: r.text, canvas: r.canvas, el: t.el } : null;
    }
    if (t.el && t.el.tagName === 'CANVAS') {
      const sig = canvasSig(t.el);
      if (sig && canvasCache.has(sig)) {
        const c = canvasCache.get(sig);
        return c ? { text: c, canvas: null, el: t.el } : null;
      }
      let text = null;
      try { text = await decodeCanvas(t.el); } catch (e) {}
      if (sig) {
        if (canvasCache.size > 300) canvasCache.clear();
        canvasCache.set(sig, text || '');
      }
      return text ? { text: text, canvas: null, el: t.el } : null;
    }
    const r = await decodeByUrl(t.src);
    return r ? { text: r.text, canvas: r.canvas, el: t.ctxEl } : null;
  }

  /* ---------------- 结果整理 ---------------- */

  function clip(s) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > 34 ? s.slice(0, 32) + '…' : s;
  }

  function labelFor(el) {
    if (!el) return '';
    const own = (el.getAttribute && (el.getAttribute('alt') || el.getAttribute('title') || '')).trim();
    if (own && own.length <= 40) return clip(own);

    let node = el;
    for (let i = 0; i < 5 && node && node.parentElement; i++) {
      node = node.parentElement;
      if (isOurs(node)) return '';
      let lines = [];
      try {
        lines = (node.innerText || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
      } catch (e) { continue; }
      if (!lines.length) continue;
      if (lines.join('').length > 260) continue;
      for (let k = 0; k < lines.length; k++) {
        const s = lines[k];
        if (s.length < 2 || s.length > 40) continue;
        if (/^(提取码|访问码|密码|复制|扫码|二维码|pwd)/i.test(s)) continue;
        if (/^https?:\/\//i.test(s)) continue;
        return clip(s);
      }
    }
    return '';
  }

  function pwdNear(el) {
    let box = null;
    try { box = el && el.closest ? el.closest('div,li,p,section,td,article,figure') : null; } catch (e) {}
    const s = (box && box.innerText) || '';
    const m = s.match(/(?:提取码|访问码|密码|pwd)\s*[:：=]?\s*([a-zA-Z0-9]{4})/);
    return m ? m[1] : '';
  }

  const NETDISK_RE = /pan\.baidu\.com|pan\.quark\.cn|drive\.uc\.cn|aliyundrive|alipan\.com|123pan\.com|123684\.com|123865|lanzou[a-z]?\.com|ilanzou|cloud\.189\.cn|weiyun\.com|115\.com|115cdn|caiyun\.139|ctfile\.com|jianguoyun\.com|mypikpak|kdocs\.cn|feishu\.cn\/file|夸克|网盘/i;
  const WECHAT_RE = /weixin\.qq\.com|mp\.weixin|wework|weixin110|wechat\.com|公众号|微信/i;
  const KIND_ORDER = { netdisk: 0, link: 1, text: 2 };
  const KIND_LABEL = { netdisk: '网盘', link: '链接', text: '文本' };
  const KIND_BG = { netdisk: '#1f5c34', link: '#2f4366', text: '#3a3f4a' };

  // 公众号 / 微信类二维码一律不采集，返回 null 表示丢弃
  function kindOf(text) {
    if (WECHAT_RE.test(text)) return null;
    if (NETDISK_RE.test(text)) return 'netdisk';
    if (/^https?:\/\//i.test(text)) return 'link';
    return 'text';
  }

  function addResult(res) {
    const text = String(res.text || '').trim();
    if (!text) return false;
    const kind = kindOf(text);
    if (!kind) return false;
    const key = text + '|' + (res.el ? (elIds.get(res.el) || (elIds.set(res.el, ++elSeq), elSeq)) : 'x');
    if (seen.has(key)) return false;
    seen.add(key);

    let pwd = '';
    const pm = text.match(/[?&#](?:pwd|password|passcode)=([a-zA-Z0-9]{4})/i);
    if (pm) pwd = pm[1];
    if (!pwd && /pan\.baidu\.com/i.test(text)) pwd = pwdNear(res.el);

    items.push({
      text: text, pwd: pwd, el: res.el || null,
      kind: kind,
      label: labelFor(res.el),
      thumb: thumbOf(res.canvas, res.el),
      badgeEl: null
    });
    return true;
  }

  // 网盘类排最前，其它链接次之，纯文本最后；同类按页面自上而下
  function sortItems() {
    items.sort(function (a, b) {
      const ka = KIND_ORDER[a.kind], kb = KIND_ORDER[b.kind];
      if (ka !== kb) return ka - kb;
      if (!a.el || !b.el) return 0;
      const r = a.el.compareDocumentPosition(b.el);
      if (r & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (r & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
  }

  function copyText(text) {
    try { GM_setClipboard(text, 'text'); return; } catch (e) {}
    try { navigator.clipboard.writeText(text); } catch (e) {}
  }

  function fullLink(it) {
    if (it.pwd && /pan\.baidu\.com/i.test(it.text) && it.text.indexOf('pwd=') < 0) {
      return it.text + (it.text.indexOf('?') > -1 ? '&' : '?') + 'pwd=' + it.pwd;
    }
    return it.text;
  }

  /* ---------------- 页面角标 ---------------- */

  function isOurs(node) {
    let n = node;
    while (n && n !== document) {
      if (n === panel || n === fab || n === badgeLayer) return true;
      n = n.parentNode;
    }
    return false;
  }

  function ensureBadgeLayer() {
    if (badgeLayer && badgeLayer.isConnected) return badgeLayer;
    badgeLayer = document.createElement('div');
    Object.assign(badgeLayer.style, {
      position: 'fixed', left: '0', top: '0', width: '0', height: '0',
      zIndex: '2147483646', pointerEvents: 'none'
    });
    document.body.appendChild(badgeLayer);
    return badgeLayer;
  }

  let rafPending = false;
  function layoutBadges() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(function () {
      rafPending = false;
      if (!badgeLayer) return;
      items.forEach(function (it) {
        const b = it.badgeEl, el = it.el;
        if (!b) return;
        if (!el || !el.isConnected) { b.style.display = 'none'; return; }
        const r = el.getBoundingClientRect();
        if (r.width < 6 || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) {
          b.style.display = 'none';
          return;
        }
        b.style.display = 'flex';
        b.style.transform = 'translate(' + Math.round(r.left + 4) + 'px,' + Math.round(r.top + 4) + 'px)';
      });
    });
  }

  function buildBadges() {
    ensureBadgeLayer();
    items.forEach(function (it, i) {
      if (!it.badgeEl) {
        const b = document.createElement('div');
        Object.assign(b.style, {
          position: 'absolute', left: '0', top: '0', width: '20px', height: '20px',
          borderRadius: '50%', background: '#ff4d4f', color: '#fff',
          font: '700 12px/20px system-ui,sans-serif', textAlign: 'center', alignItems: 'center',
          justifyContent: 'center', boxShadow: '0 1px 4px rgba(0,0,0,.4)',
          pointerEvents: 'none', display: 'none'
        });
        it.badgeEl = b;
        badgeLayer.appendChild(b);
      }
      it.badgeEl.textContent = String(i + 1);
    });
    layoutBadges();
  }

  function locate(it) {
    if (!it.el || !it.el.isConnected) return;
    try { it.el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
    const old = { o: it.el.style.outline, d: it.el.style.outlineOffset };
    it.el.style.outline = '3px solid #ff4d4f';
    it.el.style.outlineOffset = '2px';
    setTimeout(function () {
      it.el.style.outline = old.o;
      it.el.style.outlineOffset = old.d;
    }, 1600);
  }

  /* ---------------- 悬浮按钮 ---------------- */

  function ensureFab() {
    if (fab && fab.isConnected) return fab;

    fab = document.createElement('div');
    fab.id = 'qr2link-fab';
    fab.title = '二维码识别：点击扫描并展开结果\n（可拖动到别处）';
    Object.assign(fab.style, {
      position: 'fixed', right: '18px', bottom: '18px', width: '48px', height: '48px',
      borderRadius: '50%', background: '#1f2430', color: '#7cc4ff',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      font: '700 14px/1 system-ui,-apple-system,sans-serif', letterSpacing: '0.5px',
      cursor: 'pointer', boxShadow: '0 4px 16px rgba(0,0,0,.38)',
      border: '1px solid #46506a', zIndex: '2147483647',
      userSelect: 'none', touchAction: 'none'
    });
    fab.textContent = 'QR';

    fabBadge = document.createElement('span');
    Object.assign(fabBadge.style, {
      position: 'absolute', right: '-3px', top: '-3px', minWidth: '18px', height: '18px',
      borderRadius: '9px', background: '#ff4d4f', color: '#fff',
      font: '700 11px/18px system-ui,sans-serif', textAlign: 'center',
      padding: '0 4px', boxSizing: 'border-box', display: 'none'
    });
    fab.appendChild(fabBadge);

    // 恢复上次位置
    try {
      const saved = JSON.parse(localStorage.getItem('qr2link_fab_pos') || 'null');
      if (saved && typeof saved.left === 'number') {
        fab.style.left = saved.left + 'px';
        fab.style.top = saved.top + 'px';
        fab.style.right = 'auto';
        fab.style.bottom = 'auto';
      }
    } catch (e) {}

    let dragging = false, moved = false, startX = 0, startY = 0, origL = 0, origT = 0;

    fab.addEventListener('pointerdown', function (e) {
      dragging = true; moved = false;
      const r = fab.getBoundingClientRect();
      startX = e.clientX; startY = e.clientY; origL = r.left; origT = r.top;
      try { fab.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault(); e.stopPropagation();
    }, true);

    fab.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 6) return;
      moved = true;
      const L = Math.max(0, Math.min(window.innerWidth - 48, origL + dx));
      const T = Math.max(0, Math.min(window.innerHeight - 48, origT + dy));
      fab.style.left = L + 'px'; fab.style.top = T + 'px';
      fab.style.right = 'auto'; fab.style.bottom = 'auto';
      e.stopPropagation();
    }, true);

    fab.addEventListener('pointerup', function (e) {
      if (!dragging) return;
      dragging = false;
      e.stopPropagation();
      if (moved) {
        try {
          localStorage.setItem('qr2link_fab_pos', JSON.stringify({
            left: parseInt(fab.style.left, 10) || 0,
            top: parseInt(fab.style.top, 10) || 0
          }));
        } catch (err) {}
        return;
      }
      onClickFab();
    }, true);

    fab.addEventListener('click', function (e) { e.stopPropagation(); }, true);

    document.body.appendChild(fab);
    return fab;
  }

  function updateFabBadge() {
    if (!fabBadge) return;
    if (items.length) {
      fabBadge.textContent = String(items.length);
      fabBadge.style.display = 'block';
    } else {
      fabBadge.style.display = 'none';
    }
  }

  function setFabBusy(on) {
    if (!fab) return;
    fab.style.opacity = on ? '0.65' : '1';
  }

  function onClickFab() {
    if (panel && panel.isConnected && !panelHidden) {
      // 已展开：收起并重扫一次，拿到最新状态
      hidePanel();
      scan();
      return;
    }
    showPanel();
    scan();
  }

  /* ---------------- 面板 ---------------- */

  function mkBtn() {
    return {
      marginRight: '6px', padding: '1px 8px', cursor: 'pointer', fontSize: '12px',
      border: '1px solid #4a5468', background: 'transparent', color: '#9fb0cc', borderRadius: '5px'
    };
  }

  function ensurePanel() {
    if (panel && panel.isConnected) return panel;

    panel = document.createElement('div');
    panel.id = 'qr2link-panel';
    Object.assign(panel.style, {
      position: 'fixed', right: '16px', bottom: '78px', width: '396px',
      maxHeight: '56vh', overflow: 'auto', background: '#1f2430', color: '#e8eaed',
      font: '13px/1.6 system-ui,-apple-system,"Microsoft YaHei",sans-serif',
      borderRadius: '10px', boxShadow: '0 8px 28px rgba(0,0,0,.35)',
      zIndex: '2147483647', padding: '10px 12px', boxSizing: 'border-box', display: 'none'
    });

    const head = document.createElement('div');
    Object.assign(head.style, {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      marginBottom: '6px', fontWeight: '600'
    });
    const title = document.createElement('span');
    title.id = 'q-title';
    head.appendChild(title);

    const btns = document.createElement('span');

    const reBtn = document.createElement('button');
    reBtn.type = 'button';
    reBtn.textContent = '重扫';
    Object.assign(reBtn.style, {
      marginRight: '6px', padding: '2px 8px', cursor: 'pointer', fontSize: '12px',
      border: '1px solid #4a5468', background: 'transparent', color: '#9fb0cc', borderRadius: '5px'
    });
    reBtn.onclick = function () { resetAll(); scan(); };
    btns.appendChild(reBtn);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    Object.assign(closeBtn.style, {
      padding: '0 6px', cursor: 'pointer', fontSize: '15px', lineHeight: '18px',
      border: 'none', background: 'transparent', color: '#9fb0cc'
    });
    closeBtn.onclick = function () { hidePanel(); };
    btns.appendChild(closeBtn);

    head.appendChild(btns);
    panel.appendChild(head);

    const list = document.createElement('div');
    list.id = 'q-list';
    panel.appendChild(list);
    document.body.appendChild(panel);
    return panel;
  }

  function showPanel() {
    ensurePanel();
    panelHidden = false;
    panel.style.display = 'block';
    render();
  }

  function hidePanel() {
    panelHidden = true;
    if (panel && panel.isConnected) panel.style.display = 'none';
  }

  function render() {
    ensurePanel();
    if (panelHidden) { panel.style.display = 'none'; return; }
    panel.style.display = 'block';

    const netCount = items.filter(function (it) { return it.kind === 'netdisk'; }).length;
    panel.querySelector('#q-title').textContent = items.length
      ? ('识别 ' + items.length + ' 个' + (netCount ? '，网盘 ' + netCount : '，暂无网盘'))
      : '二维码识别：还没发现';

    const list = panel.querySelector('#q-list');
    list.textContent = '';

    if (!items.length) {
      const empty = document.createElement('div');
      empty.style.opacity = '0.7';
      empty.textContent = '暂无结果。二维码在弹窗或需要点开的菜单里时，点开后会立刻自动再扫一次，也可以点“重扫”。';
      list.appendChild(empty);
      updateFabBadge();
      return;
    }

    items.forEach(function (it) {
      const i = items.indexOf(it);
      const row = document.createElement('div');
      Object.assign(row.style, {
        display: 'flex', gap: '9px', alignItems: 'flex-start',
        padding: '8px 0', borderTop: '1px solid #33394a'
      });

      const num = document.createElement('div');
      num.textContent = String(i + 1);
      Object.assign(num.style, {
        flex: '0 0 auto', width: '18px', height: '18px', borderRadius: '50%',
        background: '#ff4d4f', color: '#fff', font: '700 11px/18px system-ui,sans-serif',
        textAlign: 'center', marginTop: '2px'
      });
      row.appendChild(num);

      if (it.thumb) {
        const img = document.createElement('img');
        img.src = it.thumb;
        img.title = '点击定位到页面上的第 ' + (i + 1) + ' 个二维码';
        Object.assign(img.style, {
          flex: '0 0 auto', width: '46px', height: '46px', background: '#fff',
          borderRadius: '4px', cursor: 'pointer', imageRendering: 'pixelated'
        });
        img.onclick = function () { locate(it); };
        row.appendChild(img);
      }

      const main = document.createElement('div');
      Object.assign(main.style, { flex: '1 1 auto', minWidth: '0' });

      const tagRow = document.createElement('div');
      Object.assign(tagRow.style, { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '2px' });

      const tag = document.createElement('span');
      tag.textContent = KIND_LABEL[it.kind] || '其他';
      Object.assign(tag.style, {
        flex: '0 0 auto', padding: '0 5px', borderRadius: '3px',
        background: KIND_BG[it.kind] || '#444', color: '#dbe6f2',
        fontSize: '11px', lineHeight: '16px'
      });
      tagRow.appendChild(tag);

      if (it.label) {
        const lab = document.createElement('span');
        lab.textContent = it.label;
        Object.assign(lab.style, {
          color: '#c9d3e0', fontWeight: '600', fontSize: '12px',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
        });
        tagRow.appendChild(lab);
      }
      main.appendChild(tagRow);

      const line = document.createElement('div');
      line.style.wordBreak = 'break-all';
      if (/^https?:\/\//i.test(it.text)) {
        const a = document.createElement('a');
        a.href = fullLink(it);
        a.target = '_blank';
        a.rel = 'noreferrer noopener';
        a.textContent = it.pwd ? it.text.replace(/[?&#](?:pwd|password)=.*$/i, '') : it.text;
        Object.assign(a.style, { color: '#6cb6ff', textDecoration: 'none' });
        line.appendChild(a);
      } else {
        line.textContent = it.text;
      }

      if (it.pwd) {
        const badge = document.createElement('span');
        badge.textContent = '提取码 ' + it.pwd;
        Object.assign(badge.style, {
          marginLeft: '6px', padding: '0 6px', background: '#2d4a2f', color: '#8fe08f',
          borderRadius: '4px', fontSize: '12px'
        });
        line.appendChild(badge);
      }
      main.appendChild(line);

      const ops = document.createElement('div');
      Object.assign(ops.style, { marginTop: '3px' });

      const cp = document.createElement('button');
      cp.type = 'button';
      cp.textContent = '复制链接';
      Object.assign(cp.style, mkBtn());
      cp.onclick = function () {
        copyText(fullLink(it));
        cp.textContent = '已复制';
        setTimeout(function () { cp.textContent = '复制链接'; }, 1200);
      };
      ops.appendChild(cp);

      if (it.el) {
        const loc = document.createElement('button');
        loc.type = 'button';
        loc.textContent = '定位';
        Object.assign(loc.style, mkBtn());
        loc.onclick = function () { locate(it); };
        ops.appendChild(loc);
      }

      main.appendChild(ops);
      row.appendChild(main);
      list.appendChild(row);
    });

    buildBadges();
    updateFabBadge();
  }

  function resetAll() {
    items.length = 0;
    seen.clear();
    if (badgeLayer) badgeLayer.textContent = '';
    updateFabBadge();
  }

  /* ---------------- 主流程 ---------------- */

  async function scan() {
    if (busy) return;
    busy = true;
    setFabBusy(true);
    const before = items.length;
    try {
      const targets = collectTargets();
      let n = 0;
      for (let i = 0; i < targets.length; i++) {
        if (items.length >= 20) break;
        if (n++ > 120) break;
        const res = await decodeTarget(targets[i]);
        if (res) addResult(res);
      }
      if (items.length) {
        sortItems();
        if (items.length !== before) showPanel();
        else render();
      } else if (!panelHidden) {
        render();
      }
    } finally {
      busy = false;
      setFabBusy(false);
      updateFabBadge();
    }
  }

  // 页面动态变化（点开弹窗、切换 Tab、展开二级菜单、异步加载）时自动补扫
  let rescanTimer = 0;
  function scheduleRescan(delay) {
    if (rescanTimer) return;   // 已排队：只节流不重置，避免持续变化把扫描饿死
    rescanTimer = setTimeout(function () {
      rescanTimer = 0;
      if (busy) { scheduleRescan(900); return; }
      scan();
    }, delay || 700);
  }

  function startObserver() {
    try {
      const mo = new MutationObserver(function (muts) {
        for (let i = 0; i < muts.length; i++) {
          const m = muts[i];
          if (isOurs(m.target)) continue;
          if (m.type === 'childList') {
            if (m.addedNodes && m.addedNodes.length) { scheduleRescan(700); return; }
          } else if (m.target && m.target.nodeType === 1) {
            // 弹窗/折叠层常常只是切换 class 或 style，节点本身早已存在
            scheduleRescan(700);
            return;
          }
        }
      });
      mo.observe(document.documentElement, {
        childList: true, subtree: true,
        attributes: true, attributeFilter: ['src', 'srcset', 'style', 'class', 'hidden']
      });
    } catch (e) {}

    // 点击任何地方（开弹窗、切 Tab、点“网盘渠道”）后补扫；分三拍，防止二维码是延迟渲染出来的
    function burstScan() {
      scheduleRescan(450);
      setTimeout(function () { scheduleRescan(600); }, 1400);
      setTimeout(function () { scheduleRescan(600); }, 3000);
    }

    document.addEventListener('click', function (e) {
      if (isOurs(e.target)) return;
      burstScan();
    }, true);
  }

  try {
    GM_registerMenuCommand('立即扫描本页二维码', function () { resetAll(); scan(); });
    GM_registerMenuCommand('显示/隐藏识别面板', function () {
      if (panel && panel.isConnected && !panelHidden) hidePanel();
      else showPanel();
    });
  } catch (e) {}

  window.addEventListener('scroll', layoutBadges, { passive: true, capture: true });
  window.addEventListener('resize', layoutBadges, { passive: true });

  function boot() {
    ensureFab();
    ensureBadgeLayer();
    startObserver();
    setTimeout(scan, 1200);
    setTimeout(scan, 2500);
    setTimeout(scan, 5000);
  }

  if (document.body) boot();
  else window.addEventListener('DOMContentLoaded', boot, { once: true });
})();

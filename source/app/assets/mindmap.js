// A real tree map: measured nodes, SVG connectors, collapse, pan and pinch zoom.
import { esc } from './text.js';

const HGAP = 46;
const VGAP = 12;

let measureSingleton = null;
function measureElement() {
  if (measureSingleton && document.body.contains(measureSingleton)) return measureSingleton;
  const el = document.createElement('div');
  el.className = 'map-measure';
  el.style.position = 'fixed';
  el.style.top = '-10000px';
  el.style.left = '0';
  el.style.width = 'max-content';
  // No inline max-width: the node width must come from the same CSS rule the
  // drawn .map-node uses, otherwise a measured node is wider than its box and
  // the connector starts inside it.
  el.style.visibility = 'hidden';
  el.style.pointerEvents = 'none';
  document.body.appendChild(el);
  measureSingleton = el;
  return el;
}

export class MindmapView {
  constructor(container, tree, opts = {}) {
    this.el = container;
    this.source = tree;
    this.dir = opts.dir || 'rtl';
    this.collapsed = new Set();
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.uid = 0;
    this.canvas = null;
    this.inner = null;
    this.svg = null;
    this.nodes = [];
    this.tree = this.clone(tree, 0, null);
    this.build();
  }

  clone(src, depth, parent) {
    const node = {
      id: 'n' + (this.uid++),
      label: String(src && src.label ? src.label : ''),
      depth,
      parent,
      children: []
    };
    const kids = (src && src.children) || [];
    node.children = kids.map((k) => this.clone(k, depth + 1, node));
    return node;
  }

  build() {
    this.el.innerHTML = '';
    this.canvas = document.createElement('div');
    this.canvas.className = 'map-canvas';
    this.inner = document.createElement('div');
    this.inner.className = 'map-inner';
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('width', '10');
    this.svg.setAttribute('height', '10');
    this.inner.appendChild(this.svg);
    this.canvas.appendChild(this.inner);
    this.el.appendChild(this.canvas);

    this.measureEl = measureElement();

    this.layout();
    this.bindPanZoom();
  }

  flatten() {
    const out = [];
    const walk = (node) => {
      out.push(node);
      if (!this.collapsed.has(node.id)) {
        for (const c of node.children || []) walk(c);
      }
    };
    walk(this.tree);
    return out;
  }

  measure(node) {
    const el = this.measureEl;
    el.dataset.depth = String(node.depth);
    el.textContent = node.label;
    const hasKids = (node.children || []).length > 0;
    node.w = Math.max(64, Math.ceil(el.offsetWidth) + (hasKids ? 16 : 0));
    node.h = Math.max(30, Math.ceil(el.offsetHeight));
  }

  layout() {
    const nodes = this.flatten();
    nodes.forEach((n) => this.measure(n));

    const maxW = [];
    for (const n of nodes) maxW[n.depth] = Math.max(maxW[n.depth] || 0, n.w);
    const off = [0];
    for (let d = 1; d < maxW.length; d++) off[d] = off[d - 1] + maxW[d - 1] + HGAP;

    const subH = (n) => {
      const kids = this.collapsed.has(n.id) ? [] : (n.children || []);
      if (!kids.length) { n.subH = n.h; return n.subH; }
      let total = 0;
      kids.forEach((c, i) => { total += subH(c) + (i ? VGAP : 0); });
      n.subH = Math.max(total, n.h);
      return n.subH;
    };
    subH(this.tree);

    const place = (n, top) => {
      n.y = top + Math.max(0, (n.subH - n.h) / 2);
      const kids = this.collapsed.has(n.id) ? [] : (n.children || []);
      let y = top;
      for (const c of kids) { place(c, y); y += c.subH + VGAP; }
      if (kids.length) {
        const first = kids[0];
        const last = kids[kids.length - 1];
        const center = (first.y + (last.y + last.h)) / 2;
        n.y = Math.max(top, center - n.h / 2);
      }
    };
    place(this.tree, 0);

    this.totalW = off[off.length - 1] + (maxW[maxW.length - 1] || 0);
    this.totalH = Math.max(this.tree.subH, this.tree.h);
    this.offsets = off;
    this.nodes = nodes;

    // physical x (left) from inline offset, honouring direction
    for (const n of nodes) {
      n.inlineX = off[n.depth];
      n.x = this.dir === 'rtl' ? this.totalW - n.inlineX - n.w : n.inlineX;
    }
    this.render();
  }

  render() {
    // remove old nodes but keep measure element
    Array.from(this.inner.querySelectorAll('.map-node')).forEach((n) => n.remove());
    this.svg.innerHTML = '';
    this.inner.style.width = this.totalW + 'px';
    this.inner.style.height = this.totalH + 'px';
    this.svg.setAttribute('width', String(this.totalW));
    this.svg.setAttribute('height', String(this.totalH));

    const ns = 'http://www.w3.org/2000/svg';
    for (const n of this.nodes) {
      if (!n.parent) continue;
      const p = n.parent;
      const startX = this.dir === 'rtl' ? p.x : p.x + p.w;
      const endX = this.dir === 'rtl' ? n.x + n.w : n.x;
      const y1 = p.y + p.h / 2;
      const y2 = n.y + n.h / 2;
      const mid = (startX + endX) / 2;
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', `M ${startX} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${endX} ${y2}`);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'rgba(65,56,47,.28)');
      path.setAttribute('stroke-width', '1.4');
      this.svg.appendChild(path);
    }

    for (const n of this.nodes) {
      const el = document.createElement('div');
      el.className = 'map-node';
      el.dataset.depth = String(n.depth);
      el.style.left = n.x + 'px';
      el.style.top = n.y + 'px';
      el.style.width = n.w + 'px';
      el.setAttribute('role', 'treeitem');
      const hasKids = (n.children || []).length > 0;
      el.innerHTML = esc(n.label) + (hasKids ? `<span class="toggle">${this.collapsed.has(n.id) ? '+' : '−'}</span>` : '');
      if (hasKids) {
        el.tabIndex = 0;
        el.addEventListener('click', (ev) => { ev.stopPropagation(); this.toggle(n); });
        el.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.toggle(n); }
        });
      }
      this.inner.appendChild(el);
    }
    this.applyTransform();
  }

  toggle(node) {
    if (this.collapsed.has(node.id)) this.collapsed.delete(node.id);
    else this.collapsed.add(node.id);
    this.layout();
  }

  collapseAll() {
    this.nodes.forEach((n) => { if ((n.children || []).length) this.collapsed.add(n.id); });
    this.collapsed.delete(this.tree.id);
    this.layout();
  }

  expandAll() {
    this.collapsed.clear();
    this.layout();
  }

  applyTransform() {
    this.inner.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
  }

  fit() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      clearTimeout(this._fitTimer);
      this._fitTimer = setTimeout(() => this.fit(), 120);
      return;
    }
    const s = Math.min(1, Math.max(0.3, Math.min((rect.width - 24) / Math.max(1, this.totalW), (rect.height - 24) / Math.max(1, this.totalH))));
    this.scale = s;
    this.tx = this.dir === 'rtl' ? rect.width - this.totalW * s - 12 : 12;
    this.ty = Math.max(8, (rect.height - this.totalH * s) / 2);
    this.applyTransform();
  }

  zoomBy(factor) {
    const rect = this.canvas.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const next = Math.min(2.4, Math.max(0.25, this.scale * factor));
    const k = next / this.scale;
    this.tx = cx - (cx - this.tx) * k;
    this.ty = cy - (cy - this.ty) * k;
    this.scale = next;
    this.applyTransform();
  }

  bindPanZoom() {
    const c = this.canvas;
    const pointers = new Map();
    let start = null;
    let pinchStart = 0;
    let scaleStart = 1;

    c.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        start = { x: e.clientX - this.tx, y: e.clientY - this.ty };
        c.classList.add('is-panning');
      } else if (pointers.size === 2) {
        const pts = [...pointers.values()];
        pinchStart = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        scaleStart = this.scale;
      }
      try { c.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    c.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2 && pinchStart) {
        const pts = [...pointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const next = Math.min(2.4, Math.max(0.25, scaleStart * (dist / pinchStart)));
        const rect = c.getBoundingClientRect();
        const k = next / this.scale;
        this.tx = (rect.width / 2) - ((rect.width / 2) - this.tx) * k;
        this.ty = (rect.height / 2) - ((rect.height / 2) - this.ty) * k;
        this.scale = next;
        this.applyTransform();
        return;
      }
      if (start) {
        this.tx = e.clientX - start.x;
        this.ty = e.clientY - start.y;
        this.applyTransform();
      }
    });
    const end = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchStart = 0;
      if (!pointers.size) { start = null; c.classList.remove('is-panning'); }
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && Math.abs(e.deltaY) < 4) return;
      e.preventDefault();
      this.zoomBy(e.deltaY > 0 ? 0.92 : 1.08);
    }, { passive: false });
  }
}

export function outlineText(tree, lang = 'ar') {
  const lines = [];
  const walk = (n, depth) => {
    const pad = '  '.repeat(depth);
    lines.push(`${pad}${depth === 0 ? '# ' : depth === 1 ? '- ' : '  • '}${n.label}`);
    for (const c of n.children || []) walk(c, depth + 1);
  };
  walk(tree, 0);
  return lines.join('\n');
}

export function outlineHtml(tree) {
  const walk = (n, depth) => {
    const kids = (n.children || []).map((c) => walk(c, depth + 1)).join('');
    return `<li data-depth="${depth}">${esc(n.label)}${kids ? `<ul>${kids}</ul>` : ''}</li>`;
  };
  return `<ul class="outline-list">${walk(tree, 0)}</ul>`;
}

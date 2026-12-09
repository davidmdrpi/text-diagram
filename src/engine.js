/*
 * text-diagram engine: a zero-dependency ditaa-style ASCII → SVG parser/renderer
 * plus a 2D grid editor for stamping, shifting and resizing boxes.
 *
 * Works in the browser (exposes globalThis.DitaaEngine) and in Node (module.exports).
 */
(function (root) {
  'use strict';

  /*************************************************************************
   * COLOR & TAG DEFINITIONS
   *************************************************************************/
  const COLOR_MAP = {
    cBLU: { fill: '#dbeafe', stroke: '#1e40af', text: '#1e3a8a', badge: '#bfdbfe' },
    cGRE: { fill: '#dcfce7', stroke: '#166534', text: '#14532d', badge: '#bbf7d0' },
    cYEL: { fill: '#fef9c3', stroke: '#854d0e', text: '#713f12', badge: '#fef08a' },
    cRED: { fill: '#fee2e2', stroke: '#991b1b', text: '#7f1d1d', badge: '#fecaca' },
    cPNK: { fill: '#fce7f3', stroke: '#9d174d', text: '#831843', badge: '#fbcfe8' },
    cBLK: { fill: '#334155', stroke: '#0f172a', text: '#f8fafc', badge: '#475569' }
  };

  // {c} = choice / conditional diamond (as in ditaa 0.9+, PlantUML and Asciidoctor Diagram)
  // {tr} = trapezoid: {mo} upside down (narrow side up), as in ditaa 0.9+
  const SHAPE_TAGS = { '{s}': 'storage', '{d}': 'document', '{io}': 'io', '{mo}': 'manual', '{tr}': 'trapezoid', '{o}': 'ellipse', '{c}': 'choice' };
  const NAMED_COLOR_RE = /\bc(?:BLU|GRE|YEL|RED|PNK|BLK)\b/;
  // Shape tags, named colors, c#RRGGBB and ditaa-style cRGB (uppercase hex only, so words like "cafe" stay text).
  const TAG_RE = /\{(?:s|d|io|mo|tr|o|c|\*)\}|\bc(?:BLU|GRE|YEL|RED|PNK|BLK)\b|\bc#[0-9a-fA-F]{6}\b|\bc[0-9A-F]{3}\b/g;

  // "# [D] = Diagram Engine", "# D: Diagram Engine", "[D] = Diagram Engine"
  const LEGEND_RE = /^\s*#?\s*(?:\[([A-Za-z0-9_]+)\]|([A-Za-z0-9_]{1,3}))\s*(?:=|:)\s*(.+)$/;

  const isAlnum = (ch) => /[A-Za-z0-9]/.test(ch);
  // Characters that form horizontal lines / box corners; a column between two of them is continued.
  const lineCh = (ch) => '-=+*<>/\\.\''.includes(ch);
  // Two adjacent non-blank characters that are not a line and not next to a wall/corner: text.
  const isWallCh = (ch) => ch === '|' || ch === ':' || ch === '+';
  const isWordPair = (L, R) =>
    L !== ' ' && R !== ' ' && !(lineCh(L) && lineCh(R)) && !isWallCh(L) && !isWallCh(R);
  // A vertical wire/wall cell at grid[c] (not a letter v or ^ inside a word)
  const wireV = (row, c) => {
    const ch = row[c] || ' ';
    if ('|:+*'.includes(ch) && ch !== ' ') return true;
    return (ch === '^' || ch === 'v') && !isAlnum(row[c - 1] || ' ') && !isAlnum(row[c + 1] || ' ');
  };
  const isVertish = (ch) => ch === '|' || ch === ':' || ch === '+' || ch === '^' || ch === 'v' || ch === '*';
  // Vertical lines plus rounded corners: a row inserted between two of these continues the line.
  const vLineCh = (ch) => isVertish(ch) || ch === '/' || ch === '\\' || ch === '.' || ch === "'";

  function textColorFor(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.55 ? '#0f172a' : '#f8fafc';
  }

  /*************************************************************************
   * CORE 2D ASCII-TO-SVG PARSER ENGINE
   *************************************************************************/
  class DitaaParser {
    constructor(options = {}) {
      this.cellW = options.cellW || 10;
      this.cellH = options.cellH || 18;
      // Plain ditaa by default. With `extensions` the editor's own additions are read too:
      // arrows drawn on a box's border (+--^--+), spaced dashed lines (= = = >), lines made only
      // of '=' or ':', and arrowheads without a shaft. (healInlineArrows can still be set alone.)
      this.extensions = options.extensions === true;
      this.healInlineArrows = options.healInlineArrows !== undefined ? options.healInlineArrows !== false : this.extensions;
      this.legendMode = options.legendMode || 'both';
      this.showShadows = options.showShadows !== false;
      this.showGrid = options.showGrid || false;
      this.lightCanvas = options.lightCanvas !== false;
      // dialect '0.9': the preview shows what ditaa 0.9 (the 2009 jar) draws (see apply09)
      this.dialect = options.dialect === '0.9' ? '0.9' : null;
    }

    /** Returns the legend {key, val} on a legend line, or null. */
    static matchLegendLine(line) {
      const t = line.trim();
      if (!(t.startsWith('#') || t.startsWith('['))) return null;
      const m = line.match(LEGEND_RE);
      if (!m) return null;
      return { key: (m[1] || m[2]).trim(), val: m[3].trim() };
    }

    /** True for '#' comment lines and legend definition lines (not drawn on the grid). */
    static isLegendOrCommentLine(line) {
      return line.trim().startsWith('#') || DitaaParser.matchLegendLine(line) !== null;
    }

    /**
     * Main entry point: parses ASCII text into boxes, wires, arrowheads,
     * junctions, free text and legends.
     *
     * Legend/comment lines are blanked IN PLACE so that grid row N always equals
     * editor line N (the editor relies on this to map the caret to boxes).
     */
    parse(rawText) {
      const allLines = rawText.replace(/\r\n?/g, '\n').split('\n');
      const legends = Object.create(null); // no prototype: a box labelled "toString" is not a legend key

      const diagramLines = allLines.map((line) => {
        const lg = DitaaParser.matchLegendLine(line);
        if (lg) {
          legends[lg.key] = lg.val;
          return '';
        }
        return line.trim().startsWith('#') ? '' : line;
      });

      while (diagramLines.length > 0 && diagramLines[diagramLines.length - 1].trim() === '') {
        diagramLines.pop();
      }

      const numRows = diagramLines.length;
      const numCols = diagramLines.reduce((max, l) => Math.max(max, l.length), 0);

      const grid = [];
      for (let r = 0; r < numRows; r++) {
        const line = diagramLines[r];
        const rowChars = [];
        for (let c = 0; c < numCols; c++) rowChars.push(c < line.length ? line[c] : ' ');
        grid.push(rowChars);
      }

      const cellRole = Array.from({ length: numRows }, () => Array(numCols).fill('empty'));
      const inlineBorderArrows = [];

      const boxes = this.detectBoxes(grid, numRows, numCols, cellRole, inlineBorderArrows, legends);
      if (this.dialect === '0.9') this.apply09Boxes(grid, boxes, cellRole);

      // Border cells of diamond ({c}) boxes, so wires and arrowheads can end on the slanted edges.
      const diamondAt = Array.from({ length: numRows }, () => Array(numCols).fill(null));
      for (const b of boxes) {
        if (b.shape !== 'choice') continue;
        for (let r = b.r1; r <= b.r2; r++) {
          for (let c = b.c1; c <= b.c2; c++) {
            if (r === b.r1 || r === b.r2 || c === b.c1 || c === b.c2) diamondAt[r][c] = b;
          }
        }
      }

      const { wires, arrows, junctions, freeTexts } = this.detectWiresAndText(
        grid, numRows, numCols, cellRole, inlineBorderArrows, diamondAt
      );

      const ast = { grid, numRows, numCols, boxes, wires, arrows, junctions, freeTexts, legends, cellRole };
      if (this.dialect === '0.9') ast.wires = this.apply09Wires(ast);
      return ast;
    }

    /**
     * ditaa 0.9's way with boxes:
     *  - a color tag fills every box around it, in reading order, so a box gets the last tag
     *    inside it (its children's too); a box with none is white;
     *  - special shapes ({s} {d} {io} {c} {mo} {tr} {o}) only at the top level: inside another
     *    box they are plain boxes;
     *  - every corner a little rounded, and text left-aligned.
     */
    apply09Boxes(grid, boxes, cellRole) {
      const inside = (b, r, c) => r > b.r1 && r < b.r2 && c > b.c1 && c < b.c2;
      const COLOR = /\bc(?:BLU|GRE|YEL|RED|PNK|BLK)\b|\bc#[0-9a-fA-F]{6}\b|\bc[0-9A-F]{3}\b/g;
      const tokens = [];
      grid.forEach((row, r) => {
        const line = row.join('');
        for (const m of line.matchAll(COLOR)) {
          const ro = (cellRole[r] && cellRole[r][m.index]) || 'empty';
          if (ro === 'empty' || ro === 'box-interior') tokens.push({ r, c: m.index, tok: m[0] });
        }
      });
      for (const b of boxes) {
        const mine = tokens.filter((t) => inside(b, t.r, t.c));
        const last = mine.length ? mine[mine.length - 1].tok : null;
        b.colorKey = null;
        b.customHex = null;
        if (last && NAMED_COLOR_RE.test(last)) b.colorKey = last;
        else if (last && last.startsWith('c#')) b.customHex = '#' + last.slice(2).toLowerCase();
        else if (last) b.customHex = '#' + last.slice(1).split('').map((h) => h + h).join('').toLowerCase();
        if (b.shape !== 'rect' && boxes.some((o) => o !== b && o.r1 <= b.r1 && o.r2 >= b.r2 && o.c1 <= b.c1 && o.c2 >= b.c2)) {
          b.shape09 = b.shape; // (what the other ditaa versions draw)
          b.shape = 'rect';
        }
        b.soft = true;
        b.alignLeft = true;
      }
    }

    /** ditaa 0.9 draws a line through a box wall as line, gap, wall, gap, line. */
    apply09Wires(ast) {
      const { grid, boxes, cellRole } = ast;
      const role = (r, c) => (cellRole[r] && cellRole[r][c]) || 'empty';
      const wire = (r, c) => role(r, c).startsWith('wire');
      const cuts = [];
      for (const b of boxes) {
        for (let c = b.c1 + 1; c < b.c2; c++) {
          for (const r of [b.r1, b.r2]) if (wire(r - 1, c) && wire(r + 1, c) && '|:+^vV'.includes(grid[r - 1][c]) && '|:+^vV'.includes((grid[r + 1] || [])[c])) cuts.push({ r, c, vertical: true });
        }
        for (let r = b.r1 + 1; r < b.r2; r++) {
          for (const c of [b.c1, b.c2]) if (wire(r, c - 1) && wire(r, c + 1) && '-=+<>'.includes(grid[r][c - 1]) && '-=+<>'.includes(grid[r][c + 1])) cuts.push({ r, c, vertical: false });
        }
      }
      let wires = ast.wires;
      for (const cut of cuts) {
        const px = (cut.c + 0.5) * this.cellW, py = (cut.r + 0.5) * this.cellH;
        const g = cut.vertical ? this.cellH * 0.9 : this.cellW * 0.9;
        const next = [];
        for (const w of wires) {
          if (cut.vertical && w.x1 === px && w.x2 === px && w.y1 <= py + g && w.y2 >= py - g) {
            if (py - g - w.y1 > 0.5) next.push({ ...w, y2: py - g });
            if (w.y2 - (py + g) > 0.5) next.push({ ...w, y1: py + g });
          } else if (!cut.vertical && w.y1 === py && w.y2 === py && w.x1 <= px + g && w.x2 >= px - g) {
            if (px - g - w.x1 > 0.5) next.push({ ...w, x2: px - g });
            if (w.x2 - (px + g) > 0.5) next.push({ ...w, x1: px + g });
          } else next.push(w);
        }
        wires = next;
      }
      return wires;
    }

    /**
     * What each wire connects: one entry per connected run of wire cells that touches at
     * least one box, listing the indices of the boxes it touches. Horizontal wire cells
     * join left/right, vertical ones up/down, corners and junctions both ways.
     */
    connections(ast) {
      const { grid, numRows, numCols, boxes, cellRole } = ast;
      const H = (r, c) => {
        const role = cellRole[r][c];
        return role === 'wire-h' || role === 'wire-corner' || role === 'wire-junction' ||
          (role === 'wire-arrow' && (grid[r][c] === '<' || grid[r][c] === '>'));
      };
      const V = (r, c) => {
        const role = cellRole[r][c];
        return role === 'wire-v' || role === 'wire-corner' || role === 'wire-junction' ||
          (role === 'wire-arrow' && (grid[r][c] === '^' || grid[r][c] === 'v'));
      };
      const owners = new Map(); // border cell -> box indices
      boxes.forEach((b, i) => {
        for (let r = b.r1; r <= b.r2; r++) {
          for (let c = b.c1; c <= b.c2; c++) {
            if (r !== b.r1 && r !== b.r2 && c !== b.c1 && c !== b.c2) continue;
            const k = r * numCols + c;
            if (!owners.has(k)) owners.set(k, []);
            owners.get(k).push(i);
          }
        }
      });
      const inGrid = (r, c) => r >= 0 && r < numRows && c >= 0 && c < numCols;
      const seen = new Set();
      const out = [];
      for (let r0 = 0; r0 < numRows; r0++) {
        for (let c0 = 0; c0 < numCols; c0++) {
          if (seen.has(r0 * numCols + c0) || !(H(r0, c0) || V(r0, c0))) continue;
          const touched = new Set();
          const cellsOf = [];
          const stack = [[r0, c0]];
          seen.add(r0 * numCols + c0);
          while (stack.length) {
            const [r, c] = stack.pop();
            cellsOf.push([r, c]);
            const steps = [];
            if (H(r, c)) steps.push([0, -1], [0, 1]);
            if (V(r, c)) steps.push([-1, 0], [1, 0]);
            for (const [dr, dc] of steps) {
              const nr = r + dr, nc = c + dc;
              if (!inGrid(nr, nc)) continue;
              const k = nr * numCols + nc;
              if (cellRole[nr][nc] === 'box-border') {
                (owners.get(k) || []).forEach((i) => touched.add(i));
              } else if (!seen.has(k) && (dr === 0 ? H(nr, nc) : V(nr, nc))) {
                seen.add(k);
                stack.push([nr, nc]);
              }
            }
          }
          if (touched.size) out.push([...touched]);
          if (this._collectWires) this._collectWires.push({ boxes: [...touched], cells: [...cellsOf] });
        }
      }
      return out;
    }

    /** Every connected wire run: the boxes it touches and its cells ([r, c] pairs). */
    wireRuns(ast) {
      this._collectWires = [];
      this.connections(ast);
      const runs = this._collectWires;
      this._collectWires = null;
      return runs;
    }

    isHorizWallChar(ch, allowInlineArrow) {
      if (ch === '-' || ch === '=' || ch === '+' || ch === '*') return true;
      if (allowInlineArrow && (ch === '^' || ch === 'v')) return true;
      return false;
    }

    isVertWallChar(ch, allowInlineArrow) {
      if (ch === '|' || ch === ':' || ch === '+' || ch === '*') return true;
      if (allowInlineArrow && (ch === '<' || ch === '>')) return true;
      return false;
    }

    /** Scans the grid for minimal closed rectangles bounded by corners and continuous walls. */
    findRects(grid, numRows, numCols) {
      const rects = [];
      const inl = this.healInlineArrows;

      for (let r1 = 0; r1 < numRows - 2; r1++) {
        for (let c1 = 0; c1 < numCols - 2; c1++) {
          const tl = grid[r1][c1];
          if (!(tl === '+' || tl === '/' || tl === '.')) continue;

          for (let c2 = c1 + 2; c2 < numCols; c2++) {
            const tr = grid[r1][c2];
            const trIsCorner = tr === '+' || tr === '\\' || tr === '.' || (inl && (tr === '^' || tr === 'v'));
            if (!this.isHorizWallChar(tr, inl) && !trIsCorner) break; // top wall broken
            if (!trIsCorner) continue;

            let found = false;
            for (let r2 = r1 + 2; r2 < numRows; r2++) {
              // Vertical walls between r1+1 .. r2-1 must be continuous
              let vertValid = true;
              for (let r = r1 + 1; r < r2; r++) {
                if (!this.isVertWallChar(grid[r][c1], inl) || !this.isVertWallChar(grid[r][c2], inl)) {
                  vertValid = false;
                  break;
                }
              }
              if (!vertValid) break;

              const leftCh = grid[r2][c1];
              const rightCh = grid[r2][c2];
              const blOk = leftCh === '+' || leftCh === '\\' || leftCh === "'" || (inl && (leftCh === '^' || leftCh === 'v'));
              const brOk = rightCh === '+' || rightCh === '/' || rightCh === "'" || (inl && (rightCh === '^' || rightCh === 'v'));
              if (!(blOk && brOk)) continue;

              let botValid = true;
              for (let c = c1 + 1; c < c2; c++) {
                if (!this.isHorizWallChar(grid[r2][c], inl)) {
                  botValid = false;
                  break;
                }
              }
              if (botValid) {
                rects.push({ r1, c1, r2, c2 });
                found = true;
                break;
              }
            }
            if (found) break;
          }
        }
      }
      return rects;
    }

    detectBoxes(grid, numRows, numCols, cellRole, inlineBorderArrows, legends) {
      const rects = this.findRects(grid, numRows, numCols);

      // Containment: a box that encloses other boxes is a "container". Its interior is NOT
      // consumed as label text so wires/text drawn inside it render normally.
      const contains = (p, q) =>
        p !== q && q.r1 >= p.r1 && q.r2 <= p.r2 && q.c1 >= p.c1 && q.c2 <= p.c2;
      rects.forEach((p) => {
        p.isContainer = rects.some((q) => contains(p, q));
      });

      // Mark perimeters & interiors, largest first so nested boxes override their parent.
      const area = (b) => (b.r2 - b.r1) * (b.c2 - b.c1);
      const byArea = rects.slice().sort((a, b) => area(b) - area(a));
      for (const b of byArea) {
        for (let r = b.r1; r <= b.r2; r++) {
          for (let c = b.c1; c <= b.c2; c++) {
            const onBorder = r === b.r1 || r === b.r2 || c === b.c1 || c === b.c2;
            if (onBorder) cellRole[r][c] = 'box-border';
            else if (!b.isContainer) cellRole[r][c] = 'box-interior';
          }
        }
      }

      const seenInline = new Set();
      // Innermost first, so a container nested in another claims the tags written in it
      // (the outer one would take them otherwise); the order returned stays the same
      const meta = new Map();
      for (const rect of rects.slice().sort((a, b) => area(a) - area(b))) {
        meta.set(rect, this.extractBoxMetadata(grid, rect, cellRole, inlineBorderArrows, seenInline, legends));
      }
      return rects.map((rect) => meta.get(rect));
    }

    /**
     * Extracts interior text, strips ditaa tags ({s}, {d}, {io}, {mo}, {tr}, {o}, {*}, cBLU, c#RRGGBB, cRGB),
     * and records inline border arrows.
     */
    extractBoxMetadata(grid, rect, cellRole, inlineBorderArrows, seenInline, legends) {
      const { r1, c1, r2, c2, isContainer } = rect;
      const rounded =
        grid[r1][c1] === '/' || grid[r1][c2] === '\\' || grid[r2][c1] === '\\' || grid[r2][c2] === '/' ||
        grid[r1][c1] === '.' || grid[r1][c2] === '.' || grid[r2][c1] === "'" || grid[r2][c2] === "'";

      let dashedBorder = false;
      const pushInline = (r, c, dir, wall) => {
        const k = `${r},${c}`;
        if (seenInline.has(k)) return; // walls shared by two boxes
        seenInline.add(k);
        inlineBorderArrows.push({ r, c, dir, wall });
      };

      for (let c = c1; c <= c2; c++) {
        const topCh = grid[r1][c];
        const botCh = grid[r2][c];
        if (topCh === '=' || botCh === '=') dashedBorder = true;
        if (this.healInlineArrows && (topCh === '^' || topCh === 'v')) pushInline(r1, c, topCh, 'top');
        if (this.healInlineArrows && (botCh === '^' || botCh === 'v')) pushInline(r2, c, botCh, 'bottom');
      }
      for (let r = r1; r <= r2; r++) {
        const leftCh = grid[r][c1];
        const rightCh = grid[r][c2];
        if (leftCh === ':' || rightCh === ':') dashedBorder = true;
        if (this.healInlineArrows && (leftCh === '<' || leftCh === '>')) pushInline(r, c1, leftCh, 'left');
        if (this.healInlineArrows && (rightCh === '<' || rightCh === '>')) pushInline(r, c2, rightCh, 'right');
      }

      let shape = 'rect';
      let colorKey = null;
      let customHex = null;

      const applyTag = (tok) => {
        if (SHAPE_TAGS[tok]) shape = SHAPE_TAGS[tok];
        else if (tok === '{*}') dashedBorder = true;
        else if (NAMED_COLOR_RE.test(tok)) colorKey = tok;
        else if (tok.startsWith('c#')) customHex = '#' + tok.slice(2).toLowerCase();
        else if (/^c[0-9A-F]{3}$/.test(tok)) customHex = '#' + tok.slice(1).split('').map((h) => h + h).join('').toLowerCase();
      };

      const lines = [];
      for (let r = r1 + 1; r < r2; r++) {
        if (isContainer) {
          // Only consume tag tokens lying in cells this container owns; everything else stays free text/wires.
          let s = '';
          for (let c = c1 + 1; c < c2; c++) s += cellRole[r][c] === 'empty' ? grid[r][c] : '\u0000';
          for (const m of s.matchAll(TAG_RE)) {
            applyTag(m[0]);
            for (let i = 0; i < m[0].length; i++) cellRole[r][c1 + 1 + m.index + i] = 'box-interior';
          }
        } else {
          let s = '';
          for (let c = c1 + 1; c < c2; c++) s += grid[r][c];
          for (const m of s.matchAll(TAG_RE)) applyTag(m[0]);
          const cleaned = s.replace(TAG_RE, '').trim();
          if (cleaned.length > 0) lines.push(cleaned);
        }
      }

      // 4x4 legend macro: a box whose only label is "[D]" (or a bare legend key "D")
      let macroKey = null;
      let macroExpanded = null;
      if (lines.length === 1) {
        const token = lines[0];
        const bracketMatch = token.match(/^\[([A-Za-z0-9_]+)\]$/);
        const bareKey = bracketMatch ? bracketMatch[1] : token;
        if (Object.prototype.hasOwnProperty.call(legends, bareKey)) {
          macroKey = bareKey;
          macroExpanded = legends[bareKey];
        }
      }

      return { r1, c1, r2, c2, rounded, dashedBorder, shape, colorKey, customHex, isContainer, lines, macroKey, macroExpanded };
    }

    /** Traces exterior wires, arrowheads, junction dots (*) and free text labels. */
    /** Pixel geometry of a box as drawn (border lines run through the centres of the border cells). */
    boxGeom(box) {
      const x = (box.c1 + 0.5) * this.cellW;
      const y = (box.r1 + 0.5) * this.cellH;
      const w = (box.c2 - box.c1) * this.cellW;
      const h = (box.r2 - box.r1) * this.cellH;
      return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
    }

    /**
     * Where a wire meets a diamond's edge. `side` is the side of the bounding box the wire
     * arrives at; `along` is the wire's y (left/right) or x (top/bottom) in px. Returns the
     * x (left/right) or y (top/bottom) of the edge. A wire along the very edge of the bounding
     * box only touches the diamond at a vertex, so it runs on to that vertex.
     */
    diamondEdge(box, side, along) {
      const { w, h, cx, cy } = this.boxGeom(box);
      const horiz = side === 'left' || side === 'right';
      const t = Math.max(0, horiz ? 1 - Math.abs(along - cy) / (h / 2) : 1 - Math.abs(along - cx) / (w / 2));
      return {
        left: cx - (w / 2) * t,
        right: cx + (w / 2) * t,
        top: cy - (h / 2) * t,
        bottom: cy + (h / 2) * t
      }[side];
    }

    detectWiresAndText(grid, numRows, numCols, cellRole, inlineBorderArrows, diamondAt) {
      const wires = [];
      const arrows = [];
      const junctions = [];
      const freeTexts = [];
      const diamond = (r, c) => (r >= 0 && r < numRows && c >= 0 && c < numCols ? diamondAt[r][c] : null);

      for (const ia of inlineBorderArrows) {
        const a = { r: ia.r, c: ia.c, dir: ia.dir, inline: true, wall: ia.wall };
        const d = diamond(ia.r, ia.c);
        if (d) {
          // Inline arrow on a diamond wall: draw the tip on the slanted edge
          const ax = (ia.c + 0.5) * this.cellW, ay = (ia.r + 0.5) * this.cellH;
          if (ia.wall === 'top' || ia.wall === 'bottom') a.tipY = this.diamondEdge(d, ia.wall, ax);
          else a.tipX = this.diamondEdge(d, ia.wall, ay);
        }
        arrows.push(a);
      }

      const at = (r, c) => (r >= 0 && r < numRows && c >= 0 && c < numCols ? grid[r][c] : ' ');
      // A glyph flanked by a letter/digit is part of a word ("v1.2", "it's"), not a wire.
      const inWord = (r, c) => isAlnum(at(r, c - 1)) || isAlnum(at(r, c + 1));

      // Plain ditaa (0.9 to 0.11 read lines the same way): '=' and ':' are line characters
      // like '-' and '|' (one of them makes the whole connected line dashed, see below), but a
      // lone '=' or ':' cell on its own draws nothing.
      const notLine = new Set();
      if (!this.extensions) {
        const lineCh = (r, c, set) => set.includes(at(r, c)) && at(r, c) !== ' ' && cellRole[r] && cellRole[r][c] !== 'box-interior';
        for (let r = 0; r < numRows; r++) {
          for (let c = 0; c < numCols; c++) {
            if (cellRole[r][c] !== 'empty' || (grid[r][c] !== '=' && grid[r][c] !== ':')) continue;
            const alone = !lineCh(r, c - 1, '-=+*<>') && !lineCh(r, c + 1, '-=+*<>') &&
              !lineCh(r - 1, c, '|:+*^vV') && !lineCh(r + 1, c, '|:+*^vV');
            if (alone) notLine.add(r * numCols + c);
          }
        }
      }
      const isLineCell = (r, c) => !notLine.has(r * numCols + c);

      const isHorizWireConnectable = (r, c) => {
        if (r < 0 || r >= numRows || c < 0 || c >= numCols) return false;
        if (cellRole[r][c] === 'box-interior' || !isLineCell(r, c)) return false;
        return '-=+*><.\''.includes(grid[r][c]) || cellRole[r][c] === 'box-border';
      };
      const isVertWireConnectable = (r, c) => {
        if (r < 0 || r >= numRows || c < 0 || c >= numCols) return false;
        if (cellRole[r][c] === 'box-interior' || !isLineCell(r, c)) return false;
        // (an upper-case V is an arrowhead in plain ditaa, like v)
        return '|:+*^v.\''.includes(grid[r][c]) || (grid[r][c] === 'V' && !this.extensions) || cellRole[r][c] === 'box-border';
      };
      // Plain ditaa: '>', '<' and '^' are arrowheads wherever they are (even in text); 'v' and
      // 'V' only with '|' or ':' right above them
      const ditaaHead = (r, c, ch) => (ch === 'v' || ch === 'V' ? at(r - 1, c) === '|' || at(r - 1, c) === ':' : true);

      // Spaced dashed wires such as "= = = = >" or "< = = =" (an extension).
      for (let r = 0; r < numRows && this.extensions; r++) {
        let s = '';
        for (let c = 0; c < numCols; c++) s += cellRole[r][c] === 'empty' ? grid[r][c] : '\u0000';
        for (const m of s.matchAll(/(?:< ?)?=(?: =)+(?: ?>)?/g)) {
          for (let i = 0; i < m[0].length; i++) {
            const c = m.index + i;
            const ch = grid[r][c];
            if (ch === '<' || ch === '>') {
              cellRole[r][c] = 'wire-arrow';
              arrows.push({ r, c, dir: ch, inline: false });
            } else {
              cellRole[r][c] = 'wire-h';
            }
          }
        }
      }

      // Classify exterior wire characters vs free text characters
      for (let r = 0; r < numRows; r++) {
        for (let c = 0; c < numCols; c++) {
          if (cellRole[r][c] !== 'empty') continue;
          const ch = grid[r][c];
          if (ch === ' ' || !isLineCell(r, c)) continue;

          if (ch === '-' || ch === '=') {
            // Not a hyphen inside a word like "client-side"
            if (!(isAlnum(at(r, c - 1)) && isAlnum(at(r, c + 1)))) cellRole[r][c] = 'wire-h';
          } else if (ch === '|' || ch === ':') {
            if (ch === '|' || isVertWireConnectable(r - 1, c) || isVertWireConnectable(r + 1, c)) {
              cellRole[r][c] = 'wire-v';
            }
          } else if (ch === '+' || ch === '.' || ch === "'" || ch === '*') {
            if (ch !== '+' && inWord(r, c)) continue;
            const hasWireNeighbor =
              isHorizWireConnectable(r, c - 1) || isHorizWireConnectable(r, c + 1) ||
              isVertWireConnectable(r - 1, c) || isVertWireConnectable(r + 1, c);
            if (hasWireNeighbor) {
              if (ch === '*') {
                cellRole[r][c] = 'wire-junction';
                junctions.push({ r, c });
              } else {
                cellRole[r][c] = 'wire-corner';
              }
            }
          } else if (ch === '>' || ch === '<' || ch === '^' || ch === 'v' || (ch === 'V' && !this.extensions)) {
            let head;
            if (this.extensions) {
              // the editor's lenient reading: an arrowhead is one joined to a line
              if ((ch === '^' || ch === 'v') && inWord(r, c)) continue;
              head = ((ch === '>' || ch === '<') && (isHorizWireConnectable(r, c - 1) || isHorizWireConnectable(r, c + 1))) ||
                ((ch === '^' || ch === 'v') && (isVertWireConnectable(r - 1, c) || isVertWireConnectable(r + 1, c)));
            } else {
              head = ditaaHead(r, c, ch);
            }
            if (head) {
              cellRole[r][c] = 'wire-arrow';
              arrows.push({ r, c, dir: ch === 'V' ? 'v' : ch, inline: false });
            }
          }
        }
      }

      // A '=' or ':' makes the whole connected line dashed, round its corners too (as ditaa
      // "infects" the rest of an open shape)
      const dashedCell = new Uint8Array(numRows * numCols);
      {
        const isWireRole = (r, c) => r >= 0 && c >= 0 && r < numRows && c < numCols && /^wire/.test(cellRole[r][c]);
        const hOk = (r, c) => isWireRole(r, c) && '-=+*<>.\''.includes(grid[r][c]);
        const vOk = (r, c) => isWireRole(r, c) && '|:+*^vV.\''.includes(grid[r][c]);
        const seen = new Uint8Array(numRows * numCols);
        for (let r0 = 0; r0 < numRows; r0++) {
          for (let c0 = 0; c0 < numCols; c0++) {
            if (!isWireRole(r0, c0) || seen[r0 * numCols + c0]) continue;
            const comp = [], stack = [[r0, c0]];
            seen[r0 * numCols + c0] = 1;
            let dashed = false;
            while (stack.length) {
              const [r, c] = stack.pop();
              comp.push(r * numCols + c);
              if (grid[r][c] === '=' || grid[r][c] === ':') dashed = true;
              const nb = [];
              if (hOk(r, c)) nb.push([r, c - 1, hOk], [r, c + 1, hOk]);
              if (vOk(r, c)) nb.push([r - 1, c, vOk], [r + 1, c, vOk]);
              for (const [nr, nc, ok] of nb) {
                if (ok(nr, nc) && !seen[nr * numCols + nc]) { seen[nr * numCols + nc] = 1; stack.push([nr, nc]); }
              }
            }
            if (dashed) for (const k of comp) dashedCell[k] = 1;
          }
        }
      }

      // Horizontal wire segments
      const isHorizNode = (r, c) => {
        if (r < 0 || r >= numRows || c < 0 || c >= numCols) return false;
        const role = cellRole[r][c];
        if (role === 'wire-h' || role === 'wire-corner' || role === 'wire-junction') return true;
        return role === 'wire-arrow' && (grid[r][c] === '<' || grid[r][c] === '>');
      };
      for (let r = 0; r < numRows; r++) {
        let c = 0;
        while (c < numCols) {
          if (isHorizNode(r, c)) {
            const startC = c;
            let dashed = grid[r][c] === '=' || dashedCell[r * numCols + c] === 1;
            while (c + 1 < numCols && isHorizNode(r, c + 1)) {
              c++;
              if (grid[r][c] === '=') dashed = true;
            }
            const endC = c;
            let x1 = (startC + 0.5) * this.cellW;
            let x2 = (endC + 0.5) * this.cellW;
            const y = (r + 0.5) * this.cellH;
            if (startC > 0 && cellRole[r][startC - 1] === 'box-border') {
              const d = diamond(r, startC - 1);
              x1 = d ? this.diamondEdge(d, 'right', y) : (startC - 0.5) * this.cellW;
            }
            if (endC + 1 < numCols && cellRole[r][endC + 1] === 'box-border') {
              const d = diamond(r, endC + 1);
              x2 = d ? this.diamondEdge(d, 'left', y) : (endC + 1.5) * this.cellW;
            }
            if (x2 > x1) wires.push({ x1, y1: y, x2, y2: y, dashed });
          }
          c++;
        }
      }

      // Vertical wire segments
      const isVertNode = (r, c) => {
        if (r < 0 || r >= numRows || c < 0 || c >= numCols) return false;
        const role = cellRole[r][c];
        if (role === 'wire-v' || role === 'wire-corner' || role === 'wire-junction') return true;
        return role === 'wire-arrow' && (grid[r][c] === '^' || grid[r][c] === 'v' || grid[r][c] === 'V');
      };
      for (let c = 0; c < numCols; c++) {
        let r = 0;
        while (r < numRows) {
          if (isVertNode(r, c)) {
            const startR = r;
            let dashed = grid[r][c] === ':' || dashedCell[r * numCols + c] === 1;
            while (r + 1 < numRows && isVertNode(r + 1, c)) {
              r++;
              if (grid[r][c] === ':') dashed = true;
            }
            const endR = r;
            const x = (c + 0.5) * this.cellW;
            let y1 = (startR + 0.5) * this.cellH;
            let y2 = (endR + 0.5) * this.cellH;
            if (startR > 0 && cellRole[startR - 1][c] === 'box-border') {
              const d = diamond(startR - 1, c);
              y1 = d ? this.diamondEdge(d, 'bottom', x) : (startR - 0.5) * this.cellH;
            }
            if (endR + 1 < numRows && cellRole[endR + 1][c] === 'box-border') {
              const d = diamond(endR + 1, c);
              y2 = d ? this.diamondEdge(d, 'top', x) : (endR + 1.5) * this.cellH;
            }
            if (y2 > y1) wires.push({ x1: x, y1, x2: x, y2, dashed });
          }
          r++;
        }
      }

      // Arrowheads that touch a box border put their tip ON the border.
      for (const a of arrows) {
        if (a.inline) continue;
        const d = { '>': [0, 1], '<': [0, -1], '^': [-1, 0], v: [1, 0] }[a.dir];
        const nr = a.r + d[0], nc = a.c + d[1];
        a.touchesBox = nr >= 0 && nr < numRows && nc >= 0 && nc < numCols && cellRole[nr][nc] === 'box-border';
        const dia = a.touchesBox && diamond(nr, nc);
        if (dia) {
          const ax = (a.c + 0.5) * this.cellW, ay = (a.r + 0.5) * this.cellH;
          const side = { '>': 'left', '<': 'right', '^': 'bottom', v: 'top' }[a.dir];
          if (a.dir === '>' || a.dir === '<') a.tipX = this.diamondEdge(dia, side, ay);
          else a.tipY = this.diamondEdge(dia, side, ax);
        }
      }

      // Remaining unclaimed characters become free text labels (single spaces join words)
      for (let r = 0; r < numRows; r++) {
        let c = 0;
        while (c < numCols) {
          if (cellRole[r][c] === 'empty' && grid[r][c] !== ' ') {
            const startC = c;
            let text = '';
            while (
              c < numCols &&
              cellRole[r][c] === 'empty' &&
              (grid[r][c] !== ' ' || (c + 1 < numCols && cellRole[r][c + 1] === 'empty' && grid[r][c + 1] !== ' '))
            ) {
              text += grid[r][c];
              c++;
            }
            freeTexts.push({ r, c: startC, text: text.trim() });
          } else {
            c++;
          }
        }
      }

      return { wires, arrows, junctions, freeTexts };
    }

    /**
     * Renders the parsed AST into a standalone SVG string. selectedBoxIndex is the index of
     * the selected box, or a list of them (a block selection); -1 for exports.
     */
    renderSVG(ast, selectedBoxIndex = -1) {
      const selected = new Set([].concat(selectedBoxIndex));
      const { numRows, numCols, boxes, wires, arrows, junctions, freeTexts, legends } = ast;
      const padX = 28;
      const padY = 28;

      const legendKeys = Object.keys(legends);
      const showLegendCard = legendKeys.length > 0 && (this.legendMode === 'both' || this.legendMode === 'card');
      const legendRowsCount = showLegendCard ? Math.ceil(legendKeys.length / 2) : 0;
      const legendHeight = showLegendCard ? 54 + legendRowsCount * 28 : 0;

      const contentW = Math.max(numCols * this.cellW, 320);
      const contentH = Math.max(numRows * this.cellH, 160);
      const svgW = contentW + padX * 2;
      const svgH = contentH + padY * 2 + legendHeight;

      const bgFill = this.lightCanvas ? '#ffffff' : '#0f172a';
      const wireStroke = this.lightCanvas ? '#1e293b' : '#e2e8f0';
      const defaultBoxFill = this.lightCanvas ? '#f8fafc' : '#1e293b';
      const defaultBoxStroke = this.lightCanvas ? '#334155' : '#94a3b8';
      const defaultTextFill = this.lightCanvas ? '#0f172a' : '#f8fafc';
      const freeTextFill = this.lightCanvas ? '#475569' : '#cbd5e1';
      const esc = (s) => this.escapeXml(String(s));

      let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" style="font-family: 'Inter', system-ui, sans-serif;">`;
      svg += `<defs>
          <filter id="ditaa-shadow" x="-10%" y="-10%" width="130%" height="130%">
            <feDropShadow dx="2" dy="3" stdDeviation="2.5" flood-color="#0f172a" flood-opacity="${this.lightCanvas ? '0.14' : '0.45'}" />
          </filter>
        </defs>`;
      svg += `<rect width="100%" height="100%" fill="${bgFill}" />`;
      svg += `<g transform="translate(${padX}, ${padY})">`;

      if (this.showGrid) {
        svg += `<g stroke="${this.lightCanvas ? '#e2e8f0' : '#1e293b'}" stroke-width="0.75">`;
        for (let r = 0; r <= numRows; r++) svg += `<line x1="0" y1="${r * this.cellH}" x2="${contentW}" y2="${r * this.cellH}" />`;
        for (let c = 0; c <= numCols; c++) svg += `<line x1="${c * this.cellW}" y1="0" x2="${c * this.cellW}" y2="${contentH}" />`;
        svg += `</g>`;
      }

      // 1. Boxes — containers (largest) first so nested boxes paint on top of them.
      const area = (b) => (b.r2 - b.r1) * (b.c2 - b.c1);
      const order = boxes.map((_, i) => i).sort((a, b) => area(boxes[b]) - area(boxes[a]));

      for (const bIdx of order) {
        const box = boxes[bIdx];
        const isSelected = selected.has(bIdx);
        const x = (box.c1 + 0.5) * this.cellW;
        const y = (box.r1 + 0.5) * this.cellH;
        const w = (box.c2 - box.c1) * this.cellW;
        const h = (box.r2 - box.r1) * this.cellH;

        const palette = box.colorKey && COLOR_MAP[box.colorKey]
          ? COLOR_MAP[box.colorKey]
          : box.customHex
            ? { fill: box.customHex, stroke: defaultBoxStroke, text: textColorFor(box.customHex), badge: '#e2e8f0' }
            : { fill: defaultBoxFill, stroke: defaultBoxStroke, text: defaultTextFill, badge: '#e2e8f0' };

        const filterAttr = this.showShadows ? ` filter="url(#ditaa-shadow)"` : '';
        const dashAttr = box.dashedBorder ? ` stroke-dasharray="5,4"` : '';
        const common = `fill="${palette.fill}" stroke="${palette.stroke}" stroke-width="2"${dashAttr}`;

        svg += `<g class="ditaa-box" style="cursor:pointer" data-box-index="${bIdx}" data-shape="${box.shape}">`;
        if (isSelected) {
          svg += `<rect x="${x - 4}" y="${y - 4}" width="${w + 8}" height="${h + 8}" rx="${box.rounded ? 12 : 5}" fill="none" stroke="#6366f1" stroke-width="2.5" stroke-dasharray="4,2" />`;
        }

        if (box.shape === 'storage') {
          const ry = Math.min(10, Math.max(6, h * 0.15));
          const bodyPath = `M ${x} ${y + ry} L ${x} ${y + h - ry} A ${w / 2} ${ry} 0 0 0 ${x + w} ${y + h - ry} L ${x + w} ${y + ry} Z`;
          svg += `<path d="${bodyPath}" ${common}${filterAttr} />`;
          svg += `<ellipse cx="${x + w / 2}" cy="${y + ry}" rx="${w / 2}" ry="${ry}" ${common} />`;
        } else if (box.shape === 'document') {
          const waveAmp = Math.min(8, h * 0.14);
          const docPath = `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h - waveAmp} Q ${x + w * 0.75} ${y + h - waveAmp * 2.4} ${x + w / 2} ${y + h - waveAmp} T ${x} ${y + h - waveAmp} Z`;
          svg += `<path d="${docPath}" ${common}${filterAttr} />`;
        } else if (box.shape === 'io') {
          const slant = Math.min(14, w * 0.12);
          svg += `<path d="M ${x + slant} ${y} L ${x + w} ${y} L ${x + w - slant} ${y + h} L ${x} ${y + h} Z" ${common}${filterAttr} />`;
        } else if (box.shape === 'manual') {
          const inset = Math.min(14, w * 0.12);
          svg += `<path d="M ${x} ${y} L ${x + w} ${y} L ${x + w - inset} ${y + h} L ${x + inset} ${y + h} Z" ${common}${filterAttr} />`;
        } else if (box.shape === 'trapezoid') {
          const inset = Math.min(14, w * 0.12);
          svg += `<path d="M ${x + inset} ${y} L ${x + w - inset} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z" ${common}${filterAttr} />`;
        } else if (box.shape === 'choice') {
          // Conditional diamond: vertices at the centres of the four walls (the ASCII '+' ports)
          svg += `<polygon points="${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}" ${common} stroke-linejoin="round"${filterAttr} />`;
        } else if (box.shape === 'ellipse') {
          svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" ry="${h / 2}" ${common}${filterAttr} />`;
        } else {
          const rx = box.rounded ? 9 : box.soft ? 5 : 2;
          svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" ry="${rx}" ${common}${filterAttr} />`;
        }

        const cx = x + w / 2;
        const cy = y + h / 2;

        if (box.macroKey && this.legendMode !== 'off') {
          if (this.legendMode === 'inline' || this.legendMode === 'both') {
            const badgeW = Math.max(18, box.macroKey.length * 8 + 8);
            svg += `<g class="ditaa-badge"><rect x="${x + 4}" y="${y + 4}" width="${badgeW}" height="14" rx="4" fill="${palette.stroke}" />`;
            svg += `<text x="${x + 4 + badgeW / 2}" y="${y + 13.5}" text-anchor="middle" fill="#ffffff" font-family="JetBrains Mono, monospace" font-size="9" font-weight="700">${esc(box.macroKey)}</text></g>`;

            const words = box.macroExpanded.split(/\s+/);
            let displayLines = [box.macroExpanded];
            if (box.macroExpanded.length > 10 && words.length >= 2) {
              const mid = Math.ceil(words.length / 2);
              displayLines = [words.slice(0, mid).join(' '), words.slice(mid).join(' ')];
            }
            const maxLen = Math.max(...displayLines.map((l) => l.length));
            const fontSize = Math.min(12, Math.max(8.5, Math.floor((w - 10) / (maxLen * 0.58))));
            const lineSpacing = fontSize + 3;
            const startY = cy - ((displayLines.length - 1) * lineSpacing) / 2 + 4;
            displayLines.forEach((dl, idx) => {
              svg += `<text x="${cx}" y="${startY + idx * lineSpacing}" text-anchor="middle" fill="${palette.text}" font-size="${fontSize}" font-weight="600">${esc(dl)}</text>`;
            });
          } else {
            svg += `<text x="${cx}" y="${cy + 4}" text-anchor="middle" fill="${palette.text}" font-family="JetBrains Mono, monospace" font-size="13" font-weight="700">[${esc(box.macroKey)}]</text>`;
          }
        } else if (box.lines.length > 0) {
          // A diamond's usable width is about half its bounding box: shrink text to fit.
          let fontSize = 13;
          if (box.shape === 'choice') {
            const maxLen = Math.max(...box.lines.map((l) => l.length));
            fontSize = Math.max(9, Math.min(13, (w * 0.55) / (maxLen * 0.6)));
          }
          const lineSpacing = Math.round(fontSize * 1.25);
          const startY = cy - ((box.lines.length - 1) * lineSpacing) / 2 + fontSize * 0.35;
          const [tx, anchor] = box.alignLeft && box.shape !== 'choice' ? [x + this.cellW, 'start'] : [cx, 'middle'];
          box.lines.forEach((line, idx) => {
            svg += `<text x="${tx}" y="${startY + idx * lineSpacing}" text-anchor="${anchor}" fill="${palette.text}" font-size="${+fontSize.toFixed(1)}" font-weight="600">${esc(line)}</text>`;
          });
        }
        svg += `</g>`;
      }

      // 2. Wires (after boxes so wires inside container boxes stay visible)
      svg += `<g stroke="${wireStroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none">`;
      for (const w of wires) {
        const dashAttr = w.dashed ? ` stroke-dasharray="5,4"` : '';
        svg += `<line x1="${w.x1}" y1="${w.y1}" x2="${w.x2}" y2="${w.y2}"${dashAttr} />`;
      }
      svg += `</g>`;

      // 3. Junction bullets (*)
      for (const j of junctions) {
        svg += `<circle cx="${(j.c + 0.5) * this.cellW}" cy="${(j.r + 0.5) * this.cellH}" r="4" fill="${wireStroke}" />`;
      }

      // 4. Arrowheads (<, >, ^, v), standard and inline-on-border
      for (const a of arrows) {
        const ax = (a.c + 0.5) * this.cellW;
        const ay = (a.r + 0.5) * this.cellH;
        let pts = '';
        if (a.dir === '>') {
          const tipX = a.tipX ?? (a.inline ? ax : a.touchesBox ? ax + this.cellW - 1 : ax + 4);
          pts = `${tipX},${ay} ${tipX - 9},${ay - 4.5} ${tipX - 9},${ay + 4.5}`;
        } else if (a.dir === '<') {
          const tipX = a.tipX ?? (a.inline ? ax : a.touchesBox ? ax - this.cellW + 1 : ax - 4);
          pts = `${tipX},${ay} ${tipX + 9},${ay - 4.5} ${tipX + 9},${ay + 4.5}`;
        } else if (a.dir === '^') {
          const tipY = a.tipY ?? (a.inline ? ay : a.touchesBox ? ay - this.cellH + 1 : ay - 5);
          pts = `${ax},${tipY} ${ax - 4.5},${tipY + 9.5} ${ax + 4.5},${tipY + 9.5}`;
        } else if (a.dir === 'v') {
          const tipY = a.tipY ?? (a.inline ? ay : a.touchesBox ? ay + this.cellH - 1 : ay + 5);
          pts = `${ax},${tipY} ${ax - 4.5},${tipY - 9.5} ${ax + 4.5},${tipY - 9.5}`;
        }
        svg += `<polygon points="${pts}" fill="${a.inline ? '#10b981' : wireStroke}" />`;
      }

      // 5. Free text labels
      for (const ft of freeTexts) {
        svg += `<text x="${ft.c * this.cellW}" y="${(ft.r + 0.72) * this.cellH}" fill="${freeTextFill}" font-family="JetBrains Mono, monospace" font-size="11.5" font-weight="500">${esc(ft.text)}</text>`;
      }

      // 6. Legend card
      if (showLegendCard) {
        const cardY = contentH + 16;
        const cardH = legendHeight - 16;
        const cardFill = this.lightCanvas ? '#f1f5f9' : '#1e293b';
        const cardBorder = this.lightCanvas ? '#cbd5e1' : '#334155';
        const keyW = Math.max(26, Math.max(...legendKeys.map((k) => k.length)) * 7 + 10);

        svg += `<g class="ditaa-legend" transform="translate(0, ${cardY})">`;
        svg += `<rect x="0" y="0" width="${contentW}" height="${cardH}" rx="8" fill="${cardFill}" stroke="${cardBorder}" stroke-width="1.5" />`;
        svg += `<text x="14" y="20" fill="${defaultTextFill}" font-size="11" font-weight="700" letter-spacing="0.04em">DIAGRAM LEGEND MACROS</text>`;
        const colWidth = Math.floor((contentW - 28) / 2);
        legendKeys.forEach((k, idx) => {
          const lx = 14 + (idx % 2) * colWidth;
          const ly = 32 + Math.floor(idx / 2) * 26;
          svg += `<g class="ditaa-legend-item" data-key="${esc(k)}" data-value="${esc(legends[k])}">`;
          svg += `<rect x="${lx}" y="${ly}" width="${keyW}" height="18" rx="4" fill="#4f46e5" />`;
          svg += `<text x="${lx + keyW / 2}" y="${ly + 12.5}" text-anchor="middle" fill="#ffffff" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="700">${esc(k)}</text>`;
          svg += `<text x="${lx + keyW + 8}" y="${ly + 13}" fill="${defaultTextFill}" font-size="12" font-weight="500">${esc(legends[k])}</text></g>`;
        });
        svg += `</g>`;
      }

      svg += `</g></svg>`;
      return svg;
    }

    /**
     * Converts enhanced ditaa (inline arrows sitting on box borders, e.g. +---^---+)
     * into strict legacy ditaa that the Java renderer accepts:
     *  - the border cell is healed back to '+' / '|';
     *  - the arrowhead moves onto the adjacent straight wire cell; only when that cell
     *    is a corner is a spacer row inserted (copying vertical lines so nothing tears).
     */
    static exportStrictLegacyDitaa(rawText) {
      const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
      const rows = lines.map((l) => l.split(''));
      const skip = lines.map((l) => DitaaParser.isLegendOrCommentLine(l));
      const at = (r, c) => (r >= 0 && r < rows.length && !skip[r] && c >= 0 && c < rows[r].length ? rows[r][c] : ' ');
      const H = (ch) => ch === '-' || ch === '=' || ch === '+';
      const V = (ch) => ch === '|' || ch === ':' || ch === '+';

      let healedArrowsCount = 0;
      let droppedArrowsCount = 0;
      const spacers = new Map(); // insert-after row index -> [{c, ch}]
      const addSpacer = (afterRow, c, ch) => {
        if (!spacers.has(afterRow)) spacers.set(afterRow, []);
        spacers.get(afterRow).push({ c, ch });
      };

      for (let r = 0; r < rows.length; r++) {
        if (skip[r]) continue;
        for (let c = 0; c < rows[r].length; c++) {
          const ch = rows[r][c];

          // ^ / v on a horizontal border (incl. corners), wire above or below
          if ((ch === '^' || ch === 'v') && (H(at(r, c - 1)) || H(at(r, c + 1))) && (V(at(r - 1, c)) || V(at(r + 1, c)))) {
            const below = at(r + 1, c), above = at(r - 1, c);
            const side = ch === '^'
              ? (V(below) ? 1 : -1)
              : (V(above) ? -1 : 1);
            rows[r][c] = '+';
            const nr = r + side;
            const nch = at(nr, c);
            if (nch === '|' || nch === ':') {
              rows[nr][c] = ch;
            } else {
              addSpacer(side === 1 ? r : r - 1, c, ch);
            }
            healedArrowsCount++;
            continue;
          }

          // < / > on a vertical border, wire to the left or right
          if ((ch === '<' || ch === '>') && V(at(r - 1, c)) && V(at(r + 1, c)) && (H(at(r, c - 1)) || H(at(r, c + 1)))) {
            const left = at(r, c - 1), right = at(r, c + 1);
            const straight = (x) => x === '-' || x === '=';
            const side = ch === '>'
              ? (straight(left) ? -1 : straight(right) ? 1 : 0)
              : (straight(right) ? 1 : straight(left) ? -1 : 0);
            if (side === 0) {
              rows[r][c] = '+';
              droppedArrowsCount++;
            } else {
              rows[r][c] = '|';
              rows[r][c + side] = ch;
              healedArrowsCount++;
            }
          }
        }
      }

      const out = rows.map((r) => r.join(''));
      // Insert spacer rows bottom-up so earlier indices stay valid.
      const afterRows = [...spacers.keys()].sort((a, b) => b - a);
      for (const k of afterRows) {
        const width = Math.max(out[k] ? out[k].length : 0, out[k + 1] ? out[k + 1].length : 0);
        const sp = Array(width).fill(' ');
        for (let c = 0; c < width; c++) {
          const a = at(k, c), b = at(k + 1, c);
          if (vLineCh(a) && vLineCh(b)) sp[c] = a === ':' || b === ':' ? ':' : '|';
        }
        for (const { c, ch } of spacers.get(k)) sp[c] = ch;
        out.splice(k + 1, 0, sp.join('').replace(/\s+$/, ''));
      }

      const fixed = DitaaParser.plainDitaaFixups(out.join('\n'));
      return {
        sanitizedText: fixed.text,
        healedArrowsCount,
        insertedRowsCount: afterRows.length + fixed.insertedRows,
        droppedArrowsCount,
        dashesFixed: fixed.dashes,
        shaftsAdded: fixed.shafts,
        tagsConverted: fixed.tags,
        colorsConverted: fixed.colors,
        macrosExpanded: fixed.macros,
        textSwapped: fixed.swapped,
        notes: fixed.notes
      };
    }

    /**
     * Export for ditaa 0.9 (the 2009 DITAA.JAR). Everything the plain export does, plus:
     *  - colors: in 0.9 a color tag fills every box that encloses it, in reading order, so the
     *    last tag inside a box wins (an untagged container takes its last child's color). Each
     *    box's own tag is moved to a row below all of its children (a row is added when there's
     *    no room), and an untagged container with tagged boxes inside gets cFFF there, so every
     *    box shows the color the preview shows;
     *  - notes for what 0.9 draws differently: special shapes inside another box draw as plain
     *    boxes, lines through a box wall get gaps (nested boxes only connect to their siblings),
     *    boxes need a blank row or column between them.
     */
    static exportDitaa09(rawText) {
      const base = DitaaParser.exportStrictLegacyDitaa(rawText);
      let lines = base.sanitizedText.split('\n');
      const notes = [];
      const COLOR_TOKEN = /\bc(?:BLU|GRE|YEL|RED|PNK|BLK)\b|\bc[0-9A-F]{3}\b/g;
      const parser = new DitaaParser();
      const area = (b) => (b.r2 - b.r1) * (b.c2 - b.c1);
      const inside = (b, r, c) => r > b.r1 && r < b.r2 && c > b.c1 && c < b.c2;
      const within = (o, b) => o !== b && o.r1 >= b.r1 && o.r2 <= b.r2 && o.c1 >= b.c1 && o.c2 <= b.c2;
      const get = (r, c) => (lines[r] || '')[c] || ' ';
      const set = (r, c, ch) => { const l = (lines[r] || '').padEnd(c + 1); lines[r] = l.slice(0, c) + ch + l.slice(c + 1); };
      const free = (r, c, len) => { for (let k = -1; k <= len; k++) if (get(r, c + k) !== ' ') return false; return true; };
      let moved = 0, whites = 0, rowsAdded = 0;
      const stuck = new Set();
      for (let guard = 0; guard < 400; guard++) {
        const ast = parser.parse(lines.join('\n'));
        const boxes = ast.boxes.slice().sort((p, q) => area(p) - area(q));
        const owner = (r, c) => boxes.find((b) => inside(b, r, c));
        const tokens = [];
        lines.forEach((line, r) => {
          if (DitaaParser.isLegendOrCommentLine(line)) return;
          for (const m of line.matchAll(COLOR_TOKEN)) {
            const role = (ast.cellRole[r] && ast.cellRole[r][m.index]) || 'empty';
            if (role !== 'empty' && role !== 'box-interior') continue;
            const b = owner(r, m.index);
            if (b) tokens.push({ r, c: m.index, tok: m[0], owner: b });
          }
        });
        // (tokens are in reading order: top to bottom, left to right)
        const fix = boxes.find((b) => {
          if (stuck.has(`${b.r1},${b.c1}`)) return false;
          const own = tokens.filter((t) => t.owner === b);
          const wanted = own.length ? own[own.length - 1].tok : null;
          const all = tokens.filter((t) => inside(b, t.r, t.c));
          const got = all.length ? all[all.length - 1].tok : null;
          return wanted !== got;
        });
        if (!fix) break;
        const own = tokens.filter((t) => t.owner === fix);
        const tag = own.length ? own[own.length - 1].tok : 'cFFF';
        for (const t of own) for (let k = 0; k < t.tok.length; k++) set(t.r, t.c + k, ' ');
        const kids = boxes.filter((o) => within(o, fix));
        const others = tokens.filter((t) => t.owner !== fix && inside(fix, t.r, t.c));
        const minRow = Math.max(fix.r1, ...kids.map((k) => k.r2), ...others.map((t) => t.r)) + 1;
        const spot = (r) => {
          for (let c = fix.c1 + 2; c + tag.length < fix.c2; c++) if (free(r, c, tag.length)) return c;
          return -1;
        };
        let at = null;
        for (let r = fix.r2 - 1; r >= minRow && !at; r--) { const c = spot(r); if (c >= 0) at = { r, c }; }
        if (!at) {
          Grid2DEditor.insertContinuingRow(lines, fix.r2);
          rowsAdded++;
          const c = spot(fix.r2);
          if (c >= 0) at = { r: fix.r2, c };
        }
        if (!at) { // (only when the box is too narrow for the tag)
          stuck.add(`${fix.r1},${fix.c1}`);
          notes.push(`a box at row ${fix.r1 + 1} is too narrow for its color tag to go below its children; ditaa 0.9 may color it like its last child`);
          continue;
        }
        [...tag].forEach((ch, k) => set(at.r, at.c + k, ch));
        if (own.length) moved++; else whites++;
      }
      // what 0.9 draws differently
      const ast = parser.parse(lines.join('\n'));
      const boxes = ast.boxes;
      const parentOf = (b) => boxes.filter((o) => within(b, o)).sort((p, q) => area(p) - area(q))[0];
      const nestedShapes = boxes.filter((b) => b.shape !== 'rect' && parentOf(b));
      if (nestedShapes.length) notes.push(`${nestedShapes.length} special shape(s) ({s} {d} {io} {c} {mo} {tr} {o}) inside another box draw as plain boxes in ditaa 0.9 (they work at the top level)`);
      const H = (ch) => '-=<>+*'.includes(ch) && ch !== ' ';
      const V = (ch) => '|:^v+*'.includes(ch) && ch !== ' ';
      let crossings = 0;
      for (const b of boxes) {
        for (let r = b.r1 + 1; r < b.r2; r++) for (const c of [b.c1, b.c2]) if (H(get(r, c - 1)) && H(get(r, c + 1))) crossings++;
        for (let c = b.c1 + 1; c < b.c2; c++) for (const r of [b.r1, b.r2]) if (V(get(r - 1, c)) && V(get(r + 1, c))) crossings++;
      }
      if (crossings) notes.push(`${crossings} line(s) run through a box wall: ditaa 0.9 draws them as line, gap, wall, gap, line (nested boxes only connect to their siblings; route around the box instead)`);
      let close = 0;
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], b = boxes[j];
          const [o, n] = within(a, b) ? [b, a] : within(b, a) ? [a, b] : [null, null];
          if (o) {
            if (n.r1 - o.r1 < 2 || o.r2 - n.r2 < 2 || n.c1 - o.c1 < 2 || o.c2 - n.c2 < 2) close++;
          } else if (a.r1 <= b.r2 + 1 && b.r1 <= a.r2 + 1 && a.c1 <= b.c2 + 1 && b.c1 <= a.c2 + 1) close++;
        }
      }
      if (close) notes.push(`${close} pair(s) of boxes touch, overlap or have no blank row/column between them: ditaa 0.9 needs a gap (boxes sharing a wall get an extra box for that edge)`);
      notes.push('ditaa 0.9 rounds every corner a little, left-aligns text, and draws a + on a line the same as the line');
      return {
        ...base,
        sanitizedText: lines.map((l) => l.replace(/\s+$/, '')).join('\n'),
        insertedRowsCount: base.insertedRowsCount + rowsAdded,
        colorsMoved: moved,
        whitesAdded: whites,
        notes: [...base.notes, ...notes]
      };
    }

    /**
     * Makes the editor's extensions plain ditaa (0.9 to 0.11 read the same way); what's plain
     * ditaa already is left as it is.
     *  - spaced dashes (= = = >) get their gaps filled with '-' (on their own, the '=' cells
     *    would draw nothing);
     *  - a 'v' without '|' or ':' right above it gets one (a line is made for it), since ditaa
     *    only reads it as an arrowhead then ('>', '<' and '^' need nothing);
     *  - {*} in a box becomes a '=' (or ':') in its wall; c#RRGGBB becomes the nearest cRGB;
     *  - a legend macro box [D] shows its full text when that fits in the box;
     *  - in text, characters ditaa would draw (- = | : < > ^ *) get a look-alike it prints.
     * Anything that can't be carried over, and every look-alike swap, is listed in `notes`.
     */
    static plainDitaaFixups(rawText) {
      const lenient = new DitaaParser({ extensions: true });
      let lines = rawText.replace(/\r\n?/g, '\n').split('\n');
      let ast = lenient.parse(lines.join('\n'));
      const role = (r, c) => (ast.cellRole[r] && ast.cellRole[r][c]) || 'empty';
      const set = (r, c, ch) => { const l = lines[r].padEnd(c + 1); lines[r] = l.slice(0, c) + ch + l.slice(c + 1); };
      const get = (r, c) => (lines[r] || '')[c] || ' ';
      const notes = [];
      let dashes = 0, tags = 0, colors = 0, macros = 0;
      // spaced dashes: fill the gaps
      for (let r = 0; r < lines.length; r++) {
        for (let c = 0; c < lines[r].length; c++) if (get(r, c) === ' ' && role(r, c) === 'wire-h') { set(r, c, '-'); dashes++; }
      }
      // box markup that only this editor reads
      const legends = ast.legends || {};
      const expanded = new Set(), kept = new Set();
      const area = (b) => (b.r2 - b.r1) * (b.c2 - b.c1);
      // a tag belongs to the innermost box it is written in
      const owner = (r, c) => ast.boxes.filter((k) => r > k.r1 && r < k.r2 && c > k.c1 && c < k.c2).sort((p, q) => area(p) - area(q))[0];
      for (const b of ast.boxes.slice().sort((p, q) => area(p) - area(q))) {
        for (let r = b.r1 + 1; r < b.r2; r++) {
          const inner = (lines[r] || '').slice(b.c1 + 1, b.c2);
          // {*}: a dashed wall instead
          if (/\{\*\}/.test(inner) && owner(r, b.c1 + 1 + inner.indexOf('{*}')) === b) {
            const c = b.c1 + 1 + inner.indexOf('{*}');
            for (let k = 0; k < 3; k++) set(r, c + k, ' ');
            const top = [...Array(b.c2 - b.c1 - 1).keys()].map((k) => b.c1 + 1 + k).find((cc) => get(b.r1, cc) === '-');
            if (top !== undefined) set(b.r1, top, '=');
            else {
              const side = [...Array(b.r2 - b.r1 - 1).keys()].map((k) => b.r1 + 1 + k).find((rr) => get(rr, b.c1) === '|');
              if (side !== undefined) set(side, b.c1, ':');
            }
            tags++;
          }
          // c#RRGGBB: the nearest ditaa cRGB (ditaa has no six-digit colors)
          // (the same token boundaries as the parser's: "abc#FF0000" is a label, not a color)
          const hex = (lines[r] || '').slice(b.c1 + 1, b.c2).match(/\bc#([0-9a-fA-F]{6})\b/);
          if (hex && owner(r, b.c1 + 1 + hex.index) === b) {
            const c = b.c1 + 1 + hex.index;
            const rgb = [0, 2, 4].map((k) => Math.round(parseInt(hex[1].slice(k, k + 2), 16) / 17).toString(16).toUpperCase()).join('');
            const rep = ('c' + rgb).padEnd(hex[0].length);
            [...rep].forEach((ch, k) => set(r, c + k, ch));
            colors++;
          }
        }
        // a legend macro: its text in the box when it fits, else the key stays (with its legend line)
        if (b.macroKey && legends[b.macroKey] !== undefined) {
          const full = legends[b.macroKey];
          for (let r = b.r1 + 1; r < b.r2; r++) {
            const inner = (lines[r] || '').slice(b.c1 + 1, b.c2);
            const at = inner.indexOf(`[${b.macroKey}]`);
            if (at < 0) continue;
            // (a function, so '$' sequences in the legend text are used as they are)
            const rest = inner.slice(at).replace(`[${b.macroKey}]`, () => full);
            if (inner.slice(0, at).length + rest.replace(/\s+$/, '').length <= b.c2 - b.c1 - 1) {
              const text = (inner.slice(0, at) + rest).padEnd(b.c2 - b.c1 - 1).slice(0, b.c2 - b.c1 - 1);
              text.split('').forEach((ch, k) => set(r, b.c1 + 1 + k, ch)); // (UTF-16 units, as cells are counted)
              macros++;
              expanded.add(b.macroKey);
            } else {
              kept.add(b.macroKey);
              notes.push(`[${b.macroKey}] stays as it is: "${full}" doesn't fit in its box (make the box wider to show it)`);
            }
            break;
          }
        }
      }
      // a legend line whose boxes all show their text now isn't needed (ditaa would print it)
      const legendKey = (l) => { const m = l.match(/^\s*#\s*\[([^\]]+)\]\s*=/); return m && m[1]; };
      lines = lines.filter((l) => { const k = legendKey(l); return !(k && expanded.has(k) && !kept.has(k)); });
      while (lines.length > 1 && lines[lines.length - 1].trim() === '') lines.pop();
      if (lines.some((l) => legendKey(l))) notes.push('the legend lines (# [X] = ...) are shown as plain text by ditaa');
      // a 'v' needs '|' or ':' above it
      let shafts = 0, insertedRows = 0;
      for (let guard = 0; guard < 500; guard++) {
        ast = lenient.parse(lines.join('\n'));
        const bare = ast.arrows.find((a) => !a.inline && a.dir === 'v' && get(a.r - 1, a.c) !== '|' && get(a.r - 1, a.c) !== ':');
        if (!bare) break;
        Grid2DEditor.insertContinuingRow(lines, bare.r);
        set(bare.r, bare.c, '|');
        insertedRows++;
        shafts++;
      }
      // Text: what the preview shows as text, ditaa would partly draw ('-' '=' '|' ':' are always
      // line, '<' '>' '^' always arrowheads, '*' a marker). Those characters get a look-alike
      // that ditaa prints (one character each, so nothing moves).
      const LOOK = { '-': '\u2010', '=': '\u2550', '|': '\u2502', ':': '\u2236', '<': '\u2039', '>': '\u203A', '^': '\u02C6', '*': '\u2217' };
      let swapped = 0;
      const shown = new DitaaParser().parse(lines.join('\n'));
      lines = lines.map((line, r) => {
        if (DitaaParser.isLegendOrCommentLine(line)) { // ditaa prints these lines as text too
          return line.split('').map((ch) => (LOOK[ch] && line.trim().startsWith('#') ? (swapped++, LOOK[ch]) : ch)).join('');
        }
        const roles = shown.cellRole[r] || [];
        // (by UTF-16 offset, as the parser counts cells: an emoji takes two)
        let out = '';
        for (let c = 0; c < line.length; c++) {
          const ch = line[c], ro = roles[c] || 'empty';
          if (LOOK[ch] && (ro === 'empty' || ro === 'box-interior')) { swapped++; out += LOOK[ch]; } else out += ch;
        }
        return out;
      });
      if (swapped) notes.push(`${swapped} character(s) in text (- = | : < > ^ *) were swapped for look-alikes (‐ ═ │ ∶ ‹ › ˆ ∗) so ditaa prints them instead of drawing them`);
      return { text: lines.map((l) => l.replace(/\s+$/, '')).join('\n'), dashes, shafts, insertedRows, tags, colors, macros, notes, swapped };
    }

    escapeXml(unsafe) {
      return unsafe
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
    }
  }

  /*************************************************************************
   * 2D SPATIAL GRID MANIPULATION ENGINE (STAMP, SHIFT, RESIZE & STRETCH)
   *
   * Every operation returns { text, cursorR, cursorC } on success,
   * { error } when the operation is refused, or null when there is nothing to do.
   *************************************************************************/
  class Grid2DEditor {
    /**
     * Splits text into the diagram grid and the trailing legend block. Only the
     * trailing run of '#'/legend lines is split off, so row N of the grid is line N
     * of the text, matching DitaaParser's row numbering.
     */
    static toGridState(rawText, minRows = 1, minCols = 1) {
      const allLines = rawText.replace(/\r\n?/g, '\n').split('\n');
      let k = allLines.length;
      while (k > 0 && (allLines[k - 1].trim() === '' || DitaaParser.isLegendOrCommentLine(allLines[k - 1]))) k--;
      const diagramLines = allLines.slice(0, k);
      const legendLines = allLines.slice(k);
      while (legendLines.length > 0 && legendLines[0].trim() === '') legendLines.shift();
      while (legendLines.length > 0 && legendLines[legendLines.length - 1].trim() === '') legendLines.pop();

      const rows = Math.max(diagramLines.length, minRows, 1);
      const cols = Math.max(diagramLines.reduce((m, l) => Math.max(m, l.length), 0), minCols, 1);

      const grid = [];
      for (let r = 0; r < rows; r++) {
        const line = diagramLines[r] || '';
        const rowArr = [];
        for (let c = 0; c < cols; c++) rowArr.push(c < line.length ? line[c] : ' ');
        grid.push(rowArr);
      }
      return { grid, rows, cols, legendLines };
    }

    static ensureSize(state, reqRows, reqCols) {
      if (reqCols > state.cols) state.cols = reqCols;
      while (state.rows < reqRows) {
        state.grid.push([]);
        state.rows++;
      }
      for (const row of state.grid) while (row.length < state.cols) row.push(' ');
    }

    static fromGridState(state) {
      const outDiagram = state.grid.map((r) => r.join('').replace(/\s+$/, ''));
      while (outDiagram.length > 0 && outDiagram[outDiagram.length - 1] === '') outDiagram.pop();
      if (state.legendLines.length > 0) {
        return outDiagram.length > 0
          ? outDiagram.join('\n') + '\n\n' + state.legendLines.join('\n')
          : state.legendLines.join('\n');
      }
      return outDiagram.join('\n');
    }

    static getRowColFromIndex(text, index) {
      const lines = text.substring(0, Math.max(0, index)).split('\n');
      return { r: lines.length - 1, c: lines[lines.length - 1].length };
    }

    static getIndexFromRowCol(text, targetR, targetC) {
      const lines = text.split('\n');
      let idx = 0;
      for (let r = 0; r < lines.length; r++) {
        if (r === targetR) return idx + Math.min(targetC, lines[r].length);
        idx += lines[r].length + 1;
      }
      return text.length;
    }

    /** Next free legend macro key M<n> (scans the whole text, so reloads never collide). */
    static nextMacroKey(rawText) {
      let max = 0;
      for (const m of rawText.matchAll(/\[M(\d+)\]/g)) max = Math.max(max, parseInt(m[1], 10));
      return `M${max + 1}`;
    }

    /** A compact legend-macro box whose walls stay aligned for any key length. */
    static macroBoxTemplate(key, colorTag = 'cYEL') {
      const label = `[${key}]`;
      const inner = Math.max(5, label.length + 2, colorTag.length + 1);
      const left = Math.floor((inner - label.length) / 2);
      const wall = '+' + '-'.repeat(inner) + '+';
      return [
        wall,
        '|' + (' '.repeat(left) + label).padEnd(inner) + '|',
        '|' + colorTag.padEnd(inner) + '|',
        wall
      ];
    }

    /**
     * Smart cursor-aware box stamp:
     * - cursor on / just after a '>' arrow tip → box placed so the arrow hits its left wall;
     * - cursor on / just below a 'v' arrow tip → box centred under the arrow.
     */
    static smartStampBox(rawText, cursorR, cursorC, boxTemplateLines, legendEntry = null) {
      const boxH = boxTemplateLines.length;
      const boxW = Math.max(...boxTemplateLines.map((l) => l.length));
      const state = this.toGridState(rawText, cursorR + 1, cursorC + 1);
      const chAt = (r, c) => (r >= 0 && r < state.rows && c >= 0 && c < state.grid[r].length ? state.grid[r][c] : ' ');

      let stampR = cursorR;
      let stampC = cursorC;
      let attached = false;

      for (let offset = 0; offset <= 2; offset++) {
        const checkC = cursorC - offset;
        if (chAt(cursorR, checkC) === '>') {
          stampC = checkC + 1;
          stampR = cursorR - Math.floor(boxH / 2);
          if (stampR < 0) {
            // Not enough room above the arrow to centre the box on it: add blank rows on top
            for (let i = 0; i < -stampR; i++) state.grid.unshift(Array(state.cols).fill(' '));
            state.rows += -stampR;
            stampR = 0;
          }
          attached = true;
          break;
        }
      }
      if (!attached) {
        for (let rOff = 0; rOff <= 1; rOff++) {
          const checkR = cursorR - rOff;
          if (chAt(checkR, cursorC) === 'v') {
            stampR = checkR + 1;
            stampC = Math.max(0, cursorC - Math.floor(boxW / 2));
            break;
          }
        }
      }

      this.ensureSize(state, stampR + boxH, stampC + boxW);
      for (let br = 0; br < boxH; br++) {
        const line = boxTemplateLines[br];
        for (let bc = 0; bc < line.length; bc++) state.grid[stampR + br][stampC + bc] = line[bc];
      }

      if (legendEntry) {
        const exists = state.legendLines.some((l) => {
          const lg = DitaaParser.matchLegendLine(l);
          return lg && lg.key === legendEntry.key;
        });
        if (!exists) state.legendLines.push(`# [${legendEntry.key}] = ${legendEntry.val}`);
      }

      // Cursor on the right border middle of the new box for instant chaining
      return {
        text: this.fromGridState(state),
        cursorR: stampR + Math.floor(boxH / 2),
        cursorC: stampC + boxW - 1
      };
    }

    /** Attaches an arrow to the active box (right wall / bottom wall) or draws it at the cursor. */
    /**
     * The character for cell i of a straight line. A dashed line alternates ('-=-=', '|:|:'):
     * in plain ditaa a line needs '=' (or ':') to be dashed, and a run of nothing but '='
     * (or ':') isn't a line at all.
     */
    static lineChar(horizontal, dashed, i) {
      if (horizontal) return dashed && i % 2 ? '=' : '-';
      return dashed && i % 2 ? ':' : '|';
    }

    static smartStampArrow(rawText, cursorR, cursorC, activeBox, type = 'solid-right') {
      const arrowLen = 7;
      const state = this.toGridState(rawText);

      if (type === 'solid-right' || type === 'dashed-right') {
        const wireChar = (i) => this.lineChar(true, type === 'dashed-right', i);
        if (activeBox) {
          const startR = Math.floor((activeBox.r1 + activeBox.r2) / 2);
          const startC = activeBox.c2;
          this.ensureSize(state, startR + 1, startC + arrowLen + 1);
          state.grid[startR][startC] = '+';
          for (let i = 1; i < arrowLen; i++) state.grid[startR][startC + i] = wireChar(i);
          state.grid[startR][startC + arrowLen] = '>';
          return { text: this.fromGridState(state), cursorR: startR, cursorC: startC + arrowLen + 1 };
        }
        this.ensureSize(state, cursorR + 1, cursorC + arrowLen);
        for (let i = 0; i < arrowLen - 1; i++) state.grid[cursorR][cursorC + i] = wireChar(i);
        state.grid[cursorR][cursorC + arrowLen - 1] = '>';
        return { text: this.fromGridState(state), cursorR, cursorC: cursorC + arrowLen };
      }

      if (type === 'solid-down') {
        if (activeBox) {
          const startR = activeBox.r2;
          const startC = Math.floor((activeBox.c1 + activeBox.c2) / 2);
          this.ensureSize(state, startR + 4, startC + 1);
          state.grid[startR][startC] = '+';
          state.grid[startR + 1][startC] = '|';
          state.grid[startR + 2][startC] = '|';
          state.grid[startR + 3][startC] = 'v';
          return { text: this.fromGridState(state), cursorR: startR + 4, cursorC: startC };
        }
        this.ensureSize(state, cursorR + 3, cursorC + 1);
        state.grid[cursorR][cursorC] = '|';
        state.grid[cursorR + 1][cursorC] = '|';
        state.grid[cursorR + 2][cursorC] = 'v';
        return { text: this.fromGridState(state), cursorR: cursorR + 3, cursorC };
      }
      return null;
    }

    /** Puts an inline '^' in the middle of the box's bottom wall. */
    static addInlineUpArrow(rawText, box) {
      const state = this.toGridState(rawText);
      let midC = Math.floor((box.c1 + box.c2) / 2);
      // Prefer the column where a wire already leaves the bottom wall
      for (let c = box.c1 + 1; c < box.c2; c++) {
        const below = state.grid[box.r2 + 1] ? state.grid[box.r2 + 1][c] : ' ';
        if (below === '|' || below === ':') { midC = c; break; }
      }
      state.grid[box.r2][midC] = '^';
      return { text: this.fromGridState(state), cursorR: box.r2, cursorC: midC };
    }

    /**
     * Toggles a shape/color tag on a box. Adding a color replaces any other color;
     * adding a shape replaces any other shape. Only cells the box itself owns are read or
     * written: boxes nested inside a container keep their own tags. Tags are written into
     * the first owned run of cells (bottom-up) with room; nothing is ever overflowed.
     */
    static toggleTag(rawText, box, tag) {
      const state = this.toGridState(rawText);
      const same = (a, b) => a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2;
      const children = new DitaaParser({ extensions: true }).parse(rawText).boxes.filter(
        (b) => !same(b, box) && b.r1 >= box.r1 && b.r2 <= box.r2 && b.c1 >= box.c1 && b.c2 <= box.c2
      );
      const owned = (r, c) => !children.some((b) => r >= b.r1 && r <= b.r2 && c >= b.c1 && c <= b.c2);

      // Maximal runs of owned interior cells, row by row
      const runs = [];
      for (let r = box.r1 + 1; r < box.r2; r++) {
        let c = box.c1 + 1;
        while (c < box.c2) {
          if (!owned(r, c)) { c++; continue; }
          const c0 = c;
          while (c < box.c2 && owned(r, c)) c++;
          runs.push({ r, c0, len: c - c0 });
        }
      }
      const read = (run) => state.grid[run.r].slice(run.c0, run.c0 + run.len).join('');
      const write = (run, str) => {
        for (let i = 0; i < run.len; i++) state.grid[run.r][run.c0 + i] = str[i] || ' ';
      };
      const blank = (str, re) => str.replace(re, (m) => ' '.repeat(m.length));
      const esc = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

      const tagSrc = esc(tag) + (/^c/.test(tag) ? '\\b' : '');
      if (runs.some((run) => new RegExp(tagSrc).test(read(run)))) {
        runs.forEach((run) => write(run, blank(read(run), new RegExp(tagSrc, 'g'))));
        return { text: this.fromGridState(state), cursorR: box.r1 + 1, cursorC: box.c1 + 1, msg: `Removed ${tag}` };
      }

      const isColor = /^c/.test(tag);
      const conflictRe = isColor
        ? /\bc(?:BLU|GRE|YEL|RED|PNK|BLK)\b|\bc#[0-9a-fA-F]{6}\b|\bc[0-9A-F]{3}\b/g
        : tag === '{*}' ? null : /\{(?:s|d|io|mo|tr|o|c)\}/g;
      // Replacing a tag keeps its position: try the run that held the old tag first.
      let preferred = -1;
      let preferredAt = 0;
      if (conflictRe) {
        runs.forEach((run, i) => {
          const before = read(run);
          const m = before.match(new RegExp(conflictRe.source));
          if (m && preferred === -1) { preferred = i; preferredAt = m.index; }
          write(run, blank(before, conflictRe));
        });
      }
      if (preferred !== -1) {
        const run = runs[preferred];
        const str = read(run);
        if (preferredAt + tag.length <= run.len && str.slice(preferredAt, preferredAt + tag.length).trim() === '') {
          write(run, str.slice(0, preferredAt) + tag + str.slice(preferredAt + tag.length));
          return { text: this.fromGridState(state), cursorR: run.r, cursorC: run.c0 + preferredAt, msg: `Applied ${tag}` };
        }
      }

      const order = runs.map((_, i) => runs.length - 1 - i);
      if (preferred !== -1) order.unshift(preferred);
      for (const i of order) {
        const run = runs[i];
        const body = read(run).replace(/\s+$/, '');
        const candidates = body.trim() === '' ? ['  ' + tag, ' ' + tag, tag] : [body + ' ' + tag];
        const fit = candidates.find((str) => str.length <= run.len);
        if (fit) {
          write(run, fit.padEnd(run.len));
          return { text: this.fromGridState(state), cursorR: run.r, cursorC: run.c0, msg: `Applied ${tag}` };
        }
      }
      return { error: `Box too narrow for ${tag} — widen it first (Alt+Shift+→)` };
    }

    /**
     * Shifts a box by (dr, dc) and stretches/compresses wires attached to its walls.
     */
    static shiftBoxWithElasticWires(rawText, box, dr, dc) {
      // A move is a plain text operation: the user is always right (Undo is there)
      if (!box) return null;
      // Connection points are sticky: lines on the walls the box slides along (its sides when
      // it moves up or down, top and bottom when it moves sideways) follow it. Lines along the
      // move just stretch or shrink (shiftBoxUnchecked does that).
      const before = this.textLines(rawText);
      const get = (y, x) => (y < 0 || x < 0 ? ' ' : (before[y] || '')[x] || ' ');
      const attached = [];
      const vertical = dr !== 0;
      if (vertical) {
        for (let r = box.r1 + 1; r < box.r2; r++) {
          if ('-=<>+*'.includes(get(r, box.c1 - 1)) && get(r, box.c1 - 1) !== ' ') attached.push({ r, c: box.c1 - 1, wall: { r, c: box.c1 } });
          if ('-=<>+*'.includes(get(r, box.c2 + 1)) && get(r, box.c2 + 1) !== ' ') attached.push({ r, c: box.c2 + 1, wall: { r, c: box.c2 } });
        }
      } else {
        for (let c = box.c1 + 1; c < box.c2; c++) {
          if ('|:^vV+*'.includes(get(box.r1 - 1, c)) && get(box.r1 - 1, c) !== ' ') attached.push({ r: box.r1 - 1, c, wall: { r: box.r1, c } });
          if ('|:^vV+*'.includes(get(box.r2 + 1, c)) && get(box.r2 + 1, c) !== ' ') attached.push({ r: box.r2 + 1, c, wall: { r: box.r2, c } });
        }
      }
      // Lines ahead of the move get shorter: never so short that one disappears, or an
      // arrowhead loses its shaft (move the other box, or delete the line, first)
      const lead = dr > 0 ? box.r2 : dr < 0 ? box.r1 : dc > 0 ? box.c2 : box.c1;
      const straightCh = vertical ? '|:' : '-=';
      for (let k = (vertical ? box.c1 : box.r1) + 1; k < (vertical ? box.c2 : box.r2); k++) {
        let y = vertical ? lead + dr : k, x = vertical ? k : lead + dc;
        let n = 0;
        // (an arrowhead right at the wall points into the box: its shaft is beyond it)
        const headFirst = (vertical ? (dr > 0 ? '^' : 'vV') : (dc > 0 ? '<' : '>')).includes(get(y, x)) && get(y, x) !== ' ';
        if (headFirst) { y += dr; x += dc; }
        while (straightCh.includes(get(y, x)) && get(y, x) !== ' ') { n++; y += dr; x += dc; }
        const end = get(y, x);
        const runsIn = headFirst || n > 0 || ((vertical ? '^vV' : '<>').includes(end) && end !== ' ');
        if (runsIn && n < 2) return { error: 'Can’t move closer: the line on that side would get too short (move the other end, or delete the line, first)' };
      }
      // (only real lines: the cell next to the wall is part of a line that runs into it)
      const lines = attached.filter((a) => {
        const t = this.traceLine(rawText, a.r, a.c);
        return t && t.ends.some((e) => e.kind === 'wall' && e.r === a.wall.r && e.c === a.wall.c);
      });
      // other boxes: the box can't go over one (or the wall of the one around it)
      let touches = false;
      {
        const nb0 = { r1: box.r1 + dr, c1: box.c1 + dc, r2: box.r2 + dr, c2: box.c2 + dc };
        const meet = (a, b, m) => a.r1 - m <= b.r2 && b.r1 - m <= a.r2 && a.c1 - m <= b.c2 && b.c1 - m <= a.c2;
        const inside = (a, b) => a.r1 >= b.r1 && a.c1 >= b.c1 && a.r2 <= b.r2 && a.c2 <= b.c2;
        for (const ob of new DitaaParser({ extensions: true }).parse(rawText).boxes) {
          if (inside(ob, box)) continue; // (itself, and the boxes inside it, move with it)
          if (inside(box, ob)) {
            if (!(nb0.r1 > ob.r1 && nb0.c1 > ob.c1 && nb0.r2 < ob.r2 && nb0.c2 < ob.c2)) return { error: 'Can’t move the box there: it would run into the box around it (make that one bigger first)' };
            continue;
          }
          if (meet(box, ob, 0)) continue; // (already sharing a wall: e.g. boxes drawn touching)
          if (meet(nb0, ob, 0)) return { error: 'Can’t move the box there: another box is in the way' };
          if (meet(nb0, ob, 1) && !meet(box, ob, 1)) touches = true;
        }
      }
      // the leading ones first, so each one's new place is clear when it moves
      const ahead = (a) => (dr ? a.r * dr : a.c * dc);
      lines.sort((a, b) => ahead(b) - ahead(a));
      const res = this.shiftBoxUnchecked(rawText, box, dr, dc);
      if (!res || res.error) return res;
      const nb = { r1: box.r1 + dr, c1: box.c1 + dc, r2: box.r2 + dr, c2: box.c2 + dc };
      let text = res.text;
      for (const a of lines) {
        // (the box's wall already has the line's '+' one step on: the line's end goes with it)
        const moved = this.moveLine(text, a.r, a.c, dr, dc, { anchor: { ...a.wall, box: nb } });
        if (!moved.error) { text = moved.text; continue; }
        const rerouted = this.rerouteLine(text, a.r, a.c, { r: a.wall.r + dr, c: a.wall.c + dc });
        if (rerouted && !rerouted.error) { text = rerouted.text; continue; }
        const why = (moved.error || '').replace(/^The line can’t move (there|further|that way)(: )?/, '');
        return { error: `Can’t move the box there: a line on its side can’t follow it${why ? ` (${why})` : ''}: make room, or edit the text` };
      }
      // every line must still end where it did: on the same point of the moved box, the same
      // wall of any other box, or the line it joins. Anything else (a line cut, or left with
      // a loose end) and nothing moves.
      // (and walls that come to touch make a box more: they've joined)
      const count = (x) => new DitaaParser({ extensions: true }).parse(x).boxes.length;
      const joined = count(text) > count(rawText);
      if (joined || this.lineEnds(text, nb) !== this.lineEnds(rawText, box)) {
        return { error: touches || joined ? 'Can’t move the box there: it would touch another box, and their walls would join'
          : 'Can’t move the box there: a line would be cut, left loose or joined to another (move the line first, or edit the text)' };
      }
      return { ...res, text };
    }

    /**
     * Every line in the drawing, by what its two ends are on: a wall (which box, which side;
     * for boxes inside `moved`, the exact point relative to it), a line it joins, or nothing,
     * plus which boxes each network of lines connects. Two drawings with the same result have
     * the same connections, ends at the same places on the moved box.
     */
    static lineEnds(rawText, moved) {
      const P = new DitaaParser({ extensions: true });
      const ast = P.parse(rawText);
      const ctx = { ast, lines: this.textLines(rawText) };
      const inMoved = (b) => b.r1 >= moved.r1 && b.c1 >= moved.c1 && b.r2 <= moved.r2 && b.c2 <= moved.c2;
      const key = (b) => (inMoved(b)
        ? `M${b.r1 - moved.r1},${b.c1 - moved.c1},${b.r2 - moved.r1},${b.c2 - moved.c1}`
        : `B${b.r1},${b.c1},${b.r2},${b.c2}`);
      const endKey = (e) => {
        if (e.kind !== 'wall') return e.kind;
        const b = e.box;
        if (!b) return 'wall';
        const side = e.c === b.c1 ? 'L' : e.c === b.c2 ? 'R' : e.r === b.r1 ? 'T' : 'B';
        return inMoved(b) ? `${key(b)}${side}@${e.r - moved.r1},${e.c - moved.c1}` : `${key(b)}${side}`;
      };
      const seen = new Set();
      const out = [];
      ast.cellRole.forEach((row, r) => (row || []).forEach((ro, c) => {
        if (!ro || !ro.startsWith('wire') || seen.has(`${r},${c}`)) return;
        const t = this.traceLine(rawText, r, c, ctx);
        if (!t) return;
        for (const p of t.cells) seen.add(`${p.r},${p.c}`);
        out.push(t.ends.map(endKey).sort().join(' ~ '));
      }));
      const nets = P.connections(ast).map((ids) => ids.map((i) => key(ast.boxes[i])).sort().join(' ~ '));
      return [...out.sort(), '--', ...nets.sort()].join('\n');
    }

    /**
     * Redraws the line through (r, c) from the wall point `port` (where its end at a moved
     * box now is) to its other end, routed afresh, in the same style (dashed, arrowheads).
     */
    static rerouteLine(rawText, r, c, port) {
      const t = this.traceLine(rawText, r, c);
      if (!t) return null;
      const P = t.cells;
      // which end was at the moved box: the one nearest (r, c)'s side of the line
      const iOurs = P.findIndex((p) => p.r === r && p.c === c) <= P.length / 2 ? 0 : 1;
      const other = t.ends[1 - iOurs];
      const otherCell = other.kind === 'wall' || other.kind === 'join' ? { r: other.r, c: other.c } : iOurs === 0 ? P[P.length - 1] : P[0];
      const HEADS = '<>^vV';
      const headOurs = HEADS.includes((iOurs === 0 ? P[0] : P[P.length - 1]).ch);
      const headOther = HEADS.includes((iOurs === 0 ? P[P.length - 1] : P[0]).ch);
      const dashed = P.some((p) => !p.cross && !p.wall && '=:'.includes(p.ch));
      const del = this.deleteLine(rawText, r, c);
      if (!del || del.error) return null;
      // a free end goes back as a free end; '+' points stay where they are
      const [a, b, arrow] = headOurs && headOther ? [otherCell, port, 'both']
        : headOurs ? [otherCell, port, true]
          : headOther ? [port, otherCell, true]
            : [otherCell, port, false];
      const res = this.connectPorts(del.text, a, b, { dashed, arrow });
      return res && !res.error ? res : null;
    }

    static shiftBoxUnchecked(rawText, box, dr, dc) {
      if (!box) return null;
      if (box.r1 + dr < 0 || box.c1 + dc < 0) return { error: 'Box is already at the edge' };

      const state = this.toGridState(rawText, box.r2 + Math.max(0, dr) + 3, box.c2 + Math.max(0, dc) + 3);
      const { grid } = state;
      const chAt = (r, c) => (r >= 0 && r < state.rows && c >= 0 && c < state.cols ? grid[r][c] : ' ');

      const isHorizWire = (ch) => ch === '-' || ch === '=' || ch === '>' || ch === '<' || ch === '*';
      const isVertWire = (ch) => ch === '|' || ch === ':' || ch === '^' || ch === 'v' || ch === '*';

      const leftAttachments = [];
      const rightAttachments = [];
      for (let r = box.r1; r <= box.r2; r++) {
        const lCh = chAt(r, box.c1 - 1);
        if (isHorizWire(lCh)) leftAttachments.push({ r, arrowOrWire: lCh, filler: lCh === '=' || chAt(r, box.c1 - 2) === '=' ? '=' : '-' });
        const rCh = chAt(r, box.c2 + 1);
        if (isHorizWire(rCh)) rightAttachments.push({ r, arrowOrWire: rCh, filler: rCh === '=' || chAt(r, box.c2 + 2) === '=' ? '=' : '-' });
      }
      const topAttachments = [];
      const botAttachments = [];
      for (let c = box.c1; c <= box.c2; c++) {
        const tCh = chAt(box.r1 - 1, c);
        if (isVertWire(tCh)) topAttachments.push({ c, arrowOrWire: tCh, filler: tCh === ':' || chAt(box.r1 - 2, c) === ':' ? ':' : '|' });
        const bCh = chAt(box.r2 + 1, c);
        if (isVertWire(bCh)) botAttachments.push({ c, arrowOrWire: bCh, filler: bCh === ':' || chAt(box.r2 + 2, c) === ':' ? ':' : '|' });
      }

      // lines in front of the box get one cell shorter: one that was dashed stays dashed
      const front = dc === 1 ? rightAttachments.map((a) => ({ r: a.r, c: box.c2 + 1 }))
        : dc === -1 ? leftAttachments.map((a) => ({ r: a.r, c: box.c1 - 1 }))
          : dr === 1 ? botAttachments.map((a) => ({ r: box.r2 + 1, c: a.c }))
            : dr === -1 ? topAttachments.map((a) => ({ r: box.r1 - 1, c: a.c })) : [];
      const [straight, dash, inHeads] = dr ? ['|:', ':', dr > 0 ? '^' : 'vV'] : ['-=', '=', dc > 0 ? '<' : '>'];
      const runCells = (y, x) => {
        if (inHeads.includes(chAt(y, x))) { y += dr; x += dc; }
        const cells = [];
        for (; chAt(y, x) !== ' ' && straight.includes(chAt(y, x)); y += dr, x += dc) cells.push([y, x]);
        return cells;
      };
      const wasDashed = front.map((p) => runCells(p.r, p.c).some(([y, x]) => chAt(y, x) === dash));

      const boxH = box.r2 - box.r1 + 1;
      const boxW = box.c2 - box.c1 + 1;
      const snapshot = [];
      for (let r = 0; r < boxH; r++) {
        const rowSnap = [];
        for (let c = 0; c < boxW; c++) {
          rowSnap.push(grid[box.r1 + r][box.c1 + c]);
          grid[box.r1 + r][box.c1 + c] = ' ';
        }
        snapshot.push(rowSnap);
      }

      const nr1 = box.r1 + dr, nc1 = box.c1 + dc, nr2 = box.r2 + dr, nc2 = box.c2 + dc;
      for (let r = 0; r < boxH; r++) {
        for (let c = 0; c < boxW; c++) grid[nr1 + r][nc1 + c] = snapshot[r][c];
      }

      if (dc === 1) {
        for (const att of leftAttachments) {
          if (att.arrowOrWire === '>') {
            grid[att.r][box.c1 - 1] = att.filler;
            grid[att.r][box.c1] = '>';
          } else {
            grid[att.r][box.c1] = att.filler;
          }
        }
        for (const att of rightAttachments) {
          if (att.arrowOrWire === '<' && chAt(att.r, nc2 + 2) !== ' ') grid[att.r][nc2 + 1] = '<';
        }
      } else if (dc === -1) {
        for (const att of rightAttachments) {
          if (att.arrowOrWire === '<') {
            grid[att.r][box.c2 + 1] = att.filler;
            grid[att.r][box.c2] = '<';
          } else {
            grid[att.r][box.c2] = att.filler;
          }
        }
        for (const att of leftAttachments) {
          if (att.arrowOrWire === '>' && nc1 - 1 >= 0) grid[att.r][nc1 - 1] = '>';
        }
      } else if (dr === 1) {
        for (const att of topAttachments) {
          if (att.arrowOrWire === 'v') {
            grid[box.r1 - 1][att.c] = att.filler;
            grid[box.r1][att.c] = 'v';
          } else {
            grid[box.r1][att.c] = att.filler;
          }
        }
        for (const att of botAttachments) {
          if (att.arrowOrWire === '^' && chAt(nr2 + 2, att.c) !== ' ') grid[nr2 + 1][att.c] = '^';
        }
      } else if (dr === -1) {
        for (const att of botAttachments) {
          if (att.arrowOrWire === '^') {
            grid[box.r2 + 1][att.c] = att.filler;
            grid[box.r2][att.c] = '^';
          } else {
            grid[box.r2][att.c] = att.filler;
          }
        }
        for (const att of topAttachments) {
          if (att.arrowOrWire === 'v' && nr1 - 1 >= 0) grid[nr1 - 1][att.c] = 'v';
        }
      }
      front.forEach((p, i) => {
        if (!wasDashed[i]) return;
        const run = runCells(p.r + dr, p.c + dc);
        if (run.length && !run.some(([y, x]) => chAt(y, x) === dash)) grid[run[0][0]][run[0][1]] = dash;
      });


      return {
        text: this.fromGridState(state),
        cursorR: Math.floor((nr1 + nr2) / 2),
        cursorC: Math.floor((nc1 + nc2) / 2)
      };
    }

    /**
     * Resizes a box horizontally (dw = ±2) or vertically (dh = ±1). Shrinking is refused
     * when it would delete label text or a wire port on the wall.
     */
    /**
     * A conditional-diamond box: odd width and odd height so the '+' ports at the centre of
     * each wall sit exactly on the diamond's vertices. The {c} tag shares the middle row with
     * the label, so the blank rows above and below can be removed to shrink it to 3 rows.
     *
     *   +-------+-------+
     *   |               |
     *   +  Valid? {c}   +
     *   |               |
     *   +-------+-------+
     */
    static diamondTemplate(label = 'Decision?') {
      const text = `${label} {c}`;
      let inner = Math.max(15, text.length + 4);
      if (inner % 2 === 0) inner++;
      const half = (inner - 1) / 2;
      const wall = '+' + '-'.repeat(half) + '+' + '-'.repeat(half) + '+';
      const left = Math.floor((inner - text.length) / 2);
      const blank = '|' + ' '.repeat(inner) + '|';
      return [wall, blank, '+' + (' '.repeat(left) + text).padEnd(inner) + '+', blank, wall];
    }

    /**
     * Inserts a column before index `at` in rows band.lo..band.hi (every row when no band),
     * like inserting a character on each of those lines: what is to the right moves over,
     * other lines are untouched. Horizontal lines and box walls crossing the column are
     * continued, and an arrowhead touching something keeps touching it. A row where the
     * column would land inside a word or tag gets its blank cell after that word instead.
     * Always returns null (kept for `a || b` error chaining by callers).
     */
    static insertColumnEverywhere(state, at, band = null) {
      const lo = band ? band.lo : 0, hi = band ? band.hi : state.rows - 1;
      for (let r = lo; r <= hi; r++) {
        const row = state.grid[r];
        while (row.length < at) row.push(' ');
        let pos = at;
        while (pos < row.length && isWordPair(row[pos - 1] || ' ', row[pos])) pos++;
        const L = row[pos - 1] || ' ', R = row[pos] || ' ';
        const fill = L === '=' || R === '=' ? '=' : '-';
        let ch = ' ';
        if (pos === at && L === '>' && R !== ' ' && R !== '-' && R !== '=') {
          ch = '>'; // keep "-->|" / "-->+" touching: move the arrowhead, extend the wire behind it
          row[pos - 1] = row[pos - 2] === '=' ? '=' : '-';
        } else if (pos === at && R === '<' && L !== ' ' && L !== '-' && L !== '=') {
          ch = '<';
          row[pos] = (row[pos + 1] || ' ') === '=' ? '=' : '-';
        } else if (lineCh(L) && lineCh(R)) {
          ch = fill;
        }
        row.splice(pos, 0, ch);
      }
      this.normalizeWidth(state);
      return null;
    }

    static normalizeWidth(state) {
      state.cols = Math.max(1, ...state.grid.map((row) => row.length));
      for (const row of state.grid) while (row.length < state.cols) row.push(' ');
    }

    /**
     * Removes column `at` from rows band.lo..band.hi (every row when no band). Returns an
     * error, changing nothing, if that would delete text, a corner or a vertical line, or
     * join two words together.
     */
    static removeColumnEverywhere(state, at, box, band = null) {
      const lo = band ? band.lo : 0, hi = band ? band.hi : state.rows - 1;
      for (let r = lo; r <= hi; r++) {
        const row = state.grid[r];
        const ch = row[at] || ' ';
        const L = row[at - 1] || ' ', R = row[at + 1] || ' ';
        let ok;
        if (box && r >= box.r1 && r <= box.r2 && at > box.c1 && at < box.c2) {
          ok = r === box.r1 || r === box.r2 ? ch === '-' || ch === '=' : ch === ' ';
        } else if (ch === '-' || ch === '=') {
          ok = !isAlnum(L) && !isAlnum(R);
        } else {
          ok = ch === ' ' && !(isWordPair(L, R));
        }
        if (!ok) {
          return { error: `Cannot narrow: ${ch === ' ' ? 'it would join text' : `"${ch}" is in the way`} on line ${r + 1}` };
        }
      }
      for (let r = lo; r <= hi; r++) state.grid[r].splice(at, 1);
      this.normalizeWidth(state);
      return null;
    }

    /**
     * Inserts a full-width row before index `at`, continuing vertical lines (box walls,
     * wires, rounded corners) that cross it, including the walls of boxes nested in a
     * container. Letters that merely look like lines (v . ') inside words are not continued.
     */
    static insertRowEverywhere(state, at) {
      const row = Array(state.cols).fill(' ');
      const above = state.grid[at - 1] || [];
      const below = state.grid[at] || [];
      const cont = (line, c) => {
        const ch = line[c] || ' ';
        if ('|:+*/\\'.includes(ch)) return true;
        return (ch === '^' || ch === 'v' || ch === '.' || ch === "'") &&
          !isAlnum(line[c - 1] || ' ') && !isAlnum(line[c + 1] || ' ');
      };
      for (let c = 0; c < state.cols; c++) {
        if (cont(above, c) && cont(below, c)) row[c] = above[c] === ':' || below[c] === ':' ? ':' : '|';
      }
      state.grid.splice(at, 0, row);
      state.rows++;
    }

    /** True if row `at` can be deleted without losing text, corners or box walls. */
    static canRemoveRow(state, at, box) {
      for (let c = 0; c < state.cols; c++) {
        const ch = state.grid[at][c];
        if (c >= box.c1 && c <= box.c2) {
          const wallCol = c === box.c1 || c === box.c2;
          if (wallCol ? !(ch === '|' || ch === ':') : ch !== ' ') return false;
        } else if (!(ch === ' ' || ch === '|' || ch === ':')) {
          return false;
        }
      }
      return true;
    }

    /**
     * Inserts full-height columns before each original index in `xs`. Any diamond ({c}) that
     * a column runs through gets a mirror column on the other side of its centre, so it grows
     * symmetrically and its centre ports stay on the vertices (in a centred flowchart the
     * whole stack grows evenly around its centre line). Returns all original indices inserted.
     */
    static insertColumns(state, xs, lo = null, hi = null) {
      if (lo === null) {
        const cols = this.balanceForDiamonds(state, xs, 'c');
        cols.slice().sort((a, b) => b - a).forEach((x) => this.insertColumnEverywhere(state, x));
        return cols;
      }
      let cols = [...xs];
      let band = { lo, hi };
      for (let i = 0; i < 20; i++) {
        band = this.columnBand(state, Math.min(...cols), lo, hi);
        const next = this.balanceForDiamonds(state, xs, 'c', band);
        if (next.length === cols.length) { cols = next; break; }
        cols = next;
      }
      cols.slice().sort((a, b) => b - a).forEach((x) => this.insertColumnEverywhere(state, x, band));
      return cols;
    }

    /**
     * Rows that must shift together when columns at/after `x` move on rows lo..hi: starts
     * with lo..hi and grows to cover every box touching those rows that has any cell at or
     * right of x (it moves or stretches as a whole, so it is never torn).
     */
    static columnBand(state, x, lo, hi) {
      const parser = new DitaaParser({ extensions: true });
      const ast = parser.parse(this.fromGridState(state));
      const boxes = ast.boxes;
      const runs = parser.wireRuns(ast);
      const moves = (b) => b.r1 >= lo && b.r2 <= hi && b.c2 >= x; // inside the band, right of x
      let changed = true;
      while (changed) {
        changed = false;
        for (const b of boxes) {
          if (b.r2 < lo || b.r1 > hi || b.c2 < x) continue;
          if (b.r1 < lo) { lo = b.r1; changed = true; }
          if (b.r2 > hi) { hi = b.r2; changed = true; }
        }
        // A wire that only connects boxes which move (and lies right of x) moves with them,
        // rather than being re-joined with jogs: take its rows into the band
        for (const run of runs) {
          if (!run.boxes.length || !run.boxes.every((i) => moves(boxes[i]))) continue;
          if (run.cells.some(([, c]) => c < x)) continue;
          const rMin = Math.min(...run.cells.map(([r]) => r)), rMax = Math.max(...run.cells.map(([r]) => r));
          if (rMin < lo) { lo = rMin; changed = true; }
          if (rMax > hi) { hi = rMax; changed = true; }
        }
      }
      return { lo, hi };
    }

    /**
     * Grows a diamond by one column on each side of its centre within its band of rows,
     * keeping the centre (and so the top/bottom ports and the wires on them) where it is:
     * a blank or plain-wire column left of it is taken out (a lead-in wire gets one
     * character shorter) to let the left wall move out. Without such a column it grows to
     * the right instead (its centre moves by one). Returns how far the caret inside it moves.
     */
    static growDiamondH(state, box) {
      let band = this.columnBand(state, box.c1, box.r1, box.r2);
      for (let p = box.c1 - 1; p >= 0; p--) {
        band = this.columnBand(state, p, box.r1, box.r2);
        let ok = true;
        for (let r = band.lo; r <= band.hi && ok; r++) {
          const row = state.grid[r];
          const ch = row[p] || ' ', L = row[p - 1] || ' ', R = row[p + 1] || ' ';
          if (ch === '-' || ch === '=') ok = !isAlnum(L) && !isAlnum(R); // shortens a wire
          else ok = ch === ' ' && !isWordPair(L, R);
        }
        if (!ok) continue;
        if (this.removeColumnEverywhere(state, p, box, band)) continue;
        this.insertColumnEverywhere(state, box.c1, band); // just inside the (moved) left wall
        this.insertColumnEverywhere(state, box.c2, band); // just inside the right wall
        return 0;
      }
      this.insertColumns(state, [box.c1 + 1, box.c2], box.r1, box.r2);
      return 1;
    }

    /**
     * Makes k blank rows below row y-1, like pressing Enter there, except that a box that
     * straddles that line (one beside the source box, spanning across it) is moved down
     * whole instead of being stretched: in its columns the rows go in just above it.
     * Vertical lines crossing an insertion point are continued, so wires into the top of a
     * moved box stretch to follow it. Boxes enclosing `src` (containers) still stretch.
     */
    static insertRowsMovingBoxes(state, y, k, src) {
      const boxes = new DitaaParser({ extensions: true }).parse(this.fromGridState(state)).boxes;
      this.normalizeWidth(state);
      const encloses = (b) => b.r1 <= src.r1 && b.r2 >= src.r2 && b.c1 <= src.c1 && b.c2 >= src.c2;
      const at = Array(state.cols).fill(y);
      for (const b of boxes) {
        if (b.r1 < y && b.r2 >= y && !encloses(b)) {
          for (let c = b.c1; c <= b.c2; c++) at[c] = Math.min(at[c], b.r1);
        }
      }
      this.insertRowsPerColumn(state, at.map((yc) => Array(k).fill(yc)));
    }

    /**
     * Grows `src` taller by inserting a row before each original index in `ys` (rows inside
     * src), the way pressing Enter in it would, without growing the boxes beside it:
     *  - in src's own columns (and in empty columns / columns of boxes that enclose src) the
     *    rows go in at `ys`;
     *  - in the columns of any other box that those rows would cut through, the rows go in
     *    just below that box instead, so it keeps its size and position.
     * Vertical lines crossing an insertion point are continued (wires and the whitespace
     * between boxes stretch); a horizontal arrow on a line above the insertion stays where
     * it is, so it keeps its connection to the box beside it.
     */
    static growRowsInPlace(state, ys, src) {
      const parser = new DitaaParser({ extensions: true });
      const ast = parser.parse(this.fromGridState(state));
      const boxes = ast.boxes;
      this.normalizeWidth(state);
      const encloses = (b) => b.r1 <= src.r1 && b.r2 >= src.r2 && b.c1 <= src.c1 && b.c2 >= src.c2;
      const same = (b) => b.r1 === src.r1 && b.c1 === src.c1 && b.r2 === src.r2 && b.c2 === src.c2;
      const srcIdx = boxes.findIndex(same);
      const runs = parser.wireRuns(ast);
      const at = Array.from({ length: state.cols }, () => ys.slice());
      // Inner boxes first, so the outermost box beside src decides for its columns: a
      // container beside src keeps its size, and so does everything inside it
      const area = (b) => (b.r2 - b.r1) * (b.c2 - b.c1);
      const order = boxes.map((b, bi) => bi).sort((p, q) => area(boxes[p]) - area(boxes[q]));
      order.forEach((bi) => {
        const b = boxes[bi];
        if (bi === srcIdx || encloses(b)) return;
        if (!ys.some((y) => b.r1 < y && y <= b.r2)) return;
        // A box joined to src by a horizontal arrow moves down by the rows inserted above that
        // arrow (so the arrow stays level and attached); the rest go in below it.
        let link = Infinity;
        for (const run of runs) {
          if (!run.boxes.includes(bi) || !run.boxes.includes(srcIdx)) continue;
          for (const [r, c] of run.cells) {
            if (r >= b.r1 && r <= b.r2 && (c === b.c1 - 1 || c === b.c2 + 1)) link = Math.min(link, r);
          }
        }
        const above = link === Infinity ? 0 : ys.filter((y) => y <= link).length;
        const rows = [...Array(above).fill(b.r1), ...Array(ys.length - above).fill(b.r2 + 1)];
        for (let c = b.c1; c <= b.c2; c++) at[c] = rows.slice();
      });
      this.insertRowsPerColumn(state, at);
    }

    /**
     * Inserts, in each column c, one row before each original row index in at[c]. A new
     * cell continues a vertical line when the cells above and below are both vertical line
     * characters, or when a vertical wire meets a box's wall there (the wall may be a plain
     * '-' or '=': the parser attaches a wire to any wall cell, not just to '+' ports). An
     * arrowhead pointing at that wall moves into the new cell, so it keeps touching the box.
     */
    static insertRowsPerColumn(state, at) {
      const old = state.grid.map((row) => row.slice());
      const roles = new DitaaParser({ extensions: true }).parse(this.fromGridState(state)).cellRole;
      const role = (r, c) => (roles[r] && roles[r][c]) || 'empty';
      const k = at[0] ? at[0].length : 0;
      const ch = (r, c) => (old[r] || [])[c] || ' ';
      const glyphV = (r, c) => {
        const x = ch(r, c);
        if ('|:+*/\\'.includes(x) && x !== ' ') return true;
        return (x === '^' || x === 'v' || x === '.' || x === "'") && !isAlnum(ch(r, c - 1)) && !isAlnum(ch(r, c + 1));
      };
      const wireV = (r, c) => {
        const ro = role(r, c);
        return ro === 'wire-v' || ro === 'wire-corner' || ro === 'wire-junction' ||
          (ro === 'wire-arrow' && (ch(r, c) === '^' || ch(r, c) === 'v'));
      };
      const wall = (r, c) => role(r, c) === 'box-border';
      const rows = state.rows + k;
      const grid = Array.from({ length: rows }, () => Array(state.cols).fill(' '));
      for (let c = 0; c < state.cols; c++) {
        const ins = at[c].slice().sort((a, b) => a - b);
        let out = 0, i = 0;
        let nextOverride = null;
        for (let r = 0; r <= state.rows; r++) {
          let n = 0;
          while (i + n < ins.length && ins[i + n] === r) n++;
          if (n) {
            const above = r - 1, below = r;
            const joins = (glyphV(above, c) && glyphV(below, c)) ||
              (wall(above, c) && wireV(below, c)) || (wireV(above, c) && wall(below, c));
            const line = ch(above, c) === ':' || ch(below, c) === ':' ? ':' : '|';
            const start = out;
            for (let m = 0; m < n; m++) grid[out++][c] = joins ? line : ' ';
            if (joins && wall(above, c) && ch(below, c) === '^') {
              grid[start][c] = '^';           // arrowhead stays against the wall above
              nextOverride = line;
            } else if (joins && wall(below, c) && ch(above, c) === 'v' && start > 0) {
              grid[out - 1][c] = 'v';         // arrowhead stays against the wall below
              grid[start - 1][c] = line;
            }
            i += n;
          }
          if (r < state.rows) {
            grid[out++][c] = nextOverride || ch(r, c);
            nextOverride = null;
          }
        }
        while (i < ins.length) { grid[out++][c] = ' '; i++; } // past the end
      }
      state.grid = grid;
      state.rows = rows;
    }

    /** Row counterpart of insertColumns. */
    static insertRows(state, ys) {
      const rows = this.balanceForDiamonds(state, ys, 'r');
      rows.slice().sort((a, b) => b - a).forEach((y) => this.insertRowEverywhere(state, y));
      return rows;
    }

    static balanceForDiamonds(state, positions, axis, band = null) {
      const diamonds = new DitaaParser({ extensions: true }).parse(this.fromGridState(state)).boxes
        .filter((b) => b.shape === 'choice' && (!band || (b.r1 >= band.lo && b.r2 <= band.hi)));
      const out = [...positions];
      for (let iter = 0; iter < 20; iter++) {
        let added = false;
        for (const d of diamonds) {
          const lo = axis === 'c' ? d.c1 : d.r1, hi = axis === 'c' ? d.c2 : d.r2;
          const mid = (lo + hi) / 2;
          const inside = out.filter((x) => x > lo && x <= hi);
          const first = inside.filter((x) => x <= mid), second = inside.filter((x) => x > mid);
          while (first.length !== second.length) {
            const [few, many] = first.length < second.length ? [first, second] : [second, first];
            const m = lo + hi + 1 - many[few.length];
            few.push(m);
            out.push(m);
            added = true;
          }
        }
        if (!added) break;
      }
      return out;
    }

    /** Error if removing columns/rows `positions` would make a diamond other than `self` lopsided. */
    static diamondRemovalError(state, positions, axis, self, verb, band = null) {
      const diamonds = new DitaaParser({ extensions: true }).parse(this.fromGridState(state)).boxes
        .filter((b) => b.shape === 'choice' && (!band || (b.r2 >= band.lo && b.r1 <= band.hi)));
      for (const d of diamonds) {
        if (self && d.r1 === self.r1 && d.c1 === self.c1 && d.r2 === self.r2 && d.c2 === self.c2) continue;
        const lo = axis === 'c' ? d.c1 : d.r1, hi = axis === 'c' ? d.c2 : d.r2;
        if (positions.some((x) => x > lo && x < hi)) {
          return { error: `Cannot ${verb}: it would make the diamond "${d.lines[0] || '{c}'}" lopsided` };
        }
      }
      return null;
    }

    /**
     * Resizes a diamond ({c}) box by 2 columns / 2 rows at a time, adding or removing one on
     * each side of the centre, across the whole diagram. The centre ports stay on the
     * diamond's vertices and every wire attached to them keeps its connection.
     */
    static resizeDiamond(rawText, box, dw, dh, fullRows = false) {
      const curW = box.c2 - box.c1;
      const curH = box.r2 - box.r1;
      if (curW + dw < 4 || curH + dh < 2) return { error: 'Diamond is already at its minimum size' };
      const state = this.toGridState(rawText, box.r2 + 2, box.c2 + 2);

      if (dw > 0) {
        this.growDiamondH(state, box);
      } else if (dw < 0) {
        // Take a column out on each side of the centre, then put one back left of the left
        // wall so the centre (and the wires on the top/bottom ports) stays put.
        const band = this.columnBand(state, box.c1, box.r1, box.r2);
        const err = this.diamondRemovalError(state, [box.c1 + 1, box.c2 - 1], 'c', box, 'narrow', band) ||
          this.removeColumnEverywhere(state, box.c2 - 1, box, band) ||
          this.removeColumnEverywhere(state, box.c1 + 1, box, band);
        if (err) return err;
        this.insertColumnEverywhere(state, box.c1, band);
      }

      if (dh > 0) {
        if (fullRows) this.insertRows(state, [box.r1 + 1, box.r2]);
        else this.growRowsInPlace(state, [box.r1 + 1, box.r2], box);
      } else if (dh < 0) {
        if (!this.canRemoveRow(state, box.r1 + 1, box) || !this.canRemoveRow(state, box.r2 - 1, box)) {
          return { error: 'Cannot shorten: text or wires are in the way' };
        }
        const lop = this.diamondRemovalError(state, [box.r1 + 1, box.r2 - 1], 'r', box, 'shorten');
        if (lop) return lop;
        state.grid.splice(box.r2 - 1, 1);
        state.grid.splice(box.r1 + 1, 1);
        state.rows -= 2;
      }

      return {
        text: this.fromGridState(state),
        cursorR: Math.floor((box.r1 + box.r2 + dh) / 2),
        cursorC: Math.floor((box.c1 + box.c2 + dw) / 2)
      };
    }

    /**
     * Atomic safety net for grid operations on one box: parses the diagram before and after
     * and refuses the whole operation if any box disappears or any box's label, tags, shape
     * or legend key changes (the operated box keeps those too; only its size/position may
     * change). Glyph-level checks can't see that, e.g. removing the last interior column of
     * a small empty box elsewhere collapses it.
     */
    static guardOtherBoxes(rawText, res, verb, exceptBox = null, allowNew = 0, checkWires = false) {
      if (!res || res.error) return res;
      const sig = (b) => JSON.stringify([b.lines, b.colorKey, b.customHex, b.shape, b.macroKey, b.dashedBorder]);
      const same = (a, b) => a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2;
      const parser = new DitaaParser({ extensions: true });
      const beforeAst = parser.parse(rawText);
      const afterAst = parser.parse(res.text);

      // exceptBox: the box being edited may change its own label/tags, but must still exist.
      // It is tracked by identity, not by its contents (another box may have the same label):
      // before the edit it is exceptBox; after it, it is the box the caret ended up in, since
      // every in-box edit leaves the caret inside the box it edited.
      let selfBefore = null, selfAfter = null;
      if (exceptBox) {
        selfBefore = beforeAst.boxes.find((b) => same(b, exceptBox)) || null;
        selfAfter = this.boxAtCaret(afterAst.boxes, res.cursorR, res.cursorC);
        if (!selfBefore || !selfAfter) return { error: `Cannot ${verb}: it would break this box` };
        if (afterAst.boxes.length !== beforeAst.boxes.length) {
          return { error: `Cannot ${verb}: it would ${afterAst.boxes.length > beforeAst.boxes.length ? 'create' : 'break'} a box` };
        }
      }
      const before = beforeAst.boxes.filter((b) => b !== selfBefore);
      const remaining = afterAst.boxes.filter((b) => b !== selfAfter).map(sig);
      for (const b of before) {
        const i = remaining.indexOf(sig(b));
        if (i === -1) {
          const name = b.macroKey ? `[${b.macroKey}]` : b.lines[0] ? `"${b.lines[0]}"` : `the box at line ${b.r1 + 1}`;
          return { error: `Cannot ${verb}: it would break ${name}` };
        }
        remaining.splice(i, 1);
      }
      if (remaining.length > allowNew) return { error: `Cannot ${verb}: it would merge lines into a new box` };

      // Same boxes is not enough: every wire must still connect the same boxes. Boxes are
      // keyed by contents (so identical boxes are interchangeable, which is fine for a
      // multiset comparison) except the edited one, which is keyed by identity. (Inserting
      // a new shape may legitimately split a connection in two, so allowNew skips this.)
      if (!allowNew && checkWires) {
        const keys = (ast, self) => ast.boxes.map((b) => (b === self ? 'SELF' : sig(b)));
        const comps = (ast, k) => parser.connections(ast).map((ids) => JSON.stringify(ids.map((i) => k[i]).sort()));
        const after = comps(afterAst, keys(afterAst, selfAfter));
        for (const comp of comps(beforeAst, keys(beforeAst, selfBefore))) {
          const i = after.indexOf(comp);
          if (i === -1) {
            const names = JSON.parse(comp).map((k) => (k === 'SELF' ? 'this box' : JSON.parse(k)[0][0] || 'a box'));
            return { error: `Cannot ${verb}: it would change what a wire connects (${names.join(' – ')})` };
          }
          after.splice(i, 1);
        }
      }
      return res;
    }

    static resizeBox(rawText, box, dw, dh) {
      const verb = dw > 0 ? 'widen' : dw < 0 ? 'narrow' : dh > 0 ? 'make taller' : 'make shorter';
      const res = this.guardOtherBoxes(rawText, this.resizeBoxUnchecked(rawText, box, dw, dh), verb);
      if (dh > 0 && res && res.error) {
        // Growing only this box didn't work out: full-width lines (neighbours grow too)
        const full = this.guardOtherBoxes(rawText, this.resizeBoxUnchecked(rawText, box, dw, dh, true), verb);
        if (full && !full.error) return full;
      }
      return res;
    }

    /**
     * Resizes a box on the side given: 'left' or 'top' move that wall (things beyond it move
     * out of the way, or follow it in), anything else is resizeBox (right / bottom). It runs
     * resizeBox on the text mirrored left-right (or top-bottom), then mirrors it back, so the
     * rules are exactly the same on every side.
     */
    static resizeBoxSide(rawText, box, dw, dh, side) {
      const horizontal = side === 'left' && dw !== 0 && dh === 0;
      const vertical = side === 'top' && dh !== 0 && dw === 0;
      if ((!horizontal && !vertical) || !box || box.shape === 'choice') return this.resizeBox(rawText, box, dw, dh);
      const parser = new DitaaParser({ extensions: true });
      let lines = rawText.replace(/\r\n?/g, '\n').split('\n');
      // (never the other side instead: that would look like it worked)
      const sideError = { error: `Can’t resize this box from the ${side}: move the caret near the ${side === 'left' ? 'right' : 'bottom'} wall instead` };
      if (horizontal) {
        const keep = lines.map((l) => DitaaParser.isLegendOrCommentLine(l));
        const SW = { '<': '>', '>': '<', '/': '\\', '\\': '/', '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{' };
        // (by UTF-16 unit, as cells are counted; mirroring twice gives the text back exactly)
        const flip = (l, w) => l.padEnd(w).split('').reverse().map((ch) => SW[ch] || ch).join('');
        const W = Math.max(0, ...lines.map((l, i) => (keep[i] ? 0 : l.length)));
        const flipped = lines.map((l, i) => (keep[i] ? '' : flip(l, W)));
        const fbox = parser.parse(flipped.join('\n')).boxes.find((b) => b.r1 === box.r1 && b.r2 === box.r2 && b.c1 === W - 1 - box.c2 && b.c2 === W - 1 - box.c1);
        if (!fbox) return sideError;
        const res = this.resizeBox(flipped.join('\n'), fbox, dw, dh);
        if (!res || res.error) return res;
        const out = res.text.split('\n');
        // (blank lines at the end, where the legend was left out, may come back trimmed)
        while (out.length < lines.length && !lines.slice(out.length).some((l, i) => !keep[out.length + i] && l.trim())) out.push('');
        if (out.length !== lines.length) return sideError;
        const W2 = Math.max(W, ...out.map((l, i) => (keep[i] ? 0 : l.length)));
        let back = out.map((l, i) => (keep[i] ? null : flip(l, W2)));
        // the diagram had to move right to make room at the left edge: take back any of
        // that the left margin can give
        const lead = Math.min(W2 - W, ...back.filter((l) => l !== null && l.trim()).map((l) => l.length - l.trimStart().length));
        back = back.map((l, i) => (l === null ? lines[i] : l.slice(lead).replace(/\s+$/, '')));
        // the caret goes just inside the moved wall, so the next resize moves it again
        const moved = parser.parse(res.text).boxes.find((b) => b.r1 === fbox.r1 && b.r2 === fbox.r2 && b.c1 === fbox.c1);
        const c1 = moved ? W2 - 1 - moved.c2 - lead : Math.max(0, W2 - 1 - res.cursorC - lead);
        return { text: back.join('\n'), cursorR: Math.floor((box.r1 + box.r2) / 2), cursorC: c1 + 1 };
      }
      // top: mirror the rows (a trailing legend stays where it is)
      let tail = lines.length;
      while (tail > 0 && (DitaaParser.isLegendOrCommentLine(lines[tail - 1]) || !lines[tail - 1].trim())) tail--;
      const legend = lines.slice(tail);
      lines = lines.slice(0, tail);
      if (lines.some((l) => DitaaParser.isLegendOrCommentLine(l))) return { error: 'Can’t resize from the top with # lines between the drawing’s lines: move the caret near the bottom wall instead' };
      // ('.' tops and "'" bottoms are rounded corners too: they trade places like / and \)
      const SV = { '^': 'v', 'v': '^', 'V': '^', '/': '\\', '\\': '/', '.': "'", "'": '.' };
      // (an uppercase V is an arrowhead only on its own: the V of "Vpn" is a letter)
      const word = (ch) => !!ch && /[A-Za-z0-9]/.test(ch);
      const flipRows = (ls) => ls.slice().reverse().map((l) => l.split('').map((ch, i) => (ch === 'V' && (word(l[i - 1]) || word(l[i + 1])) ? ch : SV[ch] || ch)).join(''));
      const R = lines.length;
      const flipped = flipRows(lines);
      const fbox = parser.parse(flipped.join('\n')).boxes.find((b) => b.c1 === box.c1 && b.c2 === box.c2 && b.r1 === R - 1 - box.r2 && b.r2 === R - 1 - box.r1);
      if (!fbox) return sideError;
      const res = this.resizeBox(flipped.join('\n'), fbox, dw, dh);
      if (!res || res.error) return res;
      let out = res.text.split('\n');
      while (out.length < R) out.push('');
      const R2 = out.length;
      let back = flipRows(out);
      let lead = 0;
      while (lead < R2 - R && !back[lead].trim()) lead++;
      back = back.slice(lead).map((l) => l.replace(/\s+$/, ''));
      // ('V' came back as 'v': each column's down arrowheads get their own spelling back, in order)
      if (lines.some((l) => l.includes('V'))) {
        const heads = (ls, c) => ls.map((l, r) => [r, l[c]]).filter(([, ch]) => ch === 'v' || ch === 'V');
        const W = Math.max(...lines.map((l) => l.length));
        for (let c = 0; c < W; c++) {
          const was = heads(lines, c), now = heads(back, c);
          if (now.length !== was.length || !was.some(([, ch]) => ch === 'V')) continue;
          now.forEach(([r], i) => { back[r] = back[r].slice(0, c) + was[i][1] + back[r].slice(c + 1); });
        }
      }
      const moved = parser.parse(res.text).boxes.find((b) => b.c1 === fbox.c1 && b.c2 === fbox.c2 && b.r1 === fbox.r1);
      const r1 = moved ? R2 - 1 - moved.r2 - lead : Math.max(0, R2 - 1 - res.cursorR - lead);
      return { text: back.concat(legend).join('\n'), cursorR: r1 + 1, cursorC: Math.floor((box.c1 + box.c2) / 2) };
    }

    /** The smallest box that strictly encloses `box` (its container), or null. */
    static enclosingBox(boxes, box) {
      const inside = (p) => p.r1 < box.r1 && p.r2 > box.r2 && p.c1 < box.c1 && p.c2 > box.c2;
      return boxes.filter(inside).sort((p, q) => (p.r2 - p.r1) * (p.c2 - p.c1) - (q.r2 - q.r1) * (q.c2 - q.c1))[0] || null;
    }

    /**
     * Resizes a box that sits inside another box by moving its own walls into (or out of)
     * the empty space around it. The outer box never changes: if there isn't enough empty
     * space inside it, the user is asked to make the outer box bigger first.
     * Rectangles grow/shrink on the right and bottom; diamonds on both sides of their centre
     * (so their ports stay on the vertices). Returns { text, cursorR, cursorC } or { error }.
     */
    static resizeInside(rawText, box, outer, dw, dh) {
      const state = this.toGridState(rawText, box.r2 + 2, box.c2 + 2);
      const g = state.grid;
      const at = (r, c) => (g[r] && g[r][c]) || ' ';
      const outerName = this.boxName(new DitaaParser({ extensions: true }).parse(rawText), outer);
      const name = outerName && outerName !== 'box' ? `“${outerName}”` : 'the box around it';
      const noRoom = { error: `Not enough empty space inside ${name}: make it bigger first` };
      const lineTooShort = { error: 'Can’t grow that way: the line on that side would get too short (move the other end, or delete the line, first)' };
      const blank = (r1, c1, r2, c2) => {
        for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (at(r, c) !== ' ') return false;
        return true;
      };
      const insideOuter = (r1, c1, r2, c2) => r1 > outer.r1 && r2 < outer.r2 && c1 > outer.c1 && c2 < outer.c2;
      const dashedH = at(box.r1, box.c1 + 1) === '=' ? '=' : '-';
      const dashedV = at(box.r1 + 1, box.c1) === ':' ? ':' : '|';
      // Move the vertical wall at column `from` to column `to` (rows r1..r2), filling the gap
      const moveWallCol = (b, from, to) => {
        for (let r = b.r1; r <= b.r2; r++) {
          const wall = at(r, from);
          const fill = r === b.r1 || r === b.r2 ? dashedH : ' ';
          for (let c = Math.min(from, to); c <= Math.max(from, to); c++) g[r][c] = fill;
          g[r][to] = wall;
        }
      };
      const moveWallRow = (b, from, to) => {
        for (let c = b.c1; c <= b.c2; c++) {
          const wall = at(from, c);
          const fill = c === b.c1 || c === b.c2 ? dashedV : ' ';
          for (let r = Math.min(from, to); r <= Math.max(from, to); r++) g[r][c] = fill;
          g[to][c] = wall;
        }
      };
      const shrinkable = (cells) => cells.every(([r, c, wallRow]) => (wallRow ? '-='.includes(at(r, c)) : at(r, c) === ' '));
      /**
       * The room for a wall (side: right, left, bottom, top) to move k cells out: blank, or lines running
       * straight out of that wall, which get k cells shorter (keeping an arrowhead, at least
       * one cell of shaft, and a dash if they were dashed). Returns a function that fixes those
       * lines up after the wall has moved, or null when there's no room.
       */
      let tooShort = false;
      const roomBeyond = (b, k, side) => {
        const fixes = [];
        const vertical = side === 'top' || side === 'bottom';
        const [i1, i2] = vertical ? [b.c1, b.c2] : [b.r1, b.r2];
        const wall = { right: b.c2, left: b.c1, bottom: b.r2, top: b.r1 }[side];
        const s = side === 'right' || side === 'bottom' ? 1 : -1;
        const cell = (i, j) => (vertical ? [wall + s * j, i] : [i, wall + s * j]); // j cells beyond the wall
        const [straight, dash] = vertical ? ['|:', ':'] : ['-=', '='];
        // (arrowheads pointing into the box)
        const heads = { right: '<', left: '>', bottom: '^', top: 'vV' }[side];
        for (let i = i1; i <= i2; i++) {
          let clear = true;
          for (let j = 1; j <= k; j++) if (at(...cell(i, j)) !== ' ') clear = false;
          if (clear) continue;
          // corners can't have a line: the wall there grows along the box's side
          if (i === i1 || i === i2) return null;
          let j = 1;
          const head = at(...cell(i, 1));
          const hasHead = heads.includes(head);
          if (hasHead) j++;
          const run = [];
          for (; straight.includes(at(...cell(i, j))) && at(...cell(i, j)) !== ' '; j++) run.push(j);
          if (run.length - k < 1) { tooShort = true; return null; }
          const dashed = run.some((jj) => at(...cell(i, jj)) === dash);
          fixes.push(() => {
            const left = run.filter((jj) => jj > k);
            if (hasHead) { const [y, x] = cell(i, left.shift()); g[y][x] = head; }
            if (dashed && left.length && !left.some((jj) => at(...cell(i, jj)) === dash)) { const [y, x] = cell(i, left[0]); g[y][x] = dash; }
          });
        }
        return () => fixes.forEach((f) => f());
      };
      let b = { ...box };
      const diamond = box.shape === 'choice';
      if (dw > 0) {
        if (diamond) {
          // (both walls move one cell: each has the room, or a line there gets shorter)
          const fixR = insideOuter(b.r1, b.c1 - 1, b.r2, b.c2 + 1) && roomBeyond(b, 1, 'right');
          const fixL = fixR && roomBeyond(b, 1, 'left');
          if (!fixL) return tooShort ? lineTooShort : noRoom;
          moveWallCol(b, b.c2, b.c2 + 1);
          moveWallCol(b, b.c1, b.c1 - 1);
          fixR();
          fixL();
          b = { ...b, c1: b.c1 - 1, c2: b.c2 + 1 };
        } else {
          const fix = insideOuter(b.r1, b.c2 + 1, b.r2, b.c2 + dw) && roomBeyond(b, dw, 'right');
          if (!fix) return tooShort ? lineTooShort : noRoom;
          moveWallCol(b, b.c2, b.c2 + dw);
          fix();
          b = { ...b, c2: b.c2 + dw };
        }
      } else if (dw < 0) {
        const k = -dw;
        const cols = diamond ? [b.c1 + 1, b.c2 - 1] : Array.from({ length: k }, (_, i) => b.c2 - 1 - i);
        const cells = [];
        for (const c of cols) for (let r = b.r1; r <= b.r2; r++) cells.push([r, c, r === b.r1 || r === b.r2]);
        if (!shrinkable(cells)) return { error: 'Cannot narrow: text is in the way' };
        if (diamond) {
          moveWallCol(b, b.c1, b.c1 + 1);
          for (let r = b.r1; r <= b.r2; r++) g[r][b.c1] = ' ';
          moveWallCol(b, b.c2, b.c2 - 1);
          for (let r = b.r1; r <= b.r2; r++) g[r][b.c2] = ' ';
          b = { ...b, c1: b.c1 + 1, c2: b.c2 - 1 };
        } else {
          moveWallCol(b, b.c2, b.c2 - k);
          for (let r = b.r1; r <= b.r2; r++) for (let c = b.c2 - k + 1; c <= b.c2; c++) g[r][c] = ' ';
          b = { ...b, c2: b.c2 - k };
        }
      }
      if (dh > 0) {
        if (diamond) {
          const fixB = insideOuter(b.r1 - 1, b.c1, b.r2 + 1, b.c2) && roomBeyond(b, 1, 'bottom');
          const fixT = fixB && roomBeyond(b, 1, 'top');
          if (!fixT) return tooShort ? lineTooShort : noRoom;
          moveWallRow(b, b.r2, b.r2 + 1);
          moveWallRow(b, b.r1, b.r1 - 1);
          fixB();
          fixT();
          b = { ...b, r1: b.r1 - 1, r2: b.r2 + 1 };
        } else {
          const fix = insideOuter(b.r2 + 1, b.c1, b.r2 + dh, b.c2) && roomBeyond(b, dh, 'bottom');
          if (!fix) return tooShort ? lineTooShort : noRoom;
          moveWallRow(b, b.r2, b.r2 + dh);
          fix();
          b = { ...b, r2: b.r2 + dh };
        }
      } else if (dh < 0 && diamond) {
        const cells = [];
        for (const r of [b.r1 + 1, b.r2 - 1]) for (let c = b.c1; c <= b.c2; c++) cells.push([r, c, false]);
        if (!cells.every(([r, c]) => (c === b.c1 || c === b.c2 ? '|:'.includes(at(r, c)) : at(r, c) === ' '))) {
          return { error: 'Cannot shorten: text is in the way' };
        }
        moveWallRow(b, b.r1, b.r1 + 1);
        for (let c = b.c1; c <= b.c2; c++) g[b.r1][c] = ' ';
        moveWallRow(b, b.r2, b.r2 - 1);
        for (let c = b.c1; c <= b.c2; c++) g[b.r2][c] = ' ';
        b = { ...b, r1: b.r1 + 1, r2: b.r2 - 1 };
      }
      return { text: this.fromGridState(state), cursorR: Math.floor((b.r1 + b.r2) / 2), cursorC: Math.floor((b.c1 + b.c2) / 2), box: b };
    }

    static resizeBoxUnchecked(rawText, box, dw, dh, fullRows = false) {
      if (!box) return null;
      // A box inside another box grows into the empty space inside it; the outer box never
      // changes (the user makes it bigger first if needed). Shortening a rectangle is already
      // local (its bottom wall moves up), so it keeps the generic path.
      const outer = this.enclosingBox(new DitaaParser({ extensions: true }).parse(rawText).boxes, box);
      if (outer && !(box.shape !== 'choice' && dh < 0 && dw === 0)) {
        const diamond = box.shape === 'choice';
        const min = diamond ? 4 : 3;
        if (box.c2 - box.c1 + (diamond ? Math.sign(dw) * 2 : dw) < min || box.r2 - box.r1 + (diamond ? Math.sign(dh) * 2 : dh) < 2) {
          return { error: 'Box is already at its minimum size' };
        }
        return this.resizeInside(rawText, box, outer, diamond ? Math.sign(dw) * 2 : dw, diamond ? Math.sign(dh) * 2 : dh);
      }
      if (box.shape === 'choice') return this.resizeDiamond(rawText, box, Math.sign(dw) * 2, Math.sign(dh) * 2, fullRows);
      const curW = box.c2 - box.c1;
      const curH = box.r2 - box.r1;
      if (curW + dw < 3 || curH + dh < 2) return { error: 'Box is already at its minimum size' };

      const state = this.toGridState(rawText, box.r2 + Math.max(0, dh) + 2, box.c2 + Math.max(0, dw) + 2);
      const { grid } = state;

      // Widen/narrow by inserting/removing columns just inside the right wall on the box's
      // own lines, like typing on them: what is beside it moves over (a box beside it moves
      // as a whole), lines above and below are untouched.
      if (dw > 0) {
        this.insertColumns(state, Array(dw).fill(box.c2), box.r1, box.r2);
      } else if (dw < 0) {
        const xs = Array.from({ length: -dw }, (_, i) => box.c2 - 1 - i);
        const band = this.columnBand(state, Math.min(...xs), box.r1, box.r2);
        const lop = this.diamondRemovalError(state, xs, 'c', null, 'narrow', band);
        if (lop) return lop;
        for (let i = 0; i < -dw; i++) {
          const err = this.removeColumnEverywhere(state, box.c2 - 1 - i, box, band);
          if (err) return err;
        }
      }
      if (dh < 0) {
        const targetR = box.r2 - 1;
        for (let c = box.c1 + 1; c < box.c2; c++) {
          if (grid[targetR][c] !== ' ') return { error: 'Cannot shorten: the bottom row has text' };
        }
      }

      if (dh > 0) {
        // A full-width row just above the bottom wall; vertical lines crossing it continue,
        // so neighbouring boxes and wires stretch instead of tearing.
        if (fullRows) this.insertRows(state, [box.r2]);
        else this.growRowsInPlace(state, [box.r2], box);
      } else if (dh < 0) {
        const targetR = box.r2 - 1;
        for (let c = box.c1; c <= box.c2; c++) {
          grid[targetR][c] = grid[box.r2][c];
          grid[box.r2][c] = ' ';
        }
        // Stretch vertical wires attached below the old bottom wall up into it
        for (let c = box.c1; c <= box.c2; c++) {
          if (box.r2 + 1 < state.rows) {
            const below = grid[box.r2 + 1][c];
            if (below === '|' || below === ':' || below === '^' || below === 'v') {
              grid[box.r2][c] = below === '^' ? '^' : below === ':' ? ':' : '|';
              if (below === '^') grid[box.r2 + 1][c] = '|';
            }
          }
        }
      }

      const finalR2 = box.r2 + dh;
      const finalC2 = box.c2 + dw;
      return {
        text: this.fromGridState(state),
        cursorR: Math.floor((box.r1 + finalR2) / 2),
        cursorC: Math.floor((box.c1 + finalC2) / 2)
      };
    }

    /*************************************************************************
     * IN-BOX TYPING: text edits inside a box grow the box instead of tearing it
     *************************************************************************/

    /** Innermost box whose interior contains caret (r, c); c may sit just before the right wall. */
    static boxAtCaret(boxes, r, c) {
      let best = null;
      for (const b of boxes) {
        if (r > b.r1 && r < b.r2 && c > b.c1 && c <= b.c2) {
          if (!best || (b.r2 - b.r1) * (b.c2 - b.c1) < (best.r2 - best.r1) * (best.c2 - best.c1)) best = b;
        }
      }
      return best;
    }

    /**
     * The run of interior cells on row r, around caret column c, that belong to `box` itself
     * (stops at nested boxes). Returns [c0, end) or null if the caret is not on such a run.
     */
    static ownedRun(boxes, box, r, c) {
      const kids = boxes.filter((b) => b !== box && b.r1 >= box.r1 && b.r2 <= box.r2 && b.c1 >= box.c1 && b.c2 <= box.c2);
      const owned = (col) => col > box.c1 && col < box.c2 && !kids.some((k) => r >= k.r1 && r <= k.r2 && col >= k.c1 && col <= k.c2);
      if (!owned(c) && !owned(c - 1)) return null;
      let c0 = c;
      while (owned(c0 - 1)) c0--;
      let end = c;
      while (owned(end)) end++;
      return { c0, end };
    }

    /**
     * Applies a text edit typed at caret (r, c) inside a box:
     *   op = { type: 'insert', text } | { type: 'newline' } | { type: 'backspace' } | { type: 'delete' }
     * `sel` (optional) is the other end of a selection; selected cells inside the same box are
     * cleared first. Typing never pushes a wall: when text would reach the right wall, a full
     * column is added just inside it (diamonds grow by 2 to keep their ports on the vertices),
     * and Enter adds a full-width row, so the rest of the diagram shifts to stay aligned.
     * Returns null when the caret is not inside a box (let the editor handle the key normally),
     * { error } when the edit would break another box, else { text, cursorR, cursorC }.
     */
    static typeInBox(rawText, caret, sel, op) {
      const parser = new DitaaParser({ extensions: true });
      const boxes = parser.parse(rawText).boxes;
      const box = this.boxAtCaret(boxes, caret.r, caret.c);
      if (!box) return null; // the only "use normal editing" answer
      const hasSel = sel && (sel.r !== caret.r || sel.c !== caret.c);
      if (hasSel) {
        const [, b] = sel.r < caret.r || (sel.r === caret.r && sel.c < caret.c) ? [sel, caret] : [caret, sel];
        if (this.boxAtCaret(boxes, b.r, b.c) !== box) return null; // selection leaves the box
      } else {
        // Editing a wall is editing the drawing, not the text: an edit that lands in a wall's
        // column (typing or Delete right before a wall, Backspace right after one) is left to
        // the editor as plain text. Text is typed between the walls, and auto-fit keeps a
        // space before the right wall, so the two never get confused.
        const run = this.ownedRun(boxes, box, caret.r, caret.c);
        if (run) {
          if ((op.type === 'insert' || op.type === 'delete') && caret.c === run.end) return null;
          if (op.type === 'backspace' && caret.c === run.c0) return null;
        }
      }
      // From here on we are editing inside a box: any failure is an error, never a silent
      // fallback to plain text editing (which would push the box's wall out of line).
      let res = this.typeInBoxInner(rawText, boxes, box, caret, sel, op, false);
      const addsLines = op.type === 'newline' || (op.type === 'insert' && /[\r\n]/.test(op.text));
      if (addsLines && (!res || res.error) && !this.enclosingBox(boxes, box)) {
        // (Not for a box inside another box: the outer box never grows on its own.)
        // Growing only this box didn't work out: grow it with full-width lines instead
        // (boxes beside it get taller too, but nothing is broken)
        const full = this.typeInBoxInner(rawText, boxes, box, caret, sel, op, true);
        if (full && !full.error) return full;
      }
      if (!res) return { error: 'Cannot make that edit inside this box' };
      return res;
    }

    static typeInBoxInner(rawText, boxes, box, caret, sel, op, fullRows = false) {
      let text = rawText;
      let cur = { r: caret.r, c: caret.c };

      if (sel && (sel.r !== caret.r || sel.c !== caret.c)) {
        const [a, b] = sel.r < caret.r || (sel.r === caret.r && sel.c < caret.c) ? [sel, caret] : [caret, sel];
        const cleared = this.clearRange(text, boxes, box, a, b);
        if (!cleared) return { error: 'The selection crosses into another box' };
        text = cleared.text;
        cur = { r: a.r, c: a.c };
        if (op.type === 'backspace' || op.type === 'delete') return this.finishTyping(rawText, text, cur, box);
      }

      if (op.type === 'insert') {
        for (const piece of op.text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split(/(\n)/)) {
          if (piece === '') continue;
          const res = piece === '\n' ? this.boxNewline(text, cur, fullRows) : this.boxInsert(text, cur, piece);
          if (!res || res.error) return res;
          text = res.text;
          cur = { r: res.cursorR, c: res.cursorC };
        }
        return this.finishTyping(rawText, text, cur, box);
      }
      let res;
      if (op.type === 'newline') res = this.boxNewline(text, cur, fullRows);
      else if (op.type === 'backspace') res = this.boxBackspace(text, cur);
      else if (op.type === 'delete') res = this.boxDelete(text, cur);
      if (!res || res.error) return res;
      return this.finishTyping(rawText, res.text, { r: res.cursorR, c: res.cursorC }, box);
    }

    /**
     * typeInBox for a textarea selection given as character offsets (the editor's
     * selectionStart / selectionEnd). Both the keyboard and the context menu use this, so
     * a selection inside a box is always replaced the same way. `caret` overrides the
     * position of selectionStart (for a caret placed past the end of a line).
     */
    static editAtSelection(text, selStart, selEnd, op, caret = null) {
      const start = caret || this.getRowColFromIndex(text, selStart);
      const end = selEnd !== selStart ? this.getRowColFromIndex(text, selEnd) : null;
      return this.typeInBox(text, start, end, op);
    }

    static finishTyping(rawText, text, cur, box) {
      return this.guardOtherBoxes(rawText, { text, cursorR: cur.r, cursorC: cur.c }, 'type here', box);
    }

    /** Parses `text` and returns { state, boxes, box, run } for the caret, or null. */
    static caretContext(text, cur) {
      const boxes = new DitaaParser({ extensions: true }).parse(text).boxes;
      const box = this.boxAtCaret(boxes, cur.r, cur.c);
      if (!box) return null;
      const run = this.ownedRun(boxes, box, cur.r, cur.c);
      if (!run) return null;
      return { state: this.toGridState(text), boxes, box, run };
    }

    /**
     * Grows the caret's box until its run on row cur.r can hold `needed(ctx, cur)` characters
     * plus one cell of padding before its end. `needed` is re-measured after every step
     * because growing a diamond also shifts its text right. Returns { text, cur } with the
     * caret moved along if columns were inserted to its left.
     */
    static ensureRoom(text, cur, needed) {
      for (let guard = 0; guard < 400; guard++) {
        const ctx = this.caretContext(text, cur);
        if (!ctx) return null;
        const { state, box, run } = ctx;
        const missing = needed(ctx, cur) + 1 - (run.end - run.c0);
        if (missing > 2000) return { error: 'Cannot fit that much text: the box would grow too large' };
        if (missing <= 0) return { text, cur };
        // Inside another box: grow into the empty space there; the outer box never changes
        const outer = this.enclosingBox(ctx.boxes, box);
        if (outer) {
          const grown = this.resizeInside(text, box, outer, box.shape === 'choice' ? 2 : missing, 0);
          if (grown.error) return grown;
          if (box.shape === 'choice') cur = { r: cur.r, c: cur.c }; // grows on both sides around a fixed centre
          text = grown.text;
          continue;
        }
        // Grow only on the box's own lines, like typing on them: what is beside it moves
        // over, lines above and below stay put. A diamond grows around its centre.
        if (box.shape === 'choice') {
          const shift = this.growDiamondH(state, box);
          cur = { r: cur.r, c: cur.c + shift };
        } else {
          const cols = this.insertColumns(state, Array(missing).fill(run.end), box.r1, box.r2);
          cur = { r: cur.r, c: cur.c + cols.filter((x) => x < cur.c).length };
        }
        text = this.fromGridState(state);
      }
      return { error: 'Cannot fit that much text: the box would grow too large' };
    }

    static readRun(state, r, run) {
      return state.grid[r].slice(run.c0, run.end).join('');
    }

    static writeRun(state, r, run, str) {
      for (let i = 0; i < run.end - run.c0; i++) state.grid[r][run.c0 + i] = str[i] || ' ';
    }

    static boxInsert(text, cur, str) {
      const ctx0 = this.caretContext(text, cur);
      if (!ctx0) return null;
      // Work out the edited line once, from the text as it is now. Growing the box may push
      // blank columns into it (left of the caret, too), so it is re-laid out afterwards
      // from these values instead of being re-read.
      const line0 = this.readRun(ctx0.state, cur.r, ctx0.run);
      const k0 = cur.c - ctx0.run.c0;
      const full = line0.slice(0, k0) + str + line0.slice(k0);
      const lead = full.search(/\S/);
      const indent = lead === -1 ? 0 : lead;
      const body = full.trim();
      // May exceed body.length: spaces typed at the end of the text are kept as caret movement
      const caretInBody = Math.max(0, k0 + str.length - indent);
      const diamond = ctx0.box.shape === 'choice';
      // Diamonds draw their label centred, so their ASCII text is kept centred too and
      // measured without its padding; other boxes keep the text where it was typed.
      const needed = diamond ? Math.max(body.length, caretInBody) + 2 : indent + Math.max(body.length, caretInBody);

      const room = this.ensureRoom(text, cur, () => needed);
      if (!room || room.error) return room || null;
      ({ text, cur } = room);
      const ctx = this.caretContext(text, cur);
      if (diamond) {
        const c = this.placeCentred(ctx.state, cur.r, ctx.run, full, k0 + str.length);
        return { text: this.fromGridState(ctx.state), cursorR: cur.r, cursorC: c };
      }
      if (lead === -1) {
        // Only blanks typed: keep them, the caret simply moves on
        this.writeRun(ctx.state, cur.r, ctx.run, '');
        return { text: this.fromGridState(ctx.state), cursorR: cur.r, cursorC: ctx.run.c0 + k0 + str.length };
      }
      this.writeRun(ctx.state, cur.r, ctx.run, ' '.repeat(indent) + body);
      return { text: this.fromGridState(ctx.state), cursorR: cur.r, cursorC: ctx.run.c0 + indent + caretInBody };
    }

    /**
     * Writes `content` (trimmed) centred in the run; returns the grid column that offset
     * `caretAt` of the untrimmed content ends up at.
     */
    static placeCentred(state, r, run, content, caretAt) {
      const lead = content.search(/\S/);
      const body = content.trim();
      const len = run.end - run.c0;
      const left = Math.max(0, Math.floor((len - body.length) / 2));
      this.writeRun(state, r, run, ' '.repeat(left) + body);
      const off = lead === -1 ? 0 : Math.max(0, caretAt - lead);
      return Math.min(run.end - 1, run.c0 + left + off);
    }

    static boxNewline(text, cur, fullRows = false) {
      const ctx = this.caretContext(text, cur);
      if (!ctx) return null;
      const { state, box, run } = ctx;
      const line = this.readRun(state, cur.r, run);
      const k = cur.c - run.c0;
      const lead = line.slice(0, k).search(/\S/);
      const indent = lead === -1 ? k : lead; // keep the line's indentation
      const tail = line.slice(k).trim(); // the new line gets the indentation, not the gap after the caret

      // Inside another box: take the new line from the empty space inside it (the outer box
      // never changes); the lines of this box below the caret move down by one.
      const outer = !fullRows && this.enclosingBox(ctx.boxes, box);
      if (outer) {
        const diamond = box.shape === 'choice';
        const grown = this.resizeInside(text, box, outer, 0, diamond ? 2 : 1);
        if (grown.error) return grown;
        const st = this.toGridState(grown.text);
        const b = grown.box;
        const copyRow = (from, to) => { for (let c = b.c1; c <= b.c2; c++) st.grid[to][c] = st.grid[from][c]; };
        const blankRow = (r) => { for (let c = b.c1 + 1; c < b.c2; c++) st.grid[r][c] = ' '; };
        let oldR = cur.r, newR;
        const mid = (b.r1 + b.r2) / 2;
        if (diamond && cur.r < mid) {
          // a diamond grew a line on each side: lines above the caret move up into the top one
          for (let r = b.r1 + 1; r < cur.r; r++) copyRow(r + 1, r);
          oldR = cur.r - 1;
          copyRow(cur.r, oldR);
          newR = cur.r;
        } else {
          // lines below the caret move down into the new bottom line
          for (let r = b.r2 - 1; r > cur.r + 1; r--) copyRow(r - 1, r);
          newR = cur.r + 1;
        }
        blankRow(newR);
        const r0 = { c0: b.c1 + 1, end: b.c2 };
        if (diamond) {
          this.placeCentred(st, oldR, r0, line.slice(0, k), 0);
          const c = this.placeCentred(st, newR, r0, tail, tail.search(/\S/));
          return { text: this.fromGridState(st), cursorR: newR, cursorC: c };
        }
        const run2 = { c0: run.c0, end: run.end };
        this.writeRun(st, oldR, run2, line.slice(0, k));
        this.writeRun(st, newR, run2, ' '.repeat(indent) + tail);
        return { text: this.fromGridState(st), cursorR: newR, cursorC: run.c0 + indent };
      }

      // The box grows on its own; boxes beside it keep their size. A diamond gets a mirror
      // row on the other side of its centre so it stays symmetric.
      let ys = [cur.r + 1];
      if (box.shape === 'choice') ys.push(box.r1 + box.r2 + 1 - (cur.r + 1));
      if (fullRows) ys = this.insertRows(state, ys); // fallback: full-width rows (neighbours grow too)
      else this.growRowsInPlace(state, ys, box);
      const oldR = cur.r + ys.filter((y) => y <= cur.r).length;
      const newR = oldR + 1;
      if (box.shape === 'choice') {
        this.placeCentred(state, oldR, run, line.slice(0, k), 0);
        const c = this.placeCentred(state, newR, run, tail, tail.search(/\S/));
        return { text: this.fromGridState(state), cursorR: newR, cursorC: c };
      }
      this.writeRun(state, oldR, run, line.slice(0, k));
      this.writeRun(state, newR, run, ' '.repeat(indent) + tail);
      return { text: this.fromGridState(state), cursorR: newR, cursorC: run.c0 + indent };
    }

    static boxBackspace(text, cur) {
      const ctx = this.caretContext(text, cur);
      if (!ctx) return null;
      const { state, run } = ctx;
      const line = this.readRun(state, cur.r, run);
      const k = cur.c - run.c0;
      // At the start of the line's text (only padding before the caret): join with the line
      // above, as in a text editor. (Right after the wall it is a wall edit: see typeInBox.)
      if (line.slice(0, k).trim() === '' && cur.r - 1 > ctx.box.r1) {
        const prevRun = this.ownedRun(ctx.boxes, ctx.box, cur.r - 1, run.c0);
        if (prevRun && prevRun.c0 === run.c0 && prevRun.end === run.end) return this.joinWithPrevious(text, cur.r, run);
      }
      if (k === 0) return { text, cursorR: cur.r, cursorC: cur.c };
      this.writeRun(state, cur.r, run, line.slice(0, k - 1) + line.slice(k));
      return { text: this.fromGridState(state), cursorR: cur.r, cursorC: cur.c - 1 };
    }

    static boxDelete(text, cur) {
      const ctx = this.caretContext(text, cur);
      if (!ctx) return null;
      const { state, box, run } = ctx;
      const line = this.readRun(state, cur.r, run);
      const k = cur.c - run.c0;
      if (line.slice(k).trim() !== '') {
        this.writeRun(state, cur.r, run, line.slice(0, k) + line.slice(k + 1));
        return { text: this.fromGridState(state), cursorR: cur.r, cursorC: cur.c };
      }
      if (cur.r + 1 >= box.r2) return { text, cursorR: cur.r, cursorC: cur.c };
      const next = this.ownedRun(ctx.boxes, box, cur.r + 1, run.c0);
      if (!next || next.c0 !== run.c0 || next.end !== run.end) return { text, cursorR: cur.r, cursorC: cur.c };
      return this.joinWithPrevious(text, cur.r + 1, run);
    }

    /**
     * Joins interior row r onto row r-1 of the same box (Backspace at the start of a line /
     * Delete at the end of the previous one), widening if needed, then removes the emptied
     * row when nothing else crosses it.
     */
    static joinWithPrevious(text, r, run) {
      let ctx = this.caretContext(text, { r, c: run.c0 });
      if (!ctx) return null;
      const { box } = ctx;
      const prevRun = r - 1 > box.r1 ? this.ownedRun(ctx.boxes, box, r - 1, run.c0) : null;
      if (!prevRun || prevRun.c0 !== run.c0 || prevRun.end !== run.end) {
        return { text, cursorR: r, cursorC: run.c0 }; // first line, or a nested box in the way: nothing to join
      }
      const prev = this.readRun(ctx.state, r - 1, run).replace(/\s+$/, '');
      const curLine = this.readRun(ctx.state, r, run).replace(/\s+$/, '');
      const joined = prev.length ? prev + curLine.replace(/^\s+/, '') : curLine;
      const caretK = prev.length ? prev.length : Math.max(0, curLine.search(/\S/));
      const room = this.ensureRoom(text, { r: r - 1, c: run.c0 }, () => joined.length);
      if (!room || room.error) return room || null;
      text = room.text;
      ctx = this.caretContext(text, room.cur);
      const { state } = ctx;
      const newBox = ctx.box;
      if (newBox.shape === 'choice') {
        const c = this.placeCentred(state, r - 1, ctx.run, joined, caretK);
        this.writeRun(state, r, ctx.run, '');
        return { text: this.fromGridState(state), cursorR: r - 1, cursorC: c };
      }
      this.writeRun(state, r - 1, ctx.run, joined);
      const rowRun = { c0: ctx.run.c0, end: ctx.run.end };
      this.writeRun(state, r, rowRun, '');
      if (newBox.shape !== 'choice' && newBox.r2 - newBox.r1 > 2 && this.canRemoveRow(state, r, newBox) &&
          !this.diamondRemovalError(state, [r], 'r', null, 'join')) {
        state.grid.splice(r, 1);
        state.rows--;
      }
      return { text: this.fromGridState(state), cursorR: r - 1, cursorC: ctx.run.c0 + caretK };
    }

    /** Clears the selected cells between a and b (a before b) that belong to `box`. */
    static clearRange(text, boxes, box, a, b) {
      const state = this.toGridState(text);
      for (let r = a.r; r <= b.r; r++) {
        if (r <= box.r1 || r >= box.r2) continue;
        const from = r === a.r ? a.c : box.c1 + 1;
        const to = r === b.r ? b.c : box.c2;
        if (a.r === b.r) {
          // Same row: delete and close the gap within the run
          const run = this.ownedRun(boxes, box, r, from);
          if (!run || to > run.end) return null;
          const line = this.readRun(state, r, run);
          this.writeRun(state, r, run, line.slice(0, from - run.c0) + line.slice(to - run.c0));
        } else {
          for (let c = from; c < to; c++) {
            const run = this.ownedRun(boxes, box, r, c + 1);
            if (run && c >= run.c0 && c < run.end) state.grid[r][c] = ' ';
          }
        }
      }
      return { text: this.fromGridState(state) };
    }

    /*************************************************************************
     * CONTEXT-MENU INSERTS: a connected shape or arrow on any side of a box
     *************************************************************************/

    /** Templates for shapes inserted from the context menu (odd widths: ports can be centred). */
    static shapeTemplate(kind) {
      if (kind === 'box') return { lines: ['+-------------+', '|  Component  |', '+-------------+'], label: 'Component' };
      if (kind === 'rbox') return { lines: ['/-------------\\', '|   Service   |', '\\-------------/'], label: 'Service' };
      if (kind === 'diamond') return { lines: this.diamondTemplate('Decision?'), label: 'Decision?' };
      return null;
    }

    /** A readable name for a box: legend key, label, or a container's own free-text label. */
    static boxName(ast, b) {
      if (b.macroKey) return `[${b.macroKey}]`;
      if (b.lines[0]) return b.lines[0];
      // (in a box with boxes inside, only a title on its first row: other text there is
      // the inner lines' labels, e.g. "dashed wire")
      const holdsBoxes = ast.boxes.some((o) => o !== b && o.r1 > b.r1 && o.r2 < b.r2 && o.c1 > b.c1 && o.c2 < b.c2);
      const inner = ast.freeTexts
        .filter((t) => t.r > b.r1 && t.r < b.r2 && t.c > b.c1 && t.c < b.c2 && t.text && (!holdsBoxes || t.r === b.r1 + 1))
        .sort((a, b2) => a.r - b2.r || a.c - b2.c)[0];
      return inner ? inner.text : 'box';
    }

    /**
     * Which box sides a right-click at (r, c) is about:
     *  - on a box's wall: that side (a corner gives two); the innermost box wins;
     *  - inside a box that holds no other boxes: all four sides;
     *  - up to three cells outside a wall: the nearest box's side (so a click in a
     *    container's empty space next to a nested box means that nested box);
     *  - anywhere else, including a container's empty space: null ("insert here").
     * Returns { box, sides, name } or null.
     */
    static hitBoxSides(rawText, r, c) {
      const ast = new DitaaParser({ extensions: true }).parse(rawText);
      const area = (b) => (b.r2 - b.r1) * (b.c2 - b.c1);
      const boxes = ast.boxes.slice().sort((a, b) => area(a) - area(b));
      const out = (b, sides) => ({ box: b, sides, name: this.boxName(ast, b) });
      for (const b of boxes) {
        const inRows = r >= b.r1 && r <= b.r2, inCols = c >= b.c1 && c <= b.c2;
        const sides = [];
        if (inRows && c === b.c2) sides.push('right');
        if (inCols && r === b.r2) sides.push('below');
        if (inRows && c === b.c1) sides.push('left');
        if (inCols && r === b.r1) sides.push('above');
        if (sides.length) return out(b, sides);
      }
      const leaf = boxes.find((b) => !b.isContainer && r > b.r1 && r < b.r2 && c > b.c1 && c < b.c2);
      if (leaf) return out(leaf, ['right', 'below', 'left', 'above']);
      let best = null;
      for (const b of boxes) {
        const inRows = r >= b.r1 && r <= b.r2, inCols = c >= b.c1 && c <= b.c2;
        const cands = [];
        if (inRows && c > b.c2 && c <= b.c2 + 3) cands.push(['right', c - b.c2]);
        if (inRows && c < b.c1 && c >= b.c1 - 3) cands.push(['left', b.c1 - c]);
        if (inCols && r > b.r2 && r <= b.r2 + 2) cands.push(['below', r - b.r2]);
        if (inCols && r < b.r1 && r >= b.r1 - 2) cands.push(['above', b.r1 - r]);
        for (const [side, d] of cands) {
          if (!best || d < best.d || (d === best.d && area(b) < area(best.b))) best = { b, side, d };
        }
      }
      return best ? out(best.b, [best.side]) : null;
    }

    /**
     * Inserts a shape (kind 'box' | 'rbox' | 'diamond') or just an arrow (kind 'arrow') on
     * `side` of `box`, joined by an arrow from a '+' port at the middle of that wall.
     * Right/below: drawn straight into empty space; otherwise room is made like typing does
     * (columns on those lines / full rows), and an existing wire there is continued through
     * the new shape. Left/above: drawn only into empty space (blank rows/columns are added at
     * the very top/left edge of the diagram); if something is in the way the user is told how
     * to make room. Returns { text, cursorR, cursorC, selC1, selC2 } or { error }.
     */
    static insertConnected(rawText, box, side, kind, opts = {}) {
      const overwrite = !!opts.overwrite; // draw over whatever is there: no room is made
      const tpl = this.shapeTemplate(kind);
      const h = tpl ? tpl.lines.length : 0;
      const w = tpl ? tpl.lines[0].length : 0;
      const horiz = side === 'left' || side === 'right';
      const GAP = horiz ? 4 : 2; // cells of arrow between the two walls
      const state = this.toGridState(rawText);
      let b = { ...box };

      // If a wire already leaves this side, attach on its line so the new shape is spliced
      // into that connection; otherwise use the middle of the wall.
      const existingPort = () => {
        const g = state.grid;
        const cell = (r, c) => (g[r] && g[r][c]) || ' ';
        if (horiz) {
          const out = side === 'right' ? b.c2 + 1 : b.c1 - 1;
          for (let r = b.r1 + 1; r < b.r2; r++) if ('-=<>'.includes(cell(r, out)) && cell(r, out) !== ' ') return r;
        } else {
          const out = side === 'below' ? b.r2 + 1 : b.r1 - 1;
          for (let c = b.c1 + 1; c < b.c2; c++) if (wireV(g[out] || [], c)) return c;
        }
        return null;
      };
      const port0 = existingPort();
      const layout = () => {
        const midR = horiz && port0 !== null ? port0 + (b.r1 - box.r1) : Math.floor((b.r1 + b.r2) / 2);
        const midC = !horiz && port0 !== null ? port0 + (b.c1 - box.c1) : Math.floor((b.c1 + b.c2) / 2);
        const arrow = [];
        let port, shape = null, tip;
        if (side === 'right') {
          port = [midR, b.c2];
          for (let i = 1; i < GAP; i++) arrow.push([midR, b.c2 + i, '-']);
          tip = [midR, b.c2 + GAP, '>'];
          if (tpl) shape = { r0: midR - Math.floor(h / 2), c0: b.c2 + GAP + 1 };
        } else if (side === 'left') {
          port = [midR, b.c1];
          for (let i = 1; i < GAP; i++) arrow.push([midR, b.c1 - i, '-']);
          tip = [midR, b.c1 - GAP, '<'];
          if (tpl) shape = { r0: midR - Math.floor(h / 2), c0: b.c1 - GAP - w };
        } else if (side === 'below') {
          port = [b.r2, midC];
          for (let i = 1; i < GAP; i++) arrow.push([b.r2 + i, midC, '|']);
          tip = [b.r2 + GAP, midC, 'v'];
          if (tpl) shape = { r0: b.r2 + GAP + 1, c0: midC - Math.floor(w / 2) };
        } else {
          port = [b.r1, midC];
          for (let i = 1; i < GAP; i++) arrow.push([b.r1 - i, midC, '|']);
          tip = [b.r1 - GAP, midC, '^'];
          if (tpl) shape = { r0: b.r1 - GAP - h, c0: midC - Math.floor(w / 2) };
        }
        arrow.push(tip);
        return { port, arrow, shape, midR, midC };
      };
      const cellsOf = (L) => {
        const cells = L.arrow.map(([r, c]) => [r, c, true]);
        if (L.shape) {
          for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) cells.push([L.shape.r0 + r, L.shape.c0 + c, false]);
        }
        return cells;
      };
      const at = (r, c) => (r >= 0 && r < state.grid.length && c >= 0 && c < (state.grid[r] || []).length ? state.grid[r][c] : ' ');
      // Free: blank everywhere, except that a wire may already run where the arrow goes /
      // straight through the shape along the arrow's line (it then continues through it).
      const blocked = (L, lenient) => cellsOf(L).find(([r, c, onArrow]) => {
        const ch = at(r, c);
        if (ch === ' ') return false;
        if (!lenient) return true;
        const onLine = horiz ? r === L.midR : c === L.midC;
        const wireCh = horiz ? ch === '-' || ch === '=' : ch === '|' || ch === ':';
        return !(onLine && wireCh) && !(onArrow && wireCh);
      });

      let L = layout();
      // Left/above of a box inside a container whose own wall is in the way: the container
      // grows to make room, the way typing spaces (or Enter) before the box would.
      if (!overwrite && (side === 'left' || side === 'above')) {
        const encl = new DitaaParser({ extensions: true }).parse(this.fromGridState(state)).boxes
          .filter((p) => p.r1 < b.r1 && p.r2 > b.r2 && p.c1 < b.c1 && p.c2 > b.c2)
          .sort((p, q) => (p.r2 - p.r1) * (p.c2 - p.c1) - (q.r2 - q.r1) * (q.c2 - q.c1))[0];
        if (encl) {
          if (side === 'left') {
            const need = encl.c1 + 2 - Math.min(...cellsOf(L).map(([, c]) => c));
            if (need > 0) {
              this.insertColumns(state, Array(need).fill(b.c1), encl.r1, encl.r2);
              b = { ...b, c1: b.c1 + need, c2: b.c2 + need };
            }
          } else {
            const need = encl.r1 + 2 - Math.min(...cellsOf(L).map(([r]) => r));
            if (need > 0) {
              this.insertRowsMovingBoxes(state, b.r1, need, b);
              b = { ...b, r1: b.r1 + need, r2: b.r2 + need };
            }
          }
          L = layout();
        }
      }
      // Past the very top/left edge of the diagram: add blank rows/columns there (the whole
      // diagram moves, as the stamp buttons do)
      const minR = Math.min(...cellsOf(L).map(([r]) => r));
      const minC = Math.min(...cellsOf(L).map(([, c]) => c));
      if (minR < 0) {
        for (let i = 0; i < -minR; i++) state.grid.unshift(Array(state.cols).fill(' '));
        state.rows += -minR;
        b = { ...b, r1: b.r1 - minR, r2: b.r2 - minR };
      }
      if (minC < 0) {
        for (const row of state.grid) for (let i = 0; i < -minC; i++) row.unshift(' ');
        b = { ...b, c1: b.c1 - minC, c2: b.c2 - minC };
        this.normalizeWidth(state);
      }
      L = layout();
      if (overwrite) {
        // nothing to check: the user chose to write over what is there
      } else if (side === 'above' || side === 'left') {
        if (blocked(L, false)) {
          return {
            error: side === 'above'
              ? 'No room above: put the cursor on the line above the box and press Enter to make space'
              : 'No room on the left: type spaces before the box to make space'
          };
        }
      } else if (blocked(L, false)) {
        // Make room the way typing does, then allow a wire to continue through
        if (side === 'right') {
          const lo = Math.min(b.r1, L.shape ? L.shape.r0 : b.r1), hi = Math.max(b.r2, L.shape ? L.shape.r0 + h - 1 : b.r2);
          this.insertColumns(state, Array(GAP + w + (tpl ? 1 : 0)).fill(b.c2 + 1), Math.max(0, lo), hi);
        } else {
          this.insertRowsMovingBoxes(state, b.r2 + 1, GAP + h, b);
        }
        L = layout();
        const hit = blocked(L, true);
        if (hit) return { error: `Not enough room ${side === 'right' ? 'to the right' : 'below'}: something crosses that space (line ${hit[0] + 1})` };
      }

      // Draw: port, arrow, shape, and '+' where an arrow enters / a wire continues
      const put = (r, c, ch) => {
        while (state.grid.length <= r) state.grid.push([]);
        const row = state.grid[r];
        while (row.length <= c) row.push(' ');
        row[c] = ch;
      };
      const [pr, pc] = L.port;
      if ('-=|:'.includes(state.grid[pr][pc])) put(pr, pc, '+');
      for (const [r, c, ch] of L.arrow) put(r, c, ch);
      let sel = null;
      if (L.shape) {
        const { r0, c0 } = L.shape;
        tpl.lines.forEach((line, i) => [...line].forEach((ch, j) => put(r0 + i, c0 + j, ch)));
        if (!horiz) {
          const entryR = side === 'below' ? r0 : r0 + h - 1;
          if (state.grid[entryR][L.midC] === '-') put(entryR, L.midC, '+');
          const farR = side === 'below' ? r0 + h - 1 : r0, beyond = side === 'below' ? r0 + h : r0 - 1;
          if (state.grid[farR][L.midC] === '-' && wireV(state.grid[beyond] || [], L.midC)) put(farR, L.midC, '+');
        } else {
          const farC = side === 'right' ? c0 + w - 1 : c0, beyond = side === 'right' ? c0 + w : c0 - 1;
          const nb = (state.grid[L.midR] || [])[beyond] || ' ';
          if ('|:'.includes(state.grid[L.midR][farC]) && '-=+'.includes(nb) && nb !== ' ') put(L.midR, farC, '+');
        }
        const li = tpl.lines.findIndex((l) => l.includes(tpl.label));
        const lc = c0 + tpl.lines[li].indexOf(tpl.label);
        sel = { r: r0 + li, c1: lc, c2: lc + tpl.label.length };
      }
      this.normalizeWidth(state);
      const tip = L.arrow[L.arrow.length - 1];
      const res = sel
        ? { text: this.fromGridState(state), cursorR: sel.r, cursorC: sel.c2, selC1: sel.c1, selC2: sel.c2 }
        : { text: this.fromGridState(state), cursorR: tip[0], cursorC: tip[1] + (side === 'right' ? 1 : 0) };
      if (overwrite) return res;
      const checked = this.guardOtherBoxes(rawText, res, 'insert here', null, tpl ? 1 : 0);
      if (!checked.error && tpl &&
          new DitaaParser({ extensions: true }).parse(checked.text).boxes.length !== new DitaaParser({ extensions: true }).parse(rawText).boxes.length + 1) {
        return { error: 'Cannot insert here: the new shape would overlap something' };
      }
      return checked;
    }

    /**
     * A shape with its top-left corner at (r, c), only if that space is empty (for ditaa 0.9,
     * opts.dialect '0.9', with a blank row / column between it and any box wall too).
     */
    static insertShapeAt(rawText, r, c, kind, opts = {}) {
      const tpl = this.shapeTemplate(kind);
      const state = this.toGridState(rawText, r + tpl.lines.length, c + tpl.lines[0].length);
      for (let i = 0; i < tpl.lines.length; i++) {
        for (let j = 0; j < tpl.lines[0].length; j++) {
          if ((state.grid[r + i][c + j] || ' ') !== ' ') return { error: 'Not enough empty space here for that shape' };
        }
      }
      if (opts.dialect === '0.9') {
        const ast = new DitaaParser({ extensions: true }).parse(rawText);
        const wall = (y, x) => ((ast.cellRole[y] && ast.cellRole[y][x]) || '') === 'box-border';
        const h = tpl.lines.length, w = tpl.lines[0].length;
        for (let y = r - 1; y <= r + h; y++) {
          for (let x = c - 1; x <= c + w; x++) {
            if ((y === r - 1 || y === r + h || x === c - 1 || x === c + w) && wall(y, x)) {
              return { error: 'ditaa 0.9 needs a blank row or column between boxes: click a cell further from that wall' };
            }
          }
        }
      }
      tpl.lines.forEach((line, i) => [...line].forEach((ch, j) => { state.grid[r + i][c + j] = ch; }));
      const li = tpl.lines.findIndex((l) => l.includes(tpl.label));
      const lc = c + tpl.lines[li].indexOf(tpl.label);
      const res = { text: this.fromGridState(state), cursorR: r + li, cursorC: lc + tpl.label.length, selC1: lc, selC2: lc + tpl.label.length };
      return this.guardOtherBoxes(rawText, res, 'insert here', null, 1);
    }

    /*************************************************************************
     * PLAIN TEXT BLOCKS: overwrite typing and rectangular (block) selections.
     * These are text operations on lines and columns, with no box logic at all.
     *************************************************************************/

    static textLines(rawText) {
      return rawText.replace(/\r\n?/g, '\n').split('\n');
    }

    /** A block's lines, all padded to the same width (a ragged paste is still a rectangle). */
    static blockLines(block) {
      const lines = this.textLines(block);
      const w = Math.max(...lines.map((l) => l.length));
      return lines.map((l) => l.padEnd(w));
    }

    /** The text of the rectangle rows r1..r2, columns c1..c2 (inclusive), padded with spaces. */
    static blockText(rawText, b) {
      const lines = this.textLines(rawText);
      const out = [];
      for (let r = b.r1; r <= b.r2; r++) out.push((lines[r] || '').padEnd(b.c2 + 1).slice(b.c1, b.c2 + 1));
      return out.join('\n');
    }

    /**
     * Writes `block` over the text with its top-left at (r, c), replacing what was there
     * (overwrite typing and paste). Lines and columns are added as needed. The caret ends
     * after the last character written.
     */
    static overwriteBlock(rawText, r, c, block) {
      r = Math.max(0, r); c = Math.max(0, c);
      const lines = this.textLines(rawText);
      const bl = this.blockLines(block);
      bl.forEach((s, i) => {
        while (lines.length <= r + i) lines.push('');
        const l = lines[r + i].padEnd(c + s.length);
        lines[r + i] = (l.slice(0, c) + s + l.slice(c + s.length)).replace(/\s+$/, '');
      });
      return { text: lines.join('\n'), cursorR: r + bl.length - 1, cursorC: c + bl[bl.length - 1].length };
    }

    /** Inserts `block` as columns at (r, c) on consecutive lines: text to its right moves over. */
    static insertBlock(rawText, r, c, block) {
      r = Math.max(0, r); c = Math.max(0, c);
      const lines = this.textLines(rawText);
      const bl = this.blockLines(block);
      bl.forEach((s, i) => {
        while (lines.length <= r + i) lines.push('');
        const l = lines[r + i].padEnd(c);
        lines[r + i] = (l.slice(0, c) + s + l.slice(c)).replace(/\s+$/, '');
      });
      return { text: lines.join('\n'), cursorR: r + bl.length - 1, cursorC: c + bl[bl.length - 1].length };
    }

    /** Number of diagram lines: the text without the trailing legend / comment block. */
    static diagramLineCount(rawText) {
      const lines = this.textLines(rawText);
      let k = lines.length;
      while (k > 0 && (lines[k - 1].trim() === '' || DitaaParser.isLegendOrCommentLine(lines[k - 1]))) k--;
      return k;
    }

    /**
     * What a block selection is: b.kind when it was chosen (Select row / column / box), else
     * 'rows' when it reaches past the end of the diagram's longest line from the left edge
     * (whole lines), 'cols' when it reaches past the diagram's last line from the top (whole
     * columns), else 'rect'. Just covering a box that happens to span the diagram is a rect.
     */
    static blockKind(rawText, b) {
      if (b.kind) return b.kind;
      const n = this.diagramLineCount(rawText);
      const width = Math.max(1, ...this.textLines(rawText).slice(0, n).map((l) => l.length));
      if (b.c1 === 0 && b.c2 >= width) return 'rows';
      if (b.r1 === 0 && b.r2 >= n && n > 0) return 'cols';
      return 'rect';
    }

    /** The rectangle to copy for a block: whole lines for rows, the diagram's lines for columns. */
    static blockCopy(rawText, b) {
      const kind = this.blockKind(rawText, b);
      let text;
      if (kind === 'rows') {
        text = this.textLines(rawText).slice(b.r1, b.r2 + 1).map((l) => l.replace(/\s+$/, '')).join('\n');
      } else if (kind === 'cols') {
        text = this.blockText(rawText, { ...b, r2: Math.min(b.r2, this.diagramLineCount(rawText) - 1) });
      } else {
        text = this.blockText(rawText, b);
      }
      return { text, kind };
    }

    /**
     * Inserts whole lines before line r: everything from line r down moves down, so vertical
     * lines in a copied row carry straight on. The caret goes to the first line inserted.
     */
    static insertTextRows(rawText, r, block, c = 0) {
      const lines = this.textLines(rawText);
      const add = this.textLines(block).map((l) => l.replace(/\s+$/, ''));
      while (lines.length < r) lines.push('');
      lines.splice(r, 0, ...add);
      return { text: lines.join('\n'), cursorR: r, cursorC: c };
    }

    /** Removes lines r1..r2: everything below moves up. */
    static deleteTextRows(rawText, r1, r2) {
      const lines = this.textLines(rawText);
      lines.splice(r1, r2 - r1 + 1);
      if (!lines.length) lines.push(''); // an empty text still has a line for the caret
      return { text: lines.join('\n'), cursorR: Math.max(0, Math.min(r1, lines.length - 1)), cursorC: 0 };
    }

    /**
     * Pastes a copied block in insert mode: rows go in as whole lines before line r, columns
     * as whole columns at column c on every diagram line (so horizontal lines through them
     * carry straight on), and a rectangle as columns at (r, c) on consecutive lines.
     */
    static pasteBlockInsert(rawText, r, c, block, kind) {
      if (kind === 'rows') return this.insertTextRows(rawText, r, block, c);
      if (kind === 'cols') {
        const fit = this.fitColumnsToDiagram(rawText, block, true);
        return { ...this.insertBlock(fit.text, 0, c, fit.block), cursorR: r, cursorC: c };
      }
      return this.insertBlock(rawText, r, c, block);
    }

    /** Pastes a copied block in overwrite mode: rows over whole lines from line r, columns from the top. */
    static pasteBlockOverwrite(rawText, r, c, block, kind) {
      if (kind === 'rows') return { ...this.overwriteBlock(rawText, r, 0, block), cursorR: r, cursorC: c };
      if (kind === 'cols') {
        const fit = this.fitColumnsToDiagram(rawText, block, false);
        return { ...this.overwriteBlock(fit.text, 0, c, fit.block), cursorR: r, cursorC: c };
      }
      return this.overwriteBlock(rawText, r, c, block);
    }

    /**
     * Whole columns go into the destination's diagram lines only, never its legend / comment
     * lines: a taller block uses the blank lines below the diagram, then gets more blank
     * lines added above that footer. With `pad`
     * (insert mode) a shorter block is padded with blanks so every diagram line shifts
     * together and stays aligned.
     */
    static fitColumnsToDiagram(rawText, block, pad) {
      const lines = this.textLines(rawText);
      const n = this.diagramLineCount(rawText);
      const bl = this.blockLines(block);
      if (bl.length > n) {
        // Blank lines right below the diagram (e.g. the rows a cut column left empty) are
        // reused first, so cutting columns and pasting them back gives back the same text
        let blank = 0;
        while (n + blank < lines.length && lines[n + blank].trim() === '') blank++;
        const add = bl.length - n - Math.min(blank, bl.length - n);
        if (add > 0) lines.splice(n + blank, 0, ...Array(add).fill(''));
      }
      if (pad) while (bl.length < n) bl.push(' '.repeat(bl[0].length));
      return { text: lines.join('\n'), block: bl.join('\n') };
    }

    /** Cut / Delete of a block: insert mode removes the room it took (lines, columns), overwrite mode blanks it. */
    static removeBlock(rawText, b, overwrite) {
      if (overwrite) return this.clearBlock(rawText, b);
      const kind = this.blockKind(rawText, b);
      if (kind === 'rows') return this.deleteTextRows(rawText, b.r1, Math.min(b.r2, this.textLines(rawText).length - 1));
      if (kind === 'cols') return this.deleteBlock(rawText, { ...b, r2: Math.min(b.r2, this.diagramLineCount(rawText) - 1) });
      return this.deleteBlock(rawText, b);
    }

    /**
     * Inserts a line before line `at` (diagram lines only) that carries vertical lines and box
     * walls straight through it, so nothing above and below comes apart. An arrowhead that
     * touched what is below keeps touching it (it moves down into the new line).
     */
    static insertContinuingRow(lines, at) {
      const A = lines[at - 1] || '', B = lines[at] || '';
      const w = Math.max(A.length, B.length);
      const row = [];
      const up = [...A], down = [...B];
      for (let c = 0; c < w; c++) {
        const a = A[c] || ' ', b = B[c] || ' ';
        const dashed = a === ':' || b === ':';
        if (a === 'v' && '-=+'.includes(b) && b !== ' ') { row.push('v'); up[c] = dashed ? ':' : '|'; continue; }
        if (b === '^' && '-=+'.includes(a) && a !== ' ') { row.push('^'); down[c] = dashed ? ':' : '|'; continue; }
        const vertA = '|:+*v^'.includes(a) && a !== ' ', vertB = '|:+*v^'.includes(b) && b !== ' ';
        const line = '|:'.includes(a) || '|:'.includes(b);
        // a vertical line that ends on a horizontal wall (or leaves one) stays on it
        const meets = (('|:'.includes(a) && '-='.includes(b)) || ('-='.includes(a) && '|:'.includes(b)) ||
          ('-=+'.includes(a) && b === 'v') || (a === '^' && '-=+'.includes(b))) && a !== ' ' && b !== ' ';
        row.push((vertA && vertB && line && a !== 'v' && b !== '^') || meets ? (dashed ? ':' : '|') : ' ');
      }
      if (at > 0) lines[at - 1] = up.join('');
      if (at < lines.length) lines[at] = down.join('');
      lines.splice(at, 0, row.join('').replace(/\s+$/, ''));
    }

    /**
     * Inserts a column before column `at` on lines 0..n-1 that carries horizontal lines and
     * box walls through. On lines outside `keep` ({ lo, hi }) the gap never changes a label:
     * inside a box whose line holds only text, it goes after that line's text (the label is
     * kept verbatim and the box's right wall still moves over with the rest of the box); in
     * free text, after the whole phrase (words, punctuation and single spaces).
     */
    static insertContinuingColumn(lines, at, n, keep = null) {
      let roleAt = () => 'empty', boxes = [];
      if (keep) {
        const ast = new DitaaParser({ extensions: true }).parse(lines.join('\n'));
        roleAt = (r, c) => (ast.cellRole[r] && ast.cellRole[r][c]) || 'empty';
        boxes = ast.boxes.slice().sort((p, q) => (p.r2 - p.r1) * (p.c2 - p.c1) - (q.r2 - q.r1) * (q.c2 - q.c1));
      }
      const plain = (r, c) => { const ro = roleAt(r, c); return ro !== 'box-border' && !ro.startsWith('wire'); };
      for (let r = 0; r < n; r++) {
        const l = (lines[r] || '').padEnd(at);
        if (keep && (r < keep.lo || r > keep.hi)) {
          const gap = (x) => { lines[r] = (l.slice(0, x) + ' ' + l.slice(x)).replace(/\s+$/, ''); };
          const box = boxes.find((b) => r > b.r1 && r < b.r2 && at > b.c1 && at < b.c2);
          if (box) {
            let textOnly = true, last = -1;
            for (let c = box.c1 + 1; c < box.c2; c++) {
              if (!plain(r, c)) textOnly = false;
              if ((l[c] || ' ') !== ' ') last = c;
            }
            if (textOnly) { gap(Math.max(at, last + 1)); continue; }
          } else {
            const text = (c) => (l[c] || ' ') !== ' ' && plain(r, c);
            if (text(at - 1) && (text(at) || (l[at] === ' ' && text(at + 1)))) {
              let x = at;
              while (text(x) || (l[x] === ' ' && text(x + 1))) x++;
              gap(x);
              continue;
            }
          }
        }
        const a = l[at - 1] || ' ', b = l[at] || ' ';
        const dashed = a === '=' || b === '=';
        let ch = ' ', left = l.slice(0, at), right = l.slice(at);
        if (a === '>' && '|:+'.includes(b) && b !== ' ') { ch = '>'; left = left.slice(0, -1) + (dashed ? '=' : '-'); }
        else if (b === '<' && '|:+'.includes(a) && a !== ' ') { ch = '<'; right = (dashed ? '=' : '-') + right.slice(1); }
        else {
          const hA = '-=+*<>'.includes(a) && a !== ' ', hB = '-=+*<>'.includes(b) && b !== ' ';
          // a horizontal line that ends on a vertical wall (or leaves one) stays on it
          const meets = (('-='.includes(a) && '|:'.includes(b)) || ('|:'.includes(a) && '-='.includes(b)) ||
            ('|:+'.includes(a) && b === '>') || (a === '<' && '|:+'.includes(b))) && a !== ' ' && b !== ' ';
          if ((hA && hB && ('-='.includes(a) || '-='.includes(b)) && a !== '>' && b !== '<') || meets) ch = dashed ? '=' : '-';
        }
        lines[r] = (left + ch + right).replace(/\s+$/, '');
      }
    }

    /**
     * Draws a box on the border of rectangle b. Where a line crosses the border the
     * crossing becomes '+', so the line stays joined. With `wrap` (insert mode) room is
     * made first: a line above and below and a column either side, continuing the lines
     * and walls that cross them, so the box goes around b without covering anything (one
     * more on a side where an arrow points in, so its arrowhead still touches what it did).
     * Otherwise (overwrite mode) the border is drawn over what is on b's edge.
     * opts: { wrap, rounded }. Returns { text, cursorR, cursorC, box }.
     */
    static drawBoxAround(rawText, b, opts = {}) {
      const lines = this.textLines(rawText);
      let { r1, c1, r2, c2 } = b;
      if (opts.wrap) {
        const n = Math.max(this.diagramLineCount(rawText), r2 + 1);
        while (lines.length < n) lines.push('');
        const ch = (r, c) => (c < 0 ? '#' : r < 0 ? ' ' : (lines[r] || '')[c] || ' ');
        const has = (s, x) => x !== ' ' && s.includes(x);
        // A side needs one more line / column where a line points in at something on the
        // block's edge (an arrowhead, or a plain line ending on a wall or '+'), so the border
        // can cross it with a '+' and a piece of the line still reaches what it reached.
        let top = 1, bottom = 1, left = 1, right = 1;
        for (let c = c1; c <= c2; c++) {
          if (ch(r1 - 1, c) === 'v' || (has('|:^', ch(r1 - 1, c)) && has('-=+', ch(r1, c)))) top = 2;
          if (ch(r2 + 1, c) === '^' || (has('|:v', ch(r2 + 1, c)) && has('-=+', ch(r2, c)))) bottom = 2;
        }
        for (let r = r1; r <= r2; r++) {
          if (ch(r, c1 - 1) === '>' || (has('-=<', ch(r, c1 - 1)) && has('|:+', ch(r, c1)))) left = 2;
          if (ch(r, c2 + 1) === '<' || (has('-=>', ch(r, c2 + 1)) && has('|:+', ch(r, c2)))) right = 2;
        }
        // Empty space already there is used as it is: a side only gets new lines / columns
        // when its border would land on something other than space or a line it can cross
        const free = (rs, cs, ok) => {
          for (let r = rs[0]; r <= rs[1]; r++) for (let c = cs[0]; c <= cs[1]; c++) if (!' '.concat(ok).includes(ch(r, c))) return false;
          return true;
        };
        const rows = [r1 - top, r2 + bottom], cols = [c1 - left, c2 + right];
        // ...and a line the border crosses must keep a piece outside it too, or whatever it
        // came from would end up touching the border instead of the line
        const outsideH = (c, o) => { for (let r = rows[0]; r <= rows[1]; r++) if (has('-=', ch(r, c)) && !' -='.includes(ch(r, o))) return false; return true; };
        const outsideV = (r, o) => { for (let c = cols[0]; c <= cols[1]; c++) if (has('|:', ch(r, c)) && !' |:'.includes(ch(o, c))) return false; return true; };
        const localL = free(rows, [c1 - left, c1 - 1], '-=>') && outsideH(c1 - left, c1 - left - 1);
        const localR = free(rows, [c2 + 1, c2 + right], '-=<') && outsideH(c2 + right, c2 + right + 1);
        const localT = r1 - top >= 0 && free([r1 - top, r1 - 1], cols, '|:v') && outsideV(r1 - top, r1 - top - 1);
        const localB = free([r2 + 1, r2 + bottom], cols, '|:^') && outsideV(r2 + bottom, r2 + bottom + 1);
        // Rows that become part of the new box as they are; every other row keeps its labels
        // (rows the border will get are made later, so the lines above / below are "other")
        const keep = { lo: localT ? r1 - top : r1, hi: localB ? r2 + bottom : r2 };
        if (!localR) for (let i = 0; i < right; i++) this.insertContinuingColumn(lines, c2 + 1 + i, n, keep);
        if (!localL) for (let i = 0; i < left; i++) this.insertContinuingColumn(lines, c1, n, keep);
        const L = localL ? 0 : left;
        if (!localB) for (let i = 0; i < bottom; i++) this.insertContinuingRow(lines, r2 + 1 + i);
        if (!localT) for (let i = 0; i < top; i++) this.insertContinuingRow(lines, r1);
        const T = localT ? 0 : top;
        r1 += T - top; r2 += T + bottom; c1 += L - left; c2 += L + right;
      }
      if (r2 - r1 < 1 || c2 - c1 < 1) return { error: 'Select at least 2×2 characters to draw a box' };
      const get = (r, c) => (lines[r] || '')[c] || ' ';
      const put = (r, c, ch) => {
        while (lines.length <= r) lines.push('');
        const l = lines[r].padEnd(c + 1);
        lines[r] = l.slice(0, c) + ch + l.slice(c + 1);
      };
      const corner = opts.rounded ? ['/', '\\', '\\', '/'] : ['+', '+', '+', '+'];
      for (let c = c1 + 1; c < c2; c++) {
        for (const r of [r1, r2]) put(r, c, '|:v^+'.includes(get(r, c)) && get(r, c) !== ' ' ? '+' : '-');
      }
      for (let r = r1 + 1; r < r2; r++) {
        for (const c of [c1, c2]) put(r, c, '-=<>+'.includes(get(r, c)) && get(r, c) !== ' ' ? '+' : '|');
      }
      put(r1, c1, corner[0]); put(r1, c2, corner[1]); put(r2, c1, corner[2]); put(r2, c2, corner[3]);
      const text = lines.map((l) => l.replace(/\s+$/, '')).join('\n');
      return { text, cursorR: r1 + 1, cursorC: c1 + 2, box: { r1, c1, r2, c2 } };
    }

    /**
     * Moves the characters of block b by one cell (dr, dc) together: they are lifted, the
     * cells they leave become blank, and they are put down one cell over. Nothing else moves,
     * with two obvious exceptions: a line attached to the block on the side it moves away
     * from stretches to follow it (an arrowhead moves along), and a line the block moves
     * into along its length gets one cell shorter (as long as some of it is left).
     * Anything else in the way: overwrite mode writes over it; insert mode makes room going
     * right or down (a column / line is made before the block, carrying the lines and walls
     * through and keeping labels elsewhere intact) and refuses left or up.
     * Returns { text, cursorR, cursorC, block } or { error }.
     */
    static moveBlock(rawText, b, dr, dc, opts = {}) {
      if (b.r1 + dr < 0) return { error: 'The block is at the top already: move the rest down instead' };
      if (b.c1 + dc < 0) return { error: 'The block is at the left edge already: move the rest right instead' };
      const lines = this.textLines(rawText);
      const get = (r, c) => (r < 0 || c < 0 ? ' ' : (lines[r] || '')[c] || ' ');
      const inside = (r, c) => r >= b.r1 && r <= b.r2 && c >= b.c1 && c <= b.c2;
      // Only what the parser reads as a line counts as one (a 'v' or '-' in prose is text)
      const roles = new DitaaParser({ extensions: true }).parse(rawText).cellRole;
      const wire = (r, c) => r >= 0 && c >= 0 && /^wire/.test((roles[r] && roles[r][c]) || '');
      const edge = (ch) => ch !== ' ' && '|:+-=<>^v/\\*'.includes(ch);
      const along = dc ? '-=<>' : '|:^v'; // line characters running the way the block moves
      const isAlong = (r, c) => { const ch = get(r, c); return ch !== ' ' && along.includes(ch) && wire(r, c); };
      let blocked = false;
      const heads = []; // arrowheads of lines that get shorter: they step back along their line
      // (the whole leading edge is checked, so in OVR every shortened line keeps its arrowhead)
      for (let r = b.r1 + dr; r <= b.r2 + dr; r++) {
        for (let c = b.c1 + dc; c <= b.c2 + dc; c++) {
          if (inside(r, c)) continue;
          const ch = get(r, c);
          if (ch === ' ') continue;
          // A line attached to the block's edge, running on past this cell: it gets shorter
          // (two cells must be left, so an arrow keeps a shaft behind its arrowhead)
          if (isAlong(r, c) && isAlong(r + dr, c + dc) && isAlong(r + 2 * dr, c + 2 * dc) && edge(get(r - dr, c - dc))) {
            if ('<>^v'.includes(ch)) heads.push([r + dr, c + dc, ch]);
            continue;
          }
          blocked = true;
        }
      }
      const moved = { r1: b.r1 + dr, c1: b.c1 + dc, r2: b.r2 + dr, c2: b.c2 + dc };
      const done = (text) => ({ text, cursorR: moved.r1, cursorC: moved.c1, block: moved });
      const makeRoom = blocked && !opts.overwrite;
      if (makeRoom && (dr < 0 || dc < 0)) {
        return { error: `Something is in the way ${dr < 0 ? 'above' : 'on the left'}: move it first, or switch to OVR to move over it` };
      }
      let out;
      if (makeRoom) {
        // Make room: a column / line before the block moves it (and what's beside it) over
        out = lines.slice();
        const n = Math.max(this.diagramLineCount(rawText), b.r2 + 1);
        while (out.length < n) out.push('');
        if (dc > 0) this.insertContinuingColumn(out, b.c1, n, { lo: b.r1, hi: b.r2 });
        else this.insertContinuingRow(out, b.r1);
      } else {
        const block = this.blockText(rawText, b);
        out = this.textLines(this.overwriteBlock(this.clearBlock(rawText, b).text, moved.r1, moved.c1, block).text);
      }
      const put = (r, c, ch) => {
        while (out.length <= r) out.push('');
        const l = out[r].padEnd(c + 1);
        out[r] = l.slice(0, c) + ch + l.slice(c + 1);
      };
      if (!makeRoom) for (const [r, c, ch] of heads) put(r, c, ch);
      // (both when lifted and when room was made) Lines attached on the side the block moved
      // away from follow it across the gap: an
      // arrowhead pointing at the block moves up to it; any other line end (a shaft, an
      // arrowhead pointing away, a junction) gets a piece of shaft to reach it
      const fill = (o, dashed) => (dc ? (o === '=' || dashed ? '=' : '-') : (o === ':' || dashed ? ':' : '|'));
      const toward = dc > 0 ? '>' : dc < 0 ? '<' : dr > 0 ? 'v' : '^';
      const ends = dc ? '-=+*<>' : '|:+*^v';
      for (let i = dc ? b.r1 : b.c1; i <= (dc ? b.r2 : b.c2); i++) {
        const [or, oc] = dc ? [i, dc > 0 ? b.c1 - 1 : b.c2 + 1] : [dr > 0 ? b.r1 - 1 : b.r2 + 1, i];
        const [gr, gc] = dc ? [i, dc > 0 ? b.c1 : b.c2] : [dr > 0 ? b.r1 : b.r2, i];
        const [nr, nc] = [gr + dr, gc + dc];
        const o = get(or, oc), e = (out[nr] || '')[nc] || ' ';
        if (((out[gr] || '')[gc] || ' ') !== ' ') continue; // the gap is already bridged
        if (o === ' ' || !ends.includes(o) || !wire(or, oc) || !edge(e)) continue;
        if (o === toward) {
          put(gr, gc, o);
          put(or, oc, fill(get(or - dr, oc - dc)));
        } else {
          put(gr, gc, fill(o, get(or - dr, oc - dc) === (dc ? '=' : ':')));
        }
      }
      return done(out.map((l) => l.replace(/\s+$/, '')).join('\n'));
    }

    /**
     * Moves block b by any offset (a drag and drop): it is lifted (its cells become blank)
     * and put down with its top-left at (r1 + dr, c1 + dc). Where it lands on empty space it
     * is just placed there. Where it would land on something: overwrite mode writes over it;
     * insert mode makes room by putting the block in as columns there (what's beside it on
     * those lines moves over), as pasting a block does. Returns { text, cursorR, cursorC, block }.
     */
    static dragBlock(rawText, b, dr, dc, opts = {}) {
      dr = Math.max(dr, -b.r1);
      dc = Math.max(dc, -b.c1);
      const block = this.blockText(rawText, b);
      const lifted = this.clearBlock(rawText, b).text;
      const moved = { r1: b.r1 + dr, c1: b.c1 + dc, r2: b.r2 + dr, c2: b.c2 + dc };
      const lines = this.textLines(lifted);
      let empty = true;
      for (let r = moved.r1; r <= moved.r2 && empty; r++) {
        for (let c = moved.c1; c <= moved.c2; c++) if (((lines[r] || '')[c] || ' ') !== ' ') { empty = false; break; }
      }
      const res = empty || opts.overwrite
        ? this.overwriteBlock(lifted, moved.r1, moved.c1, block)
        : this.insertBlock(lifted, moved.r1, moved.c1, block);
      return { text: res.text, cursorR: moved.r1, cursorC: moved.c1, block: moved };
    }

    /**
     * Deletes the line (connection) through cell (r, c), following it along its straight
     * runs, round its corners and straight through crossings (the other line keeps its
     * crossing cell), to its ends. It stops at a box (a '+' port on the wall becomes plain
     * wall again; a container wall it passed through is mended and the line followed on
     * inside) and where it meets another line at a T (a '+' left joining a straight line
     * becomes plain line). Returns { text, cursorR, cursorC, count } or { error }.
     */
    static deleteLine(rawText, r, c) {
      const ast = new DitaaParser({ extensions: true }).parse(rawText);
      const lines = this.textLines(rawText);
      const get = (y, x) => (y < 0 || x < 0 ? ' ' : (lines[y] || '')[x] || ' ');
      const role = (y, x) => (y < 0 || x < 0 ? 'empty' : (ast.cellRole[y] && ast.cellRole[y][x]) || 'empty');
      const isWire = (y, x) => role(y, x).startsWith('wire');
      if (!isWire(r, c)) return { error: 'Right-click on a line to delete it' };
      const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]]; // up right down left
      const horiz = (d) => d === 1 || d === 3;
      const H = "-=<>+*.'", V = "|:^v+*.'"; // ('.' and "'" are a line's rounded corners)
      const JOINS = "+*.'";
      const fits = (ch, d) => ch !== ' ' && (horiz(d) ? H : V).includes(ch);
      const isCorner = (y, x) => ast.boxes.some((b) => (y === b.r1 || y === b.r2) && (x === b.c1 || x === b.c2));
      // Directions a wire cell runs in
      const dirsOf = (y, x) => {
        const ch = get(y, x);
        if ('-=<>'.includes(ch)) return [1, 3];
        if ('|:^v'.includes(ch)) return [0, 2];
        // '+' / '*' / a rounded corner: every side something joins it (a line running that
        // way, or any box wall: a line touching a wall is attached to it)
        return [0, 1, 2, 3].filter((d) => {
          const ny = y + DIRS[d][0], nx = x + DIRS[d][1];
          return (fits(get(ny, nx), d) && isWire(ny, nx)) || role(ny, nx) === 'box-border';
        });
      };
      const gone = new Map(); // "y,x" -> new character
      const key = (y, x) => `${y},${x}`;
      const set = (y, x, ch) => gone.set(key(y, x), [y, x, ch]);
      const wallChar = (y, x, d) => { // the plain wall a port / crossing on it becomes
        const [a, b] = horiz(d) ? [get(y - 1, x), get(y + 1, x)] : [get(y, x - 1), get(y, x + 1)];
        if (horiz(d)) return a === ':' || b === ':' ? ':' : '|';
        return a === '=' || b === '=' ? '=' : '-';
      };
      const lineChar = (y, x, d) => { // what a crossing cell becomes when our line (going d) is removed
        const [a, b] = horiz(d) ? [get(y - 1, x), get(y + 1, x)] : [get(y, x - 1), get(y, x + 1)];
        if (horiz(d)) return a === ':' || b === ':' ? ':' : '|';
        return a === '=' || b === '=' ? '=' : '-';
      };
      // Walk from (y, x) in direction d until the line ends
      const walk = (y, x, d) => {
        for (let guard = 0; guard < 100000; guard++) {
          let ny = y + DIRS[d][0], nx = x + DIRS[d][1];
          // a spaced dashed line ('= = = >'): hop over a gap the parser reads as part of the
          // line (a plain space between two separate lines is not one)
          if (horiz(d) && get(ny, nx) === ' ' && isWire(ny, nx) && '=<>'.includes(get(ny, nx + DIRS[d][1])) &&
              get(ny, nx + DIRS[d][1]) !== ' ' && isWire(ny, nx + DIRS[d][1])) {
            nx += DIRS[d][1];
          }
          const ch = get(ny, nx);
          if (gone.has(key(ny, nx)) || !fits(ch, d)) return;
          if (role(ny, nx) === 'box-border') {
            if (isCorner(ny, nx)) return;
            const beyondY = ny + DIRS[d][0], beyondX = nx + DIRS[d][1];
            if (ch !== '-' && ch !== '=' && ch !== '|' && ch !== ':') set(ny, nx, wallChar(ny, nx, d));
            // through a container's wall: follow the line on the other side
            if (fits(get(beyondY, beyondX), d) && isWire(beyondY, beyondX)) { y = ny; x = nx; continue; }
            return;
          }
          if (!isWire(ny, nx)) return;
          if (JOINS.includes(ch)) {
            const ds = dirsOf(ny, nx);
            const back = (d + 2) % 4;
            const others = ds.filter((k) => k !== back);
            if (ds.length >= 4) { // a crossing: keep the other line, go straight on
              set(ny, nx, lineChar(ny, nx, d));
              y = ny; x = nx;
              continue;
            }
            if (ds.length === 3) { // a T: stop; a '+' left on a straight line becomes plain line
              if (others.length === 2 && (others[0] + 2) % 4 === others[1]) set(ny, nx, lineChar(ny, nx, (others[0] + 1) % 4));
              return;
            }
            set(ny, nx, ' ');
            if (others.length === 1) { y = ny; x = nx; d = others[0]; continue; } // a corner
            return;
          }
          set(ny, nx, ' ');
          y = ny; x = nx;
        }
      };
      const start = dirsOf(r, c);
      if (JOINS.includes(get(r, c)) && start.length > 2) {
        return { error: 'That is where lines meet: right-click on one of the lines instead' };
      }
      set(r, c, ' ');
      for (const d of start) walk(r, c, d);
      for (const [y, x, ch] of gone.values()) {
        while (lines.length <= y) lines.push('');
        const l = lines[y].padEnd(x + 1);
        lines[y] = l.slice(0, x) + ch + l.slice(x + 1);
      }
      const count = [...gone.values()].filter(([, , ch]) => ch === ' ').length;
      const out = lines.map((l) => l.replace(/\s+$/, ''));
      const before = this.textLines(rawText);
      // Lines at the end that only held the deleted line go too (blank lines already there stay)
      while (out.length > 1 && out[out.length - 1] === '' && (before[out.length - 1] || '').trim() !== '') out.pop();
      return { text: out.join('\n'), cursorR: Math.min(r, out.length - 1), cursorC: c, count };
    }

    /**
     * The line (connection) through cell (r, c), end to end: { cells: [{ r, c, ch, cross,
     * wall }], ends: [end0, end1] } where an end is { kind: 'wall', r, c, box } (the wall
     * cell it meets), { kind: 'free' } or { kind: 'join' } (it runs into another line at a
     * T). Crossings (another line, or a container's wall) are part of it. Null when (r, c)
     * isn't on a line, or is where lines meet.
     */
    static traceLine(rawText, r, c, ctx = null) {
      const ast = ctx ? ctx.ast : new DitaaParser({ extensions: true }).parse(rawText);
      const lines = ctx ? ctx.lines : this.textLines(rawText);
      const get = (y, x) => (y < 0 || x < 0 ? ' ' : (lines[y] || '')[x] || ' ');
      const role = (y, x) => (y < 0 || x < 0 ? 'empty' : (ast.cellRole[y] && ast.cellRole[y][x]) || 'empty');
      const isWire = (y, x) => role(y, x).startsWith('wire');
      if (!isWire(r, c)) return null;
      const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];
      const horiz = (d) => d === 1 || d === 3;
      const H = "-=<>+*.'", V = "|:^vV+*.'", JOINS = "+*.'";
      const fits = (ch, d) => ch !== ' ' && (horiz(d) ? H : V).includes(ch);
      const boxAt = (y, x) => ast.boxes.find((b) => ((y === b.r1 || y === b.r2) && x >= b.c1 && x <= b.c2) || ((x === b.c1 || x === b.c2) && y >= b.r1 && y <= b.r2));
      const isCorner = (y, x) => ast.boxes.some((b) => (y === b.r1 || y === b.r2) && (x === b.c1 || x === b.c2));
      const dirsOf = (y, x) => {
        const ch = get(y, x);
        if ('-=<>'.includes(ch)) return [1, 3];
        if ('|:^vV'.includes(ch)) return [0, 2];
        return [0, 1, 2, 3].filter((d) => {
          const ny = y + DIRS[d][0], nx = x + DIRS[d][1];
          return (fits(get(ny, nx), d) && isWire(ny, nx)) || role(ny, nx) === 'box-border';
        });
      };
      const walk = (y, x, d) => {
        const cells = [];
        for (let guard = 0; guard < 100000; guard++) {
          const ny = y + DIRS[d][0], nx = x + DIRS[d][1];
          const ch = get(ny, nx);
          if (role(ny, nx) === 'box-border') {
            // (touching a box's corner isn't being attached to it: the line just ends there)
            if (isCorner(ny, nx)) return { cells, end: { kind: 'free' } };
            // (an arrowhead set in the wall, pointing into the box, is a connection point too)
            const inlineHead = (d === 2 ? 'vV' : '^><'[[0, 1, 3].indexOf(d)]).includes(ch);
            if (!'-=|:+'.includes(ch) && !inlineHead) return { cells, end: { kind: 'blocked' } };
            const by = ny + DIRS[d][0], bx = nx + DIRS[d][1];
            const box = boxAt(ny, nx);
            // through a container's wall: the line goes on inside (or out)
            if (box && box.isContainer && fits(get(by, bx), d) && isWire(by, bx)) {
              cells.push({ r: ny, c: nx, ch, wall: true });
              y = ny; x = nx;
              continue;
            }
            return { cells, end: { kind: 'wall', r: ny, c: nx, box, ch } };
          }
          if (!fits(ch, d) || !isWire(ny, nx)) return { cells, end: { kind: 'free' } };
          if (JOINS.includes(ch)) {
            const ds = dirsOf(ny, nx);
            const back = (d + 2) % 4;
            const others = ds.filter((k) => k !== back);
            if (ds.length >= 4) { cells.push({ r: ny, c: nx, ch, cross: true }); y = ny; x = nx; continue; }
            if (ds.length === 3) {
              // a T: the line it joins runs straight through here (hostH: left-right), or bends
              const straight = others.length === 2 && (others[0] + 2) % 4 === others[1];
              return { cells, end: { kind: 'join', r: ny, c: nx, ch, hostH: straight ? horiz(others[0]) : null } };
            }
            cells.push({ r: ny, c: nx, ch });
            if (others.length === 1) { y = ny; x = nx; d = others[0]; continue; }
            return { cells, end: { kind: 'free' } };
          }
          cells.push({ r: ny, c: nx, ch });
          y = ny; x = nx;
        }
        return { cells, end: { kind: 'blocked' } };
      };
      const ch0 = get(r, c);
      const ds = dirsOf(r, c);
      if (JOINS.includes(ch0) && ds.length !== 2) return null;
      const [d0, d1] = ds.length === 2 ? ds : [ds[0], (ds[0] + 2) % 4];
      const a = walk(r, c, d0), b = walk(r, c, d1);
      const cells = [...a.cells.reverse(), { r, c, ch: ch0 }, ...b.cells];
      // (a line that closes on itself isn't a connection)
      if (new Set(cells.map((p) => `${p.r},${p.c}`)).size !== cells.length) return null;
      return { cells, ends: [a.end, b.end], ast };
    }

    /**
     * Moves part of a line one step (dr, dc), keeping it connected: the straight run (segment)
     * through (r, c) moves sideways, the runs on either side of it grow or shrink to follow,
     * and an end on a box wall slides along that wall. Asked to move a run along its own
     * length, the run beside it on that side moves instead (so a left-right run's left
     * neighbour moves left). A straight line between two boxes moves with both its ends.
     * The line keeps its style (dashed, arrowheads, '+' connection points).
     * Returns { text, cursorR, cursorC } or { error }.
     */
    static moveLine(rawText, r, c, dr, dc, opts = {}) {
      const t = this.traceLine(rawText, r, c);
      if (!t) return { error: 'Put the caret on a line (not where lines meet) to move it' };
      // (a box move: the end next to opts.anchor is on the moved box, whose wall already has
      // its '+' one step on: that end goes with it, and the wall at the anchor is left alone)
      if (opts.anchor) {
        const A = opts.anchor;
        const near = (p) => Math.abs(p.r - A.r) + Math.abs(p.c - A.c) === 1;
        const i = near(t.cells[0]) ? 0 : near(t.cells[t.cells.length - 1]) ? 1 : -1;
        if (i < 0) return { error: 'The line isn’t on the box' };
        t.ends[i] = { kind: 'wall', r: A.r, c: A.c, box: A.box, ch: null, anchored: true };
      }
      if (t.ends.some((e) => e.kind === 'join' && e.hostH === null)) return { error: 'This line joins another line at its bend: move or delete that one first' };
      if (t.ends.some((e) => e.kind === 'blocked')) return { error: 'This line ends on a box corner: it can’t be moved' };
      const P = t.cells;
      const n = P.length;
      const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];
      const dirOf = (p, q) => DIRS.findIndex(([y, x]) => y === Math.sign(q.r - p.r) && x === Math.sign(q.c - p.c));
      const horiz = (d) => d === 1 || d === 3;
      // vertices: the ends and every bend
      const V = [0];
      for (let i = 1; i < n - 1; i++) if (dirOf(P[i - 1], P[i]) !== dirOf(P[i], P[i + 1])) V.push(i);
      if (n > 1) V.push(n - 1);
      const pt = (i) => ({ r: P[i].r, c: P[i].c });
      let verts = V.map(pt);
      const [e0, e1] = t.ends;
      // orientation of segment k (a one-cell line: from its walls or its character)
      const segH = (k) => {
        if (verts.length > 1) return verts[k].r === verts[k + 1].r;
        if (e0.kind === 'wall') return e0.r === P[0].r;
        return '-=<>'.includes(P[0].ch);
      };
      const segs = Math.max(1, verts.length - 1);
      const onSeg = (k) => {
        const a = verts[k], b = verts[Math.min(k + 1, verts.length - 1)];
        return r >= Math.min(a.r, b.r) && r <= Math.max(a.r, b.r) && c >= Math.min(a.c, b.c) && c <= Math.max(a.c, b.c);
      };
      const moveH = dc !== 0;
      let cand = [...Array(segs).keys()].filter(onSeg);
      // at a bend: the run that can move this way
      let k = cand.find((j) => segH(j) !== moveH);
      if (k === undefined) {
        // along the run: its neighbour on that side moves instead
        const j = cand[0];
        if (segs > 1) {
          const a = verts[j], b = verts[j + 1];
          const towardB = moveH ? Math.sign(b.c - a.c) === dc : Math.sign(b.r - a.r) === dr;
          const nb = towardB ? j + 1 : j - 1;
          if (nb >= 0 && nb < segs) k = nb;
        }
        if (k === undefined) {
          return { error: `This part of the line runs ${segH(j) ? 'left-right: move it up or down' : 'up-down: move it left or right'}` };
        }
      }
      // shift the run's two vertices (one for a one-cell line)
      const nv = verts.map((v) => ({ ...v }));
      for (const i of new Set([k, Math.min(k + 1, nv.length - 1)])) { nv[i].r += dr; nv[i].c += dc; }
      // ends on a wall slide along it; an end joining another line slides along that line
      const fixedEnd = (e) => e.kind === 'wall' || e.kind === 'join';
      const ports = [e0, e1].map((e) => (fixedEnd(e) ? { r: e.r, c: e.c } : null));
      const src = this.textLines(rawText);
      const srcAt = (y, x) => (y < 0 || x < 0 ? ' ' : (src[y] || '')[x] || ' ');
      if (k === 0 && ports[0]) ports[0] = { r: ports[0].r + dr, c: ports[0].c + dc };
      if (k === segs - 1 && ports[1]) ports[1] = { r: ports[1].r + dr, c: ports[1].c + dc };
      if ([e0, e1].some((e, i) => e.anchored && ports[i].r === e.r && ports[i].c === e.c)) return { error: 'The line’s end can’t go with the box this way' };
      for (const [i, e] of [[0, e0], [1, e1]]) {
        if (!ports[i] || (ports[i].r === e.r && ports[i].c === e.c)) continue;
        const p = ports[i];
        if (e.kind === 'join') {
          if (!(e.hostH ? '-=' : '|:').includes(srcAt(p.r, p.c)) || srcAt(p.r, p.c) === ' ') {
            return { error: 'The line can’t move further: its end would leave the line it joins' };
          }
          continue;
        }
        const b = e.anchored ? opts.anchor.box : e.box;
        const onWall = ((p.r === b.r1 || p.r === b.r2) && p.c > b.c1 && p.c < b.c2) || ((p.c === b.c1 || p.c === b.c2) && p.r > b.r1 && p.r < b.r2);
        if (!onWall) return { error: 'The line can’t move further: its end would leave the box’s wall' };
      }
      // cells of the new route; runs that shrank to nothing go, and the route must not fold back
      let pts = nv.filter((v, i) => i === 0 || v.r !== nv[i - 1].r || v.c !== nv[i - 1].c);
      const cells = [];
      for (let i = 0; i < pts.length; i++) {
        if (i === 0) { cells.push({ ...pts[0] }); continue; }
        const a = pts[i - 1], b = pts[i];
        if (a.r !== b.r && a.c !== b.c) return { error: 'The line can’t move that way' };
        const sr = Math.sign(b.r - a.r), sc = Math.sign(b.c - a.c);
        for (let y = a.r + sr, x = a.c + sc; ; y += sr, x += sc) { cells.push({ r: y, c: x }); if (y === b.r && x === b.c) break; }
      }
      if (new Set(cells.map((p) => `${p.r},${p.c}`)).size !== cells.length) return { error: 'The line can’t move further: it would run back over itself' };
      // (checked before anything changes: a cell off the top or left edge doesn't exist)
      if (cells.some((p) => p.r < 0 || p.c < 0)) return { error: 'The line can’t move past the edge of the drawing' };
      // each end still leaves its wall straight out
      const m = cells.length;
      const out0 = ports[0] && (m > 1 ? dirOf(ports[0], cells[0]) === dirOf(cells[0], cells[1]) : true);
      const out1 = ports[1] && (m > 1 ? dirOf(cells[m - 2], cells[m - 1]) === dirOf(cells[m - 1], ports[1]) : true);
      if ((ports[0] && !out0) || (ports[1] && !out1)) return { error: 'The line can’t move further: it would bend right at the wall' };
      if (ports[0] && ports[1] && m === 1 && (ports[0].r !== ports[1].r && ports[0].c !== ports[1].c)) return { error: 'The line can’t move that way' };

      // take the old line out (crossings give the other line back its cell)
      const state = this.toGridState(rawText, Math.max(...cells.map((p) => p.r)) + 2, Math.max(...cells.map((p) => p.c)) + 2);
      const g = state.grid;
      const at = (y, x) => (y < 0 || x < 0 || !g[y] ? ' ' : g[y][x] || ' ');
      const wallOrLine = (y, x, vertical) => {
        const [p, q] = vertical ? [at(y - 1, x), at(y + 1, x)] : [at(y, x - 1), at(y, x + 1)];
        return vertical ? (p === ':' || q === ':' ? ':' : '|') : (p === '=' || q === '=' ? '=' : '-');
      };
      const dashed = P.some((p) => !p.cross && !p.wall && '=:'.includes(p.ch));
      const HEADS = '<>^vV';
      const headAt = [HEADS.includes(P[0].ch), HEADS.includes(P[n - 1].ch)];
      // each cell keeps the character it had (where it was, or where the moved run was)
      const oldCh = new Map(P.filter((p) => !p.cross && !p.wall).map((p) => [`${p.r},${p.c}`, p.ch]));
      const keepCh = (y, x, h) => {
        for (const ch of [oldCh.get(`${y},${x}`), oldCh.get(`${y - dr},${x - dc}`)]) if (ch && (h ? '-=' : '|:').includes(ch)) return ch;
        return h ? '-' : '|';
      };
      P.forEach((p, i) => {
        // a crossing / wall crossing: our line ran the other way through it
        const ours = n > 1 ? horiz(dirOf(P[i === 0 ? 0 : i - 1], P[i === 0 ? 1 : i])) : segH(0);
        g[p.r][p.c] = p.cross || p.wall ? wallOrLine(p.r, p.c, ours) : ' ';
      });
      const portCh = [e0, e1].map((e) => (fixedEnd(e) ? e.ch : null));
      const role0 = (y, x) => (y < 0 || x < 0 ? 'empty' : (t.ast.cellRole[y] && t.ast.cellRole[y][x]) || 'empty');
      [e0, e1].forEach((e, i) => {
        if (e.anchored || !fixedEnd(e) || !'+*^v<>V'.includes(e.ch) || !ports[i] || (ports[i].r === e.r && ports[i].c === e.c)) return;
        // a '+' (or '*') point the line left becomes plain wall (or line) again, unless another
        // line still runs into it from the other side (text there, e.g. a label inside the
        // box, doesn't count)
        const vertical = e.kind === 'join' ? !e.hostH : e.c === e.box.c1 || e.c === e.box.c2;
        // (a line, by its role: a label's 'V' or '>' next to the wall isn't one)
        const other = vertical ? [[e.r, e.c - 1], [e.r, e.c + 1]] : [[e.r - 1, e.c], [e.r + 1, e.c]];
        const runsIn = ([y, x]) => at(y, x) !== ' ' && (vertical ? '-=<>+*' : '|:^vV+*').includes(at(y, x)) && role0(y, x).startsWith('wire');
        if (!other.some(runsIn)) g[e.r][e.c] = wallOrLine(e.r, e.c, vertical);
      });
      // a label in the line's way moves out of it (a label beside a line moving sideways
      // keeps a space from it), if there's room: words on one row, single spaces between
      const newCells = new Set(cells.map((p) => `${p.r},${p.c}`));
      const isText = (y, x) => at(y, x) !== ' ' && !role0(y, x).startsWith('wire') && role0(y, x) !== 'box-border';
      const pushed = new Set();
      const pushLabel = (y, x) => {
        let a = x, b = x;
        while (isText(y, a - 1) || (at(y, a - 1) === ' ' && isText(y, a - 2))) a--;
        while (isText(y, b + 1) || (at(y, b + 1) === ' ' && isText(y, b + 2))) b++;
        if (pushed.has(`${y},${a}`)) return;
        const free = (yy, xx) => yy >= 0 && xx >= 0 && at(yy, xx) === ' ' && !newCells.has(`${yy},${xx}`);
        if (dc) {
          const nx = dc > 0 ? b + 1 : a - 1;
          // (and it doesn't come to touch whatever is beyond it)
          if (!free(y, nx) || (nx + dc >= 0 && at(y, nx + dc) !== ' ')) return;
          if (dc > 0) { for (let k = b; k >= a; k--) g[y][k + 1] = g[y][k]; g[y][a] = ' '; }
          else { for (let k = a; k <= b; k++) g[y][k - 1] = g[y][k]; g[y][b] = ' '; }
          pushed.add(`${y},${a + dc}`);
        } else {
          for (let k = a; k <= b; k++) if (!free(y + dr, k)) return;
          // (nor touch text already on that row: "Foo" next to "Bar" would read "FooBar")
          if ((a > 0 && at(y + dr, a - 1) !== ' ') || at(y + dr, b + 1) !== ' ') return;
          for (let k = a; k <= b; k++) { g[y + dr][k] = g[y][k]; g[y][k] = ' '; }
          pushed.add(`${y + dr},${a}`);
        }
      };
      cells.forEach((p, i) => {
        if (isText(p.r, p.c)) pushLabel(p.r, p.c);
        const upDown = [cells[i - 1], cells[i + 1]].some((q) => q && q.c === p.c);
        if (dc && upDown && isText(p.r, p.c + dc)) pushLabel(p.r, p.c + dc);
      });
      // draw the new route
      const ast = new DitaaParser({ extensions: true }).parse(this.fromGridState(state));
      const role = (y, x) => (ast.cellRole[y] && ast.cellRole[y][x]) || 'empty';
      const isPort = (y, x) => ports.some((p) => p && p.r === y && p.c === x);
      const touchesWall = (y, x) => DIRS.some(([a, b]) => role(y + a, x + b) === 'box-border' && !isPort(y + a, x + b));
      // (a bend is a '+', which joins every line next to it)
      const mine = new Set(cells.map((p) => `${p.r},${p.c}`));
      const touchesLine = (y, x) => DIRS.some(([a, b]) => role(y + a, x + b).startsWith('wire') && !isPort(y + a, x + b) && !mine.has(`${y + a},${x + b}`));
      const HEAD = ['^', '>', 'v', '<'];
      const draw = [];
      for (let i = 0; i < m; i++) {
        const p = cells[i];
        const inD = i > 0 ? dirOf(cells[i - 1], p) : ports[0] ? dirOf(ports[0], p) : m > 1 ? dirOf(p, cells[1]) : segH(0) ? 1 : 0;
        const outD = i < m - 1 ? dirOf(p, cells[i + 1]) : ports[1] ? dirOf(p, ports[1]) : inD;
        const ch = at(p.r, p.c), ro = role(p.r, p.c);
        const bend = inD !== outD;
        let out;
        if (ch === ' ') out = bend ? '+' : keepCh(p.r, p.c, horiz(inD));
        else if (!bend && ro === 'wire-h' && '-='.includes(ch) && !horiz(inD)) out = '+';
        else if (!bend && ro === 'wire-v' && '|:'.includes(ch) && horiz(inD)) out = '+';
        else if (!bend && ro === 'box-border' && '-=|:'.includes(ch) && (('-='.includes(ch)) !== horiz(inD))) {
          const b = ast.boxes.find((x) => this.portDirections([x], p.r, p.c).length);
          if (!b || !b.isContainer) return { error: 'The line can’t move there: a box is in the way' };
          out = '+';
        } else {
          // (the whole word, not just its first letter)
          let a = p.c, b = p.c;
          while (at(p.r, a - 1) !== ' ' && !role(p.r, a - 1).startsWith('wire')) a--;
          while (at(p.r, b + 1) !== ' ' && !role(p.r, b + 1).startsWith('wire')) b++;
          const word = g[p.r].slice(a, b + 1).join('');
          return { error: `The line can’t move there: “${word}” is in the way` };
        }
        if ((bend || out === '+') && touchesWall(p.r, p.c) && ro !== 'box-border') return { error: 'The line can’t move there: a bend or crossing would touch a box' };
        if (bend && touchesLine(p.r, p.c)) return { error: 'The line can’t move there: a bend would touch another line' };
        draw.push([p.r, p.c, out, inD, outD]);
      }
      // (still dashed: the one '=' or ':' may have gone with a run that shrank)
      if (dashed && !draw.some(([, , ch]) => '=:'.includes(ch))) {
        const d = draw.find(([, , ch]) => '-|'.includes(ch));
        if (d) d[2] = d[2] === '-' ? '=' : ':';
      }
      for (const [y, x, ch] of draw) g[y][x] = ch;
      // arrowheads stay on their ends, with a straight shaft
      if (headAt[0] && m > 0) {
        if (m > 1 && draw[1][2] === '+') return { error: 'The line can’t move further: no room for the arrowhead’s shaft' };
        g[cells[0].r][cells[0].c] = HEAD[(draw[0][3] + 2) % 4];
      }
      if (headAt[1] && m > 0) {
        if (m > 1 && draw[m - 2][2] === '+') return { error: 'The line can’t move further: no room for the arrowhead’s shaft' };
        g[cells[m - 1].r][cells[m - 1].c] = HEAD[draw[m - 1][4]];
      }
      ports.forEach((p, i) => { if (p && portCh[i] && '+*^v<>V'.includes(portCh[i])) g[p.r][p.c] = portCh[i]; });
      this.normalizeWidth(state);
      // the caret moves with the run it was on
      const moved = onSeg(k) ? { r: r + dr, c: c + dc } : (() => { const a = nv[k], b = nv[Math.min(k + 1, nv.length - 1)]; return { r: Math.round((a.r + b.r) / 2), c: Math.round((a.c + b.c) / 2) }; })();
      const res = { text: this.fromGridState(state), cursorR: moved.r, cursorC: moved.c, line: cells };
      return this.guardOtherBoxes(rawText, res, 'move the line');
    }

    /**
     * The style of the line through (r, c): { dashed, heads: [atStart, atEnd] } (an arrowhead
     * at either end), or null when there is no line there.
     */
    static lineStyle(rawText, r, c) {
      const t = this.traceLine(rawText, r, c);
      if (!t) return null;
      const P = t.cells;
      return {
        dashed: P.some((p) => !p.cross && !p.wall && '=:'.includes(p.ch)),
        heads: [P[0], P[P.length - 1]].map((p) => '<>^vV'.includes(p.ch)),
        ends: t.ends.map((e) => e.kind),
        cells: P.map((p) => `${p.r},${p.c}`).join(' ')
      };
    }

    /**
     * Restyles the line through (r, c): style.dashed (all its straight runs '=' / ':', or
     * '-' / '|'), style.heads [atStart, atEnd] (an arrowhead pointing out of each end, or
     * not). Bends, crossings and points on walls stay as they are. Returns
     * { text, cursorR, cursorC } or { error }.
     */
    static setLineStyle(rawText, r, c, style = {}) {
      const t = this.traceLine(rawText, r, c);
      if (!t) return { error: 'Put the caret on a line (not where lines meet) to change its style' };
      const P = t.cells;
      const n = P.length;
      const cur = this.lineStyle(rawText, r, c);
      const dashed = style.dashed === undefined ? cur.dashed : style.dashed;
      const heads = style.heads || cur.heads;
      const state = this.toGridState(rawText);
      const g = state.grid;
      const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];
      const dirOf = (p, q) => DIRS.findIndex(([y, x]) => y === Math.sign(q.r - p.r) && x === Math.sign(q.c - p.c));
      const HEAD = ['^', '>', 'v', '<'];
      // which way a cell runs: from its character, or (an arrowhead) from its neighbour in the line
      const horizAt = (i) => {
        const ch = P[i].ch;
        if ('-=<>'.includes(ch)) return true;
        if ('|:^vV'.includes(ch)) return false;
        const q = P[i === 0 ? 1 : i - 1];
        return q ? q.r === P[i].r : true;
      };
      // (a dashed line alternates -=-= or |:|:, as a connection is drawn)
      const straight = (i) => this.lineChar(horizAt(i), dashed, i);
      P.forEach((p, i) => {
        if (p.cross || p.wall || !'-=|:'.includes(p.ch)) return;
        g[p.r][p.c] = straight(i);
      });
      for (const k of [0, 1]) {
        const i = k ? n - 1 : 0;
        const p = P[i];
        const isHead = '<>^vV'.includes(p.ch);
        if (p.cross || p.wall || (!isHead && !'-=|:'.includes(p.ch))) {
          if (heads[k]) return { error: 'There’s no room for an arrowhead at that end of the line (it ends in a bend or a crossing)' };
          continue;
        }
        if (n === 1 && heads[0] && heads[1]) return { error: 'This line is one cell long: it has room for one arrowhead' };
        if (heads[k]) {
          // pointing out of the line: from its neighbour (or towards the wall it ends on)
          const e = t.ends[k];
          let d;
          if (n > 1) d = dirOf(P[k ? n - 2 : 1], p);
          else if (e.kind === 'wall' || e.kind === 'join') d = dirOf(p, e);
          else d = horizAt(i) ? (k ? 1 : 3) : (k ? 2 : 0);
          const want = HEAD[d];
          g[p.r][p.c] = isHead && (p.ch === want || (want === 'v' && p.ch === 'V')) ? p.ch : want;
        } else if (isHead) {
          g[p.r][p.c] = straight(i);
        }
      }
      // 2. the finished line: each arrowhead has a straight cell of line behind it (plain
      // ditaa needs that shaft), and a dashed line still has a dash
      const at = (p) => g[p.r][p.c];
      for (const k of [0, 1]) {
        const i = k ? n - 1 : 0;
        if (!'<>^vV'.includes(at(P[i]))) continue;
        const q = P[k ? n - 2 : 1];
        if (!q || !'-=|:'.includes(at(q))) {
          return { error: heads[0] && heads[1] ? 'This line is too short for an arrowhead at both ends: each needs a cell of line behind it'
            : 'There’s no room for an arrowhead there: it needs a straight cell of line behind it' };
        }
      }
      if (dashed && !P.some((p) => !p.cross && !p.wall && '=:'.includes(at(p)))) {
        // (the dash went where an arrowhead now is: put it on another straight cell)
        const q = P.find((p) => !p.cross && !p.wall && '-|'.includes(at(p)));
        if (!q) return { error: 'This line is too short to be dashed (it has no straight part)' };
        g[q.r][q.c] = at(q) === '-' ? '=' : ':';
      }
      return { text: this.fromGridState(state), cursorR: r, cursorC: c };
    }

    /** Blanks the rectangle (overwrite mode cut / delete): nothing else moves. */
    static clearBlock(rawText, b) {
      const blank = Array(b.r2 - b.r1 + 1).fill(' '.repeat(b.c2 - b.c1 + 1)).join('\n');
      return { ...this.overwriteBlock(rawText, b.r1, b.c1, blank), cursorR: b.r1, cursorC: b.c1 };
    }

    /** Removes the rectangle's columns from its lines (insert mode cut / delete): text to its right moves left. */
    static deleteBlock(rawText, b) {
      const lines = this.textLines(rawText);
      for (let r = b.r1; r <= b.r2 && r < lines.length; r++) {
        const l = lines[r];
        lines[r] = (l.slice(0, b.c1) + l.slice(b.c2 + 1)).replace(/\s+$/, '');
      }
      return { text: lines.join('\n'), cursorR: b.r1, cursorC: b.c1 };
    }

    /*************************************************************************
     * CONNECTIONS: '+' endpoints on box walls, joined by a routed line
     *************************************************************************/

    /**
     * The wall cell of `box` nearest to (r, c) on one of `sides` (corners excluded), and
     * the side it is on. Returns { r, c, side } or null for a box too small to have one.
     */
    static nearestWallCell(box, sides, r, c) {
      const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      let best = null;
      for (const side of sides) {
        let cell;
        if (side === 'right' || side === 'left') {
          if (box.r2 - box.r1 < 2) continue;
          cell = { r: clamp(r, box.r1 + 1, box.r2 - 1), c: side === 'right' ? box.c2 : box.c1 };
        } else {
          if (box.c2 - box.c1 < 2) continue;
          cell = { r: side === 'below' ? box.r2 : box.r1, c: clamp(c, box.c1 + 1, box.c2 - 1) };
        }
        const d = Math.abs(cell.r - r) + Math.abs(cell.c - c);
        if (!best || d < best.d) best = { ...cell, side, d };
      }
      return best && { r: best.r, c: best.c, side: best.side };
    }

    /**
     * Puts a connection point '+' on the wall of `hit.box` nearest to (r, c).
     * Returns { text, cursorR, cursorC, port: { r, c } } or { error }.
     */
    static placePort(rawText, hit, r, c) {
      const cell = this.nearestWallCell(hit.box, hit.sides, r, c);
      if (!cell) return { error: 'This box is too small for a connection point there' };
      const state = this.toGridState(rawText);
      const ch = state.grid[cell.r][cell.c];
      if (!'-=|:+'.includes(ch) || ch === ' ') return { error: 'A connection point can only go on a straight part of a wall' };
      state.grid[cell.r][cell.c] = '+';
      const res = { text: this.fromGridState(state), cursorR: cell.r, cursorC: cell.c, port: { r: cell.r, c: cell.c } };
      return this.guardOtherBoxes(rawText, res, 'place a connection point');
    }

    /**
     * "Connect to here": draws a connection from the point `a` to the wall of `hit.box` near
     * (r, c). The end point goes on the wall cell nearest the click; if no clean route reaches
     * that cell, the next nearest cells on the same wall are tried. Returns the
     * connectPorts result for the first one that works, or the first error.
     */
    /**
     * A straight line instead of one with a bend when the click is up to `reach` cells off
     * it: the end slides along its wall onto the start's row (or column); else the start, a
     * connection point of its own, slides onto the end's. Null when neither gives one.
     */
    static straightSnap(rawText, a, cells, r, c, opts, reach = 2) {
      const g = this.toGridState(rawText).grid;
      const at = (rr, cc) => (g[rr] && g[rr][cc]) || ' ';
      const ast = new DitaaParser({ extensions: true }).parse(rawText);
      const aDirs = this.portDirections(ast.boxes, a.r, a.c).map((x) => x.d);
      if (!aDirs.length && at(a.r, a.c) !== ' ') return null; // (a line end: no snapping)
      const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];
      // cells strictly between p and q on one row / column, all empty
      const clear = (p, q) => {
        if (p.r !== q.r && p.c !== q.c) return false;
        const dr = Math.sign(q.r - p.r), dc = Math.sign(q.c - p.c);
        const n = Math.abs(q.r - p.r) + Math.abs(q.c - p.c);
        if (n < 2) return false;
        for (let k = 1; k < n; k++) if (at(p.r + dr * k, p.c + dc * k) !== ' ') return false;
        // leaving a wall: outward (or inward) along the line
        if (aDirs.length && !aDirs.some((d) => DIRS[d][0] === dr && DIRS[d][1] === dc)) return false;
        return true;
      };
      const near = (cell) => Math.abs(cell.r - r) + Math.abs(cell.c - c) <= reach;
      // 1. the end slides onto the start's row / column
      for (const cell of cells) {
        if (!near(cell) || !clear(a, cell) || !'-=|:+'.includes(at(cell.r, cell.c))) continue;
        const res = this.connectPorts(rawText, a, cell, opts);
        if (!res.error) return res;
      }
      // 2. the start (a connection point of its own on a wall) slides to the end's row / column
      const end = cells[0];
      if (!aDirs.length || !end || at(a.r, a.c) !== '+') return null;
      const box = ast.boxes.find((b) => this.portDirections([b], a.r, a.c).length);
      if (!box) return null;
      const vertical = a.c === box.c1 || a.c === box.c2;
      const s = vertical ? { r: end.r, c: a.c } : { r: a.r, c: end.c };
      const span = vertical ? s.r > box.r1 && s.r < box.r2 : s.c > box.c1 && s.c < box.c2;
      if (!span || Math.abs(s.r - a.r) + Math.abs(s.c - a.c) > reach || (s.r === a.r && s.c === a.c)) return null;
      // only a point nothing else is attached to moves
      const beside = vertical ? [at(a.r, a.c - 1), at(a.r, a.c + 1)] : [at(a.r - 1, a.c), at(a.r + 1, a.c)];
      if (beside.some((ch) => ch !== ' ')) return null;
      if (!'-=|:'.includes(at(s.r, s.c)) || !clear(s, end)) return null;
      const state = this.toGridState(rawText);
      const along = vertical ? [at(a.r - 1, a.c), at(a.r + 1, a.c)] : [at(a.r, a.c - 1), at(a.r, a.c + 1)];
      state.grid[a.r][a.c] = vertical ? (along.includes(':') ? ':' : '|') : (along.includes('=') ? '=' : '-');
      state.grid[s.r][s.c] = '+';
      const moved = this.fromGridState(state);
      const res = this.connectPorts(moved, s, end, opts);
      return res.error ? null : res;
    }

    static connectToWall(rawText, a, hit, r, c, opts = {}) {
      const b = hit.box;
      const cells = [];
      for (const side of hit.sides) {
        if (side === 'right' || side === 'left') {
          for (let rr = b.r1 + 1; rr < b.r2; rr++) cells.push({ r: rr, c: side === 'right' ? b.c2 : b.c1 });
        } else {
          for (let cc = b.c1 + 1; cc < b.c2; cc++) cells.push({ r: side === 'below' ? b.r2 : b.r1, c: cc });
        }
      }
      cells.sort((p, q) => (Math.abs(p.r - r) + Math.abs(p.c - c)) - (Math.abs(q.r - r) + Math.abs(q.c - c)));
      // A click a row or two off a straight line (a trackpad isn't that exact) still gets
      // the straight line, without a needless bend
      const straight = this.straightSnap(rawText, a, cells, r, c, opts);
      if (straight) return straight;
      let firstError = null;
      for (const cell of cells.slice(0, 16)) {
        const res = this.connectPorts(rawText, a, cell, opts);
        if (!res.error) return res;
        firstError = firstError || res;
      }
      return firstError || { error: 'Put the end point on a straight part of a box wall' };
    }

    /**
     * Where a click near (r, c) puts a connection end: on a box wall when the click is on a
     * wall, right next to one, or inside a (non-container) box; otherwise on the line or the
     * empty cell clicked. Returns { kind: 'wall', hit } | { kind: 'wire' | 'free' } | null.
     */
    static connectionTarget(rawText, r, c) {
      const ast = new DitaaParser({ extensions: true }).parse(rawText);
      const g = this.toGridState(rawText, r + 1, c + 1).grid;
      const kind = this.endpointKind(ast, g, { r, c });
      if (kind === 'wire') return { kind };
      const hit = this.hitBoxSides(rawText, r, c);
      if (hit) {
        const w = this.nearestWallCell(hit.box, hit.sides, r, c);
        const inLeaf = !hit.box.isContainer && r > hit.box.r1 && r < hit.box.r2 && c > hit.box.c1 && c < hit.box.c2;
        if (w && (inLeaf || Math.abs(w.r - r) + Math.abs(w.c - c) <= 1)) return { kind: 'wall', hit };
      }
      return kind === 'free' ? { kind } : null;
    }

    /**
     * "Start connection here": on a wall a '+' port is placed; on a line or empty space
     * nothing changes yet. Returns { text, cursorR, cursorC, port } or { error }.
     */
    static startConnection(rawText, r, c) {
      const t = this.connectionTarget(rawText, r, c);
      if (!t) return { error: 'Start a connection on a box wall, a line or empty space (not on text)' };
      if (t.kind === 'wall') return this.placePort(rawText, t.hit, r, c);
      return { text: rawText, cursorR: r, cursorC: c, port: { r, c } };
    }

    /** "Connect to here": finishes a connection from `a` at the place clicked. */
    static connectTo(rawText, a, r, c, opts = {}) {
      const t = this.connectionTarget(rawText, r, c);
      if (!t) return { error: 'End the connection on a box wall, a line or empty space (not on text)' };
      if (t.kind === 'wall') return this.connectToWall(rawText, a, t.hit, r, c, opts);
      return this.connectPorts(rawText, a, { r, c }, opts);
    }

    /** Directions a line can leave a wall point in: outward, and inward for a container. */
    static portDirections(boxes, r, c) {
      const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]]; // up right down left
      const out = [];
      for (const b of boxes) {
        const corner = (r === b.r1 || r === b.r2) && (c === b.c1 || c === b.c2);
        if (corner || r < b.r1 || r > b.r2 || c < b.c1 || c > b.c2) continue;
        let d = -1;
        if (r === b.r1) d = 0;
        else if (c === b.c2) d = 1;
        else if (r === b.r2) d = 2;
        else if (c === b.c1) d = 3;
        if (d === -1) continue;
        out.push({ d, box: b });
        if (b.isContainer) out.push({ d: (d + 2) % 4, box: b });
      }
      return out.map((x) => x.d).filter((d, i, a) => a.indexOf(d) === i).map((d) => ({ d, delta: DIRS[d] }));
    }

    /**
     * What a connection endpoint at p is: 'wall' (a straight part of a box wall), 'wire' (a
     * cell of an existing line, which the new line joins), 'free' (an empty cell: the line
     * starts or ends right there) or null (text, or a box corner).
     */
    static endpointKind(ast, grid, p) {
      const ro = (ast.cellRole[p.r] && ast.cellRole[p.r][p.c]) || 'empty';
      const ch = (grid[p.r] && grid[p.r][p.c]) || ' ';
      if (ro === 'box-border') return this.portDirections(ast.boxes, p.r, p.c).length && '-=|:+'.includes(ch) ? 'wall' : null;
      if (ro.startsWith('wire-')) return 'wire';
      return ch === ' ' ? 'free' : null;
    }

    /**
     * Draws a connection from `a` to `b` ({ r, c } cells). Each end can be on a box wall
     * (it becomes a '+' port), on an existing line (the new line joins it: a '+' where it
     * meets the line from the side, or it just continues a line end) or in empty space (the
     * line starts / ends right there). The line is routed with horizontal and vertical
     * segments, leaving and entering walls at right angles, around boxes and text. It may
     * cross a container's wall (that cell becomes '+') or, when there is no other way,
     * another line (the crossing becomes '+'); both cost extra, as do turns, so it prefers
     * clean routes. The arrowhead (opts.arrow) goes on the end unless it joins a line;
     * opts.arrow 'both' puts one on the start as well.
     * opts: { dashed, arrow }. Returns { text, cursorR, cursorC } or { error }.
     */
    static connectPorts(rawText, a, b, opts = {}) {
      const parser = new DitaaParser({ extensions: true });
      const ast0 = parser.parse(rawText);
      const g0 = this.toGridState(rawText).grid;
      const kindA = this.endpointKind(ast0, g0, a);
      const kindB = this.endpointKind(ast0, g0, b);
      if (!kindA) return { error: 'The start point is no longer on a wall, a line or empty space: start the connection again' };
      if (!kindB) return { error: 'End the connection on a box wall, a line or empty space (not on text or a corner)' };
      if (a.r === b.r && a.c === b.c) return { error: 'Pick a different point to connect to' };
      const ALL = [0, 1, 2, 3].map((d) => ({ d, delta: [[-1, 0], [0, 1], [1, 0], [0, -1]][d] }));
      const startDirs = kindA === 'wall' ? this.portDirections(ast0.boxes, a.r, a.c) : ALL;
      const endDirs = kindB === 'wall' ? this.portDirections(ast0.boxes, b.r, b.c) : ALL;

      // The search grid must hold both ends (a free end can be past the text), or cell keys alias
      const R = Math.max(ast0.numRows, a.r + 1, b.r + 1) + 8;
      const C = Math.max(ast0.numCols, a.c + 1, b.c + 1) + 40;
      const state = this.toGridState(rawText, R, C);
      const g = state.grid;
      if (kindB === 'wall') g[b.r][b.c] = '+';
      const ast = parser.parse(this.fromGridState(state));
      const role = (r, c) => (ast.cellRole[r] && ast.cellRole[r][c]) || 'empty';
      const owners = new Map();
      for (const bx of ast.boxes) {
        for (let r = bx.r1; r <= bx.r2; r++) for (let c = bx.c1; c <= bx.c2; c++) {
          if (r !== bx.r1 && r !== bx.r2 && c !== bx.c1 && c !== bx.c2) continue;
          const k = r * C + c;
          if (!owners.has(k)) owners.set(k, []);
          owners.get(k).push(bx);
        }
      }
      const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];
      const horiz = (d) => d === 1 || d === 3;
      // Wall and line ends are entered from beside them; a free end is part of the route
      const isEnd = (r, c) => (r === a.r && c === a.c) || (kindB !== 'free' && r === b.r && c === b.c);
      // cost of entering (r, c) moving in direction d; crossing cells can't be turned on
      const enter = (r, c, d) => {
        if (r < 0 || c < 0 || r >= R || c >= C || isEnd(r, c)) return null;
        const ch = g[r][c] || ' ';
        const ro = role(r, c);
        if (ro === 'empty') return ch === ' ' ? { cost: 1, cross: false } : null;
        if (ro === 'box-border') {
          const own = owners.get(r * C + c) || [];
          if (!own.length || !own.every((bx) => bx.isContainer)) return null;
          for (const bx of own) {
            const corner = (r === bx.r1 || r === bx.r2) && (c === bx.c1 || c === bx.c2);
            const hWall = r === bx.r1 || r === bx.r2;
            if (corner || hWall === horiz(d)) return null; // only straight across a wall
          }
          // (ditaa 0.9 draws a gap either side of the wall, and a nested box connects only
          // to its siblings there: avoid it more)
          return { cost: opts.dialect === '0.9' ? 60 : 20, cross: true };
        }
        // Crossing another line: the '+' joins all four ways, so never right next to a wall
        // (it would look attached to that box)
        const wallBeside = (dr, dc) => role(r + dr, c + dc) === 'box-border' || role(r - dr, c - dc) === 'box-border';
        if (ro === 'wire-h' && (ch === '-' || ch === '=') && !horiz(d) && !wallBeside(0, 1)) return { cost: 25, cross: true };
        if (ro === 'wire-v' && (ch === '|' || ch === ':') && horiz(d) && !wallBeside(1, 0)) return { cost: 25, cross: true };
        return null;
      };
      // Separate lanes (ditaa 0.9 draws lines that hug a wall or another line badly): a cell
      // right next to a box, or running beside a parallel line, costs more
      const nearWall = (r, c) => DIRS.some(([dr, dc]) => !isEnd(r + dr, c + dc) && role(r + dr, c + dc) === 'box-border');
      const besideLine = (r, c, d) => (horiz(d)
        ? [role(r - 1, c), role(r + 1, c)].includes('wire-h')
        : [role(r, c - 1), role(r, c + 1)].includes('wire-v'));

      // A turn is drawn '+', which joins all four neighbours: it must not touch a wall other
      // than the two endpoints, or the line would look attached to that box.
      // It must not touch an existing line either (a wire cell that would join it from
      // that side), except the route's own previous / next cells.
      const joinsFrom = (nr, nc, k) => {
        const ro = role(nr, nc), ch = g[nr] ? g[nr][nc] : ' ';
        if (ro === 'wire-corner' || ro === 'wire-junction') return true;
        if (k === 1 || k === 3) return ro === 'wire-h' || (ro === 'wire-arrow' && (ch === '<' || ch === '>'));
        return ro === 'wire-v' || (ro === 'wire-arrow' && (ch === '^' || ch === 'v'));
      };
      const cornerOk = (r, c, d, nd) => DIRS.every(([dr, dc], k) => {
        const nr = r + dr, nc = c + dc;
        if (isEnd(nr, nc)) return true;
        if (k === (d + 2) % 4 || k === nd) return true; // where the route comes from / goes to
        return role(nr, nc) !== 'box-border' && !joinsFrom(nr, nc, k);
      });
      // Dijkstra over (cell, direction)
      const TURN = 3;
      const withHead = opts.arrow !== false && kindB !== 'wire';
      // opts.arrow 'both': an arrowhead on the start too (not where it joins a line), with a
      // straight shaft behind it, like the end's
      const startHead = opts.arrow === 'both' && kindA !== 'wire';
      const depth = new Map(); // cells from the start along the best path
      const key = (r, c, d) => (r * C + c) * 4 + d;
      const dist = new Map(), prev = new Map(), crossAt = new Set();
      const heap = [];
      const push = (cost, r, c, d) => {
        heap.push([cost, r, c, d]);
        let i = heap.length - 1;
        while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
      };
      const pop = () => {
        const top = heap[0], last = heap.pop();
        if (heap.length) {
          heap[0] = last;
          let i = 0;
          for (;;) {
            const l = 2 * i + 1, rr = l + 1;
            let m = i;
            if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
            if (rr < heap.length && heap[rr][0] < heap[m][0]) m = rr;
            if (m === i) break;
            [heap[m], heap[i]] = [heap[i], heap[m]];
            i = m;
          }
        }
        return top;
      };
      if (kindA === 'free') {
        for (const { d } of startDirs) {
          const k = key(a.r, a.c, d);
          dist.set(k, 0);
          prev.set(k, null);
          depth.set(k, 0);
          push(0, a.r, a.c, d);
        }
      }
      for (const { d } of kindA === 'free' ? [] : startDirs) {
        const r = a.r + DIRS[d][0], c = a.c + DIRS[d][1];
        const e = enter(r, c, d);
        if (!e || e.cross) continue;
        const k = key(r, c, d);
        dist.set(k, e.cost);
        prev.set(k, null);
        depth.set(k, 0);
        push(e.cost, r, c, d);
      }
      const goals = new Map(); // key -> true when arriving there moving into b
      for (const { d } of endDirs) {
        if (kindB === 'free') { goals.set(key(b.r, b.c, d), true); continue; }
        const r = b.r + DIRS[d][0], c = b.c + DIRS[d][1];
        goals.set(key(r, c, (d + 2) % 4), true);
      }
      let found = null;
      while (heap.length) {
        const [cost, r, c, d] = pop();
        const k = key(r, c, d);
        if (cost > dist.get(k)) continue;
        // (plain ditaa: an arrowhead needs a shaft, so the head can't be the route's only cell)
        const headOnly = withHead && prev.get(k) === null && kindA !== 'free';
        // (with both heads: head, shaft, ..., head)
        const tooShort = startHead && depth.get(k) < (withHead ? 2 : 1);
        if (goals.has(k) && !crossAt.has(r * C + c) && !headOnly && !tooShort) { found = k; break; }
        const here = crossAt.has(r * C + c);
        for (let nd = 0; nd < 4; nd++) {
          if (nd === (d + 2) % 4) continue;
          if (here && nd !== d) continue;
          if (nd !== d && !cornerOk(r, c, d, nd)) continue;
          // the start head and its shaft go straight: no turn on them
          if (startHead && nd !== d && depth.get(k) < 2) continue;
          const nr = r + DIRS[nd][0], nc = c + DIRS[nd][1];
          const e = enter(nr, nc, nd);
          if (!e) continue;
          const nk = key(nr, nc, nd);
          // the cell before the arrowhead is its shaft: straight on into it, not a corner or crossing
          if (withHead && goals.has(nk) && (nd !== d || here)) continue;
          if (startHead && e.cross && depth.get(k) < 1) continue; // nor a crossing on the shaft
          const ncost = cost + e.cost + (nd !== d ? TURN : 0) + (nearWall(nr, nc) ? 4 : 0) + (besideLine(nr, nc, nd) ? 4 : 0);
          if (ncost < (dist.has(nk) ? dist.get(nk) : Infinity)) {
            dist.set(nk, ncost);
            prev.set(nk, k);
            depth.set(nk, depth.get(k) + 1);
            if (e.cross) crossAt.add(nr * C + nc);
            push(ncost, nr, nc, nd);
          }
        }
      }
      if (found === null && startHead) {
        // no room for the start's shaft: still connect, with the end's arrowhead only
        const res = this.connectPorts(rawText, a, b, { ...opts, arrow: true });
        if (!res.error) res.note = 'no room for a straight shaft behind the start arrowhead, so only the end has one';
        return res;
      }
      if (found === null) return { error: 'No route found between the two points (boxes or text are in the way)' };

      // Walk back, then draw
      const cells = [];
      for (let k = found; k !== null; k = prev.get(k)) {
        const d = k % 4, rc = (k - d) / 4;
        cells.unshift({ r: Math.floor(rc / C), c: rc % C, d });
      }
      const lastCell = cells[cells.length - 1];
      const intoB = kindB === 'free' ? lastCell.d : (endDirs.find(({ d }) =>
        lastCell.r === b.r + DIRS[d][0] && lastCell.c === b.c + DIRS[d][1]) || endDirs[0]).d ^ 2;
      const HEAD = ['^', '>', 'v', '<'];
      const straight = (d) => (horiz(d) ? (opts.dashed ? '=' : '-') : (opts.dashed ? ':' : '|'));
      // A line end the new line meets: continuing it keeps it straight, from the side it's a '+'
      // (an arrowhead it continues becomes line, in the style of the line behind it)
      const join = (p, d) => {
        const ch = g[p.r][p.c];
        const along = (chars) => [[0, -1], [0, 1], [-1, 0], [1, 0]]
          .map(([dr, dc]) => (g[p.r + dr] || [])[p.c + dc]).find((x) => x && chars.includes(x));
        if ('-='.includes(ch)) return horiz(d) ? ch : '+';
        if ('|:'.includes(ch)) return horiz(d) ? '+' : ch;
        if ('<>'.includes(ch)) return horiz(d) ? along('-=') || straight(d) : '+';
        if ('^v'.includes(ch)) return horiz(d) ? '+' : along('|:') || straight(d);
        return '+';
      };
      cells.forEach((cell, i) => {
        const inD = cell.d;
        const outD = i < cells.length - 1 ? cells[i + 1].d : intoB;
        const crossing = crossAt.has(cell.r * C + cell.c) && role(cell.r, cell.c) !== 'empty';
        let ch;
        if (crossing || inD !== outD) ch = '+';
        else ch = Grid2DEditor.lineChar(horiz(inD), opts.dashed, i);
        if (i === cells.length - 1 && opts.arrow !== false && kindB !== 'wire') ch = HEAD[intoB];
        else if (i === 0 && startHead && cells.length > 1) ch = HEAD[(cells[1].d + 2) % 4]; // pointing back at the start
        g[cell.r][cell.c] = ch;
      });
      // ditaa 0.9: a crossing of a container's wall is written detached (line, gap, wall,
      // gap, line), the way 0.9 draws it, when there's a straight run either side
      if (opts.dialect === '0.9') {
        const lineCh = (ch) => '-=|:'.includes(ch) && ch !== ' ';
        cells.forEach((cell, i) => {
          if (role(cell.r, cell.c) !== 'box-border' || i < 2 || i > cells.length - 3) return;
          const run = [i - 2, i - 1, i + 1, i + 2];
          if (!run.every((j) => cells[j].d === cell.d && lineCh(g[cells[j].r][cells[j].c]))) return;
          g[cells[i - 1].r][cells[i - 1].c] = ' ';
          g[cells[i + 1].r][cells[i + 1].c] = ' ';
          const [p1, p2] = horiz(cell.d) ? [g[cell.r - 1][cell.c], g[cell.r + 1][cell.c]] : [g[cell.r][cell.c - 1], g[cell.r][cell.c + 1]];
          g[cell.r][cell.c] = horiz(cell.d) ? (p1 === ':' || p2 === ':' ? ':' : '|') : (p1 === '=' || p2 === '=' ? '=' : '-');
        });
      }
      if (kindA === 'wire') g[a.r][a.c] = join(a, cells[0].d);
      if (kindB === 'wire') g[b.r][b.c] = join(b, intoB);
      this.normalizeWidth(state);
      const res = { text: this.fromGridState(state), cursorR: lastCell.r, cursorC: lastCell.c };
      // Boxes must all survive (a container wall crossing becomes '+', still a wall); the
      // wiring changes by design, so only boxes are checked. Joining lines may close a
      // shape on purpose (e.g. mending a box's wall), so new boxes are allowed then.
      const mending = kindA !== 'wall' || kindB !== 'wall';
      return this.guardOtherBoxes(rawText, res, 'connect', null, mending ? Infinity : 0, false);
    }
  }

  const api = { COLOR_MAP, DitaaParser, Grid2DEditor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.DitaaEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

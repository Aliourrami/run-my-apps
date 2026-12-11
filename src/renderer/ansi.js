'use strict';
// Turns raw terminal output into tokens the log view can draw:
// styled text, line breaks, and carriage returns (used by progress lines).
// Colour codes are kept, every other escape sequence is dropped.

(function (global) {
  const ESCAPE = /\x1b\[([0-9;?]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\^_]|\r\n|\n|\r/g;
  const COMPLETE_ESCAPE = /^(?:\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\^_])/;
  const CUBE = [0, 95, 135, 175, 215, 255];

  function xterm256(n) {
    if (n >= 232) {
      const v = 8 + (n - 232) * 10;
      return `rgb(${v},${v},${v})`;
    }
    const i = n - 16;
    return `rgb(${CUBE[Math.floor(i / 36)]},${CUBE[Math.floor((i % 36) / 6)]},${CUBE[i % 6]})`;
  }

  class AnsiParser {
    constructor() {
      this.reset();
    }

    reset() {
      this.carry = '';
      this.style = { bold: false, dim: false, italic: false, underline: false, fg: null, color: null };
    }

    _applySgr(params) {
      const codes = params === '' ? [0] : params.split(';').map((p) => Number(p) || 0);
      const s = this.style;
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        if (c === 0) Object.assign(s, { bold: false, dim: false, italic: false, underline: false, fg: null, color: null });
        else if (c === 1) s.bold = true;
        else if (c === 2) s.dim = true;
        else if (c === 3) s.italic = true;
        else if (c === 4) s.underline = true;
        else if (c === 22) { s.bold = false; s.dim = false; }
        else if (c === 23) s.italic = false;
        else if (c === 24) s.underline = false;
        else if (c >= 30 && c <= 37) { s.fg = c - 30; s.color = null; }
        else if (c >= 90 && c <= 97) { s.fg = c - 90 + 8; s.color = null; }
        else if (c === 39) { s.fg = null; s.color = null; }
        else if (c === 38 || c === 48) {
          // Extended colour: 38;5;n or 38;2;r;g;b. Background (48) is parsed only to skip its arguments.
          const mode = codes[i + 1];
          if (mode === 5) {
            const n = codes[i + 2];
            if (c === 38 && n !== undefined) {
              if (n < 16) { s.fg = n; s.color = null; } else { s.fg = null; s.color = xterm256(n); }
            }
            i += 2;
          } else if (mode === 2) {
            if (c === 38) { s.fg = null; s.color = `rgb(${codes[i + 2] || 0},${codes[i + 3] || 0},${codes[i + 4] || 0})`; }
            i += 4;
          }
        }
      }
    }

    _className() {
      const s = this.style;
      let cls = '';
      if (s.bold) cls += ' a-bold';
      if (s.dim) cls += ' a-dim';
      if (s.italic) cls += ' a-italic';
      if (s.underline) cls += ' a-underline';
      if (s.fg !== null) cls += ` a-fg${s.fg}`;
      return cls.trim();
    }

    /** Returns tokens: {t:'text', text, cls, color} | {t:'nl'} | {t:'cr'}. */
    feed(input) {
      let text = this.carry + input;
      this.carry = '';

      // Keep an unfinished escape sequence (or a lone trailing CR) for the next chunk.
      const lastEsc = text.lastIndexOf('\x1b');
      if (lastEsc !== -1 && text.length - lastEsc < 200 && !COMPLETE_ESCAPE.test(text.slice(lastEsc))) {
        this.carry = text.slice(lastEsc);
        text = text.slice(0, lastEsc);
      } else if (text.endsWith('\r')) {
        this.carry = '\r';
        text = text.slice(0, -1);
      }

      const tokens = [];
      const pushText = (chunk) => {
        if (chunk) tokens.push({ t: 'text', text: chunk, cls: this._className(), color: this.style.color });
      };
      let last = 0;
      ESCAPE.lastIndex = 0;
      let m;
      while ((m = ESCAPE.exec(text)) !== null) {
        pushText(text.slice(last, m.index));
        last = ESCAPE.lastIndex;
        const seq = m[0];
        if (seq === '\n' || seq === '\r\n') tokens.push({ t: 'nl' });
        else if (seq === '\r') tokens.push({ t: 'cr' });
        else if (m[2] === 'm') this._applySgr(m[1]);
        // anything else (cursor movement, titles) is dropped
      }
      pushText(text.slice(last));
      return tokens;
    }
  }

  global.AnsiParser = AnsiParser;
})(typeof window !== 'undefined' ? window : globalThis);

if (typeof module !== 'undefined') module.exports = { AnsiParser: globalThis.AnsiParser };

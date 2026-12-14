/*
 * shelflist.js  --  runs in the teacher's browser (and in Node for tests).
 *
 * Reads a Destiny "Title & Copy List" (.xlsx, or .csv) and returns ONLY the
 * barcodes that are on the shelf. It looks at the Barcode and Status columns
 * and nothing else: borrower names, patron barcodes and every other column are
 * never kept, and nothing in this file sends anything anywhere.
 *
 * The rules match make_availability.py / prepare_catalog.py exactly:
 *   - barcode is trimmed; a trailing ".0" is dropped
 *   - a copy is on the shelf when Status is one of AVAILABLE_STATUSES
 *     (or there is no Status column at all)
 */
(function (root) {
  "use strict";

  var AVAILABLE_STATUSES = ["available", "in", "on shelf", "in library", ""];

  // ---------- minimal ZIP reader (xlsx files are zip files) ----------
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  function zipEntries(bytes) {
    var eocd = -1;
    for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("This does not look like an Excel (.xlsx) file.");
    var count = u16(bytes, eocd + 10), off = u32(bytes, eocd + 16), out = {};
    for (var n = 0; n < count; n++) {
      if (u32(bytes, off) !== 0x02014b50) throw new Error("The Excel file looks damaged.");
      var method = u16(bytes, off + 10), csize = u32(bytes, off + 20);
      var nlen = u16(bytes, off + 28), elen = u16(bytes, off + 30), clen = u16(bytes, off + 32);
      var local = u32(bytes, off + 42);
      var name = new TextDecoder().decode(bytes.subarray(off + 46, off + 46 + nlen));
      out[name] = { method: method, csize: csize, local: local };
      off += 46 + nlen + elen + clen;
    }
    return out;
  }

  async function zipRead(bytes, entries, name) {
    var e = entries[name];
    if (!e) return null;
    var p = e.local;
    var start = p + 30 + u16(bytes, p + 26) + u16(bytes, p + 28);
    var data = bytes.subarray(start, start + e.csize);
    if (e.method === 0) return new TextDecoder().decode(data);
    if (e.method !== 8) throw new Error("Unsupported compression in the Excel file.");
    if (typeof DecompressionStream === "undefined") {
      throw new Error("This browser is too old to read Excel files. Please use a current Safari or Chrome.");
    }
    var stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    var buf = await new Response(stream).arrayBuffer();
    return new TextDecoder().decode(buf);
  }

  // ---------- spreadsheet XML helpers ----------
  function unesc(s) {
    return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(+d); })
      .replace(/&amp;/g, "&");
  }
  function textOf(xml) {           // join every <t>..</t> run
    var out = "", m, re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    while ((m = re.exec(xml))) out += m[1];
    return unesc(out);
  }
  function colOf(ref) { return (ref.match(/^[A-Z]+/) || [""])[0]; }

  function cleanNumber(v) {        // "1.2345E+11" -> "123450000000"
    v = v.trim();
    if (/e/i.test(v)) { var n = Number(v); if (isFinite(n)) return n.toFixed(0); }
    return v;
  }

  function cellValue(attrs, inner, shared) {
    if (inner == null) return "";
    var t = (attrs.match(/\bt="(\w+)"/) || [])[1];
    if (t === "inlineStr") return textOf(inner);
    var v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
    if (v == null) return "";
    if (t === "s") return shared[+v] == null ? "" : shared[+v];
    if (t === "str") return unesc(v);
    if (t === "b") return v;
    return cleanNumber(v);
  }

  function sharedStrings(xml) {
    var list = [];
    if (!xml) return list;
    var m, re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    while ((m = re.exec(xml))) list.push(textOf(m[1]));
    return list;
  }

  async function firstSheetXml(bytes, entries) {
    var path = null;
    var wb = await zipRead(bytes, entries, "xl/workbook.xml");
    var rels = await zipRead(bytes, entries, "xl/_rels/workbook.xml.rels");
    if (wb && rels) {
      var rid = (wb.match(/<sheet\b[^>]*\br:id="([^"]+)"/) || [])[1];
      if (rid) {
        var re = /<Relationship\b[^>]*>/g, m;
        while ((m = re.exec(rels))) {
          if (m[0].indexOf('Id="' + rid + '"') >= 0) {
            var tgt = (m[0].match(/Target="([^"]+)"/) || [])[1];
            if (tgt) path = tgt.charAt(0) === "/" ? tgt.slice(1) : "xl/" + tgt.replace(/^\.\//, "");
          }
        }
      }
    }
    if (!path || !entries[path]) {
      var names = Object.keys(entries).filter(function (n) { return /^xl\/worksheets\/sheet\d+\.xml$/.test(n); }).sort();
      path = names[0];
    }
    if (!path) throw new Error("Could not find a worksheet in the Excel file.");
    return zipRead(bytes, entries, path);
  }

  // Walks the first worksheet. `wanted` is a list of header names to keep (must
  // include "Barcode"). Calls onRow({Name: text, ...}) for every data row and
  // returns { found: {Name: columnLetter} } for the headers that exist.
  async function walkXlsx(bytes, wanted, onRow) {
    var entries = zipEntries(bytes);
    var shared = sharedStrings(await zipRead(bytes, entries, "xl/sharedStrings.xml"));
    var xml = await firstSheetXml(bytes, entries);
    var rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g, cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    var found = null, wantedCols = null, headerSeen = 0, m, cm, ref;
    while ((m = rowRe.exec(xml))) {
      var body = m[1];
      cellRe.lastIndex = 0;
      if (found === null) {                      // still looking for the header row
        if (++headerSeen > 30) break;
        var f = {};
        while ((cm = cellRe.exec(body))) {
          ref = (cm[1].match(/\br="([A-Z]+\d+)"/) || [])[1];
          if (!ref) continue;
          var name = cellValue(cm[1], cm[2], shared).trim();
          if (wanted.indexOf(name) >= 0 && !(name in f)) f[name] = colOf(ref);
        }
        if (f["Barcode"] !== undefined) {
          found = f; wantedCols = {};
          for (var n in f) wantedCols[f[n]] = n;
        }
        continue;
      }
      var rec = {};
      while ((cm = cellRe.exec(body))) {
        ref = (cm[1].match(/\br="([A-Z]+\d+)"/) || [])[1];
        if (!ref) continue;
        var nm = wantedCols[colOf(ref)];
        if (nm) rec[nm] = cellValue(cm[1], cm[2], shared);
      }
      onRow(rec);
    }
    if (found === null) throw new Error("No 'Barcode' column found. Is this the Title & Copy List export?");
    return { found: found };
  }

  // ---------- CSV (fallback) ----------
  function parseCsv(text) {
    var rows = [], row = [], f = "", q = false;
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { row.push(f); f = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(f); rows.push(row); row = []; f = "";
      } else f += ch;
    }
    if (f !== "" || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  function walkCsv(text, wanted, onRow) {
    var rows = parseCsv(text), hi = -1, idx = null;
    for (var i = 0; i < Math.min(rows.length, 30); i++) {
      var h = rows[i].map(function (x) { return x.trim(); });
      if (h.indexOf("Barcode") >= 0) {
        hi = i; idx = {};
        wanted.forEach(function (w) { var k = h.indexOf(w); if (k >= 0) idx[w] = k; });
        break;
      }
    }
    if (hi < 0) throw new Error("No 'Barcode' column found. Is this the Title & Copy List export?");
    for (var j = hi + 1; j < rows.length; j++) {
      var rec = {};
      for (var w in idx) rec[w] = rows[j][idx[w]] == null ? "" : rows[j][idx[w]];
      onRow(rec);
    }
    return { found: idx };
  }

  function walk(input, kind, wanted, onRow) {
    return kind === "csv"
      ? Promise.resolve(walkCsv(input, wanted, onRow))
      : walkXlsx(input instanceof Uint8Array ? input : new Uint8Array(input), wanted, onRow);
  }

  // ---------- public ----------
  function cleanBarcode(v) {
    if (v == null) return "";
    var bc = String(v).trim();
    if (bc.slice(-2) === ".0") bc = bc.slice(0, -2);
    return bc;
  }

  // input: ArrayBuffer/Uint8Array (xlsx) or string (csv text).
  // Returns the barcodes that are on the shelf.
  async function extractAvailability(input, kind) {
    var set = new Set(), total = 0;
    var info = await walk(input, kind, ["Barcode", "Status"], function (rec) {
      var bc = cleanBarcode(rec.Barcode);
      if (!bc) return;
      total++;
      var st = rec.Status;
      if (st === undefined || AVAILABLE_STATUSES.indexOf(String(st).trim().toLowerCase()) >= 0) set.add(bc);
    });
    return { barcodes: Array.from(set).sort(), totalCopies: total, hasStatus: "Status" in info.found };
  }

  // The slimmed-down copy list the catalog build needs: ONLY these columns.
  // Patron names, patron barcodes, due dates, fines etc. are never read.
  var COPY_COLUMNS = ["Barcode", "Status", "Call Number", "Categories"];
  function csvCell(v) {
    v = String(v == null ? "" : v);
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  async function extractCopies(input, kind) {
    var rows = [];
    var info = await walk(input, kind, COPY_COLUMNS, function (rec) {
      var bc = cleanBarcode(rec.Barcode);
      if (!bc) return;
      rows.push(rec);
      rec.Barcode = bc;
    });
    var cols = COPY_COLUMNS.filter(function (c) { return c in info.found; });
    var lines = [cols.map(csvCell).join(",")];
    rows.forEach(function (r) {
      lines.push(cols.map(function (c) { return csvCell(r[c] == null ? "" : String(r[c]).trim()); }).join(","));
    });
    return { csv: lines.join("\n") + "\n", rows: rows.length, columns: cols };
  }

  var api = { extractAvailability: extractAvailability, extractCopies: extractCopies, COPY_COLUMNS: COPY_COLUMNS, AVAILABLE_STATUSES: AVAILABLE_STATUSES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ShelfList = api;
})(typeof self !== "undefined" ? self : this);

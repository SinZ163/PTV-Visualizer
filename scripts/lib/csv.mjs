// RFC 4180-style CSV parsing for GTFS files: handles a UTF-8 BOM, quoted fields,
// escaped quotes ("") and LF/CRLF line endings.

import { createReadStream } from "node:fs";

const QUOTE = 34;
const COMMA = 44;
const LF = 10;
const CR = 13;

function isDelimiter(c) {
  return c === COMMA || c === LF || c === CR;
}

function isBlankRow(row) {
  return row.length === 1 && row[0] === "";
}

/**
 * Parses complete rows from `text`. When `final` is false, a trailing partial row
 * is returned as `rest` so the caller can prepend it to the next chunk.
 */
function parseRows(text, final) {
  const rows = [];
  const length = text.length;
  let i = 0;

  rows: while (i < length) {
    const rowStart = i;
    const row = [];
    for (;;) {
      let value = "";
      if (text.charCodeAt(i) === QUOTE) {
        let start = i + 1;
        for (;;) {
          const close = text.indexOf('"', start);
          if (close === -1) {
            if (!final) return { rows, rest: text.slice(rowStart) };
            value += text.slice(start);
            i = length;
            break;
          }
          value += text.slice(start, close);
          if (text.charCodeAt(close + 1) === QUOTE) {
            value += '"';
            start = close + 2;
          } else {
            i = close + 1;
            break;
          }
        }
      }
      // Unquoted field, or stray characters after a closing quote.
      const start = i;
      while (i < length && !isDelimiter(text.charCodeAt(i))) i++;
      value += text.slice(start, i);
      row.push(value);

      if (i >= length) {
        if (!final) return { rows, rest: text.slice(rowStart) };
        if (!isBlankRow(row)) rows.push(row);
        break rows;
      }
      const c = text.charCodeAt(i);
      if (c === COMMA) {
        i++;
        continue;
      }
      if (c === CR) {
        if (i + 1 >= length && !final) return { rows, rest: text.slice(rowStart) };
        i += text.charCodeAt(i + 1) === LF ? 2 : 1;
      } else {
        i++;
      }
      if (!isBlankRow(row)) rows.push(row);
      continue rows;
    }
  }
  return { rows, rest: "" };
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Maps each header name to its column index. */
export function columnIndex(header) {
  return Object.fromEntries(header.map((name, i) => [name, i]));
}

/** Parses a whole CSV document into an array of string arrays, header row included. */
export function parseCsv(text) {
  return parseRows(stripBom(text), true).rows;
}

/**
 * Streams a CSV file too large to hold as one string, calling `onRow(row, col)`
 * for each data row, where `col` maps header names to column indices.
 */
export async function streamCsv(path, onRow, { chunkSize = 1 << 20 } = {}) {
  let col = null;
  let carry = "";
  let first = true;
  const emit = (rows) => {
    for (const row of rows) {
      if (col === null) col = columnIndex(row);
      else onRow(row, col);
    }
  };
  for await (const chunk of createReadStream(path, { encoding: "utf8", highWaterMark: chunkSize })) {
    let text = carry + chunk;
    if (first) {
      text = stripBom(text);
      first = false;
    }
    const { rows, rest } = parseRows(text, false);
    emit(rows);
    carry = rest;
  }
  emit(parseRows(carry, true).rows);
}

/** Reads a small CSV file into objects keyed by header name. */
export function csvRecords(text) {
  const [header = [], ...rows] = parseCsv(text);
  return rows.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ""])));
}

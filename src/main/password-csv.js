'use strict';

const COLUMN_ALIASES = {
  url: new Set(['url', 'site', 'website', 'host', 'адрес', 'сайт']),
  username: new Set(['username', 'login', 'user', 'логин', 'имя пользователя']),
  password: new Set(['password', 'secret', 'пароль']),
};

function parseCsv(text) {
  const input = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((item) => item.some((cell) => String(cell).trim() !== ''));
}

function detectHeader(row) {
  const cells = row.map((cell) => String(cell).trim().toLowerCase());
  const columns = {};
  for (const [name, aliases] of Object.entries(COLUMN_ALIASES)) {
    const position = cells.findIndex((cell) => aliases.has(cell));
    if (position >= 0) {
      columns[name] = position;
    }
  }
  if (
    columns.url === undefined ||
    columns.username === undefined ||
    columns.password === undefined
  ) {
    return null;
  }
  return columns;
}

function rowsToEntries(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { entries: [], skipped: 0 };
  }
  const header = detectHeader(rows[0]);
  const columns = header || { url: 0, username: 1, password: 2 };
  const data = header ? rows.slice(1) : rows;
  const entries = [];
  let skipped = 0;

  for (const row of data) {
    const site = String(row[columns.url] ?? '').trim();
    const username = String(row[columns.username] ?? '').trim();
    const password = String(row[columns.password] ?? '');
    if (!site || !username || !password) {
      skipped += 1;
      continue;
    }
    entries.push({ site, username, password });
  }

  return { entries, skipped };
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function exportCsv(items) {
  const lines = ['name,url,username,password'];
  for (const item of items) {
    const url = item.url || `https://${item.site}`;
    lines.push(
      [item.site, url, item.username, item.password].map(csvCell).join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

module.exports = {
  exportCsv,
  parseCsv,
  rowsToEntries,
};

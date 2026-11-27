'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const skipDirs = new Set([
  '.git',
  '.test-data',
  '.test-data-bisect',
  '.test-data-extensions',
  '.test-data-sw',
  '.test-data-swpage',
  '.test-output',
  'artifacts',
  'dist',
  'node_modules',
]);
const skipFiles = new Set(['package-lock.json']);
const textExtensions = new Set([
  '.css',
  '.cjs',
  '.gitignore',
  '.html',
  '.js',
  '.json',
  '.md',
  '.mjs',
  '.nsh',
  '.txt',
  '.yaml',
  '.yml',
]);

const forbidden = [
  { code: 0x2013, name: 'среднее тире' },
  { code: 0x2014, name: 'длинное тире' },
  { code: 0x2011, name: 'неразрывный дефис' },
  { code: 0x00a0, name: 'неразрывный пробел' },
  { code: 0x2007, name: 'цифровой пробел' },
  { code: 0x202f, name: 'узкий неразрывный пробел' },
  { code: 0x200b, name: 'нулевой пробел' },
  { code: 0x200c, name: 'нулевой символ без соединения' },
  { code: 0x200d, name: 'нулевой символ соединения' },
  { code: 0x2060, name: 'невидимый разделитель слов' },
  { code: 0xfeff, name: 'метка порядка байтов' },
  { code: 0xfffd, name: 'замещающий символ' },
  { code: 0x2028, name: 'разделитель строк' },
  { code: 0x2029, name: 'разделитель абзацев' },
  { code: 0xfe0f, name: 'селектор варианта эмодзи' },
];
const forbiddenMap = new Map(forbidden.map((item) => [item.code, item.name]));
const emojiPattern = /\p{Extended_Pictographic}|\p{Regional_Indicator}/gu;

const findings = [];

function inspectFile(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    for (let column = 0; column < line.length; column += 1) {
      const code = line.charCodeAt(column);
      if (forbiddenMap.has(code)) {
        findings.push({
          filePath,
          line: lineIndex + 1,
          column: column + 1,
          code,
          name: forbiddenMap.get(code),
        });
      }
    }
    emojiPattern.lastIndex = 0;
    let match = emojiPattern.exec(line);
    while (match) {
      findings.push({
        filePath,
        line: lineIndex + 1,
        column: match.index + 1,
        code: match[0].codePointAt(0),
        name: 'эмодзи или пиктограмма',
      });
      match = emojiPattern.exec(line);
    }
  }
}

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const skipped =
        skipDirs.has(entry.name) ||
        entry.name.startsWith('.test-data') ||
        entry.name === '.install-test' ||
        entry.name === '.test-localappdata';
      if (!skipped) {
        walk(path.join(dir, entry.name));
      }
      continue;
    }
    if (!entry.isFile() || skipFiles.has(entry.name)) {
      continue;
    }
    const filePath = path.join(dir, entry.name);
    const extension = path.extname(entry.name).toLowerCase();
    if (textExtensions.has(extension) || entry.name === '.gitignore') {
      inspectFile(filePath);
    }
  }
}

walk(root);

if (findings.length === 0) {
  console.log('Проверка текста: запрещённых символов не найдено.');
  process.exit(0);
}

for (const finding of findings) {
  const relative = path.relative(root, finding.filePath);
  console.log(
    `${relative}:${finding.line}:${finding.column}: ${finding.name} U+${finding.code
      .toString(16)
      .toUpperCase()
      .padStart(4, '0')}`,
  );
}
console.log(`Всего нарушений: ${findings.length}`);
process.exit(1);

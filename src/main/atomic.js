'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readJson(filePath, fallback) {
  const candidates = [filePath, `${filePath}.bak`];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    try {
      const raw = fs.readFileSync(candidate, 'utf8');
      return JSON.parse(raw);
    } catch (error) {
      if (error.code === 'ENOENT') {
        continue;
      }
      if (index === 0) {
        try {
          const corruptPath = `${filePath}.corrupt-${Date.now()}`;
          fs.copyFileSync(filePath, corruptPath);
        } catch {
          // Файл мог исчезнуть между чтением и копированием.
        }
      }
      console.warn(`Не удалось прочитать ${candidate}:`, error.message);
    }
  }
  return fallback;
}

function writeJson(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, payload, 'utf8');
  try {
    if (fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, `${filePath}.bak`);
    }
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      fs.writeFileSync(filePath, payload, 'utf8');
    } finally {
      try {
        fs.rmSync(tempPath, { force: true });
      } catch {
        // Временный файл уже мог быть удалён.
      }
    }
    if (error.code !== 'EPERM' && error.code !== 'EACCES') {
      throw error;
    }
    console.warn(`Запись ${filePath} выполнена без атомарной замены:`, error.message);
  }
}

function copyDirectory(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      copyDirectory(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

module.exports = {
  copyDirectory,
  readJson,
  writeJson,
};

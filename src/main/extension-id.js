'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

function hashToId(hash) {
  let id = '';
  for (let index = 0; index < 16; index += 1) {
    id += String.fromCharCode(97 + (hash[index] >> 4));
    id += String.fromCharCode(97 + (hash[index] & 0x0f));
  }
  return id;
}

function chromiumPathBytes(targetPath) {
  let value = path.resolve(targetPath);
  if (process.platform === 'win32' && /^[a-z]:/.test(value)) {
    value = `${value[0].toUpperCase()}${value.slice(1)}`;
  }
  return process.platform === 'win32' ? Buffer.from(value, 'utf16le') : Buffer.from(value, 'utf8');
}

function extensionIdForPath(targetPath) {
  const hash = crypto.createHash('sha256').update(chromiumPathBytes(targetPath)).digest();
  return hashToId(hash);
}

module.exports = {
  extensionIdForPath,
  hashToId,
};

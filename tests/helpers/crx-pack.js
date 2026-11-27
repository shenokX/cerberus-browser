'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');

const SIGNATURE_CONTEXT = Buffer.from('CRX3 SignedData\x00', 'binary');

function varint(value) {
  const bytes = [];
  let rest = BigInt(value);
  while (rest > 0x7fn) {
    bytes.push(Number((rest & 0x7fn) | 0x80n));
    rest >>= 7n;
  }
  bytes.push(Number(rest));
  return Buffer.from(bytes);
}

function field(number, wireType, payload) {
  const tag = varint((BigInt(number) << 3n) | BigInt(wireType));
  if (wireType === 0) {
    return Buffer.concat([tag, varint(payload)]);
  }
  return Buffer.concat([tag, varint(payload.length), payload]);
}

function idToBytes(id) {
  const bytes = Buffer.alloc(16);
  for (let index = 0; index < 16; index += 1) {
    const high = id.charCodeAt(index * 2) - 97;
    const low = id.charCodeAt(index * 2 + 1) - 97;
    bytes[index] = (high << 4) | low;
  }
  return bytes;
}

function extensionIdFromKey(publicKey) {
  const hash = crypto.createHash('sha256').update(publicKey).digest();
  let id = '';
  for (let index = 0; index < 16; index += 1) {
    id += String.fromCharCode(97 + (hash[index] >> 4));
    id += String.fromCharCode(97 + (hash[index] & 0x0f));
  }
  return id;
}

function zipFolder(folder) {
  const zip = new AdmZip();
  zip.addLocalFolder(folder);
  return zip.toBuffer();
}

function packCrx3(folder) {
  const zip = zipFolder(folder);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  const id = extensionIdFromKey(publicKey);
  const signedHeaderData = field(1, 2, idToBytes(id));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(signedHeaderData.length, 0);
  const signedPayload = Buffer.concat([
    SIGNATURE_CONTEXT,
    size,
    signedHeaderData,
    zip,
  ]);
  const signature = crypto.sign('sha256', signedPayload, {
    key: privateKey,
    format: 'der',
    type: 'pkcs8',
  });
  const proof = Buffer.concat([field(1, 2, publicKey), field(2, 2, signature)]);
  const header = Buffer.concat([field(10000, 2, signedHeaderData), field(2, 2, proof)]);
  const prefix = Buffer.alloc(12);
  prefix.write('Cr24', 0, 'ascii');
  prefix.writeUInt32LE(3, 4);
  prefix.writeUInt32LE(header.length, 8);
  return {
    id,
    publicKey,
    buffer: Buffer.concat([prefix, header, zip]),
  };
}

function writeCrx3(folder, target) {
  const packed = packCrx3(folder);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, packed.buffer);
  return packed;
}

module.exports = {
  extensionIdFromKey,
  idToBytes,
  packCrx3,
  writeCrx3,
};

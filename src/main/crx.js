'use strict';

const crypto = require('node:crypto');

const CRX_MAGIC = 'Cr24';
const SIGNATURE_CONTEXT = Buffer.from('CRX3 SignedData\x00', 'binary');

function readVarint(buffer, offset) {
  let result = 0n;
  let shift = 0n;
  let cursor = offset;
  while (cursor < buffer.length && shift <= 63n) {
    const byte = buffer[cursor];
    cursor += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, offset: cursor };
    }
    shift += 7n;
  }
  throw new Error('Повреждённая структура CRX');
}

function parseMessage(buffer) {
  const fields = new Map();
  let offset = 0;
  while (offset < buffer.length) {
    const tag = readVarint(buffer, offset);
    offset = tag.offset;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (wireType === 0) {
      const value = readVarint(buffer, offset);
      offset = value.offset;
      addField(fields, fieldNumber, wireType, Number(value.value));
    } else if (wireType === 1) {
      if (offset + 8 > buffer.length) {
        throw new Error('Повреждённая структура CRX');
      }
      addField(fields, fieldNumber, wireType, buffer.subarray(offset, offset + 8));
      offset += 8;
    } else if (wireType === 2) {
      const length = readVarint(buffer, offset);
      offset = length.offset;
      const end = offset + Number(length.value);
      if (end > buffer.length) {
        throw new Error('Повреждённая структура CRX');
      }
      addField(fields, fieldNumber, wireType, buffer.subarray(offset, end));
      offset = end;
    } else if (wireType === 5) {
      if (offset + 4 > buffer.length) {
        throw new Error('Повреждённая структура CRX');
      }
      addField(fields, fieldNumber, wireType, buffer.subarray(offset, offset + 4));
      offset += 4;
    } else {
      throw new Error('Неизвестный тип поля CRX');
    }
  }
  return fields;
}

function addField(fields, number, wireType, value) {
  if (!fields.has(number)) {
    fields.set(number, []);
  }
  fields.get(number).push({ wireType, value });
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

function idFromBytes(bytes) {
  if (!bytes || bytes.length !== 16) {
    return null;
  }
  let id = '';
  for (const byte of bytes) {
    id += String.fromCharCode(97 + (byte >> 4));
    id += String.fromCharCode(97 + (byte & 0x0f));
  }
  return id;
}

function uint32LE(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value >>> 0, 0);
  return buffer;
}

function verifyProof(algorithm, signedPayload, publicKey, signature) {
  try {
    const key = crypto.createPublicKey({ key: publicKey, format: 'der', type: 'spki' });
    return crypto.verify(algorithm, signedPayload, key, signature);
  } catch {
    return false;
  }
}

function parseCrx3(buffer, expectedId) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    throw new Error('Файл расширения слишком мал');
  }
  if (buffer.toString('ascii', 0, 4) !== CRX_MAGIC) {
    throw new Error('Это не файл CRX');
  }
  const version = buffer.readUInt32LE(4);
  if (version !== 3) {
    throw new Error('Поддерживаются только подписанные файлы CRX3');
  }
  const headerLength = buffer.readUInt32LE(8);
  const headerStart = 12;
  const headerEnd = headerStart + headerLength;
  if (headerEnd > buffer.length) {
    throw new Error('Повреждённый заголовок CRX');
  }
  const header = buffer.subarray(headerStart, headerEnd);
  const zipBuffer = buffer.subarray(headerEnd);
  if (zipBuffer.length < 4 || zipBuffer.toString('binary', 0, 2) !== 'PK') {
    throw new Error('В CRX отсутствует ZIP-архив расширения');
  }

  const fields = parseMessage(header);
  const signedHeaderData = fields.get(10000)?.[0]?.value;
  if (!Buffer.isBuffer(signedHeaderData)) {
    throw new Error('В CRX отсутствуют подписанные данные');
  }
  const signedDataFields = parseMessage(signedHeaderData);
  const crxIdBytes = signedDataFields.get(1)?.[0]?.value;
  const crxId = idFromBytes(crxIdBytes);
  if (expectedId && crxId && crxId !== expectedId) {
    throw new Error('Идентификатор расширения не совпадает с запрошенным');
  }

  const signedPayload = Buffer.concat([
    SIGNATURE_CONTEXT,
    uint32LE(signedHeaderData.length),
    signedHeaderData,
    zipBuffer,
  ]);

  const proofs = [];
  for (const proof of fields.get(2) || []) {
    proofs.push({ algorithm: 'sha256', proof: proof.value });
  }
  for (const proof of fields.get(3) || []) {
    proofs.push({ algorithm: 'sha256', proof: proof.value });
  }

  let verifiedKey = null;
  for (const item of proofs) {
    if (!Buffer.isBuffer(item.proof)) {
      continue;
    }
    const proofFields = parseMessage(item.proof);
    const publicKey = proofFields.get(1)?.[0]?.value;
    const signature = proofFields.get(2)?.[0]?.value;
    if (!Buffer.isBuffer(publicKey) || !Buffer.isBuffer(signature)) {
      continue;
    }
    if (!verifyProof(item.algorithm, signedPayload, publicKey, signature)) {
      continue;
    }
    const keyId = extensionIdFromKey(publicKey);
    if (crxId && keyId !== crxId) {
      continue;
    }
    verifiedKey = publicKey;
    break;
  }

  if (!verifiedKey) {
    throw new Error('Подпись CRX не подтверждена');
  }

  return {
    zipBuffer,
    publicKey: verifiedKey,
    crxId: crxId || extensionIdFromKey(verifiedKey),
  };
}

module.exports = {
  extensionIdFromKey,
  idFromBytes,
  parseCrx3,
};

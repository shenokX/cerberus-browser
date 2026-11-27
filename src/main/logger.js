'use strict';

const fs = require('node:fs');
const path = require('node:path');

let logFile = null;

function initLogger(dataDir) {
  const dir = path.join(dataDir, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  logFile = path.join(dir, 'startup.log');
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) {
      fs.renameSync(logFile, `${logFile}.old`);
    }
  } catch {
    // Журнал можно пересоздать при следующем запуске.
  }
}

function logEvent(name, data = {}) {
  const entry = {
    time: new Date().toISOString(),
    elapsedMs: Math.round(performance.now()),
    name,
    ...data,
  };
  console.log(`[cerberus] ${name}`, data);
  if (!logFile) {
    return;
  }
  try {
    fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // Ошибка журнала не должна останавливать браузер.
  }
}

module.exports = {
  initLogger,
  logEvent,
};

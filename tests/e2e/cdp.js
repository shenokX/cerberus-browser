'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForJson(url, timeout) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return await response.json();
      }
    } catch {
      // Приложение ещё поднимает порт.
    }
    await delay(250);
  }
  throw new Error(`Не дождались ${url}`);
}

function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) {
      return;
    }
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) {
      reject(new Error(message.error.message));
    } else {
      resolve(message.result);
    }
  });
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  return {
    ready,
    send(method, params) {
      const id = nextId;
      nextId += 1;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      socket.close();
    },
  };
}

async function findTarget(port, match, timeout) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const targets = await waitForJson(`http://127.0.0.1:${port}/json/list`, 5000);
    const target = targets.find((item) => item.url.includes(match));
    if (target) {
      return target;
    }
    await delay(250);
  }
  throw new Error(`Цель ${match} не появилась`);
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  return result.result.value;
}

async function waitForExpression(client, expression, timeout) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const result = await client.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.result.value) {
      return;
    }
    await delay(200);
  }
  throw new Error(`Не дождались условия: ${expression}`);
}

async function screenshot(client, file) {
  const result = await client.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
}

function killProcessTree(pid) {
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
}

module.exports = {
  connect,
  delay,
  evaluate,
  findTarget,
  killProcessTree,
  screenshot,
  waitForExpression,
};

'use strict';

const childProcess = require('node:child_process');
const path = require('node:path');

const PROG_ID = 'CerberusURL';
const REGISTERED_APP = 'Cerberus';
const CAPABILITIES_KEY = 'Software\\Cerberus\\Capabilities';
const URL_ASSOCIATIONS_KEY = 'Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations';

function normalizeHttpUrl(value) {
  const input = String(value || '').trim();
  if (!input) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
    return null;
  }
  return parsed.toString();
}

function parseLaunchUrl(argv) {
  for (const value of Array.isArray(argv) ? argv : []) {
    const argument = String(value || '').trim();
    if (!argument || argument.startsWith('-')) {
      continue;
    }
    const url = normalizeHttpUrl(argument);
    if (url) {
      return url;
    }
  }
  return null;
}

function parseRegistryValue(output, name) {
  const text = String(output || '');
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(.+?)\s+REG_[A-Z_]+\s+(.*)$/);
    if (match && match[1].trim() === name) {
      return match[2].trim();
    }
  }
  return '';
}

function commandMatches(command, executable) {
  const value = String(command || '').trim();
  if (!value || !executable) {
    return false;
  }
  const quoted = value.match(/^"([^"]+)"/);
  const bare = quoted ? quoted[1] : value.split(/\s+/)[0];
  if (!bare) {
    return false;
  }
  const normalize = (item) => path.win32.normalize(item).replace(/\\+$/, '').toLowerCase();
  return normalize(bare) === normalize(executable);
}

function buildOpenCommand(executable) {
  return `"${path.win32.normalize(executable)}" "%1"`;
}

const REGISTRY_QUERY_TIMEOUT_MS = 6000;
const EMPTY_REGISTRY_STATE = Object.freeze({ command: '', http: '', https: '' });

function buildRegistryQueryScript() {
  const fields = [
    ['command', `HKCU:\\Software\\Classes\\${PROG_ID}\\shell\\open\\command`, ''],
    ['http', `HKCU:\\${URL_ASSOCIATIONS_KEY}\\http\\UserChoice`, 'ProgId'],
    ['https', `HKCU:\\${URL_ASSOCIATIONS_KEY}\\https\\UserChoice`, 'ProgId'],
  ];
  const readCalls = fields
    .map(([label, key, name]) => `  ${label} = Read-RegistryValue '${key}' '${name}'`)
    .join('\n');

  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    'function Read-RegistryValue([string]$Path, [string]$Name) {',
    '  try {',
    '    $key = Get-Item -LiteralPath $Path -ErrorAction Stop',
    '    $value = $key.GetValue($Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)',
    '    if ($null -eq $value) { return \'\' }',
    '    return [string]$value',
    "  } catch { return '' }",
    '}',
    '$values = [ordered]@{',
    readCalls,
    '}',
    'foreach ($name in $values.Keys) {',
    '  $bytes = [System.Text.Encoding]::UTF8.GetBytes([string]$values[$name])',
    "  Write-Output ($name + ':' + [Convert]::ToBase64String($bytes))",
    '}',
  ].join('\n');
}

function parseRegistrySnapshot(output) {
  const values = { command: '', http: '', https: '' };
  for (const line of String(output || '').split(/\r?\n/)) {
    const match = line.trim().match(/^(command|http|https):([A-Za-z0-9+/=]*)$/);
    if (!match) {
      continue;
    }
    values[match[1]] = Buffer.from(match[2], 'base64').toString('utf8').trim();
  }
  return values;
}

function queryRegistryValues() {
  try {
    const output = childProcess.execFileSync('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      buildRegistryQueryScript(),
    ], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: REGISTRY_QUERY_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
    });
    return parseRegistrySnapshot(output);
  } catch {
    return { ...EMPTY_REGISTRY_STATE };
  }
}

function createDefaultBrowserService({
  app,
  shell,
  platform = process.platform,
  env = process.env,
  readRegistry = queryRegistryValues,
}) {
  const executable = app.getPath('exe');
  const portable = Boolean(env.PORTABLE_EXECUTABLE_DIR);

  function status() {
    const supportedPlatform = platform === 'win32';
    const available = supportedPlatform && app.isPackaged && !portable;
    let registered = false;
    let http = '';
    let https = '';
    let command = '';
    if (supportedPlatform) {
      let registry;
      try {
        registry = readRegistry() || EMPTY_REGISTRY_STATE;
      } catch {
        registry = EMPTY_REGISTRY_STATE;
      }
      command = String(registry.command || '');
      http = String(registry.http || '');
      https = String(registry.https || '');
      registered = commandMatches(command, executable);
    }
    const isDefault = supportedPlatform && http === PROG_ID && https === PROG_ID;
    let reason = '';
    if (!supportedPlatform) {
      reason = 'unsupported';
    } else if (!app.isPackaged) {
      reason = 'dev';
    } else if (portable) {
      reason = 'portable';
    } else if (!registered) {
      reason = 'not-registered';
    } else if (!isDefault) {
      reason = 'not-default';
    }
    return {
      available,
      registered,
      isDefault,
      http,
      https,
      progId: PROG_ID,
      registeredApp: REGISTERED_APP,
      capabilitiesKey: CAPABILITIES_KEY,
      reason,
      executable,
    };
  }

  async function openSettings() {
    if (platform !== 'win32') {
      throw new Error('Настройки приложений по умолчанию доступны только в Windows');
    }
    const target = app.isPackaged && !portable
      ? `ms-settings:defaultapps?registeredAppUser=${encodeURIComponent(REGISTERED_APP)}`
      : 'ms-settings:defaultapps';
    await shell.openExternal(target);
    return true;
  }

  return { status, openSettings };
}

module.exports = {
  CAPABILITIES_KEY,
  PROG_ID,
  REGISTERED_APP,
  buildOpenCommand,
  buildRegistryQueryScript,
  commandMatches,
  createDefaultBrowserService,
  normalizeHttpUrl,
  parseLaunchUrl,
  parseRegistrySnapshot,
  parseRegistryValue,
  queryRegistryValues,
};

#!/usr/bin/env node
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

const PACKAGE_ITEMS = ['manifest.json', 'package.json', 'README.md', 'kernel', 'host', 'bin', 'scripts', 'ui', 'icons', 'assets'];
const AUDIT_RULES = [
  { name: 'Private macOS home path', re: /\/Users\/(?!(?:you|me|alice|bob|user|runner|username)\/)[A-Za-z0-9._-]+\// },
  { name: 'Private Windows home path', re: /[A-Z]:\\Users\\(?!(?:you|me|alice|bob|user|runner|username)\\)[A-Za-z0-9._-]+\\/ },
  { name: 'Hardcoded Apple signing identity', re: /(?:Authority\s*=\s*(?:Apple Development|Developer ID)|TeamIdentifier\s*=\s*[A-Z0-9]{10})/ },
  { name: 'Private key material', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'Hardcoded API secret', re: /\b(?:sk-[A-Za-z0-9]{24,}|ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AIza[0-9A-Za-z\-_]{30,})\b/ },
];

function auditPackagedInputs(items) {
  const findings = [];
  const walk = (target) => {
    const entries = readdirSync(target, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '__pycache__') continue;
      const full = path.join(target, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        checkFile(full);
      }
    }
  };
  const checkFile = (filePath) => {
    const base = path.basename(filePath);
    if (base === '.env' || base === '.env.local' || base.endsWith('.db') || base.endsWith('.sqlite')) {
      findings.push(`${filePath}: forbidden private file`);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    if (['.png', '.jpg', '.jpeg', '.webp', '.ico', '.icns', '.woff2'].includes(ext)) return;
    const text = readFileSync(filePath, 'utf8');
    const lines = text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const rule of AUDIT_RULES) {
        if (rule.re.test(line)) {
          findings.push(`${filePath}:${idx + 1} [${rule.name}]`);
        }
      }
    });
  };

  for (const item of items) {
    if (item.endsWith('.json') || item.endsWith('.md')) {
      checkFile(item);
    } else {
      walk(item);
    }
  }
  if (findings.length > 0) {
    console.error('[package] Zero-PII audit FAILED:');
    for (const f of findings.slice(0, 20)) console.error('  -', f);
    process.exit(1);
  }
  console.log('[package] Zero-PII audit PASSED (0 findings).');
}

auditPackagedInputs(PACKAGE_ITEMS);

mkdirSync('dist', { recursive: true });
// Rebuild from scratch so removed modules cannot survive in an existing archive.
rmSync('dist/agentlimb-chrome.zip', { force: true });
execFileSync('zip', [
  '-r', 'dist/agentlimb-chrome.zip',
  ...PACKAGE_ITEMS,
  '-x', '*.DS_Store', '*__pycache__*', '*.pyc',
], { stdio: 'inherit' });

const buf = readFileSync('dist/agentlimb-chrome.zip');
const hash = createHash('sha256').update(buf).digest('hex');
const checksumLine = `${hash}  agentlimb-chrome.zip\n`;
writeFileSync('dist/SHA256SUMS.txt', checksumLine);
console.log('Package created: dist/agentlimb-chrome.zip');
console.log('Checksum:', checksumLine.trim());

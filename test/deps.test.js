// Máy chủ cài bằng `npm ci --omit=dev`: mọi gói mà server/ và scripts chạy trên máy chủ nhập phải nằm trong "dependencies".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test('server/ không nhập gói chỉ có trong devDependencies', () => {
  const deps = Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies);
  const files = [...walk(path.join(root, 'server')), ...['backup', 'build-sw', 'import-products', 'load-env', 'mssql-init'].map((f) => path.join(root, 'scripts', `${f}.js`))].filter((f) => /\.m?js$/.test(f));
  assert.ok(files.length > 10);
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/(?:^\s*(?:import|export)\b[^'"\n;]*\bfrom\s*|^\s*import\s*|\bimport\(\s*|\brequire\(\s*)['"]([^'"\n]+)['"]/gm)) {
      if (/^(\.|\/|node:)/.test(m[1])) continue;
      const pkg = m[1].split('/').slice(0, m[1].startsWith('@') ? 2 : 1).join('/');
      assert.ok(deps.includes(pkg), `${path.relative(root, f)} nhập "${pkg}" nhưng gói này không có trong dependencies`);
    }
  }
});

/**
 * websocket/handlers.ts ends with a manual `module.exports = { ... }` that
 * REPLACES its ES exports. Services that lazily `require()` the handlers module
 * (to avoid an import cycle) only see names listed there; a missing name
 * silently falls back (e.g. every guild member showed offline). Guard every
 * handler the guild services look up.
 */
const fs = require('fs');
const path = require('path');

const src = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

function cjsExportNames() {
  const text = src('websocket/handlers.ts');
  const start = text.lastIndexOf('module.exports = {');
  expect(start).toBeGreaterThan(-1);
  const body = text.slice(start + 'module.exports = {'.length, text.indexOf('};', start));
  return new Set(body.split(/[\s,]+/).map(s => s.trim()).filter(Boolean));
}

test.each(['services/guilds/guildService.ts', 'services/guilds/guildChatService.ts'])(
  '%s only uses handlers that the CJS export list provides',
  file => {
    const used = new Set([...src(file).matchAll(/(?:handlers\(\)|\bh)\.([A-Za-z_]\w*)/g)].map(m => m[1]));
    expect(used.size).toBeGreaterThan(0);
    const exported = cjsExportNames();
    expect([...used].filter(name => !exported.has(name))).toEqual([]);
  },
);

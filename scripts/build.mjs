import { mkdir, readdir, readFile, copyFile, writeFile } from 'node:fs/promises';
const root = new URL('../', import.meta.url);
await mkdir(new URL('lib/', root), { recursive: true });
for (const file of await readdir(new URL('src/', root))) {
  if (file.endsWith('.js') && file !== 'client.js') await copyFile(new URL('src/' + file, root), new URL('lib/' + file, root));
}
const source = [
  'const sync = (() => { const exports = {};',
  await readFile(new URL('src/client-sync.cjs', root), 'utf8'),
  'return exports; })();',
  await readFile(new URL('src/client.js', root), 'utf8'),
].join('\n');
const script = 'window.__ModuleLoader__.load({id:"dsh-retry-manager",factory:function(require){\n"use strict";\n' + source + '\nreturn {name:"dsh-retry-manager",inject:["slots","connection","locale"],apply};\n}});\n';
await writeFile(new URL('lib/client.js', root), script);
console.log('Built host modules and DSH client module.');

import { stripTypeScriptTypes } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
const [src, out] = process.argv.slice(2);
writeFileSync(out, stripTypeScriptTypes(readFileSync(src, 'utf8'), { mode: 'strip' }));
console.log('wrote', out);

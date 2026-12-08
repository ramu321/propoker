// Quick template checks for Angular 19 rules that are easy to trip over.
// Run: node scripts/check-templates.mjs  (also part of `npm test`)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const BLOCKS = /@(if|else|for|switch|case|default|empty|defer|placeholder|loading|error|let)\b/y;
const problems = [];

function checkTemplate(path, template, startLine) {
  template.split('\n').forEach((line, i) => {
    const where = `${path}:${startLine + i}`;
    // Angular 19 only allows `as` aliases on the primary @if, not on @else if.
    if (/@else if \(.*;\s*as\s/.test(line)) problems.push(`${where}  "as" is only allowed on the primary @if block`);
    // A literal "@" must be written as &#64; — Angular reads @ as the start of a block.
    for (let j = line.indexOf('@'); j !== -1; j = line.indexOf('@', j + 1)) {
      BLOCKS.lastIndex = j;
      if (!BLOCKS.test(line)) problems.push(`${where}  literal "@" in a template — write &#64; instead`);
    }
  });
}

const walk = dir => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (path.endsWith('.ts')) {
      const src = readFileSync(path, 'utf8');
      const re = /template:\s*`([\s\S]*?)`\s*,/g;
      for (let m; (m = re.exec(src)); ) {
        checkTemplate(path, m[1], src.slice(0, m.index).split('\n').length);
      }
    }
  }
};
walk('src');
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('✓ templates');

// Quick template checks for Angular 19 rules that are easy to trip over.
// Run: node scripts/check-templates.mjs  (also part of `npm test`)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const problems = [];
const walk = dir => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (path.endsWith('.ts')) {
      readFileSync(path, 'utf8').split('\n').forEach((line, i) => {
        // Angular 19 only allows `as` aliases on the primary @if, not on @else if.
        if (/@else if \(.*;\s*as\s/.test(line)) problems.push(`${path}:${i + 1}  "as" is only allowed on the primary @if block`);
      });
    }
  }
};
walk('src');
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('✓ templates');

// The version of Ferguson that is running, read once from package.json.
// A release is that number plus a git tag of the same name (see CONTRIBUTING.md).
import { readFileSync } from 'node:fs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

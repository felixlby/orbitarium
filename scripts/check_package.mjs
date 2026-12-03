import { readPackage } from '../web/data/package.js';
const parts = [];
for await (const part of process.stdin) parts.push(part);
await readPackage(Buffer.concat(parts));

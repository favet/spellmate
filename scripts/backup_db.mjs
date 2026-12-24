import path from 'node:path';
import fs from 'node:fs';
import { backupDatabase } from '../dist-server/server/db.js';

const backupDir = path.resolve(process.cwd(), 'data', 'backups');
fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dest = path.join(backupDir, `spellmate-${stamp}.db`);
backupDatabase(dest);
console.log(`Backup written safely via VACUUM INTO: ${dest}`);

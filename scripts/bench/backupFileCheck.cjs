// Checks electron/backup.cjs writing a backup file in pieces, in plain Node with a stand-in for the
// parts of Electron it uses. Files go to a temporary folder. Run with: npm run sync:check
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-check-'));
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: {
    app: { getPath: (name) => path.join(root, name) },
    dialog: {},
    shell: {},
  },
};
const backup = require('../../electron/backup.cjs');

let checks = 0;
function ok(cond, what) {
  checks++;
  if (!cond) {
    console.error(`FAILED: ${what}`);
    process.exit(1);
  }
}

(async () => {
  console.log('- backup file written in pieces (desktop)');
  const folder = path.join(root, 'documents', 'E-Scooter Showroom POS Backups');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'showroom-backup-2026-12-01.json.999-1.tmp'), 'left over');

  const pieces = ['{"app":"scooter-showroom-pos",', '"data":{"customers":[', '{"id":"c1","name":"ü"}', ']}}'];
  const id = await backup.begin('2026-12-15');
  ok(!fs.existsSync(path.join(folder, 'showroom-backup-2026-12-01.json.999-1.tmp')), 'left-over temporary file removed');
  for (const p of pieces) await backup.append(id, p);
  ok(!fs.existsSync(path.join(folder, 'showroom-backup-2026-12-15.json')), 'day file not touched before the last piece');
  const status = await backup.finish(id);
  const text = fs.readFileSync(path.join(folder, 'showroom-backup-2026-12-15.json'), 'utf8');
  ok(text === pieces.join(''), 'file holds all pieces in order');
  ok(JSON.parse(text).data.customers[0].name === 'ü', 'file reads back as JSON');
  ok(status.backups.length === 1 && status.backups[0].day === '2026-12-15', 'status lists it');
  ok(!fs.readdirSync(folder).some((n) => n.endsWith('.tmp')), 'no temporary file left');

  // A second backup the same day replaces the first; a cancelled one leaves the old file alone.
  const id2 = await backup.begin('2026-12-15');
  await backup.append(id2, '{"second":');
  await backup.cancel(id2);
  ok(fs.readFileSync(path.join(folder, 'showroom-backup-2026-12-15.json'), 'utf8') === text, 'cancelled backup leaves the old file');
  ok(!fs.readdirSync(folder).some((n) => n.endsWith('.tmp')), 'cancelled backup removes its temporary file');

  const id3 = await backup.begin('2026-12-15');
  let refused = false;
  try {
    await backup.append(id3, 'not json');
  } catch {
    refused = true;
  }
  ok(refused, 'text that is not a backup is refused');
  let gone = false;
  try {
    await backup.append(id3, '{}');
  } catch {
    gone = true;
  }
  ok(gone, 'a refused backup cannot be continued');

  let badDay = false;
  try {
    await backup.begin('../x');
  } catch {
    badDay = true;
  }
  ok(badDay, 'a wrong date is refused');

  // A copy taken before a restore has its own file and does not replace the day's backup.
  const r = await backup.begin('2026-12-15', 'before-restore');
  await backup.append(r, '{"before":true}');
  const st = await backup.finish(r);
  ok(fs.readFileSync(path.join(folder, 'showroom-backup-2026-12-15.json'), 'utf8') === text, "the day's backup is untouched");
  ok(fs.readFileSync(path.join(folder, 'showroom-backup-2026-12-15-before-restore.json'), 'utf8') === '{"before":true}', 'before-restore copy written');
  ok(st.backups.length === 2 && st.backups.some((b) => b.label === 'before-restore') && st.backups.some((b) => b.day === '2026-12-15' && !b.label), 'both listed, the copy with its label');
  let badLabel = false;
  try {
    await backup.begin('2026-12-15', '../../x');
  } catch {
    badLabel = true;
  }
  ok(badLabel, 'a wrong label is refused');

  // Only the newest 10 days are kept.
  for (let d = 1; d <= 12; d++) {
    const day = `2026-11-${String(d).padStart(2, '0')}`;
    const j = await backup.begin(day);
    await backup.append(j, '{}');
    await backup.finish(j);
  }
  const files = fs.readdirSync(folder).filter((n) => n.endsWith('.json'));
  ok(files.length === 10 && files.includes('showroom-backup-2026-12-15.json'), `10 newest kept (${files.length})`);

  fs.rmSync(root, { recursive: true, force: true });
  console.log(`All ${checks} backup file checks passed.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

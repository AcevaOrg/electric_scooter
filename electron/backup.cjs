const { app, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');

// Backup files of the showroom data, written by the desktop app when it runs on this computer only.
// One file per day (written again during the day as work is saved); the newest KEEP files stay.
// A labelled file (showroom-backup-2026-12-15-before-restore.json) is a copy taken before a restore.
const FILE_RE = /^showroom-backup-(\d{4}-\d{2}-\d{2})(?:-([a-z-]{1,20}))?\.json$/;
const LABEL_RE = /^[a-z-]{1,20}$/;
const KEEP = 10;

function settingsFile() {
  return path.join(app.getPath('userData'), 'backup-settings.json');
}

function defaultFolder() {
  return path.join(app.getPath('documents'), 'E-Scooter Showroom POS Backups');
}

function backupFolder() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    if (saved && typeof saved.folder === 'string' && saved.folder) return saved.folder;
  } catch {
    /* no folder chosen yet */
  }
  return defaultFolder();
}

async function listBackups(folder) {
  let names = [];
  try {
    names = (await fs.promises.readdir(folder)).filter((name) => FILE_RE.test(name));
  } catch {
    return [];
  }
  const files = await Promise.all(
    names.map(async (name) => {
      try {
        const st = await fs.promises.stat(path.join(folder, name));
        const m = FILE_RE.exec(name);
        return { name, day: m[1], label: m[2] || undefined, size: st.size, savedAt: st.mtime.toISOString() };
      } catch {
        return null;
      }
    })
  );
  // Newest first: by day, then by when the file was written (a before-restore copy and the day's file).
  return files
    .filter(Boolean)
    .sort((a, b) => (a.day !== b.day ? (a.day < b.day ? 1 : -1) : a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));
}

async function status() {
  const folder = backupFolder();
  return { folder, isDefault: folder === defaultFolder(), backups: await listBackups(folder) };
}

// A backup is sent in pieces as the app makes it (one large text would freeze the app). The pieces
// go into a temporary file beside the day's file, which it replaces only once the last piece is in,
// so a power cut or a closed app never leaves a half-written backup.
const TMP_RE = /^showroom-backup-.*\.tmp$/;
/** A backup not finished after this long was abandoned (e.g. the app window was reloaded). */
const ABANDONED_MS = 15 * 60 * 1000;
const jobs = new Map();
let nextJob = 1;

async function dropJob(id) {
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  await job.handle.close().catch(() => undefined);
  await fs.promises.unlink(job.tmp).catch(() => undefined);
}

async function begin(day, label) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Wrong backup date');
  if (label !== undefined && label !== null && (typeof label !== 'string' || !LABEL_RE.test(label))) throw new Error('Wrong backup name');
  for (const [id, job] of jobs) if (Date.now() - job.touched > ABANDONED_MS) await dropJob(id);
  const folder = backupFolder();
  await fs.promises.mkdir(folder, { recursive: true });
  // Temporary files left by a backup that never finished.
  const open = new Set([...jobs.values()].map((j) => path.basename(j.tmp)));
  for (const name of await fs.promises.readdir(folder).catch(() => [])) {
    if (TMP_RE.test(name) && !open.has(name)) await fs.promises.unlink(path.join(folder, name)).catch(() => undefined);
  }
  const file = path.join(folder, `showroom-backup-${day}${label ? `-${label}` : ''}.json`);
  const id = nextJob++;
  const tmp = `${file}.${process.pid}-${id}.tmp`;
  const handle = await fs.promises.open(tmp, 'w');
  jobs.set(id, { folder, file, tmp, handle, started: false, touched: Date.now() });
  return id;
}

async function append(id, text) {
  const job = jobs.get(id);
  if (!job) throw new Error('This backup is no longer being written');
  if (typeof text !== 'string' || (!job.started && !text.startsWith('{'))) {
    await dropJob(id);
    throw new Error('Wrong backup data');
  }
  job.started = true;
  job.touched = Date.now();
  await job.handle.write(text, null, 'utf8');
}

async function finish(id) {
  const job = jobs.get(id);
  if (!job) throw new Error('This backup is no longer being written');
  if (!job.started) {
    await dropJob(id);
    throw new Error('Wrong backup data');
  }
  jobs.delete(id);
  try {
    await job.handle.sync();
    await job.handle.close();
  } catch (err) {
    await job.handle.close().catch(() => undefined);
    await fs.promises.unlink(job.tmp).catch(() => undefined);
    throw err;
  }
  try {
    await fs.promises.rename(job.tmp, job.file);
  } catch {
    // The old file is held open by another program (e.g. antivirus): write over it instead.
    await fs.promises.copyFile(job.tmp, job.file);
    await fs.promises.unlink(job.tmp).catch(() => undefined);
  }
  const all = await listBackups(job.folder);
  for (const old of all.slice(KEEP)) {
    await fs.promises.unlink(path.join(job.folder, old.name)).catch(() => undefined);
  }
  return status();
}

async function cancel(id) {
  await dropJob(id);
}

async function openFolder() {
  const folder = backupFolder();
  await fs.promises.mkdir(folder, { recursive: true });
  const error = await shell.openPath(folder);
  if (error) throw new Error(error);
}

async function chooseFolder(win) {
  const result = await dialog.showOpenDialog(win, {
    title: 'Choose the folder for backups',
    defaultPath: backupFolder(),
    properties: ['openDirectory', 'createDirectory'],
  });
  const folder = result.canceled ? '' : result.filePaths[0];
  if (!folder) return null;
  // Make sure backups can be written there (e.g. not a read-only or missing drive).
  const probe = path.join(folder, `.backup-test-${process.pid}`);
  try {
    await fs.promises.writeFile(probe, 'ok');
    await fs.promises.unlink(probe);
  } catch {
    throw new Error('Backups cannot be saved in that folder. Choose another one.');
  }
  await fs.promises.mkdir(path.dirname(settingsFile()), { recursive: true });
  await fs.promises.writeFile(settingsFile(), JSON.stringify({ folder }), 'utf8');
  return status();
}

module.exports = { status, begin, append, finish, cancel, openFolder, chooseFolder };

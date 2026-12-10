const { app, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');

// Backup files of the showroom data, written by the desktop app when it runs on this computer only.
// One file per day (written again during the day as work is saved); the newest KEEP days stay.
const FILE_RE = /^showroom-backup-(\d{4}-\d{2}-\d{2})\.json$/;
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
        return { name, day: FILE_RE.exec(name)[1], size: st.size, savedAt: st.mtime.toISOString() };
      } catch {
        return null;
      }
    })
  );
  return files.filter(Boolean).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

async function status() {
  const folder = backupFolder();
  return { folder, isDefault: folder === defaultFolder(), backups: await listBackups(folder) };
}

async function save(day, text) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Wrong backup date');
  if (typeof text !== 'string' || !text.startsWith('{')) throw new Error('Wrong backup data');
  const folder = backupFolder();
  await fs.promises.mkdir(folder, { recursive: true });
  const file = path.join(folder, `showroom-backup-${day}.json`);
  // Written beside the old file first, so a power cut never leaves a half-written backup.
  const tmp = `${file}.tmp`;
  await fs.promises.writeFile(tmp, text, 'utf8');
  try {
    await fs.promises.rename(tmp, file);
  } catch {
    // The old file is held open by another program (e.g. antivirus): write over it instead.
    await fs.promises.writeFile(file, text, 'utf8');
    await fs.promises.unlink(tmp).catch(() => undefined);
  }
  const all = await listBackups(folder);
  for (const old of all.slice(KEEP)) {
    await fs.promises.unlink(path.join(folder, old.name)).catch(() => undefined);
  }
  return status();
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

module.exports = { status, save, openFolder, chooseFolder };

import {
  createDatabaseBackup,
  pruneDatabaseBackups,
  restoreDatabaseBackup
} from './backupService.js';

const args = process.argv.slice(2);
const mode = args[0] === '--prune'
  ? 'prune'
  : args[0] === '--restore'
    ? 'restore'
    : 'create';
const keepArgument =
  mode === 'prune'
    ? args[1]
    : mode === 'create' && args[0] === '--keep'
      ? args[1]
      : undefined;

if (
  args.length &&
  !(
    mode === 'prune' ||
    mode === 'restore' ||
    args[0] === '--keep'
  )
) {
  throw new Error(
    'Verwendung: node server/backup.js [--keep ANZAHL | --prune ANZAHL | --restore [DATEI] --confirm-stopped]'
  );
}

const keep = keepArgument === undefined ? 3 : Number(keepArgument);
if (mode === 'restore') {
  if (!args.includes('--confirm-stopped')) {
    throw new Error(
      'Restore cancelled: --confirm-stopped is missing.'
    );
  }
  const requestedFile = args[1]?.startsWith('--') ? '' : args[1] || '';
  const restored = restoreDatabaseBackup({
    backupFile: requestedFile,
    serverStopped: true
  });
  console.log(`Database restored: ${restored.file}`);
  console.log(`Backup used: ${restored.source}`);
  if (restored.safetyBackupFile) {
    console.log(`Backup made before restoring: ${restored.safetyBackupFile}`);
  }
} else if (mode === 'prune') {
  const retention = pruneDatabaseBackups({ keep });
  console.log(`Backups kept: ${retention.kept.length}`);
  console.log(`Old backups removed: ${retention.removed.length}`);
} else {
  const backup = createDatabaseBackup({ keep });
  console.log(`Database backup created: ${backup.file}`);
  console.log(`Check manifest created: ${backup.manifestFile}`);
  console.log(`Backups kept: ${backup.retention.kept.length}`);
  console.log(`Old backups removed: ${backup.retention.removed.length}`);
}

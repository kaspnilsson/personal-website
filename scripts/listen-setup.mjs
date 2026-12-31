// Makes the values /listen needs. Run it yourself in a terminal, not through
// an agent: it shows secrets once. It changes nothing and sends nothing.
//   node scripts/listen-setup.mjs passphrase      asks for the passphrase
//   node scripts/listen-setup.mjs session         makes the session secret
//   node scripts/listen-setup.mjs agent claude    makes a token for one agent
//     add --import to let that token run the import script
import { randomBytes } from 'node:crypto';
import { hashToken } from '../src/lib/listen/auth.mjs';
import { OWNER } from '../src/lib/listen/data.mjs';
import { acceptablePassword, makePasswordRecord } from '../src/lib/fieldnotes/password.mjs';

function askHidden(question) {
  if (!process.stdin.isTTY) throw new Error('Run this in an interactive terminal.');
  process.stdout.write(question);
  return new Promise((done, stop) => {
    let value = '';
    process.stdin.setRawMode(true).setEncoding('utf8').resume();
    process.stdin.on('data', function read(chunk) {
      for (const key of chunk) {
        if (key === '\u0003') { process.stdin.setRawMode(false); stop(new Error('Cancelled.')); return; }
        if (key === '\r' || key === '\n') {
          process.stdin.off('data', read).setRawMode(false).pause();
          process.stdout.write('\n');
          done(value);
          return;
        }
        value = key === '\u007f' || key === '\b' ? value.slice(0, -1) : value + key;
      }
    });
  });
}

const [command, name, ...flags] = process.argv.slice(2);
if (command === 'passphrase') {
  const passphrase = await askHidden('Passphrase (12 characters or more, hidden): ');
  if (!acceptablePassword(passphrase)) throw new Error('Use between 12 and 128 characters.');
  if (await askHidden('Again: ') !== passphrase) throw new Error('Those did not match.');
  const record = Buffer.from(JSON.stringify(await makePasswordRecord(passphrase))).toString('base64url');
  console.log(`\nLISTEN_PASSPHRASE_HASH=${record}`);
} else if (command === 'session') {
  console.log(`LISTEN_SESSION_SECRET=${randomBytes(32).toString('base64url')}`);
} else if (command === 'agent' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(name ?? '') && ![OWNER, 'me'].includes(name)) {
  const token = `listen_${randomBytes(32).toString('base64url')}`;
  const entry = { name, hash: hashToken(token), ...(flags.includes('--import') && { import: true }) };
  console.log(`Token for ${name}. Store it in 1Password; it is not shown again:\n${token}\n`);
  console.log(`Add this entry to the LISTEN_AGENTS list:\n${JSON.stringify(entry)}`);
} else {
  console.log('Usage: node scripts/listen-setup.mjs passphrase | session | agent <name> [--import]');
  process.exitCode = 1;
}

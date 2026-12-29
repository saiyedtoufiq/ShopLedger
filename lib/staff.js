'use strict';
const store = require('./store');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const derive = promisify(crypto.scrypt);
const roles = ['cashier', 'manager', 'admin'];

function hash(password, salt) {
  return derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

exports.setAccount = async function (name, role, password, firstOnly = false) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_.-]{2,48}$/.test(name) || !roles.includes(role)) throw Error('Invalid username or role');
  if (password.trim().length < 8 || password.length > 12) throw Error('Use 8 to 12 characters');
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = (await hash(password, salt)).toString('hex');
  const staff = await store.staff();
  await staff.save({ name, role, salt, digest }, firstOnly);
};

exports.directory = async () => (await store.staff()).directory();

exports.lookup = async name => (await store.staff()).find(name);
exports.authenticate = async function (name, password) {
  const user = await exports.lookup(name);
  const result = await hash(password, user ? user.salt : 'unknown-account');
  if (user && crypto.timingSafeEqual(result, Buffer.from(user.digest, 'hex'))) return user;
};

// Local operator command. Keep passwords out of process arguments and shell history.
if (require.main === module) {
  const [name, role] = process.argv.slice(2);
  if (!name || !roles.includes(role) || !process.stdin.isTTY) {
    console.error('Usage in an interactive terminal: node lib/staff.js USERNAME cashier|manager|admin');
    process.exit(1);
  }
  const readline = require('node:readline');
  const { Writable } = require('node:stream');
  const silent = new Writable({ write(chunk, encoding, done) { done(); } });
  const rl = readline.createInterface({ input: process.stdin, output: silent, terminal: true });
  process.stdout.write('New password (8 to 12 characters, hidden): ');
  rl.question('', password => {
    process.stdout.write('\nConfirm password: ');
    rl.question('', confirmation => {
      rl.close();
      if (password !== confirmation) {
        console.error('\nPasswords differ');
        process.exitCode = 1;
        return;
      }
      exports.setAccount(name, role, password, process.argv.includes('--first')).then(() => console.log('\nAccount saved')).catch(err => {
        console.error('\n' + (err.name === 'Error' ? err.message : 'Could not save account'));
        process.exitCode = 1;
      }).finally(store.close);
    });
  });
}

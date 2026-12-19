'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { promisify } = require('node:util');
const derive = promisify(crypto.scrypt);
const file = path.join(__dirname, '..', 'data', 'staff.json');
const roles = ['cashier', 'manager', 'admin'];

function accounts() {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function hash(password, salt) {
  return derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

exports.setAccount = async function (name, role, password) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_.-]{2,48}$/.test(name) || !roles.includes(role)) throw Error('Invalid username or role');
  if (password.trim().length < 8 || password.length > 12) throw Error('Use 8 to 12 characters');
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = (await hash(password, salt)).toString('hex');
  const users = accounts().filter(user => user.name !== name);
  users.push({ name, role, salt, digest });
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(users), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
};

exports.lookup = name => accounts().find(user => user.name === name);
exports.authenticate = async function (name, password) {
  const user = exports.lookup(name);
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
      exports.setAccount(name, role, password).then(() => console.log('\nAccount saved')).catch(err => {
        console.error('\n' + err.message);
        process.exitCode = 1;
      });
    });
  });
}

'use strict';
const store = require('./store');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { UniqueConstraintError } = require('sequelize');
const derive = promisify(crypto.scrypt);
const roles = ['cashier', 'manager', 'admin'];

function hash(password, salt) {
  return derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

function validate(name, role, password) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_.-]{2,48}$/.test(name)) {
    return { field: 'name', error: 'Use 2 to 48 letters, numbers, periods, underscores, or hyphens for the username.' };
  }
  if (!roles.includes(role)) return { field: 'role', error: 'Choose a valid staff role.' };
  if (typeof password !== 'string' || password.trim().length < 8 || password.length > 12) {
    return { field: 'password', error: 'Use 8 to 12 characters for the password.' };
  }
}

async function credentials(name, role, password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = (await hash(password, salt)).toString('hex');
  return { name, role, salt, digest };
}

exports.setAccount = async function (name, role, password, firstOnly = false) {
  const invalid = validate(name, role, password);
  if (invalid) throw Error(invalid.error);
  const account = await credentials(name, role, password);
  const staff = await store.staff();
  await staff.save(account, firstOnly);
};

exports.createAccount = async function (name, role, password, actor) {
  const invalid = validate(name, role, password);
  if (invalid) return { status: 400, body: invalid };
  const account = await credentials(name, role, password);
  const staff = await store.staff();
  try {
    await store.transaction(async (db, transaction) => {
      await staff.insertMany([account], transaction);
      store.appendAudit(db, 'STAFF_ACCOUNT_CREATED', 'Role ' + role, actor, 'Staff account ' + name);
    }, ['auditLog']);
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      return { status: 409, body: { field: 'name', error: 'This username is already in use.' } };
    }
    throw error;
  }
  return { status: 201, body: { name, role } };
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

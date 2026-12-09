#!/usr/bin/env node
// Сотрудники журнала броней. На сервере: berlin-user <команда>
//   berlin-user list                       — список
//   berlin-user add <логин> <Имя>          — добавить (спросит пароль)
//   berlin-user passwd <логин>             — сменить пароль
//   berlin-user del <логин>                — удалить
//   berlin-user owner <логин>              — дать доступ к кабинету владельца (staff <логин> — убрать)
require('../lib/env').loadEnv();
const readline = require('node:readline');
const users = require('../lib/users');

function askHidden(q) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = s => { if (s.includes(q)) process.stdout.write(s); };
    rl.question(q, a => { rl.close(); process.stdout.write('\n'); resolve(a.trim()); });
  });
}

async function askPassword() {
  const a = await askHidden('Пароль (не короче 8 символов, символы не видны): ');
  const b = await askHidden('Ещё раз: ');
  if (a !== b) throw new Error('Пароли не совпали');
  return a;
}

(async () => {
  const [cmd, login, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'list' || !cmd) {
      const l = users.list();
      if (!l.length) console.log('Сотрудников нет. Добавить: berlin-user add aigerim Айгерим');
      for (const u of l) console.log(`${u.login.padEnd(14)} ${u.name.padEnd(20)} ${u.role === 'owner' ? 'владелец: журнал + отчёты' : 'журнал броней'}`);
    } else if (cmd === 'add') {
      if (!login || !rest.length) throw new Error('Пример: berlin-user add aigerim Айгерим');
      const p = await askPassword();
      users.setUser(login, rest.join(' '), p);
      console.log(`Добавлен(а): ${rest.join(' ')}, логин ${login.toLowerCase()}`);
    } else if (cmd === 'passwd') {
      const u = users.list().find(x => x.login === String(login || '').toLowerCase());
      if (!u) throw new Error('Нет такого логина. Список: berlin-user list');
      users.setUser(u.login, null, await askPassword());
      console.log(`Пароль изменён: ${u.name}. Старый вход на телефоне больше не действует.`);
    } else if (cmd === 'owner' || cmd === 'staff') {
      const u = users.setRole(login, cmd);
      console.log(cmd === 'owner' ? `${u.name}: открыт кабинет владельца` : `${u.name}: только журнал броней`);
    } else if (cmd === 'del') {
      console.log(users.removeUser(login) ? 'Удалён(а). Вход больше не действует.' : 'Нет такого логина.');
    } else {
      throw new Error('Команды: list, add, passwd, del, owner, staff');
    }
  } catch (e) {
    console.error('Ошибка:', e.message);
    process.exit(1);
  }
})();

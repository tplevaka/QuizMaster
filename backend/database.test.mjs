import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from './server.mjs';

test('libSQL stores and retrieves an account and its quiz', async () => {
  const remote = { url: 'file::memory:' };
  const options = { headers: { 'Content-Type': 'application/json' } };
  const account = { name: 'Demo', email: 'demo@example.test', password: 'test-password' };

  async function withApp(run) {
    const { app, close } = await createApp({ remote });
    const server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    try {
      await run('http://127.0.0.1:' + server.address().port + '/api');
    } finally {
      await new Promise(resolve => server.close(resolve));
      close();
    }
  }

  await withApp(async base => {
    const register = await fetch(base + '/auth/register', {
      ...options, method: 'POST', body: JSON.stringify(account),
    });
    assert.equal(register.status, 201);
    const cookie = register.headers.get('set-cookie').split(';')[0];
    const create = await fetch(base + '/quizzes', {
      method: 'POST',
      headers: { ...options.headers, Cookie: cookie },
      body: JSON.stringify({
        theme: 'Persistent quiz', ageGroup: 'adults', category: 'General',
        questions: [{ text: 'What is two plus two?', answers: ['4', '5'], correct: 0 }],
      }),
    });
    assert.equal(create.status, 201);
    const quizId = (await create.json()).id;
    const login = await fetch(base + '/auth/login', {
      ...options, method: 'POST', body: JSON.stringify(account),
    });
    assert.equal(login.status, 200);
    const quiz = await fetch(base + '/quizzes/' + quizId);
    assert.equal(quiz.status, 200);
    assert.equal((await quiz.json()).theme, 'Persistent quiz');
  });
});

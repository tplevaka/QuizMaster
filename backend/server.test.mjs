import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from './server.mjs';

test('registration, duplicate email, login, session rotation and logout', async t => {
  const { app, close } = await createApp();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); close(); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const account = { name: 'Olena', email: 'olena@example.test', password: 'local-test-password' };
  const post = (path, body, cookie) => fetch(base + '/auth/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  const me = cookie => fetch(base + '/auth/me', { headers: cookie ? { Cookie: cookie } : {} });
  assert.equal((await fetch(base + '/health')).status, 200);
  const docs = await fetch(base + '/docs');
  assert.equal(docs.status, 200);
  assert.match(await docs.text(), /QuizMaster API/);
  const home=await fetch(base.replace(/\/api$/,'/') ).then(res=>res.text());
  assert.match(home,/QuizMaster/);
  assert.match(home,/Іван Ралітний/);
  assert.equal((await me()).status, 401);
  assert.equal((await post('register', { ...account, password: 'short' })).status, 400);
  const registered = await post('register', account);
  assert.equal(registered.status, 201);
  const user = await registered.json();
  assert.equal(user.email, account.email);
  assert.equal(Object.hasOwn(user, 'password_hash'), false);
  const setCookie = registered.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  const session = setCookie.split(';')[0];
  assert.equal((await me(session)).status, 200);
  const quiz = { theme: 'Web basics', ageGroup: 'adults', category: 'IT',
    questions: [{ text: 'Which status means OK?', answers: ['200', '404'], correct: 0 }] };
  assert.equal((await post('../quizzes', quiz)).status, 401);
  const created = await post('../quizzes', quiz, session);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const detail = await fetch(base + '/quizzes/' + id).then(res => res.json());
  assert.deepEqual(detail.questions, [{ text: 'Which status means OK?', answers: ['200','404'] }]);
  assert.equal((await post('../quizzes/' + id + '/attempts', { choices: [8] }, session)).status, 400);
  const review = { rate: 5, comment: 'A useful quiz.' };
  assert.equal((await post('../quizzes/' + id + '/reviews', review, session)).status, 403);
  const attempt = await post('../quizzes/' + id + '/attempts', { choices: [0] }, session);
  assert.equal(attempt.status, 201);
  assert.deepEqual(await attempt.json(), { score: 1, total: 1 });
  assert.equal((await post('../quizzes/' + id + '/reviews', review, session)).status, 200);
  const history = await fetch(base + '/me/attempts', { headers: { Cookie: session } }).then(res => res.json());
  assert.equal(history[0].score, 1);
  const jsonMutation = (path,method,payload,cookie=session) => fetch(base + path,{
    method,headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(payload),
  });
  const settings=await jsonMutation('/auth/me','PATCH',{name:'Olena Updated',avatar:'https://example.org/avatar.png'});
  assert.equal(settings.status,200);
  assert.equal((await me(session).then(res=>res.json())).name,'Olena Updated');
  assert.equal((await jsonMutation('/auth/me','PATCH',{name:'Olena',avatar:'http://example.org/avatar.png'})).status,400);
  const catalog=await fetch(base+'/quizzes?page=1&ageGroup=adults&q=Web&rate=4').then(res=>res.json());
  assert.equal(catalog.total,1);
  assert.equal(catalog.items[0].rating,5);
  assert.equal((await jsonMutation('/quizzes/'+id+'/favorite','PUT',{favorite:true})).status,200);
  const favorites=await fetch(base+'/me/favorites',{headers:{Cookie:session}}).then(res=>res.json());
  assert.equal(favorites[0].id,id);
  const other=await post('register',{...account,email:'second@example.test'});
  const otherSession=other.headers.get('set-cookie').split(';')[0];
  assert.equal((await jsonMutation('/quizzes/'+id,'PATCH',quiz,otherSession)).status,404);
  assert.equal((await jsonMutation('/quizzes/'+id,'PATCH',{...quiz,theme:'Updated quiz'})).status,200);
  assert.equal((await jsonMutation('/quizzes/'+id,'DELETE')).status,204);
  assert.equal((await fetch(base+'/quizzes/'+id)).status,404);
  const retained=await fetch(base+'/me/attempts',{headers:{Cookie:session}}).then(res=>res.json());
  assert.equal(retained[0].score,1);
  assert.equal((await post('register', account)).status, 409);
  assert.equal((await post('login', { ...account, password: 'incorrect-password' })).status, 401);
  const login = await post('login', account, session);
  assert.equal(login.status, 200);
  const replacement = login.headers.get('set-cookie').split(';')[0];
  assert.notEqual(replacement, session);
  assert.equal((await me(session)).status, 401);
  assert.equal((await post('logout', {}, replacement)).status, 204);
  assert.equal((await me(replacement)).status, 401);
});

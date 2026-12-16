import express from 'express';

const str = (value, min, max) => typeof value === 'string' && value.trim().length >= min && value.trim().length <= max;
const isInt = (value,min,max) => Number.isInteger(value) && value >= min && value <= max;
const topicView = row => ({ id: row.id, theme: row.theme, ageGroup: row.age_group, category: row.category, author: row.author, questionCount: JSON.parse(row.questions).length, rating: row.rating ?? null, attempts: row.attempt_count });

function quizInput(body) {
  const {theme,ageGroup,category,questions}=body??{};
  if(!str(theme,3,32)||!['adults','children'].includes(ageGroup)||!str(category,1,32)||!Array.isArray(questions)||!isInt(questions.length,1,100)) return null;
  const valid=questions.every(q=>q && str(q.text,8,128) && Array.isArray(q.answers)
    && isInt(q.answers.length,2,8) && q.answers.every(a=>str(a,1,128))
    && isInt(q.correct,0,q.answers.length-1));
  if(!valid)return null;
  return [theme.trim(),ageGroup,category.trim(),JSON.stringify(questions.map(q=>(
    {text:q.text.trim(),answers:q.answers.map(a=>a.trim()),correct:q.correct}
  )))];
}

export async function installQuizzes(app, db, currentUser) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS quizzes (
      id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),
      theme TEXT NOT NULL, age_group TEXT NOT NULL, category TEXT NOT NULL,
      questions TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attempts (
      id INTEGER PRIMARY KEY, quiz_id INTEGER NOT NULL REFERENCES quizzes(id),
      user_id INTEGER NOT NULL REFERENCES users(id), score INTEGER NOT NULL,
      total INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS reviews (
      quiz_id INTEGER NOT NULL REFERENCES quizzes(id), user_id INTEGER NOT NULL REFERENCES users(id),
      rate INTEGER NOT NULL CHECK(rate BETWEEN 0 AND 5), comment TEXT NOT NULL,
      PRIMARY KEY (quiz_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS attempts_user ON attempts(user_id, id DESC);
    CREATE TABLE IF NOT EXISTS favorites (
      user_id INTEGER NOT NULL REFERENCES users(id), quiz_id INTEGER NOT NULL REFERENCES quizzes(id),
      PRIMARY KEY (user_id,quiz_id)
    );
    CREATE INDEX IF NOT EXISTS attempts_quiz ON attempts(quiz_id);
  `);
  if (!(await db.all('PRAGMA table_info(quizzes)')).some(column=>column.name==='archived')) {
    await db.exec('ALTER TABLE quizzes ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  }
  const router = express.Router();
  const select = `SELECT q.*, u.name AS author,
    (SELECT avg(r.rate) FROM reviews r WHERE r.quiz_id=q.id) AS rating,
    (SELECT count(*) FROM attempts a WHERE a.quiz_id=q.id) AS attempt_count
    FROM quizzes q JOIN users u ON u.id=q.owner_id`;
  const quizById = id => db.get(select + ' WHERE q.id=? AND q.archived=0', id);
  router.use((req,res,next) => {
    if(['POST','PATCH','PUT'].includes(req.method) && !req.is('application/json')) return res.status(415).json({message:'Expected application/json'});
    next();
  });
  async function auth(req,res,next) {
    const user=await currentUser(req);
    if(!user) return res.status(401).json({message:'Sign in required'});
    res.locals.user=user;
    res.set('Cache-Control','no-store');
    next();
  }

  router.get('/quizzes', async (req,res) => {
    const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,32):'';
    const page=req.query.page===undefined?1:Number(req.query.page);
    const ageGroup=req.query.ageGroup??'';
    const rate=req.query.rate===undefined?null:Number(req.query.rate);
    if(!isInt(page,1,100000)||!['','adults','children'].includes(ageGroup)||(rate!==null&&!isInt(rate,0,5))) {
      return res.status(400).json({message:'Invalid catalog filters'});
    }
    const categories=typeof req.query.categories==='string'?req.query.categories.split(',').filter(c=>str(c,1,32)).slice(0,20):[];
    const categoryClause=categories.length?' AND q.category IN ('+categories.map(()=>'?').join(',')+')':'';
    const conditions=' WHERE q.archived=0 AND instr(lower(q.theme),lower(?))>0 AND (?=\'\' OR q.age_group=?)'
      +categoryClause+' AND (? IS NULL OR (SELECT avg(r.rate) FROM reviews r WHERE r.quiz_id=q.id)>=?)';
    const args=[q,ageGroup,ageGroup,...categories,rate,rate];
    const rows=await db.all(select+conditions+' ORDER BY q.id DESC LIMIT ? OFFSET ?', ...args,req.query.page===undefined?100:8,(page-1)*8);
    if(req.query.page!==undefined) {
      const {total}=await db.get('SELECT count(*) AS total FROM quizzes q'+conditions, ...args);
      return res.json({items:rows.map(topicView),total,page,hasMore:total>page*8});
    }
    res.json(rows.map(topicView));
  });
  router.post('/quizzes', auth, async (req,res) => {
    const data=quizInput(req.body);
    if(!data)return res.status(400).json({message:'Invalid quiz or questions'});
    const result=await db.run('INSERT INTO quizzes (owner_id,theme,age_group,category,questions) VALUES (?,?,?,?,?)', res.locals.user.id,...data);
    return res.status(201).json(topicView(await quizById(Number(result.lastInsertRowid))));
  });
  router.param('id',async (_req,res,next,id)=>{
    const number=Number(id);
    if(!/^[1-9][0-9]*$/.test(id)||!Number.isSafeInteger(number))return res.status(400).json({message:'Invalid quiz ID'});
    const quiz=await quizById(number);
    if(!quiz)return res.status(404).json({message:'Quiz not found'});
    res.locals.quiz=quiz;
    next();
  });
  router.get('/quizzes/:id',async (req,res)=>{
    const quiz=res.locals.quiz;
    const reviews=await db.all('SELECT u.name AS author,r.rate,r.comment FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.quiz_id=? ORDER BY r.user_id LIMIT 100', quiz.id);
    res.json({...topicView(quiz),questions:JSON.parse(quiz.questions).map(({text,answers})=>({text,answers})),reviews});
  });
  function owner(_req,res,next) {
    if(res.locals.quiz.owner_id!==res.locals.user.id)return res.status(404).json({message:'Quiz not found'});
    next();
  }
  router.get('/quizzes/:id/edit',auth,owner,async (_req,res)=>{
    const quiz=res.locals.quiz;
    res.json({...topicView(quiz),questions:JSON.parse(quiz.questions)});
  });
  router.patch('/quizzes/:id',auth,owner,async (req,res)=>{
    const data=quizInput(req.body);
    if(!data)return res.status(400).json({message:'Invalid quiz or questions'});
    await db.run('UPDATE quizzes SET theme=?,age_group=?,category=?,questions=? WHERE id=?', ...data,res.locals.quiz.id);
    return res.json(topicView(await quizById(res.locals.quiz.id)));
  });
  router.delete('/quizzes/:id',auth,owner,async (_req,res)=>{
    await db.run('UPDATE quizzes SET archived=1 WHERE id=?', res.locals.quiz.id);
    return res.sendStatus(204);
  });
  router.get('/me/quizzes',auth,async (_req,res)=>{
    const rows=await db.all(select+' WHERE q.archived=0 AND q.owner_id=? ORDER BY q.id DESC', res.locals.user.id);
    res.json(rows.map(topicView));
  });
  router.get('/me/favorites',auth,async (_req,res)=>{
    const rows=await db.all(select+' JOIN favorites f ON f.quiz_id=q.id WHERE q.archived=0 AND f.user_id=? ORDER BY q.id DESC', res.locals.user.id);
    res.json(rows.map(topicView));
  });
  router.put('/quizzes/:id/favorite',auth,async (req,res)=>{
    if(typeof req.body?.favorite!=='boolean')return res.status(400).json({message:'Expected favorite boolean'});
    const args=[res.locals.user.id,res.locals.quiz.id];
    if(req.body.favorite)await db.run('INSERT INTO favorites VALUES (?,?) ON CONFLICT DO NOTHING', ...args);
    else await db.run('DELETE FROM favorites WHERE user_id=? AND quiz_id=?', ...args);
    return res.json({favorite:req.body.favorite});
  });
  router.post('/quizzes/:id/attempts',auth,async (req,res)=>{
    const quiz=res.locals.quiz;
    const questions=JSON.parse(quiz.questions);
    const choices=req.body?.choices;
    if(!Array.isArray(choices)||choices.length!==questions.length||!choices.every((a,i)=>isInt(a,0,questions[i].answers.length-1))) {
      return res.status(400).json({message:'Answer every question with a valid choice'});
    }
    const score=questions.reduce((sum,q,i)=>sum+Number(q.correct===choices[i]),0);
    const total=questions.length;
    await db.run('INSERT INTO attempts (quiz_id,user_id,score,total) VALUES (?,?,?,?)', quiz.id,res.locals.user.id,score,total);
    return res.status(201).json({score,total});
  });
  router.post('/quizzes/:id/reviews',auth,async (req,res)=>{
    const quiz=res.locals.quiz;
    const user=res.locals.user;
    const {rate,comment}=req.body??{};
    if(!isInt(rate,0,5)||!str(comment,8,256))return res.status(400).json({message:'Invalid rating or comment'});
    if(!await db.get('SELECT 1 FROM attempts WHERE quiz_id=? AND user_id=?', quiz.id,user.id))return res.status(403).json({message:'Complete the quiz first'});
    await db.run('INSERT INTO reviews VALUES (?,?,?,?) ON CONFLICT(quiz_id,user_id) DO UPDATE SET rate=excluded.rate, comment=excluded.comment', quiz.id,user.id,rate,comment.trim());
    return res.json({author:user.name,rate,comment:comment.trim()});
  });
  router.get('/me/attempts',auth,async (_req,res)=>{
    const result=await db.all('SELECT a.id, a.quiz_id AS quizId, q.theme, a.score,a.total,a.created_at AS createdAt FROM attempts a JOIN quizzes q ON q.id=a.quiz_id WHERE a.user_id=? ORDER BY a.id DESC LIMIT 100', res.locals.user.id);
    res.json(result);
  });
  app.use('/api',router);
}

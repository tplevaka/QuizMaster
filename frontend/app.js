const screen = document.getElementById('screen');
const account = document.getElementById('account');
const menu = document.getElementById('menu');
const navigation = document.getElementById('navigation');
let user = null;
let revision = 0;

function closeMenu() { menu.setAttribute('aria-expanded','false'); }
menu.addEventListener('click',()=>menu.setAttribute('aria-expanded',String(menu.getAttribute('aria-expanded')!=='true')));
navigation.addEventListener('click',event=>{if(event.target.closest('a'))closeMenu();});
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeMenu();});

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

async function api(path, payload, method=payload===undefined?'GET':'POST') {
  const res = await fetch('/api' + path, {
    method, ...(payload===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}),
  });
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(data?.message ?? 'Помилка запиту');
  return data;
}

function form() {
  const node = element('form');
  const alert = element('p');
  alert.setAttribute('role','alert');
  node.append(alert);
  return { node, alert };
}

function field(label, name, options={}) {
  const wrapper=element('label',label);
  const input=element(options.tag ?? 'input');
  Object.assign(input,{name,required:true},options.attrs);
  if(options.values) for(const [value,caption] of options.values) {
    const item=element('option',caption);
    item.value=value;
    input.append(item);
  }
  wrapper.append(input);
  return wrapper;
}

function button(label,type='submit') {
  const item=element('button',label);
  item.type=type;
  return item;
}

function bind(node,alert,action) {
  node.addEventListener('submit',async event=>{
    event.preventDefault();
    const submit=event.submitter;
    if(submit)submit.disabled=true;
    alert.textContent='';
    try { await action(new FormData(node)); }
    catch(error) { alert.textContent=error.message; }
    finally { if(submit)submit.disabled=false; }
  });
}

function credentials(mode) {
  const {node,alert}=form();
  const register=mode==='register';
  if(register)node.append(field('Ім’я','name',{attrs:{maxLength:32,autocomplete:'name'}}));
  node.append(field('Email','email',{attrs:{type:'email',autocomplete:'email'}}),
    field('Пароль','password',{attrs:{type:'password',minLength:8,maxLength:64,autocomplete:register?'new-password':'current-password'}}),
    button(register?'Зареєструватись':'Увійти'));
  const link=element('a',register?'Уже є акаунт?':'Створити акаунт');
  link.href=register?'#login':'#register';
  node.append(link);
  bind(node,alert,async data=>{user=await api('/auth/'+mode,Object.fromEntries(data));location.hash='home';});
  screen.append(node);
}

function createQuiz(existing) {
  const {node,alert}=form();
  const questions=element('section');
  node.append(field('Назва','theme',{attrs:{minLength:3,maxLength:32}}),
    field('Аудиторія','ageGroup',{tag:'select',values:[['adults','Дорослі'],['children','Діти']]}),
    field('Категорія','category',{attrs:{maxLength:32}}),questions);
  function add(question) {
    const row=element('fieldset');
    const answers=question?.answers??['',''];
    row.append(element('legend','Питання'),field('Текст','question',{attrs:{minLength:8,maxLength:128}}));
    answers.forEach((value,i)=>row.append(field('Варіант '+(i+1),'answer',{attrs:{maxLength:128,value}})));
    row.append(field('Правильний варіант','correct',{tag:'select',values:answers.map((_,i)=>[String(i),String(i+1)])}));
    const remove=button('Видалити питання','button');
    remove.addEventListener('click',()=>{if(questions.children.length>1)row.remove()});
    row.append(remove);
    if(question) {
      row.querySelector('[name=question]').value=question.text;
      row.querySelectorAll('[name=answer]').forEach((answer,i)=>{answer.value=question.answers[i]??''});
      row.querySelector('[name=correct]').value=String(question.correct);
    }
    questions.append(row);
  }
  if(existing) {
    node.elements.theme.value=existing.theme;
    node.elements.ageGroup.value=existing.ageGroup;
    node.elements.category.value=existing.category;
    existing.questions.forEach(add);
  } else add();
  const extra=button('Додати питання','button');
  extra.addEventListener('click',()=>{if(questions.children.length<100)add()});
  node.append(extra,button(existing?'Зберегти зміни':'Опублікувати'));
  bind(node,alert,async data=>{
    const payload=Object.fromEntries(['theme','ageGroup','category'].map(key=>[key,data.get(key)]));
    payload.questions=[...questions.children].map(row=>({
      text:row.querySelector('[name=question]').value, answers:[...row.querySelectorAll('[name=answer]')].map(x=>x.value),
      correct:Number(row.querySelector('[name=correct]').value),
    }));
    const quiz=existing?await api('/quizzes/'+existing.id,payload,'PATCH'):await api('/quizzes',payload);
    location.hash='quiz/'+quiz.id;
  });
  screen.append(node);
}

function quizCard(quiz, favorites, owned) {
  const card=element('article');card.className='card';
  const link=element('a','Відкрити');link.href='#quiz/'+quiz.id;
  const detail=[quiz.category,quiz.questionCount+' питань',quiz.attempts+' проходжень'];
  if(quiz.rating!==null)detail.push(Number(quiz.rating).toFixed(1)+'/5');
  card.append(element('h2',quiz.theme),element('p',detail.join(' · ')),link);
  const alert=element('p');alert.setAttribute('role','alert');
  if(user) {
    const toggle=button(favorites.has(quiz.id)?'Прибрати з обраного':'Додати в обране','button');
    toggle.addEventListener('click',async()=>{
      toggle.disabled=true;alert.textContent='';
      try {
        const {favorite}=await api('/quizzes/'+quiz.id+'/favorite',{favorite:!favorites.has(quiz.id)},'PUT');
        if(favorite)favorites.add(quiz.id);else favorites.delete(quiz.id);
        if(!favorite&&location.hash==='#favorites'){await render();return;}
        toggle.textContent=favorite?'Прибрати з обраного':'Додати в обране';
      }catch(error){alert.textContent=error.message;}finally{toggle.disabled=false;}
    });
    card.append(toggle);
  }
  if(owned) {
    const edit=element('a','Редагувати');edit.href='#edit/'+quiz.id;
    const remove=button('Видалити','button');
    remove.addEventListener('click',async()=>{
      if(!window.confirm('Видалити вікторину? Історія результатів збережеться.'))return;
      remove.disabled=true;
      try {await api('/quizzes/'+quiz.id,undefined,'DELETE');await render();}
      catch(error){alert.textContent=error.message;remove.disabled=false;}
    });
    card.append(edit,remove);
  }
  card.append(alert);
  return card;
}

function takeQuiz(quiz) {
  screen.append(element('p',quiz.category+' · '+quiz.author));
  const {node,alert}=form();
  let index=0;
  const rows=[];
  const progress=element('p');
  progress.setAttribute('aria-live','polite');
  const previous=button('Попереднє','button');
  const next=button('Далі','button');
  const finish=button('Завершити вікторину');
  function showQuestion(){
    for(const [i,row] of rows.entries()){
      row.hidden=i!==index;
      for(const radio of row.querySelectorAll('input'))radio.required=i===index;
    }
    progress.textContent='Питання '+(index+1)+' з '+rows.length;
    previous.hidden=index===0;
    next.hidden=index===rows.length-1;
    finish.hidden=index!==rows.length-1;
  }
  previous.addEventListener('click',()=>{index--;showQuestion();});
  next.addEventListener('click',()=>{
    if(!rows[index].querySelector('input:checked')){
      rows[index].querySelector('input').reportValidity();return;
    }
    index++;
    showQuestion();
  });
  node.append(progress);
  quiz.questions.forEach((question,i)=>{
    const row=element('fieldset');
    row.append(element('legend',(i+1)+'. '+question.text));
    question.answers.forEach((answer,j)=>{
      const label=element('label');
      label.className='choice';
      const choice=element('input');
      Object.assign(choice,{type:'radio',name:'question-'+i,value:String(j),required:true});
      label.append(choice,document.createTextNode(answer));
      row.append(label);
    });
    node.append(row);
    rows.push(row);
  });
  node.append(previous,next);
  if(user)node.append(finish);
  else {const link=element('a','Увійдіть, щоб зберегти результат');link.href='#login';node.append(link);}
  bind(node,alert,async data=>{
    const missing=quiz.questions.findIndex((_,i)=>!data.has('question-'+i));
    if(missing>=0){index=missing;showQuestion();throw new Error('Оберіть відповідь.');}
    const result=await api('/quizzes/'+quiz.id+'/attempts',{choices:quiz.questions.map((_,i)=>Number(data.get('question-'+i)))});
    node.replaceWith(element('h2','Результат '+result.score+' з '+result.total));
    const review=form();
    review.node.append(element('h2','Залишити відгук'),
      field('Оцінка від 0 до 5','rate',{attrs:{type:'number',min:0,max:5,value:5}}),
      field('Коментар','comment',{tag:'textarea',attrs:{minLength:8,maxLength:256}}),button('Зберегти відгук'));
    bind(review.node,review.alert,async fields=>{
      await api('/quizzes/'+quiz.id+'/reviews',{rate:Number(fields.get('rate')),comment:fields.get('comment')});
      review.node.replaceWith(element('p','Відгук збережено.'));
    });
    screen.append(review.node);
  });
  showQuestion();
  screen.append(node);
  if(quiz.reviews.length)screen.append(element('h2','Відгуки'));
  for(const review of quiz.reviews)screen.append(element('p',review.author+' · '+review.rate+'/5 · '+review.comment));
}

async function render() {
  const version=++revision;
  const route=location.hash.slice(1)||'home';
  account.textContent=user?'Вийти':'Увійти';
  account.href=user?'#logout':'#login';
  document.querySelectorAll('[data-member]').forEach(link=>{link.hidden=!user;});
  for(const link of navigation.querySelectorAll('a')){
    if(link.getAttribute('href')==='#'+route)link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  screen.replaceChildren();
  try {
    if(route==='logout'){await api('/auth/logout',{});user=null;location.hash='home';return;}
    document.getElementById('profile').hidden=!user;
    if((['create','results','favorites','own','settings'].includes(route)||route.startsWith('edit/'))&&!user){location.hash='login';return;}
    if(route==='login'||route==='register'){
      screen.append(element('h1',route==='login'?'Вхід':'Реєстрація'));credentials(route);return;
    }
    if(route==='create'){screen.append(element('h1','Нова вікторина'));createQuiz();return;}
    if(route==='settings'){
      screen.append(element('h1','Мій профіль'));
      if(user.avatar){
        const avatar=element('img');avatar.src=user.avatar;avatar.alt='Аватар';avatar.width=80;avatar.height=80;
        screen.append(avatar);
      }
      const {node,alert}=form();
      node.append(field('Ім’я','name',{attrs:{value:user.name,maxLength:32}}),
        field('URL аватара','avatar',{attrs:{value:user.avatar??'',type:'url',required:false,maxLength:2048}}),button('Зберегти'));
      const status=element('p');status.setAttribute('role','status');node.append(status);
      bind(node,alert,async data=>{status.textContent='';user=await api('/auth/me',Object.fromEntries(data),'PATCH');status.textContent='Профіль збережено.';});
      screen.append(node);
      return;
    }
    if(/^edit\/\d+$/.test(route)){
      const quiz=await api('/quizzes/'+route.split('/')[1]+'/edit');if(version!==revision)return;
      screen.append(element('h1','Редагування вікторини'));createQuiz(quiz);return;
    }
    if(route==='results'){
      const rows=await api('/me/attempts');if(version!==revision)return;
      screen.append(element('h1','Мої результати'));
      if(!rows.length)screen.append(element('p','У вас ще немає результатів.'));
      rows.forEach(row=>screen.append(element('p',row.theme+' · '+row.score+'/'+row.total)));
      return;
    }
    if(/^quiz\/\d+$/.test(route)){
      const quiz=await api('/quizzes/'+route.split('/')[1]);if(version!==revision)return;
      screen.append(element('h1',quiz.theme));takeQuiz(quiz);return;
    }
    if(route==='home') {
      const recent=user?await api('/me/attempts'):[];
      if(version!==revision)return;
      const hero=element('section');hero.className='hero';
      hero.append(element('h1',user?user.name:'QuizMaster'),
        element('p',user?'Пройдено вікторин у недавній історії: '+recent.length:'Створюйте вікторини та перевіряйте свої знання.'));
      for(const [text,path] of [['Перейти до каталогу','#discover'],['Створити вікторину','#create']]){
        const link=element('a',text);link.href=path;hero.append(link);
      }
      screen.append(hero);
      if(recent.length){
        screen.append(element('h2','Останні пройдені вікторини'));
        const cards=element('section');cards.className='cards';
        for(const row of recent.slice(0,8)){
          const card=element('article');card.className='card';
          card.append(element('h2',row.theme),element('p',row.score+' з '+row.total));
          cards.append(card);
        }
        screen.append(cards);
      }
      return;
    }
    const favoriteList=user?await api('/me/favorites'):[];
    if(version!==revision)return;
    const favorites=new Set(favoriteList.map(q=>q.id));
    screen.append(element('h1',route==='favorites'?'Обрані вікторини':route==='own'?'Мої вікторини':'Вікторини'));
    const cards=element('section');cards.className='cards';
    if(route==='favorites'||route==='own') {
      const quizzes=route==='favorites'?favoriteList:await api('/me/quizzes');
      if(version!==revision)return;
      if(!quizzes.length)cards.append(element('p','У цьому списку ще немає вікторин.'));
      for(const quiz of quizzes)cards.append(quizCard(quiz,favorites,route==='own'));
      screen.append(cards);
      return;
    }
    const filter=form();const more=button('Показати ще','button');more.hidden=true;
    filter.node.append(field('Пошук','q',{attrs:{required:false,maxLength:32}}),
      field('Аудиторія','ageGroup',{tag:'select',attrs:{required:false},values:[['','Усі'],['adults','Дорослі'],['children','Діти']]}),button('Знайти'));
    screen.append(filter.node,cards,more);
    let page=1, current=new URLSearchParams();
    async function show(params,nextPage) {
      params.set('page',String(nextPage));
      const result=await api('/quizzes?'+params);
      if(version!==revision)return;
      if(nextPage===1)cards.replaceChildren();
      if(!result.items.length&&nextPage===1)cards.append(element('p','Вікторин не знайдено.'));
      for(const quiz of result.items)cards.append(quizCard(quiz,favorites,false));
      page=nextPage;current=params;more.hidden=!result.hasMore;
    }
    bind(filter.node,filter.alert,data=>show(new URLSearchParams(data),1));
    more.addEventListener('click',async()=>{
      more.disabled=true;
      try {await show(new URLSearchParams(current),page+1);}
      catch(error){filter.alert.textContent=error.message;}
      finally{more.disabled=false;}
    });
    await show(current,1);
  } catch(error) {
    if(version===revision){const alert=element('p',error.message);alert.setAttribute('role','alert');screen.append(alert);}
  }
}

try { user=await api('/auth/me'); } catch { user=null; }
window.addEventListener('hashchange',render);
await render();

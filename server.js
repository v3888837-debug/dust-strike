// Dust Strike — мультиплеерный сервер. Без зависимостей: node server.js
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),os=require('os');
const PORT=+process.env.PORT||3000,LIMIT=20,MAXD={ak:144,usp:120,kn:200,fr:150,awp:200,sh:200};
const MODES={dm:{n:'Deathmatch',w:['ak','usp','awp','kn','fr','fl','sm','sh']},pistol:{n:'Only Pistols',w:['usp','kn']},awp:{n:'Only AWP',w:['awp','kn']}};
const MAPSP=[[[-44,-44],[44,44],[-44,44],[44,-44],[0,-42],[0,42],[-42,0],[42,0]],[[-24,70],[-12,70],[0,70],[12,70],[24,70],[-6,62],[6,62],[-18,-74],[-8,-74],[2,-74],[12,-74],[20,-74],[60,-30],[-65,-30],[45,40],[-40,40]]];
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css'};
let uid=0,rid=0;const clients=new Map(),rooms=new Map();

// ---------- HTTP (раздаёт public/) ----------
const srv=http.createServer((q,r)=>{
  if(q.url==='/health'){r.writeHead(200);return r.end('ok')}
  let f=decodeURIComponent(q.url.split('?')[0]);if(f==='/')f='/index.html';
  const p=path.join(__dirname,'public',path.normalize('/'+f));
  fs.readFile(p,(e,d)=>{if(e){r.writeHead(404);return r.end('404')}r.writeHead(200,{'Content-Type':MIME[path.extname(p)]||'application/octet-stream'});r.end(d)});
});
// ---------- минимальный WebSocket ----------
srv.on('upgrade',(q,s)=>{
  const k=q.headers['sec-websocket-key'];if(!k)return s.destroy();
  s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+
    crypto.createHash('sha1').update(k+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')+'\r\n\r\n');
  s.setNoDelay(true);conn(s);
});
function wsSend(s,str,op=1){
  if(s.destroyed)return;const p=Buffer.from(str),l=p.length;let h;
  if(l<126)h=Buffer.from([128|op,l]);
  else if(l<65536){h=Buffer.alloc(4);h[0]=128|op;h[1]=126;h.writeUInt16BE(l,2)}
  else{h=Buffer.alloc(10);h[0]=128|op;h[1]=127;h.writeBigUInt64BE(BigInt(l),2)}
  s.write(Buffer.concat([h,p]));
}
function parse(c){
  const b=c.buf;if(b.length<2)return null;let len=b[1]&127,o=2;
  if(len===126){if(b.length<4)return null;len=b.readUInt16BE(2);o=4}
  else if(len===127){if(b.length<10)return null;len=Number(b.readBigUInt64BE(2));o=10}
  const mk=b[1]&128;if(mk)o+=4;if(len>65536){c.s.destroy();return null}
  if(b.length<o+len)return null;
  let p=Buffer.from(b.slice(o,o+len));
  if(mk){const key=b.slice(o-4,o);for(let i=0;i<len;i++)p[i]^=key[i&3]}
  c.buf=b.slice(o+len);return{op:b[0]&15,p};
}
function conn(s){
  const c={s,buf:Buffer.alloc(0),id:++uid,n:'Player',room:null,hp:100,alive:false,k:0,d:0,st:null};
  clients.set(c.id,c);c.last=Date.now();send(c,{t:'hello',id:c.id});
  s.on('data',d=>{c.last=Date.now();c.buf=Buffer.concat([c.buf,d]);let f;
    while((f=parse(c))){
      if(f.op===8){s.end();return}
      if(f.op===9){wsSend(s,f.p.toString(),10);continue}
      if(f.op===1){try{onMsg(c,JSON.parse(f.p.toString()))}catch(e){}}
    }});
  s.on('close',()=>{leave(c);clients.delete(c.id)});s.on('error',()=>{});
}
// ---------- игровая логика ----------
const chOk=ch=>{if(!ch||typeof ch!=='object')return null;const o={};for(const k of['hair','shirt','pants','boots'])o[k]=/^#[0-9a-f]{6}$/i.test(ch[k])?ch[k]:null;return o};
const eqOk=e=>{if(!e||typeof e!=='object')return null;const o={};for(const k of['ak','usp','kn'])o[k]=/^[a-z]{2,4}_[a-z0-9]{1,10}$/.test(e[k])?e[k]:null;return o};
const san=s=>String(s||'').replace(/[^\p{L}\p{N} _.\-]/gu,'').trim();
const send=(c,o)=>wsSend(c.s,JSON.stringify(o));
function bc(r,o,ex){const s=JSON.stringify(o);r.p.forEach(c=>{if(c!==ex)wsSend(c.s,s)})}
const list=()=>[...rooms.values()].sort((a,b)=>(b.off?1:0)-(a.off?1:0)).map(r=>({id:r.id,name:r.name,n:r.p.size,max:r.max,lock:!!r.pw,map:r.map,mode:r.mode,off:!!r.off}));
function lobby(){const s=JSON.stringify({t:'rooms',l:list()});clients.forEach(c=>{if(!c.room)wsSend(c.s,s)})}
const scores=r=>[...r.p].map(c=>({id:c.id,n:c.n,k:c.k,d:c.d,m:medalsOf(c)})).sort((a,b)=>b.k-a.k);
function mkRoom(name,max,pw,keep,map,mode,off,id){const r={id:id||('r'+(++rid)),name,max,pw,keep,off:!!off,mode:MODES[mode]?mode:'dm',map:(map|0)===1?1:0,p:new Set(),over:false};rooms.set(r.id,r);return r}
function spawn(c){
  const r=c.room;if(!r||r.over)return;const SPL=MAPSP[r.map];let best=SPL[0],bd=-1;
  SPL.forEach(s=>{let m=60;r.p.forEach(o=>{if(o!==c&&o.alive&&o.st)m=Math.min(m,Math.hypot(o.st.x-s[0],o.st.z-s[1]))});m+=Math.random()*15;if(m>bd){bd=m;best=s}});
  c.hp=100;c.alive=true;c.st={x:best[0],y:0,z:best[1],yw:0,pt:0,w:'ak'};
  bc(r,{t:'spawn',id:c.id,x:best[0],z:best[1]});
}
function join(c,r){
  leave(c);c.room=r;r.p.add(c);c.k=c.d=0;c.alive=false;
  send(c,{t:'joined',id:r.id,name:r.name,map:r.map,mode:r.mode,off:!!r.off,pl:[...r.p].filter(o=>o!==c).map(o=>({id:o.id,n:o.n,al:o.alive,st:o.st,ch:o.ch,eq:o.eq})),sc:scores(r)});
  bc(r,{t:'pj',id:c.id,n:c.n,ch:c.ch,eq:c.eq},c);spawn(c);lobby();
}
function leave(c){
  const r=c.room;if(!r)return;r.p.delete(c);c.room=null;c.alive=false;
  bc(r,{t:'pl',id:c.id,n:c.n,sc:scores(r)});
  if(!r.p.size){if(r.keep)r.over=false;else rooms.delete(r.id)}
  send(c,{t:'rooms',l:list()});lobby();
}
function newMatch(r){r.over=false;r.p.forEach(c=>{c.k=c.d=0;spawn(c)});bc(r,{t:'sc',sc:scores(r)})}
function dmg(c,t,d,hs,w){
  const r=c.room;if(!r||r.over||!t.alive||d<=0||(!c.alive&&c!==t))return;
  t.hp-=d;send(t,{t:'dmg',d,fn:c.n,hs,w,hp:Math.max(0,t.hp)});
  if(t.hp>0)return;
  t.alive=false;t.d++;if(c!==t)c.k++;
  if(c!==t){bump(c,'k');if(hs)bump(c,'h');if(w==='kn'||w==='sh')bump(c,'kn');if(w==='fr')bump(c,'gk')}bump(t,'d');
  bc(r,{t:'kill',k:c.id,v:t.id,kn:c.n,vn:t.n,hs,w,sc:scores(r)});
  if(c!==t&&c.k>=LIMIT){r.over=true;r.p.forEach(p=>bump(p,p===c?'w':'l'));bc(r,{t:'end',w:c.n,sc:scores(r)});setTimeout(()=>newMatch(r),7000)}
  else setTimeout(()=>{if(t.room===r&&!t.alive)spawn(t)},3000);
  sendStats(c);if(t!==c)sendStats(t);if(r.over)r.p.forEach(sendStats);
}
// ---------- аккаунты: логин и пароль хранятся на сервере (data/accounts.json) ----------
const DATA=process.env.DATA_DIR||path.join(__dirname,'data'),AF=path.join(DATA,'accounts.json');
let ACC={},dirty=false;try{ACC=JSON.parse(fs.readFileSync(AF,'utf8'))}catch(e){}
// Постоянное хранение аккаунтов в бесплатном Upstash Redis (нужно на хостингах, где диск стирается: Render и др.)
const CU=process.env.UPSTASH_REDIS_REST_URL,CT=process.env.UPSTASH_REDIS_REST_TOKEN,CACHE={};
async function cloud(cmd){const r=await fetch(CU,{method:'POST',headers:{Authorization:'Bearer '+CT,'Content-Type':'application/json'},body:JSON.stringify(cmd)});const j=await r.json();if(j.error)throw new Error(j.error);return j.result}
async function cloudLoad(){if(!CU||!CT)return;try{const a=await cloud(['HGETALL','dust:acc']);for(let i=0;i+1<a.length;i+=2){try{ACC[a[i]]=JSON.parse(a[i+1]);CACHE[a[i]]=a[i+1]}catch(e){}}console.log('Аккаунты загружены из Upstash:',Object.keys(ACC).length)}catch(e){console.error('Upstash недоступен, работаем с локальным файлом:',e.message)}}
async function cloudSave(){if(!CU||!CT)return;try{const cmd=['HSET','dust:acc'],upd={};for(const k in ACC){const x=JSON.stringify(ACC[k]);if(CACHE[k]!==x){cmd.push(k,x);upd[k]=x}}if(cmd.length>2){await cloud(cmd);Object.assign(CACHE,upd)}}catch(e){console.error('Upstash: не удалось сохранить:',e.message)}}
function persist(){if(!dirty)return;dirty=false;try{fs.mkdirSync(DATA,{recursive:true});fs.writeFileSync(AF+'.tmp',JSON.stringify(ACC));fs.renameSync(AF+'.tmp',AF)}catch(e){console.error('Не удалось сохранить аккаунты:',e.message)}cloudSave()}
setInterval(persist,5000);for(const sg of['SIGINT','SIGTERM'])process.on(sg,()=>{persist();process.exit()});
const sha=x=>crypto.createHash('sha256').update(x).digest('hex'),pwHash=(p,sl)=>crypto.scryptSync(p,sl,32).toString('hex');
const SVK=['coins','own','cases','eq','st','ach','char','rev'];
function cleanSV(d){if(!d||typeof d!=='object')return null;const o={};for(const k of SVK)if(d[k]!==undefined)o[k]=d[k];return JSON.stringify(o).length<150000?o:null}
const authErr=(c,m)=>send(c,{t:'autherr',m});
// Статистика аккаунта считается на сервере по настоящим событиям игры и хранится вместе с логином и паролем

// ---------- значки за убийства, администратор, маркет игроков ----------
// Администраторы задаются переменной окружения ADMINS (логины через запятую), например ADMINS=vlad1,friend2
const MED=[['250',250],['500',500],['1k',1000],['10k',10000]],ADMINS=(process.env.ADMINS||'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);
const medalsOf=c=>c.acc&&ACC[c.acc]?ACC[c.acc].medals||[]:[];
const onlineAcc=k=>[...clients.values()].find(o=>o.acc===k);
function giveMedal(c,a,m,auto){a.medals=a.medals||[];if(a.medals.includes(m))return false;a.medals.push(m);dirty=true;if(c)send(c,{t:'medal',m,auto:!!auto,medals:a.medals});return true}
function checkMedals(c){const a=ACC[c.acc];for(const[m,th]of MED){if((a.stats.k|0)>=th&&!(a.revoked||{})[m])giveMedal(c,a,m,1)}}
function admin(c,m){const rep=(ok,x)=>send(c,{t:'admres',ok:ok?1:0,m:x});if(!c.admin)return rep(0,'Нет прав администратора');
 const k=String(m.u||'').trim().toLowerCase(),a=ACC[k];if(!a)return rep(0,'Игрок «'+k+'» не найден');
 if(m.a==='find')return rep(1,a.name+': убийств '+((a.stats||{}).k|0)+', смертей '+((a.stats||{}).d|0)+', монет '+((a.sv||{}).coins|0)+', значки: '+((a.medals||[]).join(', ')||'нет'));
 const med=String(m.m);if(!MED.some(x=>x[0]===med))return rep(0,'Нет такого значка');const on=onlineAcc(k);
 if(m.on){if(a.revoked)delete a.revoked[med];giveMedal(on,a,med,0);dirty=true}
 else{a.medals=(a.medals||[]).filter(x=>x!==med);(a.revoked=a.revoked||{})[med]=1;dirty=true;if(on)send(on,{t:'medals',m:a.medals})}
 if(on&&on.room)bc(on.room,{t:'scn',sc:scores(on.room)});
 console.log('админ',c.acc,m.on?'выдал':'забрал',med,'→',k);rep(1,(m.on?'Выдан':'Забран')+' значок '+med+' у '+a.name)}
// маркет: лоты хранятся в аккаунтах продавцов, скин при выставлении снимается с продавца (эскроу), сделка выполняется на сервере
const MKMAX=20;
function mkAll(){const o=[];for(const k in ACC){const a=ACC[k];(a.mk||[]).forEach(x=>o.push({id:x.id,skin:x.skin,price:x.price,ts:x.ts,u:a.name}))}return o.sort((p,q)=>q.ts-p.ts).slice(0,300)}
function mkPush(){const s=JSON.stringify({t:'mkl',l:mkAll()});clients.forEach(c=>{if(c.acc)wsSend(c.s,s)})}
function svPatch(c,a){if(c)send(c,{t:'svpatch',p:{coins:a.sv.coins|0,own:a.sv.own,eq:a.sv.eq,rev:a.rev|0}})}
function market(c,m){const rep=(ok,x,extra)=>send(c,Object.assign({t:'mkres',ok:ok?1:0,m:x},extra||{}));
 if(m.t==='mk?')return send(c,{t:'mkl',l:mkAll()});
 const a=ACC[c.acc];if(!a||!a.sv)return rep(0,'Прогресс ещё не сохранён на сервере, подождите пару секунд и повторите');
 if(m.t==='mkput'){const sk=String(m.skin||''),pr=Math.floor(+m.price);
  if(!/^[a-z]{2,4}_[a-z0-9]{1,10}$/.test(sk)||sk.endsWith('_d'))return rep(0,'Этот предмет нельзя продать');
  if(!(a.sv.own||[]).includes(sk))return rep(0,'У вас нет этого скина');
  if(!(pr>=1&&pr<=100000))return rep(0,'Цена: от 1 до 100000');
  if((a.mk||[]).length>=MKMAX)return rep(0,'Не больше '+MKMAX+' лотов одновременно');
  a.sv.own=a.sv.own.filter(x=>x!==sk);const w=sk.split('_')[0];if(a.sv.eq&&a.sv.eq[w]===sk)a.sv.eq[w]=w+'_d';
  (a.mk=a.mk||[]).push({id:crypto.randomBytes(5).toString('hex'),skin:sk,price:pr,ts:Date.now()});a.rev=(a.rev|0)+1;dirty=true;
  c.eq=eqOk(a.sv.eq);if(c.room)bc(c.room,{t:'look',id:c.id,ch:c.ch,eq:c.eq},c);
  svPatch(c,a);rep(1,'Лот выставлен');return mkPush()}
 if(m.t==='mkcancel'){const i=(a.mk||[]).findIndex(x=>x.id===m.id);if(i<0)return rep(0,'Лот не найден');const x=a.mk.splice(i,1)[0];if(!a.sv.own.includes(x.skin))a.sv.own.push(x.skin);a.rev=(a.rev|0)+1;dirty=true;svPatch(c,a);rep(1,'Лот снят, скин вернулся в инвентарь');return mkPush()}
 if(m.t==='mkbuy'){let sk=null,item=null;for(const k in ACC){const x=(ACC[k].mk||[]).find(y=>y.id===m.id);if(x){sk=k;item=x;break}}
  if(!item)return rep(0,'Лот уже продан или снят');if(sk===c.acc)return rep(0,'Это ваш лот');
  if((a.sv.own||[]).includes(item.skin))return rep(0,'У вас уже есть этот скин');if((a.sv.coins|0)<item.price)return rep(0,'Не хватает монет');
  const s=ACC[sk];s.sv=s.sv||{coins:0,own:[]};a.sv.coins=(a.sv.coins|0)-item.price;a.sv.own.push(item.skin);s.mk=s.mk.filter(y=>y!==item);
  const gain=Math.floor(item.price*.95);s.sv.coins=(s.sv.coins|0)+gain;a.rev=(a.rev|0)+1;s.rev=(s.rev|0)+1;dirty=true;
  svPatch(c,a);const so=onlineAcc(sk);if(so){svPatch(so,s);send(so,{t:'mksold',skin:item.skin,gain,u:a.name})}
  rep(1,'Куплено',{skin:item.skin});return mkPush()}}
function bump(c,k){if(!c.acc||!ACC[c.acc])return;const a=ACC[c.acc];a.stats=a.stats||{};a.stats[k]=(a.stats[k]|0)+1;dirty=true;if(k==='k')checkMedals(c)}
function sendStats(c){if(c.acc&&ACC[c.acc])send(c,{t:'stats',s:ACC[c.acc].stats||{},medals:ACC[c.acc].medals||[]})}
function loginOk(c,k,tk){const a=ACC[k];
 clients.forEach(o=>{if(o!==c&&o.acc===k){send(o,{t:'kicked'});o.acc=null;leave(o);o.s.end()}});
 c.acc=k;c.n=a.name;c.admin=ADMINS.includes(k);if(!tk){tk=crypto.randomBytes(24).toString('hex');a.tk=[...(a.tk||[]),sha(tk)].slice(-5);dirty=true}
 console.log('вход:',a.name);send(c,{t:'auth',ok:1,name:a.name,tk,sv:a.sv||null,stats:a.stats||{},medals:a.medals||[],admin:!!c.admin,rev:a.rev|0})}
function authMsg(c,m){c.fails=c.fails|0;if(c.fails>=6)return authErr(c,'Слишком много попыток. Переподключитесь позже.');
 const u=String(m.u||'').trim(),k=u.toLowerCase();
 if(m.t==='reg'){if(!/^[\p{L}\p{N}_]{3,16}$/u.test(u))return authErr(c,'Логин: 3–16 символов, буквы, цифры или _');
  const p=String(m.p||'');if(p.length<6||p.length>64)return authErr(c,'Пароль: от 6 до 64 символов');if(ACC[k])return authErr(c,'Такой логин уже занят');
  const sl=crypto.randomBytes(16).toString('hex');ACC[k]={name:u,salt:sl,hash:pwHash(p,sl),created:Date.now(),tk:[],sv:null};dirty=true;return loginOk(c,k)}
 const a=ACC[k];
 if(m.t==='login'){if(!a){c.fails++;return authErr(c,'Неверный логин или пароль')}
  if(!crypto.timingSafeEqual(Buffer.from(pwHash(String(m.p||''),a.salt),'hex'),Buffer.from(a.hash,'hex'))){c.fails++;return authErr(c,'Неверный логин или пароль')}return loginOk(c,k)}
 if(m.t==='token'){const t=String(m.tk||'');if(!a||!(a.tk||[]).includes(sha(t))){c.fails++;return authErr(c,'Сессия истекла, войдите снова')}return loginOk(c,k,t)}}
function onMsg(c,m){if(!m||typeof m!=='object')return;if(m.t==='ping')return;
 if(!c.acc){if(['reg','login','token'].includes(m.t))return authMsg(c,m);if(m.t==='nick')return;return send(c,{t:'err',m:'Войдите в аккаунт',auth:1})}
 if(m.t==='sv'){const d=cleanSV(m.d);if(d){const a=ACC[c.acc];if(a.sv&&(d.rev|0)<(a.rev|0)){send(c,{t:'svpatch',p:{coins:a.sv.coins|0,own:a.sv.own,eq:a.sv.eq,rev:a.rev|0}});return}d.rev=a.rev|0;d.st=Object.assign({},d.st,a.stats||{});a.sv=d;dirty=true}return}
 if(m.t==='logout'){const a=ACC[c.acc];if(a&&m.tk){a.tk=(a.tk||[]).filter(x=>x!==sha(String(m.tk)));dirty=true}leave(c);c.acc=null;c.admin=false;c.n='Player';return}
 if(m.t==='adm')return admin(c,m);
 if(m.t==='mk?'||m.t==='mkput'||m.t==='mkcancel'||m.t==='mkbuy')return market(c,m);
 onMsg2(c,m)}
function onMsg2(c,m){
  switch(m.t){
    case 'nick':c.ch=chOk(m.ch);c.eq=eqOk(m.eq);if(c.room)bc(c.room,{t:'look',id:c.id,ch:c.ch,eq:c.eq},c);break;
    case 'rooms':send(c,{t:'rooms',l:list()});break;
    case 'create':{if(c.room)break;const mx=Math.min(10,Math.max(2,m.max|0||8));
      join(c,mkRoom(san(m.name).slice(0,24)||c.n+' room',mx,String(m.pw||'').slice(0,20),false,m.map,m.mode));break}
    case 'join':{const r=rooms.get(m.id);
      if(!r)return send(c,{t:'err',m:'Комната не найдена'});
      if(r.p.size>=r.max)return send(c,{t:'err',m:'Комната заполнена'});
      if(r.pw&&r.pw!==String(m.pw||''))return send(c,{t:'err',m:'Неверный пароль'});
      join(c,r);break}
    case 'leave':leave(c);break;
    case 'st':{if(!c.room||!c.alive)break;const x=+m.x,y=+m.y,z=+m.z;if(!isFinite(x+y+z))break;
      c.st={x,y,z,yw:+m.yw||0,pt:+m.pt||0,w:String(m.w).slice(0,4),c:m.c?1:0};bc(c.room,{t:'st',id:c.id,...c.st},c);break}
    case 'shot':if(c.room&&c.alive)bc(c.room,{t:'shot',id:c.id,a:m.a,b:m.b,w:m.w},c);break;
    case 'nade':if(c.room&&c.alive&&MODES[c.room.mode].w.includes(m.k))bc(c.room,{t:'nade',id:c.id,k:m.k,p:m.p,v:m.v,f:m.f},c);break;
    case 'hit':{const t=c.room&&clients.get(m.id|0);
      if(t&&t.room===c.room){const w=MAXD[m.w]?m.w:'ak';if(!MODES[c.room.mode].w.includes(w))break;dmg(c,t,Math.min(m.d|0,MAXD[w]),!!m.hs,w)}break}
    case 'sfx':if(c.room&&c.alive)bc(c.room,{t:'sfx',k:String(m.k).slice(0,8),x:+m.x||0,z:+m.z||0},c);break;
    case 'chat':if(c.room)bc(c.room,{t:'chat',n:c.n,m:String(m.m||'').replace(/[<>]/g,'').slice(0,120)});break;
  }
}
// ОФИЦИАЛЬНЫЕ комнаты: создаются при запуске сервера и не удаляются, даже когда все вышли
mkRoom('OFFICIAL · Deathmatch',16,'',true,1,'dm',true,'official-dm');
mkRoom('OFFICIAL · Only Pistols',16,'',true,0,'pistol',true,'official-pistol');
mkRoom('OFFICIAL · Only AWP',16,'',true,1,'awp',true,'official-awp');
setInterval(()=>{const n=Date.now();clients.forEach(c=>{if(c.last&&n-c.last>75000){c.s.destroy();return}wsSend(c.s,'',9)})},25000);
function startSrv(){srv.listen(PORT,'0.0.0.0',()=>{
  console.log('\nDust Strike — сервер запущен\n  Локально:   http://localhost:'+PORT);
  for(const l of Object.values(os.networkInterfaces()))for(const a of l)
    if((a.family==='IPv4'||a.family===4)&&!a.internal)console.log('  '+(a.address.startsWith('26.')?'Radmin VPN:  ':'Сеть:        ')+'http://'+a.address+':'+PORT);
  console.log('\nДрузья открывают в браузере адрес Radmin VPN (26.x.x.x).\n');
});}
cloudLoad().then(startSrv,startSrv);

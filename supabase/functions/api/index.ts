import {database,bucket,cors,userFor} from '../_shared/runtime.ts';
import { allocation,base58Decode,cleanUrl,recipeDocument,sha256,similarity,TEST_POOL,type Recipe } from '../_shared/model.ts';
import { demoRecipes } from '../_shared/seeds.ts';
import {catalogService,CatalogError} from '../_shared/catalog.ts';
import { allocateBatch, reservedPoolSql, settlementKey, verifyBatchTransaction } from '../_shared/settlement.ts';
Deno.serve(async req=>{if(req.method==='OPTIONS')return new Response('ok',{headers:cors});if(!['GET','POST'].includes(req.method))return new Response(null,{status:405,headers:cors});try{const user=await userFor(req);if(!user)return Response.json({error:'ログインしてください。',signInPath:'/login'},{status:401,headers:cors});const env={DB:database(),BUCKET:bucket};const getChatGPTUser=async()=>({userId:user.id});
async function appHandler(){
const catalog=catalogService(env.DB);


const now=()=>new Date().toISOString(),uid=()=>crypto.randomUUID();
const japanDay=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
function db(){if(!env.DB)throw Error('保存先を準備できませんでした。');return env.DB;}
async function all<T=Record<string,unknown>>(sql:string,...args:unknown[]){return (await db().prepare(sql).bind(...args).all<T>()).results;}
async function one<T=Record<string,unknown>>(sql:string,...args:unknown[]){return db().prepare(sql).bind(...args).first<T>();}
async function run(sql:string,...args:unknown[]){return db().prepare(sql).bind(...args).run();}
function response(data:unknown,status=200){return Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});}
function text(v:unknown,max=1000){if(typeof v!=='string'||v.length>max)throw Error('入力内容が長すぎるか、形式が正しくありません。');return v.trim();}
function id(v:unknown){const s=text(v,100);if(!/^[\w-]+$/.test(s))throw Error('IDが正しくありません。');return s;}
function address(v:unknown){const s=text(v,60);if(s.length<32||base58Decode(s).length!==32)throw Error('ウォレットの形式が正しくありません。');return s;}
function int(v:unknown,min=1,max=999){if(!Number.isInteger(v)||Number(v)<min||Number(v)>max)throw Error('数値を確認してください。');return Number(v);}
async function owned(recipeId:string,user:string){const r=await one<Recipe>('SELECT * FROM recipes WHERE id=? AND owner=? AND sample=0',recipeId,user);if(!r)throw Error('自分が投稿したレシピを選んでください。');return r;}
async function rpc(method:string,params:unknown[]){const res=await fetch('https://api.devnet.solana.com',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(15000)});const j=await res.json() as {error?:{message:string};result?:unknown};if(!res.ok||j.error)throw Error('Devnetに接続できません。時間を置いて再確認してください。');return j.result as any;}
async function transaction(signature:string){if(!/^[1-9A-HJ-NP-Za-km-z]{70,100}$/.test(signature))throw Error('取引IDが正しくありません。');const tx=await rpc('getTransaction',[signature,{encoding:'jsonParsed',commitment:'confirmed',maxSupportedTransactionVersion:0}]);if(!tx)return null;if(tx.meta?.err)throw Error('Devnetトランザクションは失敗しています。');return tx;}
function hasMemo(tx:any,memo:string){return tx.transaction.message.instructions.some((i:any)=>i.programId==='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'&&i.parsed===memo);}
async function rewardData(user:string){
  const period=japanDay().slice(0,7);
  const [pts,periodTransfers,verifiedRows,anchorRows]=await Promise.all([
    all<{owner:string;saves:number;cooks:number;points:number;name:string;wallet:string|null}>("SELECT r.owner,m.name,m.wallet,SUM(CASE e.kind WHEN 'save' THEN 1 ELSE 0 END) AS saves,SUM(CASE e.kind WHEN 'cook' THEN 1 ELSE 0 END) AS cooks,SUM(CASE e.kind WHEN 'save' THEN 1 ELSE 3 END) AS points FROM events e JOIN recipes r ON r.id=e.recipe JOIN members m ON m.id=r.owner WHERE e.eligible=1 AND e.period=? AND r.status='published' GROUP BY r.owner,m.name,m.wallet ORDER BY points DESC,m.name ASC",period),
    all<{author:string;amount:number|string;status:string;signature:string|null;round:number;batch_id:string|null;created:string}>("SELECT author,amount,status,signature,round,batch_id,created FROM transfers WHERE period=? AND kind='reward' AND status IN ('pending','confirmed') ORDER BY created DESC",period),
    all<{id:string;batch_id:string|null;author:string;author_name:string|null;recipient:string;amount:number|string;period:string;round:number;kind:string;signature:string;created:string}>("SELECT t.id,t.batch_id,t.author,m.name AS author_name,t.recipient,t.amount,t.period,t.round,t.kind,t.signature,t.created FROM transfers t LEFT JOIN members m ON m.id=t.author WHERE t.status='confirmed' AND t.signature IS NOT NULL ORDER BY t.created DESC LIMIT 12"),
    all<{id:string;recipe:string;version:number;hash:string;signature:string;created:string;title:string;author_name:string|null}>("SELECT v.id,v.recipe,v.version,v.hash,v.signature,v.created,r.title,m.name AS author_name FROM versions v JOIN recipes r ON r.id=v.recipe AND r.version=v.version LEFT JOIN members m ON m.id=r.owner WHERE v.chain_status='confirmed' AND v.signature IS NOT NULL AND r.status='published' AND r.sample=0 ORDER BY v.created DESC LIMIT 10")
  ]);
  const total=pts.reduce((a,b)=>a+Number(b.points),0),mine=Number(pts.find(p=>p.owner===user)?.points||0);
  const latestRound=periodTransfers.reduce((m,t)=>Math.max(m,Number(t.round||1)),0);
  const reservedLamports=periodTransfers.filter(t=>Number(t.round||1)===1).reduce((s,t)=>s+Number(t.amount||0),0);
  const allocations=pts.map(p=>{
    const points=Number(p.points),saves=Number(p.saves||0),cooks=Number(p.cooks||0);
    const paid=periodTransfers.filter(t=>t.author===p.owner);
    const latest=paid.find(t=>t.status==='confirmed')||paid[0]||null;
    const round1=paid.find(t=>Number(t.round||1)===1)||null;
    return {
      owner:p.owner,name:p.name,wallet:p.wallet,saves,cooks,points,
      sharePercent:total>0?Math.round(points/total*1000)/10:0,
      amount:allocation(points,total),
      paidStatus:latest?.status||null,
      paidSignature:latest?.signature||null,
      paidAmount:latest?Number(latest.amount):0,
      paidRound:latest?Number(latest.round||1):0,
      paidCount:paid.filter(t=>t.status==='confirmed').length,
      round1Status:round1?.status||null
    };
  });
  const verifiedProofs=verifiedRows.map(r=>({
    id:r.id,batchId:r.batch_id||null,author:r.author,authorName:r.author_name||'作者',
    recipient:r.recipient,amount:Number(r.amount),period:r.period,round:Number(r.round||1),
    kind:r.kind,signature:r.signature,created:r.created
  }));
  const verifiedAnchors=anchorRows.map(a=>({
    id:a.id,recipe:a.recipe,title:a.title,authorName:a.author_name||'作者',
    version:Number(a.version),hash:a.hash,signature:a.signature,created:a.created
  }));
  return {period,poolLamports:TEST_POOL,reservedLamports,latestRound,totalPoints:total,myPoints:mine,estimateLamports:allocation(mine,total),allocations,verifiedProofs,verifiedAnchors,mode:'devnet-simulation'};
}
async function GET(){try{const user=await getChatGPTUser();if(!user)return response({error:'サインインしてください。',signInPath:'/login'},401);const profile=await one('SELECT id,name,bio,wallet FROM members WHERE id=?',user.userId);if(!profile)return response({needsInit:true});const params=new URL(req.url).searchParams;if(params.get('action')==='recipe')return response(await catalog.recipe(user.userId,params.get('id')));if(params.get('action')==='feed')return response(await catalog.feed(params));if(params.get('action')==='export')return response(await catalog.exportOwn(user.userId));const firstPage=await catalog.feed(new URLSearchParams());const personal=await catalog.personal(user.userId);const recent=await catalog.recent();const recipes=[...new Map([...recent,...personal].map((r:any)=>[r.id,r])).values()];
const [shelf,sources,versions,rawTransfers,myEvents,externalLinks]=await Promise.all([all('SELECT * FROM shelves WHERE user=? ORDER BY created DESC',user.userId),all('SELECT * FROM sources WHERE owner=? ORDER BY created DESC',user.userId),all('SELECT v.* FROM versions v JOIN recipes r ON r.id=v.recipe WHERE r.owner=? ORDER BY v.created DESC',user.userId),all('SELECT * FROM transfers WHERE payer_user=? OR author=? ORDER BY created DESC LIMIT 100',user.userId,user.userId),all('SELECT recipe,kind,day FROM events WHERE user=?',user.userId),all("SELECT s.recipe,s.url FROM sources s JOIN recipes r ON r.id=s.recipe WHERE s.status='verified' AND s.checked>=datetime('now','-30 days') AND r.status='published'")]);const transfers=rawTransfers.map((t:any)=>({...t,amount:Number(t.amount),round:Number(t.round||1)}));return response({profile,recipes,feed:firstPage,shelf,sources,versions,transfers,myEvents,externalLinks,rewards:await rewardData(user.userId)});}catch(e){if(e instanceof CatalogError)return response({error:e.message,...e.details},e.status);console.error('state',e instanceof Error?e.message:e);return response({error:'データを読み込めませんでした。再読み込みしてください。'},503);}}
async function POST(req:Request){try{if(Number(req.headers.get('content-length')||0)>60000)return response({error:'入力が大きすぎます。'},413);const user=await getChatGPTUser();if(!user)return response({error:'サインインしてください。',signInPath:'/login'},401);const body=await req.text();if(body.length>50000)throw Error('入力が大きすぎます。');const b=JSON.parse(body),userId=user.userId;
if(b.op==='init'){const t=now();await run('INSERT OR IGNORE INTO members(id,name,bio,created) VALUES(?,?,?,?)',userId,'あなたのキッチン','',t);const statements:any[]=[];for(const [owner,name]of [['sample-haru','はるの台所'],['sample-yui','ゆい / 日々ごはん'],['sample-ren','れんの週末キッチン']])statements.push(db().prepare('INSERT OR IGNORE INTO members(id,name,bio,created) VALUES(?,?,?,?)').bind(owner,name,'体験用の架空プロフィール',t));for(const r of demoRecipes)statements.push(db().prepare('INSERT OR IGNORE INTO recipes(id,owner,title,description,ingredients,steps,minutes,servings,category,image,status,version,hash,sample,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(r.id,r.owner,r.title,r.description,r.ingredients,r.steps,r.minutes,r.servings,r.category,r.image,'published',1,await sha256(recipeDocument(r)),1,t,t));await db().batch(statements);return response({ok:true});}
const member=await one<{wallet:string|null}>('SELECT * FROM members WHERE id=?',userId);if(!member)throw Error('最初にアプリを初期化してください。');
if(b.op==='profile'){const name=text(b.name,40);if(!name)throw Error('表示名を入力してください。');await run('UPDATE members SET name=?,bio=? WHERE id=?',name,text(b.bio,300),userId);return response({ok:true});}
if(b.op==='publish')return response(await catalog.publish(userId,b));
if(b.op==='archive'){const recipe=await owned(id(b.recipe),userId);await run("UPDATE recipes SET status='archived',updated=? WHERE id=?",now(),recipe.id);return response({ok:true});}
if(b.op==='save'||b.op==='cook'){const r=await one<Recipe>("SELECT * FROM recipes WHERE id=? AND status='published'",id(b.recipe));if(!r)throw Error('公開中のレシピを選んでください。');const t=now(),day=b.op==='save'?'once':new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date()),kind=b.op==='save'?'save':'cook';if(kind==='cook'&&b.confirmCooked!==true)throw Error('実際に調理したことを確認してください。');const todayCount=await one<{n:number}>('SELECT COUNT(*) AS n FROM events WHERE user=? AND day=? AND kind=?',userId,day,'cook');if(kind==='cook'&&Number(todayCount?.n||0)>=10)throw Error('調理報告は1日10件までです。');const existing=await one('SELECT id FROM events WHERE user=? AND recipe=? AND kind=? AND day=?',userId,r.id,kind,day);const ops:any[]=[];if(kind==='save')ops.push(db().prepare('INSERT OR IGNORE INTO shelves(id,user,recipe,url,title,created) VALUES(?,?,?,?,?,?)').bind(uid(),userId,r.id,'app:'+r.id,r.title,t));ops.push(db().prepare("INSERT OR IGNORE INTO events(id,user,recipe,kind,period,day,eligible,created) SELECT ?,?,?,?,?,?,?,? WHERE ?='save' OR (SELECT COUNT(*) FROM events WHERE user=? AND day=? AND kind='cook')<10").bind(uid(),userId,r.id,kind,japanDay().slice(0,7),day,r.owner!==userId&&!r.sample?1:0,t,kind,userId,day));const eventIndex=ops.length-1;if(!existing&&r.owner!==userId&&!r.sample)ops.push(db().prepare("INSERT INTO notifications(recipient,actor,kind,recipe,entity_key) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM events WHERE \"user\"=? AND recipe=? AND kind=? AND day=?) ON CONFLICT(recipient,kind,entity_key) DO NOTHING").bind(r.owner,userId,kind,r.id,kind+':'+userId+':'+r.id+':'+day,userId,r.id,kind,day));const results=await db().batch(ops);if(kind==='cook'&&!existing&&!results[eventIndex].meta.changes)throw Error('調理報告は1日10件までです。');return response({ok:true,already:!!existing,eligible:r.owner!==userId&&!r.sample});}
if(b.op==='removeShelf'){await run('DELETE FROM shelves WHERE id=? AND user=?',id(b.id),userId);return response({ok:true});}
if(b.op==='import'){const raw=text(b.url,1200);let matched:Recipe|null=null;const u=new URL(raw);if(u.origin===(req.headers.get('origin')||'')&&(u.searchParams.get('recipe')||/^\/r\/[\w-]+\/?$/.test(u.pathname)))matched=await one<Recipe>("SELECT * FROM recipes WHERE id=? AND status='published'",id(u.searchParams.get('recipe')||u.pathname.split('/')[2]));const url=matched?raw:cleanUrl(raw);if(!matched){matched=await one<Recipe>("SELECT r.* FROM recipes r JOIN sources s ON s.recipe=r.id WHERE s.url=? AND s.status='verified' AND s.checked>=datetime('now','-30 days') AND r.status='published'",url);}if(matched){const t=now();await db().batch([db().prepare('INSERT OR IGNORE INTO shelves(id,user,recipe,url,title,created) VALUES(?,?,?,?,?,?)').bind(uid(),userId,matched.id,'app:'+matched.id,matched.title,t),db().prepare("INSERT OR IGNORE INTO events(id,user,recipe,kind,period,day,eligible,created) VALUES(?,?,?,'save',?,'once',?,?)").bind(uid(),userId,matched.id,japanDay().slice(0,7),matched.owner!==userId&&!matched.sample?1:0,t)]);return response({ok:true,linked:true,recipe:matched.id});}const title=text(b.title,100)||'外部レシピのメモ';await run('INSERT INTO shelves(id,user,recipe,url,title,notes,ingredients,steps,created) VALUES(?,?,NULL,?,?,?,?,?,?) ON CONFLICT(user,url) DO UPDATE SET title=excluded.title,notes=excluded.notes,ingredients=excluded.ingredients,steps=excluded.steps',uid(),userId,url,title,text(b.notes||'',6000),text(b.ingredients||'',6000),text(b.steps||'',10000),now());return response({ok:true,linked:false});}
if(b.op==='sourceAdd'){const r=await owned(id(b.recipe),userId);const url=cleanUrl(text(b.url,1200));const host=new URL(url).hostname;if(!['instagram.com','tiktok.com','youtube.com','x.com','twitter.com','threads.net','threads.com'].includes(host))throw Error('Instagram、TikTok、YouTube、X、Threadsの投稿URLを登録してください。');const code='TSUKURITE-'+uid().slice(0,8).toUpperCase();await run("INSERT INTO sources(id,owner,recipe,url,code,status,created) VALUES(?,?,?,?,?,'pending',?)",uid(),userId,r.id,url,code,now());return response({ok:true,code});}
if(b.op==='sourceVerify'){const source=await one<{id:string;url:string;code:string}>('SELECT * FROM sources WHERE id=? AND owner=?',id(b.id),userId);if(!source)throw Error('登録済みの投稿を選んでください。');const u=new URL(source.url);let endpoint='';if(u.hostname==='youtube.com')endpoint='https://www.youtube.com/oembed?format=json&url='+encodeURIComponent(source.url);else if(u.hostname==='tiktok.com')endpoint='https://www.tiktok.com/oembed?url='+encodeURIComponent(source.url);else throw Error('この媒体は自動確認に未対応です。未確認のため、外部URLから収益対象へ自動連携しません。つくりてのレシピ直リンクは共有できます。');const res=await fetch(endpoint,{redirect:'error',signal:AbortSignal.timeout(12000)});if(!res.ok)throw Error('公開投稿を取得できません。公開設定とURLを確認してください。');const raw=await res.text();if(raw.length>150000)throw Error('投稿情報が大きすぎます。');const data=JSON.parse(raw);if(typeof data.title!=='string'||!data.title.includes(source.code))throw Error('投稿タイトル・キャプションから確認コードを見つけられませんでした。コードを掲載して再確認してください。');await run("UPDATE sources SET status='verified',checked=? WHERE id=?",now(),source.id);return response({ok:true});}
if(b.op==='challenge'){const wallet=address(b.wallet),challengeId=uid();const message='つくりて ウォレット連携\nSite: '+(req.headers.get('origin')||'')+'\nWallet: '+wallet+'\nNonce: '+challengeId+'\nExpires: '+(Date.now()+300000);await run('INSERT INTO challenges(id,user,wallet,message,expires) VALUES(?,?,?,?,?)',challengeId,userId,wallet,message,Date.now()+300000);return response({id:challengeId,message});}
if(b.op==='bindWallet'){const c=await one<{id:string;wallet:string;message:string;used:number;expires:number}>('SELECT * FROM challenges WHERE id=? AND user=?',id(b.id),userId);if(!c||c.used||c.expires<Date.now())throw Error('署名の有効期限が切れました。接続をやり直してください。');const s=text(b.signature,200),bytes=Uint8Array.from(atob(s),c=>c.charCodeAt(0));const key=await crypto.subtle.importKey('raw',base58Decode(c.wallet),{name:'Ed25519'},false,['verify']);if(!await crypto.subtle.verify('Ed25519',key,bytes,new TextEncoder().encode(c.message)))throw Error('署名が一致しません。');const dup=await one('SELECT id FROM members WHERE wallet=? AND id<>?',c.wallet,userId);if(dup)throw Error('このウォレットは別のプロフィールに連携されています。');await db().batch([db().prepare('UPDATE challenges SET used=1 WHERE id=?').bind(c.id),db().prepare('UPDATE members SET wallet=? WHERE id=?').bind(c.wallet,userId)]);return response({ok:true});}
if(b.op==='anchor'){const r=await owned(id(b.recipe),userId);if(!member.wallet)throw Error('先にウォレットを署名で連携してください。');const signature=text(b.signature,100);const tx=await transaction(signature);if(!tx)return response({pending:true});if(!tx.transaction.message.accountKeys.some((a:any)=>a.pubkey===member.wallet&&a.signer)||!hasMemo(tx,'TSUKURITE:v1:'+r.id+':'+r.hash))throw Error('レシピ内容または登録ウォレットと取引が一致しません。');await run("UPDATE versions SET signature=?,chain_status='confirmed' WHERE recipe=? AND version=?",signature,r.id,r.version);return response({ok:true});}
if(b.op==='transferIntent'){if(!member.wallet)throw Error('支払い元ウォレットを連携してください。');const recipient=address(b.recipient),kind=b.kind==='reward'?'reward':'test';let amount=100000,author=userId,period=japanDay().slice(0,7);if(kind==='reward'){author=id(b.author);const m=await one<{wallet:string}>('SELECT wallet FROM members WHERE id=?',author);if(!m?.wallet||m.wallet!==recipient)throw Error('作者の登録済みウォレットを指定してください。');const data=await rewardData(author);amount=data.estimateLamports;if(amount<=0)throw Error('この作者には分配対象ポイントがありません。');if(await one("SELECT id FROM transfers WHERE author=? AND period=? AND kind='reward' AND round=1 AND status IN ('pending','confirmed')",author,period))throw Error('この期間の分配は作成済みです。履歴から確認してください。');}const intent={id:uid(),payer:member.wallet,recipient,amount,author,period,kind};const args=[intent.id,userId,intent.payer,recipient,author,period,amount,kind,kind==='reward'?settlementKey(period,author,1):null,now()];if(kind==='reward'){const reserved=await run(reservedPoolSql,...args,period,amount,TEST_POOL);if(!reserved.meta.changes)throw Error('今月のテスト分配枠は予約済みです。');}else await run("INSERT INTO transfers(id,payer_user,payer,recipient,author,period,amount,kind,settlement_key,status,created) VALUES(?,?,?,?,?,?,?,?,?,'pending',?)",...args);return response(intent);}
if(b.op==='transferSubmitted'){const signature=text(b.signature,100);if(!/^[1-9A-HJ-NP-Za-km-z]{70,100}$/.test(signature))throw Error('取引IDが正しくありません。');await run("UPDATE transfers SET signature=? WHERE id=? AND payer_user=? AND status='pending' AND (signature IS NULL OR signature=?)",signature,id(b.id),userId,signature);return response({ok:true});}
if(b.op==='transferConfirm'){const t=await one<any>('SELECT * FROM transfers WHERE id=? AND payer_user=?',id(b.id),userId);if(!t)throw Error('送金予定が見つかりません。');if(t.status==='confirmed')return response({ok:true});if(t.status!=='pending')throw Error('取り消された送金予定です。');const signature=text(b.signature,100);if(t.signature&&t.signature!==signature)throw Error('送信済みの取引IDと一致しません。');const tx=await transaction(signature);if(!tx)return response({pending:true});const instructions=tx.transaction.message.instructions;const transfer=instructions.find((i:any)=>i.program==='system'&&i.parsed?.type==='transfer'&&i.parsed.info.source===t.payer&&i.parsed.info.destination===t.recipient&&Number(i.parsed.info.lamports)===Number(t.amount));if(!transfer||!hasMemo(tx,'TSUKURITE:devnet:'+t.id)||!tx.transaction.message.accountKeys.some((a:any)=>a.pubkey===t.payer&&a.signer))throw Error('送金内容が予定と一致しません。');await run("UPDATE transfers SET status='confirmed',signature=? WHERE id=?",signature,t.id);return response({ok:true});}
if(b.op==='cancelIntent'){await run("UPDATE transfers SET status='cancelled',settlement_key=NULL WHERE id=? AND payer_user=? AND status='pending' AND signature IS NULL",id(b.id),userId);return response({ok:true});}
if(b.op==='batchTransferIntent'){
  if(!member.wallet)throw Error('支払い元ウォレットを連携してください。');
  const demoRound=b.demoRound===true;
  const pool=b.poolLamports!==undefined?int(b.poolLamports,10000,10000000):TEST_POOL;
  const period=japanDay().slice(0,7);
  const created=now();
  const result=await db().transaction(async(tx:any)=>{
    const pts=(await tx.prepare("SELECT r.owner,m.name,m.wallet,SUM(CASE e.kind WHEN 'save' THEN 1 ELSE 3 END) AS points FROM events e JOIN recipes r ON r.id=e.recipe JOIN members m ON m.id=r.owner WHERE e.eligible=1 AND e.period=? AND r.status='published' GROUP BY r.owner,m.name,m.wallet ORDER BY points DESC,m.name ASC").bind(period).all()).results;
    const existing=(await tx.prepare("SELECT author,amount,round,status FROM transfers WHERE period=? AND kind='reward' AND status IN ('pending','confirmed')").bind(period).all()).results;
    const maxRound=existing.reduce((m:number,t:any)=>Math.max(m,Number(t.round||1)),0);
    const round=demoRound?maxRound+1:1;
    if(round>50)throw Error('今月のテスト配分ラウンド上限（50回）に達しました。');
    const paidRound1=new Set(existing.filter((t:any)=>Number(t.round||1)===1).map((t:any)=>t.author));
    const candidates=pts.filter((p:any)=>p.wallet&&Number(p.points)>0&&(demoRound||!paidRound1.has(p.owner))).map((p:any)=>({owner:p.owner,name:p.name,wallet:p.wallet,points:Number(p.points)}));
    if(!candidates.length)throw Error(demoRound?'ウォレット連携済みで有効ポイントのある作者がいません。':'未配分のウォレット連携済み作者はいません。デモで再実行する場合は追加ラウンドを選んでください。');
    const reservedRound1=existing.filter((t:any)=>Number(t.round||1)===1).reduce((s:number,t:any)=>s+Number(t.amount||0),0);
    const availablePool=demoRound?pool:Math.max(0,pool-reservedRound1);
    const plan=allocateBatch(candidates,availablePool);
    if(!plan.items.length)throw Error('配分可能な残高がありません。');
    const batchId=uid();
    const items=[];
    for(const item of plan.items){
      const transferId=uid();
      await tx.prepare("INSERT INTO transfers(id,payer_user,payer,recipient,author,period,amount,kind,settlement_key,status,batch_id,round,created) VALUES(?,?,?,?,?,?,?,'reward',?,'pending',?,?,?)").bind(transferId,userId,member.wallet,item.recipient,item.owner,period,item.amount,settlementKey(period,item.owner,round),batchId,round,created).run();
      items.push({id:transferId,author:item.owner,name:item.name,recipient:item.recipient,amount:item.amount,points:item.points});
    }
    return {batchId,period,round,payer:member.wallet,memo:'TSUKURITE:batch:'+batchId,totalAmount:plan.totalAmount,items};
  });
  return response(result);
}
if(b.op==='batchTransferSubmitted'){
  const batchId=id(b.batchId),signature=text(b.signature,100);
  if(!/^[1-9A-HJ-NP-Za-km-z]{70,100}$/.test(signature))throw Error('取引IDが正しくありません。');
  await run("UPDATE transfers SET signature=? WHERE batch_id=? AND payer_user=? AND status='pending' AND (signature IS NULL OR signature=?)",signature,batchId,userId,signature);
  return response({ok:true});
}
if(b.op==='batchTransferConfirm'){
  const batchId=id(b.batchId),signature=text(b.signature,100);
  const rows=await all<any>('SELECT * FROM transfers WHERE batch_id=? AND payer_user=? ORDER BY created ASC',batchId,userId);
  if(!rows.length)throw Error('一括配分の予定が見つかりません。');
  if(rows.every(r=>r.status==='confirmed'))return response({ok:true,count:rows.length,signature:rows[0].signature});
  if(rows.some(r=>r.status!=='pending'))throw Error('取り消された配分予定が含まれています。');
  if(rows.some(r=>r.signature&&r.signature!==signature))throw Error('送信済みの取引IDと一致しません。');
  const tx=await transaction(signature);
  if(!tx)return response({pending:true});
  const ok=verifyBatchTransaction(tx,rows[0].payer,batchId,rows.map(r=>({recipient:r.recipient,amount:Number(r.amount)})));
  if(!ok)throw Error('オンチェーンの一括送金内容・Memoが予定と一致しません。');
  await run("UPDATE transfers SET status='confirmed',signature=? WHERE batch_id=? AND payer_user=? AND status='pending'",signature,batchId,userId);
  return response({ok:true,count:rows.length,signature});
}
if(b.op==='cancelBatchIntent'){
  const batchId=id(b.batchId);
  await run("UPDATE transfers SET status='cancelled',settlement_key=NULL WHERE batch_id=? AND payer_user=? AND status='pending' AND signature IS NULL",batchId,userId);
  return response({ok:true});
}
if(b.op==='report'){const reason=text(b.reason,2000);if(reason.length<5)throw Error('理由を5文字以上で入力してください。');await run('INSERT INTO reports(id,user,recipe,reason,created) VALUES(?,?,?,?,?)',uid(),userId,id(b.recipe),reason,now());return response({ok:true});}
return response({error:'対応していない操作です。'},400);
}catch(e){if(e instanceof CatalogError)return response({error:e.message,...e.details},e.status);const message=e instanceof Error?e.message:'操作を完了できませんでした。';console.error('operation',message);return response({error:/duplicate key|unique constraint/i.test(message)?'すでに登録されています。再読み込みして確認してください。':/column|relation|syntax|connect|postgres/i.test(message)?'保存処理を完了できませんでした。時間を置いて再試行してください。':message},400);}}

return req.method==='GET'?GET():POST(req);
}
async function photoHandler(){
async function POST(req:Request){const user=await getChatGPTUser();if(!user)return Response.json({error:'サインインしてください。'},{status:401});if(!env.BUCKET||!env.DB)return Response.json({error:'画像の保存先を準備できません。'},{status:503});const length=Number(req.headers.get('content-length')||0);if(length>2*1024*1024)return Response.json({error:'画像は2MB以下にしてください。'},{status:413});const bytes=new Uint8Array(await req.arrayBuffer());if(bytes.length>2*1024*1024)return new Response(null,{status:413});const mime=bytes[0]===255&&bytes[1]===216?'image/jpeg':bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71?'image/png':String.fromCharCode(...bytes.slice(0,4))==='RIFF'&&String.fromCharCode(...bytes.slice(8,12))==='WEBP'?'image/webp':null;if(!mime)return Response.json({error:'JPEG・PNG・WebPの画像を選んでください。'},{status:400});const id=crypto.randomUUID();await env.BUCKET.put('photos/'+id,bytes,{httpMetadata:{contentType:mime}});await env.DB.prepare('INSERT INTO photos(id,owner,mime,created) VALUES(?,?,?,?)').bind(id,user.userId,mime,new Date().toISOString()).run();return Response.json({id},{headers:{'Cache-Control':'no-store'}});}
async function GET(req:Request){const user=await getChatGPTUser();if(!user||!env.DB||!env.BUCKET)return new Response(null,{status:401});const id=new URL(req.url).searchParams.get('id')||'';if(!/^[\w-]{1,100}$/.test(id))return new Response(null,{status:400});const photo=await env.DB.prepare("SELECT p.* FROM photos p WHERE p.id=? AND (p.owner=? OR EXISTS(SELECT 1 FROM recipes r WHERE r.image='photo:'||p.id AND r.status='published') OR EXISTS(SELECT 1 FROM cook_posts cp JOIN recipes cr ON cr.id=cp.recipe WHERE cp.photo=p.id AND cp.status='published' AND cr.status='published'))").bind(id,user.userId).first<{mime:string}>();if(!photo)return new Response(null,{status:404});const object=await env.BUCKET.get('photos/'+id);if(!object)return new Response(null,{status:404});return new Response(object.body,{headers:{'Content-Type':photo.mime,'Cache-Control':'private, max-age=60','X-Content-Type-Options':'nosniff'}});}

return req.method==='GET'?GET(req):POST(req);}
const result=await(new URL(req.url).pathname.endsWith('/photo')?photoHandler():appHandler());const headers=new Headers(result.headers);for(const [k,v] of Object.entries(cors))headers.set(k,v);return new Response(result.body,{status:result.status,headers});}catch(e){console.error(e);return Response.json({error:'接続できませんでした。時間を置いて再試行してください。'},{status:503,headers:cors});}});

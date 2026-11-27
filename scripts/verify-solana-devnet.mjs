import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {createClient} from '@supabase/supabase-js';
import {Connection,Keypair,PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import nacl from 'node:crypto';

const SUPABASE_URL='https://lcgpgyncmdsidgbtpjoy.supabase.co';
const SUPABASE_KEY='sb_publishable_2urB_xb-tG0RFQ_DAVP4oA_qkVBdR8j';
const ORIGIN='https://tsukurite-kitchen.expo.app';
const MEMO_PROGRAM=new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const connection=new Connection('https://api.devnet.solana.com','confirmed');
const STATE_FILE='.env.devnet-rehearsal.json';

async function call(token,op,body={},method='POST',endpoint='api'){
  const r=await fetch(SUPABASE_URL+'/functions/v1/'+endpoint,{
    method,
    headers:{apikey:SUPABASE_KEY,Origin:ORIGIN,...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},
    ...(method==='POST'?{body:JSON.stringify(op?{op,...body}:body)}:{})
  });
  const j=await r.json();
  return {status:r.status,...j};
}

function signEd25519(kp,message){
  const seed=Buffer.from(kp.secretKey.slice(0,32));
  const pkcs8Prefix=Buffer.from('302e020100300506032b657004220420','hex');
  const keyObj=nacl.createPrivateKey({key:Buffer.concat([pkcs8Prefix,seed]),format:'der',type:'pkcs8'});
  return nacl.sign(null,Buffer.from(message,'utf8'),keyObj).toString('base64');
}

async function ensureAccount(rehearsal,slot,displayName,bio){
  if(!rehearsal[slot]){
    const loginId='demo'+slot+Date.now().toString(36).slice(-4)+randomBytes(1).toString('hex');
    const password='Dm!'+randomBytes(16).toString('base64url');
    const reg=await call(null,null,{loginId,password},'POST','register-with-id');
    assert.equal(reg.status,201,'register '+slot+': '+JSON.stringify(reg));
    rehearsal[slot]={loginId,password};
    await writeFile(STATE_FILE,JSON.stringify(rehearsal,null,2));
  }
  const c=createClient(SUPABASE_URL,SUPABASE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await c.auth.signInWithPassword({email:rehearsal[slot].loginId+'@users.tsukurite.app',password:rehearsal[slot].password});
  assert.ifError(error);
  const token=data.session.access_token;
  assert.ok((await call(token,'init')).ok,'init '+slot);
  assert.ok((await call(token,'profile',{name:displayName,bio})).ok,'profile '+slot);
  return {token,id:data.user.id,client:c};
}

async function ensureWalletBound(token,kp){
  const wallet=kp.publicKey.toBase58();
  const s=await call(token,null,{},'GET');
  if(s.profile?.wallet===wallet)return wallet;
  const ch=await call(token,'challenge',{wallet});
  assert.ok(ch.id&&ch.message,'challenge ok: '+JSON.stringify(ch));
  const sig=signEd25519(kp,ch.message);
  const res=await call(token,'bindWallet',{id:ch.id,signature:sig});
  assert.ok(res.ok,'bindWallet ok: '+JSON.stringify(res));
  return wallet;
}

async function sendAndConfirm(signerKp,transfers,memo){
  const block=await connection.getLatestBlockhash('confirmed');
  const tx=new Transaction({feePayer:signerKp.publicKey,blockhash:block.blockhash,lastValidBlockHeight:block.lastValidBlockHeight});
  for(const t of transfers){
    tx.add(SystemProgram.transfer({fromPubkey:signerKp.publicKey,toPubkey:new PublicKey(t.recipient),lamports:t.amount}));
  }
  if(memo){
    tx.add(new TransactionInstruction({keys:[{pubkey:signerKp.publicKey,isSigner:true,isWritable:false}],programId:MEMO_PROGRAM,data:Buffer.from(memo,'utf8')}));
  }
  tx.sign(signerKp);
  const signature=await connection.sendRawTransaction(tx.serialize(),{skipPreflight:false});
  const res=await connection.confirmTransaction({signature,...block},'confirmed');
  if(res.value.err)throw Error('Devnet tx failed: '+JSON.stringify(res.value.err));
  return signature;
}

const rehearsal=JSON.parse(await readFile(STATE_FILE,'utf8'));
const payerKp=Keypair.fromSecretKey(Uint8Array.from(rehearsal.payerSecret));
const author1Kp=Keypair.fromSecretKey(Uint8Array.from(rehearsal.author1Secret));
const author2Kp=Keypair.fromSecretKey(Uint8Array.from(rehearsal.author2Secret));

const balance=await connection.getBalance(payerKp.publicKey);
console.log('Payer address:',payerKp.publicKey.toBase58(),'Balance:',balance/1e9,'SOL');
if(balance<5_000_000){
  console.error('Insufficient Devnet SOL. Please airdrop at least 0.5 SOL to:',payerKp.publicKey.toBase58());
  process.exit(1);
}

const payer=await ensureAccount(rehearsal,'payerAccount','つくりて配分プール（Devnet実証）','ハッカソン実演用のDevnet配分ウォレット');
const a1=await ensureAccount(rehearsal,'author1Account','みおの旬ごはん','季節の野菜と鶏むね肉の簡単おかず（Devnet検証）');
const a2=await ensureAccount(rehearsal,'author2Account','そうたの週末台所','焦がし醤油と出汁のごはんもの（Devnet検証）');
const uiQaCred=JSON.parse(await readFile('.env.ui-qa.json','utf8'));
const uiQaClient=createClient(SUPABASE_URL,SUPABASE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const uiQaAuth=await uiQaClient.auth.signInWithPassword({email:uiQaCred.loginId+'@users.tsukurite.app',password:uiQaCred.password});
assert.ifError(uiQaAuth.error);

try{
  await ensureWalletBound(payer.token,payerKp);
  await ensureWalletBound(a1.token,author1Kp);
  await ensureWalletBound(a2.token,author2Kp);
  console.log('PASS bound 3 real Ed25519 Solana wallets');

  // Ensure author1 has >= 0.002 SOL rent-exempt minimum + tx fee to anchor their own recipe
  const a1Bal=await connection.getBalance(author1Kp.publicKey);
  if(a1Bal<1_500_000){
    await sendAndConfirm(payerKp,[{recipient:author1Kp.publicKey.toBase58(),amount:2_000_000}],'');
    console.log('PASS funded author1 wallet for anchor fee');
  }
  const a2Bal=await connection.getBalance(author2Kp.publicKey);
  if(a2Bal<1_000_000){
    // Fund rent-exempt minimum so small reward lamport transfers succeed on fresh accounts!
    await sendAndConfirm(payerKp,[{recipient:author2Kp.publicKey.toBase58(),amount:1_500_000}],'');
    console.log('PASS funded author2 wallet rent-exempt base');
  }

  // Publish 2 realistic recipes if not already created
  if(!rehearsal.recipe1Id){
    const r1=await call(a1.token,'publish',{
      title:'鶏むね肉のしっとりレモンねぎ塩だれ',
      description:'片栗粉で旨みを閉じ込め、たっぷりの長ねぎとレモンでさっぱり仕上げる定番おかず。',
      ingredients:'鶏むね肉 300g\n長ねぎ 1/2本\n酒 大さじ1\n片栗粉 大さじ1\nごま油 大さじ1\nレモン汁 小さじ2\n鶏ガラスープの素 小さじ1/2\n塩 ひとつまみ',
      steps:'鶏むね肉はそぎ切りにし、酒と塩を揉み込んで片栗粉をまぶす。\n長ねぎをみじん切りにし、ごま油・レモン汁・鶏ガラスープの素と混ぜてねぎ塩だれを作る。\nフライパンで鶏むね肉を両面焼き、熱いうちにねぎ塩だれを絡める。',
      minutes:15,servings:2,category:'主菜',image:'none',consent:true
    });
    assert.ok(r1.ok,'publish r1: '+JSON.stringify(r1));
    rehearsal.recipe1Id=r1.id;
    await writeFile(STATE_FILE,JSON.stringify(rehearsal,null,2));
  }

  if(!rehearsal.recipe2Id){
    const r2=await call(a2.token,'publish',{
      title:'焦がし醤油の香ばしバターコーンご飯',
      description:'フライパンで焼き目をつけたコーンと焦がし醤油の香りを炊きたてご飯に混ぜ込む一皿。',
      ingredients:'温かいご飯 2膳分\nコーン（缶・水切り） 120g\nバター 15g\n醤油 小さじ2\n黒こしょう 少々',
      steps:'フライパンにバターを溶かし、水気を切ったコーンを動かさずに焼き目をつける。\n鍋肌から醤油を回し入れ、香ばしい香りが立ったら火を止める。\n温かいご飯に混ぜ込み、黒こしょうを振る。',
      minutes:10,servings:2,category:'ごはん',image:'none',consent:true
    });
    assert.ok(r2.ok,'publish r2: '+JSON.stringify(r2));
    rehearsal.recipe2Id=r2.id;
    await writeFile(STATE_FILE,JSON.stringify(rehearsal,null,2));
  }

  // Anchor recipe 1 on Solana Devnet!
  const a1State=await call(a1.token,null,{},'GET');
  const rec1=a1State.recipes.find(r=>r.id===rehearsal.recipe1Id);
  let anchorSig=rec1.signature;
  if(rec1.chainStatus!=='confirmed'){
    anchorSig=await sendAndConfirm(author1Kp,[],'TSUKURITE:v1:'+rec1.id+':'+rec1.hash);
    const anchorRes=await call(a1.token,'anchor',{recipe:rec1.id,signature:anchorSig});
    assert.ok(anchorRes.ok,'anchor confirmed: '+JSON.stringify(anchorRes));
  }
  console.log('PASS REAL DEVNET ANCHOR:',anchorSig);
  console.log('Anchor Explorer:',`https://explorer.solana.com/tx/${anchorSig}?cluster=devnet`);

  // Create real save events: 2 saves on recipe 1 (2 pt = 66.7%), 1 save on recipe 2 (1 pt = 33.3%)
  await call(payer.token,'save',{recipe:rehearsal.recipe1Id});
  await call(uiQaAuth.data.session.access_token,'save',{recipe:rehearsal.recipe1Id});
  await call(payer.token,'save',{recipe:rehearsal.recipe2Id});

  // Execute Round-1 Atomic Batch Distribution on Solana Devnet!
  const batch=await call(payer.token,'batchTransferIntent',{demoRound:false,poolLamports:1000000});
  let batchSig;
  if(batch.status===200){
    batchSig=await sendAndConfirm(payerKp,batch.items,batch.memo);
    assert.ok((await call(payer.token,'batchTransferSubmitted',{batchId:batch.batchId,signature:batchSig})).ok,'batch submitted');
    const confirm=await call(payer.token,'batchTransferConfirm',{batchId:batch.batchId,signature:batchSig});
    assert.ok(confirm.ok,'batch confirmed: '+JSON.stringify(confirm));
    console.log('PASS REAL DEVNET ATOMIC BATCH DISTRIBUTION (Round 1):',batchSig,'recipients:',confirm.count);
  }else{
    const s=await call(payer.token,null,{},'GET');
    batchSig=s.rewards.verifiedProofs?.[0]?.signature;
    console.log('Round 1 already confirmed:',batchSig);
  }
  console.log('Batch Explorer:',`https://explorer.solana.com/tx/${batchSig}?cluster=devnet`);
}finally{
  await Promise.all([payer.client.auth.signOut(),a1.client.auth.signOut(),a2.client.auth.signOut(),uiQaClient.auth.signOut()]);
}

import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {Connection,Keypair,PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import nacl from 'node:crypto';

const SUPABASE_URL='https://lcgpgyncmdsidgbtpjoy.supabase.co';
const SUPABASE_KEY='sb_publishable_2urB_xb-tG0RFQ_DAVP4oA_qkVBdR8j';
const ORIGIN='https://tsukurite-kitchen.expo.app';
const MEMO_PROGRAM=new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const connection=new Connection('https://api.devnet.solana.com','confirmed');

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
  // Derive PKCS8 Ed25519 private key from 32-byte seed in kp.secretKey
  const seed=Buffer.from(kp.secretKey.slice(0,32));
  const pkcs8Prefix=Buffer.from('302e020100300506032b657004220420','hex');
  const keyObj=nacl.createPrivateKey({key:Buffer.concat([pkcs8Prefix,seed]),format:'der',type:'pkcs8'});
  return nacl.sign(null,Buffer.from(message,'utf8'),keyObj).toString('base64');
}

async function createQaUser(label){
  const loginId='sol'+label+Date.now().toString(36)+randomBytes(2).toString('hex');
  const password=randomBytes(18).toString('base64url');
  const reg=await call(null,null,{loginId,password},'POST','register-with-id');
  assert.equal(reg.status,201,'register QA user: '+JSON.stringify(reg));
  const c=createClient(SUPABASE_URL,SUPABASE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await c.auth.signInWithPassword({email:loginId+'@users.tsukurite.app',password});
  assert.ifError(error);
  const token=data.session.access_token;
  assert.ok((await call(token,'init')).ok,'init user');
  return {token,id:data.user.id,loginId,client:c};
}

async function bindKeypair(token,kp){
  const wallet=kp.publicKey.toBase58();
  const ch=await call(token,'challenge',{wallet});
  assert.ok(ch.id&&ch.message,'challenge ok');
  const sig=signEd25519(kp,ch.message);
  const res=await call(token,'bindWallet',{id:ch.id,signature:sig});
  assert.ok(res.ok,'bindWallet ok: '+JSON.stringify(res));
  return wallet;
}

async function sendAndConfirm(payerKp,transfers,memo){
  const block=await connection.getLatestBlockhash('confirmed');
  const tx=new Transaction({feePayer:payerKp.publicKey,blockhash:block.blockhash,lastValidBlockHeight:block.lastValidBlockHeight});
  for(const t of transfers){
    tx.add(SystemProgram.transfer({fromPubkey:payerKp.publicKey,toPubkey:new PublicKey(t.recipient),lamports:t.amount}));
  }
  tx.add(new TransactionInstruction({keys:[{pubkey:payerKp.publicKey,isSigner:true,isWritable:false}],programId:MEMO_PROGRAM,data:Buffer.from(memo,'utf8')}));
  tx.sign(payerKp);
  const signature=await connection.sendRawTransaction(tx.serialize(),{skipPreflight:false});
  const res=await connection.confirmTransaction({signature,...block},'confirmed');
  if(res.value.err)throw Error('Devnet tx failed: '+JSON.stringify(res.value.err));
  return signature;
}

if(!process.env.DEVNET_PAYER_SECRET_JSON){
  const fresh=Keypair.generate();
  console.log('Set DEVNET_PAYER_SECRET_JSON to a funded Devnet keypair JSON array (e.g. 0.01 SOL from https://faucet.solana.com).');
  console.log('Sample newly generated Devnet address:',fresh.publicKey.toBase58());
  console.log('Secret JSON (save temporarily only for Devnet test):',JSON.stringify(Array.from(fresh.secretKey)));
  process.exit(0);
}

const payerKp=Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.DEVNET_PAYER_SECRET_JSON)));
const balance=await connection.getBalance(payerKp.publicKey);
console.log('Payer wallet:',payerKp.publicKey.toBase58(),'Balance:',balance/1e9,'SOL');
assert.ok(balance>=2_000_000,'Need at least 0.002 Devnet SOL in payer wallet');

const author1Kp=Keypair.generate(),author2Kp=Keypair.generate();
const payer=await createQaUser('pay');
const a1=await createQaUser('a1');
const a2=await createQaUser('a2');

try{
  await bindKeypair(payer.token,payerKp);
  await bindKeypair(a1.token,author1Kp);
  await bindKeypair(a2.token,author2Kp);
  console.log('PASS bound 3 real Ed25519 Solana wallets');

  // 1. Anchor a real recipe on Solana Devnet (using payer wallet so payer pays tiny fee)
  const rPay=await call(payer.token,'publish',{
    title:'Devnet実証・レモン塩チキン '+Date.now().toString(36),
    description:'Solana Devnet原本記録の実証用レシピ',
    ingredients:'鶏もも肉 250g\nレモン 1/2個\n塩 小さじ1/2',
    steps:'鶏肉に塩を揉み込む\nフライパンで皮目から焼く\n仕上げにレモンを絞る',
    minutes:15,servings:2,category:'主菜',image:'none',consent:true
  });
  assert.ok(rPay.ok,'publish anchor recipe: '+JSON.stringify(rPay));
  const stateBefore=await call(payer.token,null,{},'GET');
  const publishedRecipe=stateBefore.recipes.find(r=>r.id===rPay.id);
  const anchorSig=await sendAndConfirm(payerKp,[],'TSUKURITE:v1:'+publishedRecipe.id+':'+publishedRecipe.hash);
  const anchorRes=await call(payer.token,'anchor',{recipe:publishedRecipe.id,signature:anchorSig});
  assert.ok(anchorRes.ok,'anchor confirmed on server: '+JSON.stringify(anchorRes));
  console.log('PASS REAL DEVNET ANCHOR:',anchorSig);
  console.log('Explorer:',`https://explorer.solana.com/tx/${anchorSig}?cluster=devnet`);

  // 2. Publish 2 author recipes and create save events (no fake cook reports!)
  const r1=await call(a1.token,'publish',{title:'Devnet配分検証A '+Date.now().toString(36),description:'',ingredients:'トマト 2個',steps:'切る',minutes:5,servings:1,category:'副菜',image:'none',consent:true});
  const r2=await call(a2.token,'publish',{title:'Devnet配分検証B '+Date.now().toString(36),description:'',ingredients:'きゅうり 1本',steps:'切る',minutes:5,servings:1,category:'副菜',image:'none',consent:true});
  assert.ok((await call(payer.token,'save',{recipe:r1.id})).ok,'save r1');
  assert.ok((await call(payer.token,'save',{recipe:r2.id})).ok,'save r2');

  // 3. Atomic 1-Tx multi-recipient batch distribution on Solana Devnet!
  const batch=await call(payer.token,'batchTransferIntent',{demoRound:true,poolLamports:200000});
  assert.equal(batch.status,200,'batchTransferIntent succeeded: '+JSON.stringify(batch));
  const batchSig=await sendAndConfirm(payerKp,batch.items,batch.memo);
  assert.ok((await call(payer.token,'batchTransferSubmitted',{batchId:batch.batchId,signature:batchSig})).ok,'batch submitted');
  const confirm=await call(payer.token,'batchTransferConfirm',{batchId:batch.batchId,signature:batchSig});
  assert.ok(confirm.ok,'batch confirmed: '+JSON.stringify(confirm));
  console.log('PASS REAL DEVNET ATOMIC BATCH DISTRIBUTION:',batchSig,'recipients:',confirm.count);
  console.log('Explorer:',`https://explorer.solana.com/tx/${batchSig}?cluster=devnet`);

  // Cleanup temporary test recipes
  await call(payer.token,'archive',{recipe:rPay.id});
  await call(a1.token,'archive',{recipe:r1.id});
  await call(a2.token,'archive',{recipe:r2.id});
  console.log('PASS archived temporary QA recipes cleanly');
}finally{
  await Promise.all([payer.client.auth.signOut(),a1.client.auth.signOut(),a2.client.auth.signOut()]);
}

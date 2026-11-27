import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {Keypair,PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import {createTestDb,database as testDatabase} from './test-database.mjs';
import {allocateBatch,settlementKey,verifyBatchTransaction} from '../supabase/functions/_shared/settlement.ts';

let checks=0;
const check=(v,m)=>{assert.ok(v,m);checks++;};

// 1. Unit tests: settlementKey & allocateBatch
check(settlementKey('2026-11','u1')==='2026-11:u1','round 1 settlement key stays backwards-compatible');
check(settlementKey('2026-11','u1',2)==='2026-11:r2:u1','demo round settlement key namespaced by round');
const plan=allocateBatch([
  {owner:'a1',name:'作者A',wallet:'W1',points:4},
  {owner:'a2',name:'作者B',wallet:'W2',points:1},
  {owner:'a3',name:'未連携',wallet:'',points:10},
  {owner:'a4',name:'ゼロ',wallet:'W4',points:0}
],1000000);
check(plan.totalPoints===5,'ignores walletless and zero-point authors');
check(plan.items.length===2&&plan.items[0].amount===800000&&plan.items[1].amount===200000,'proportional batch allocation exact');
check(allocateBatch([{owner:'a1',name:'作者A',wallet:'W1',points:1}],0).items.length===0,'zero pool yields empty allocation');
check(allocateBatch([{owner:'a1',name:'作者A',wallet:'W1',points:1}],-100).items.length===0,'negative pool yields empty allocation');
const rounding=allocateBatch([
  {owner:'a1',name:'A',wallet:'W1',points:1},
  {owner:'a2',name:'B',wallet:'W2',points:1},
  {owner:'a3',name:'C',wallet:'W3',points:1}
],1000000);
check(rounding.totalAmount===999999&&rounding.items.every(x=>x.amount===333333),'integer floor never exceeds pool');

// 2. Unit tests: real @solana/web3.js multi-instruction Transaction construction & serialization
const payerKp=Keypair.generate(),a1Kp=Keypair.generate(),a2Kp=Keypair.generate(),otherKp=Keypair.generate();
const payer=payerKp.publicKey.toBase58(),w1=a1Kp.publicKey.toBase58(),w2=a2Kp.publicKey.toBase58(),wOther=otherKp.publicKey.toBase58();
const MEMO_PROGRAM=new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const realTx=new Transaction({feePayer:payerKp.publicKey,recentBlockhash:'11111111111111111111111111111111'});
realTx.add(SystemProgram.transfer({fromPubkey:payerKp.publicKey,toPubkey:a1Kp.publicKey,lamports:800000}));
realTx.add(SystemProgram.transfer({fromPubkey:payerKp.publicKey,toPubkey:a2Kp.publicKey,lamports:200000}));
realTx.add(new TransactionInstruction({keys:[{pubkey:payerKp.publicKey,isSigner:true,isWritable:false}],programId:MEMO_PROGRAM,data:Buffer.from('TSUKURITE:batch:unit-test','utf8')}));
realTx.sign(payerKp);
const serialized=realTx.serialize();
const deserialized=Transaction.from(serialized);
check(deserialized.instructions.length===3,'single Solana transaction packs 2 transfers + 1 memo');
check(deserialized.instructions[2].programId.equals(MEMO_PROGRAM),'memo instruction targets Memo v2 program');
check(Buffer.from(deserialized.instructions[2].data).toString('utf8')==='TSUKURITE:batch:unit-test','memo payload preserved after serialization');
check(deserialized.verifySignatures(),'real Ed25519 signature on multi-recipient batch transaction verifies');

// 3. Unit tests: verifyBatchTransaction (positive & adversarial)
const makeMockTx=(batchId,transfers,signer=payer,includeMemo=true,memoOverride=null)=>({
  meta:{err:null},
  transaction:{
    message:{
      accountKeys:[{pubkey:signer,signer:true},{pubkey:w1,signer:false},{pubkey:w2,signer:false}],
      instructions:[
        ...transfers.map(t=>({program:'system',parsed:{type:'transfer',info:{source:payer,destination:t.recipient,lamports:t.amount}}})),
        ...(includeMemo?[{programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:memoOverride??('TSUKURITE:batch:'+batchId)}]:[])
      ]
    }
  }
});
check(verifyBatchTransaction(makeMockTx('b1',[{recipient:w1,amount:800000},{recipient:w2,amount:200000}]),payer,'b1',[{recipient:w1,amount:800000},{recipient:w2,amount:200000}]),'valid multi-recipient batch tx verified');
check(!verifyBatchTransaction(null,payer,'b1',[{recipient:w1,amount:800000}]),'null tx rejected');
check(!verifyBatchTransaction(makeMockTx('b1',[{recipient:w1,amount:800000}]),payer,'b1',[]),'empty item list rejected');
check(!verifyBatchTransaction(makeMockTx('b1',[{recipient:w1,amount:800000}]),payer,'b1',[{recipient:w1,amount:800000},{recipient:w2,amount:200000}]),'missing second recipient rejected');
check(!verifyBatchTransaction(makeMockTx('b1',[{recipient:w1,amount:800000},{recipient:w2,amount:199999}]),payer,'b1',[{recipient:w1,amount:800000},{recipient:w2,amount:200000}]),'tampered lamports rejected');
check(!verifyBatchTransaction(makeMockTx('b1',[{recipient:w1,amount:800000}],payer,false),payer,'b1',[{recipient:w1,amount:800000}]),'missing batch memo rejected');
check(!verifyBatchTransaction(makeMockTx('b1',[{recipient:w1,amount:800000}],payer,true,'TSUKURITE:batch:other'),payer,'b1',[{recipient:w1,amount:800000}]),'wrong batch memo rejected');
check(!verifyBatchTransaction(makeMockTx('b1',[{recipient:w1,amount:800000}],w1,true),payer,'b1',[{recipient:w1,amount:800000}]),'wrong signer rejected');
check(!verifyBatchTransaction(makeMockTx('b1',[{recipient:w1,amount:100000}]),payer,'b1',[{recipient:w1,amount:100000},{recipient:w1,amount:100000}]),'duplicate recipient cannot reuse single transfer instruction');

// 4. Full Edge Function + Isolated Postgres integration tests
const db=await createTestDb();
const temporary='scripts/.solana-test-'+crypto.randomUUID()+'.mjs';
let user='payer';
const origFetch=globalThis.fetch;
const rpcTxs=new Map();

try{
  globalThis.fetch=async(input,init)=>{
    if(String(input).includes('api.devnet.solana.com')){
      const body=JSON.parse(String(init?.body||'{}'));
      if(body.method==='getTransaction'){
        const sig=body.params?.[0];
        return new Response(JSON.stringify({jsonrpc:'2.0',id:1,result:rpcTxs.get(sig)||null}),{status:200,headers:{'Content-Type':'application/json'}});
      }
    }
    return origFetch(input,init);
  };
  const photos=new Map();
  globalThis.coreApiHarness={
    database:()=>testDatabase(db),
    bucket:{put:async(k,v)=>photos.set(k,v),get:async k=>photos.has(k)?{body:photos.get(k)}:null},
    cors:{'Access-Control-Allow-Origin':'*'},
    userFor:async()=>user?{id:user}:null
  };
  let source=await fs.readFile('supabase/functions/api/index.ts','utf8');
  source=source
    .replace("import {database,bucket,cors,userFor} from '../_shared/runtime.ts';",'const {database,bucket,cors,userFor}=globalThis.coreApiHarness;')
    .replaceAll("from '../_shared/","from '../supabase/functions/_shared/")
    .replace('Deno.serve(','globalThis.coreApiHandler=(');
  await fs.writeFile(temporary,ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);
  await import(pathToFileURL(process.cwd()+'/'+temporary).href);

  const core=body=>globalThis.coreApiHandler(new Request('https://test.local/api',{method:'POST',headers:{Origin:'https://test.local'},body:JSON.stringify(body)})).then(async r=>({status:r.status,...await r.json()}));
  const state=()=>globalThis.coreApiHandler(new Request('https://test.local/api')).then(r=>r.json());

  for(const u of ['payer','author1','author2','other']){user=u;await core({op:'init'});}
  await db.query('UPDATE members SET wallet=$1, name=$2 WHERE id=$3',[payer,'配分スポンサー','payer']);
  await db.query('UPDATE members SET wallet=$1, name=$2 WHERE id=$3',[w1,'作者はる','author1']);
  await db.query('UPDATE members SET wallet=$1, name=$2 WHERE id=$3',[w2,'作者ゆい','author2']);
  await db.query('UPDATE members SET wallet=$1, name=$2 WHERE id=$3',[wOther,'第三者','other']);

  user='author1';
  const r1=await core({op:'publish',title:'出汁巻き卵テスト',description:'',ingredients:'卵 3個',steps:'焼く',minutes:10,servings:2,category:'主菜',image:'none',consent:true});
  const r1Hash=(await state()).recipes.find(x=>x.id===r1.id).hash;
  // Test recipe anchor (pending -> wrong memo -> valid)
  const anchorSig='9'.repeat(88);
  check((await core({op:'anchor',recipe:r1.id,signature:anchorSig})).pending===true,'unconfirmed anchor returns pending');
  rpcTxs.set(anchorSig,{meta:{err:null},transaction:{message:{accountKeys:[{pubkey:w1,signer:true}],instructions:[{programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:'TSUKURITE:v1:'+r1.id+':wronghash'}]}}});
  check((await core({op:'anchor',recipe:r1.id,signature:anchorSig})).status===400,'mismatched anchor hash rejected');
  rpcTxs.set(anchorSig,{meta:{err:null},transaction:{message:{accountKeys:[{pubkey:w1,signer:true}],instructions:[{programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:'TSUKURITE:v1:'+r1.id+':'+r1Hash}]}}});
  check((await core({op:'anchor',recipe:r1.id,signature:anchorSig})).ok,'valid recipe anchor confirmed');

  user='author2';
  const r2=await core({op:'publish',title:'味噌汁テスト',description:'',ingredients:'味噌 大さじ1',steps:'溶かす',minutes:5,servings:2,category:'スープ',image:'none',consent:true});

  user='payer';
  check((await state()).rewards.verifiedAnchors?.some(a=>a.recipe===r1.id&&a.signature===anchorSig),'cross-account verifiedAnchors exposes confirmed Devnet recipe anchor');
  await core({op:'save',recipe:r1.id});
  await core({op:'cook',recipe:r1.id,confirmCooked:true}); // author1 = 4pt (80%)
  await core({op:'save',recipe:r2.id}); // author2 = 1pt (20%)

  // Test invalid poolLamports bounds
  check((await core({op:'batchTransferIntent',poolLamports:9999})).status===400,'pool below minimum rejected');
  check((await core({op:'batchTransferIntent',poolLamports:10000001})).status===400,'pool above maximum rejected');
  check((await core({op:'batchTransferIntent',poolLamports:12345.5})).status===400,'non-integer pool rejected');

  let s=await state();
  check(s.rewards.totalPoints===5,'total points = 5');
  check(s.rewards.allocations.length===2,'two authors in allocations');
  check(s.rewards.allocations[0].saves===1&&s.rewards.allocations[0].cooks===1&&s.rewards.allocations[0].sharePercent===80,'breakdown and share percent accurate');

  // Test partial round-1: single transferIntent for author1, then batchTransferIntent pays ONLY author2 from remaining pool!
  const singleIntent=await core({op:'transferIntent',kind:'reward',author:'author1',recipient:w1});
  check(singleIntent.status===200&&singleIntent.amount===800000,'single reward intent reserves 800,000 lamports for author1');
  const sigSingle='8'.repeat(88);
  rpcTxs.set(sigSingle,{meta:{err:null},transaction:{message:{accountKeys:[{pubkey:payer,signer:true}],instructions:[
    {program:'system',parsed:{type:'transfer',info:{source:payer,destination:w1,lamports:800000}}},
    {programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:'TSUKURITE:devnet:'+singleIntent.id}
  ]}}});
  check((await core({op:'transferSubmitted',id:singleIntent.id,signature:sigSingle})).ok,'single transfer submitted');
  check((await core({op:'transferConfirm',id:singleIntent.id,signature:sigSingle})).ok,'single transfer confirmed on bigint schema');

  const remBatch=await core({op:'batchTransferIntent',demoRound:false,poolLamports:1000000});
  check(remBatch.status===200&&remBatch.items.length===1&&remBatch.items[0].author==='author2'&&remBatch.items[0].amount===200000,'round-1 batch only pays unpaid author2 from remaining pool');
  const sigRem='7'.repeat(88);
  check((await core({op:'batchTransferConfirm',batchId:remBatch.batchId,signature:sigRem})).pending===true,'unlanded batch tx returns pending');
  rpcTxs.set(sigRem,makeMockTx(remBatch.batchId,remBatch.items));
  check((await core({op:'batchTransferSubmitted',batchId:remBatch.batchId,signature:sigRem})).ok,'submitted records signature');
  // Submitted batch cannot be cancelled
  await core({op:'cancelBatchIntent',batchId:remBatch.batchId});
  const stillPending=(await db.query('SELECT status FROM transfers WHERE batch_id=$1',[remBatch.batchId])).rows;
  check(stillPending.every(r=>r.status==='pending'),'submitted batch with signature is protected from cancellation');
  // Another user cannot confirm or cancel someone else's batch
  user='other';
  check((await core({op:'batchTransferConfirm',batchId:remBatch.batchId,signature:sigRem})).status===400,'other user cannot confirm batch');
  await core({op:'cancelBatchIntent',batchId:remBatch.batchId});
  user='payer';
  check((await core({op:'batchTransferConfirm',batchId:remBatch.batchId,signature:sigRem})).ok,'payer confirms remaining round-1 batch');
  check((await core({op:'batchTransferConfirm',batchId:remBatch.batchId,signature:sigRem})).ok,'idempotent re-confirm returns ok');

  // Round 1 is now fully paid -> duplicate round 1 rejected
  check((await core({op:'batchTransferIntent',demoRound:false,poolLamports:1000000})).status===400,'fully paid round 1 cannot be double-reserved');

  // Demo round 2: multi-recipient atomic batch (both authors in 1 Solana tx!)
  const batch2=await core({op:'batchTransferIntent',demoRound:true,poolLamports:1000000});
  check(batch2.status===200&&batch2.round===2&&batch2.items.length===2&&batch2.totalAmount===1000000,'demo round 2 creates 2-author atomic batch');
  // Replaying round-1 signature into round-2 must fail!
  check((await core({op:'batchTransferConfirm',batchId:batch2.batchId,signature:sigRem})).status===400,'replaying previous batch signature rejected');
  const sig2='6'.repeat(88);
  rpcTxs.set(sig2,makeMockTx(batch2.batchId,batch2.items));
  check((await core({op:'batchTransferSubmitted',batchId:batch2.batchId,signature:sig2})).ok,'round 2 submitted records same signature across both authors');
  const confirm2=await core({op:'batchTransferConfirm',batchId:batch2.batchId,signature:sig2});
  check(confirm2.ok&&confirm2.count===2,'round 2 multi-author atomic batch confirmed');

  s=await state();
  check(s.rewards.latestRound===2,'latestRound updated to 2');
  check(s.rewards.reservedLamports===1000000,'reservedLamports tracks round-1 reserved total');
  check(s.rewards.allocations.every(a=>a.paidStatus==='confirmed'&&a.paidCount===2),'allocations show confirmed status and paidCount=2');
  check(s.rewards.verifiedProofs.filter(p=>p.signature===sig2).length===2,'verifiedProofs exposes both recipients under single batch signature');

  // Demo round 3: tampered tx rejected, unsigned batch cleanly cancelled
  const batch3=await core({op:'batchTransferIntent',demoRound:true,poolLamports:500000});
  check(batch3.status===200&&batch3.round===3,'demo round 3 created');
  const badSig='4'.repeat(88);
  rpcTxs.set(badSig,makeMockTx(batch3.batchId,[{recipient:w1,amount:1},{recipient:w2,amount:1}]));
  check((await core({op:'batchTransferConfirm',batchId:batch3.batchId,signature:badSig})).status===400,'tampered batch tx rejected');
  check((await core({op:'cancelBatchIntent',batchId:batch3.batchId})).ok,'unsigned batch intent cancelled cleanly');
  const cancelledRows=(await db.query('SELECT status,settlement_key FROM transfers WHERE batch_id=$1',[batch3.batchId])).rows;
  check(cancelledRows.every(r=>r.status==='cancelled'&&r.settlement_key===null),'cancelled batch clears settlement_key');

  // Verify bigint > 2.14 SOL storage
  await db.query("INSERT INTO transfers(id,payer_user,payer,recipient,author,period,amount,kind,status,created) VALUES('big-1','payer',$1,$2,'author1','2026-11',3000000000,'test','cancelled',now()::text)",[payer,w1]);
  const bigRow=(await db.query("SELECT amount FROM transfers WHERE id='big-1'")).rows[0];
  check(Number(bigRow.amount)===3000000000,'bigint supports > 2.14 SOL without overflow');

  console.log(`PASS ${checks} Solana batch distribution unit & isolated Postgres checks`);
}finally{
  globalThis.fetch=origFetch;
  delete globalThis.coreApiHandler;
  delete globalThis.coreApiHarness;
  await fs.unlink(temporary).catch(()=>{});
  await db.close();
}

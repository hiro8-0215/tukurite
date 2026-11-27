let web3Promise:Promise<any>|null=null;
const MEMO_PROGRAM='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export function walletProvider(){const w=window as any;const p=w.phantom?.solana||w.solflare||w.solana;if(!p)throw Error('PhantomまたはSolflareのウォレット対応ブラウザで開いてください。接続せずに保存・調理もできます。');return p;}
export async function web3(){if(!web3Promise)web3Promise=(async()=>{const b=await import('buffer');(window as any).Buffer=b.Buffer;return import('@solana/web3.js');})();return web3Promise;}
export async function sendDevnet({memo,recipient,amount}:{memo:string;recipient?:string;amount?:number}){
  return sendDevnetBatch({memo,transfers:recipient&&amount?[{recipient,amount}]:[]});
}
export async function sendDevnetBatch({memo,transfers}:{memo:string;transfers:Array<{recipient:string;amount:number}>}){
  const p=walletProvider();
  await p.connect();
  const w=await web3(),c=new w.Connection('https://api.devnet.solana.com','confirmed'),sender=new w.PublicKey(p.publicKey.toString());
  const block=await c.getLatestBlockhash('confirmed');
  const tx=new w.Transaction({feePayer:sender,blockhash:block.blockhash,lastValidBlockHeight:block.lastValidBlockHeight});
  for(const item of transfers){
    tx.add(w.SystemProgram.transfer({fromPubkey:sender,toPubkey:new w.PublicKey(item.recipient),lamports:item.amount}));
  }
  tx.add(new w.TransactionInstruction({keys:[{pubkey:sender,isSigner:true,isWritable:false}],programId:new w.PublicKey(MEMO_PROGRAM),data:(window as any).Buffer.from(memo)}));
  const signed=await p.signTransaction(tx);
  const signature=String(await c.sendRawTransaction(signed.serialize(),{skipPreflight:false}));
  return {signature,confirm:async()=>{const res=await c.confirmTransaction({signature,...block},'confirmed');if(res.value.err)throw Error('Devnetでの処理に失敗しました。');}};
}

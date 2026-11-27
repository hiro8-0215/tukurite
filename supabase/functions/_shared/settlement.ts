export function settlementKey(period:string,author:string,round=1){return round===1?period+':'+author:period+':r'+round+':'+author;}
export const reservedPoolSql=`INSERT INTO transfers(id,payer_user,payer,recipient,author,period,amount,kind,settlement_key,status,created)
 SELECT ?,?,?,?,?,?,?,?,?,'pending',?
 WHERE (SELECT COALESCE(SUM(amount),0) FROM transfers WHERE period=? AND kind='reward' AND round=1 AND status IN ('pending','confirmed'))+?<=?`;
export type BatchCandidate={owner:string;name:string;wallet:string;points:number};
export type BatchAllocationItem={owner:string;name:string;recipient:string;points:number;amount:number};
export function allocateBatch(candidates:BatchCandidate[],poolLamports:number){
  const valid=candidates.filter(c=>c.wallet&&Number(c.points)>0);
  const totalPoints=valid.reduce((sum,c)=>sum+Number(c.points),0);
  if(!totalPoints||poolLamports<=0)return {totalPoints:0,totalAmount:0,items:[] as BatchAllocationItem[]};
  const items:BatchAllocationItem[]=valid.map(c=>({
    owner:c.owner,
    name:c.name,
    recipient:c.wallet,
    points:Number(c.points),
    amount:Math.floor(poolLamports*Number(c.points)/totalPoints)
  })).filter(x=>x.amount>0);
  const totalAmount=items.reduce((sum,x)=>sum+x.amount,0);
  return {totalPoints,totalAmount,items};
}
export function verifyBatchTransaction(tx:any,payer:string,batchId:string,items:Array<{recipient:string;amount:number}>){
  if(!tx?.transaction?.message||!items.length)return false;
  const accounts=tx.transaction.message.accountKeys||[];
  if(!accounts.some((a:any)=>a.pubkey===payer&&a.signer))return false;
  const instructions=tx.transaction.message.instructions||[];
  const expectedMemo='TSUKURITE:batch:'+batchId;
  if(!instructions.some((i:any)=>i.programId==='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'&&i.parsed===expectedMemo))return false;
  const transfers=instructions.filter((i:any)=>i.program==='system'&&i.parsed?.type==='transfer'&&i.parsed.info?.source===payer).map((i:any)=>({recipient:String(i.parsed.info.destination),amount:Number(i.parsed.info.lamports),used:false}));
  for(const item of items){
    const match=transfers.find((t:any)=>!t.used&&t.recipient===item.recipient&&t.amount===Number(item.amount));
    if(!match)return false;
    match.used=true;
  }
  return true;
}

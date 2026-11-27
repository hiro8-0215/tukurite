import {useState} from 'react';
import {ArrowUpRight,Check,Coins,ExternalLink,Info,Layers,ShieldCheck,Sparkles,Wallet} from 'lucide-react';

const explorer=(s:string)=>'https://explorer.solana.com/tx/'+encodeURIComponent(s)+'?cluster=devnet';
const shortAddr=(a:string)=>a.length>12?a.slice(0,5)+'…'+a.slice(-5):a;
const formatSol=(lamports:number)=>(Number(lamports||0)/1e9).toFixed(6);

type Props={
  data:any;
  busy:boolean;
  testSaves:number;
  setTestSaves:(n:number)=>void;
  testCooks:number;
  setTestCooks:(n:number)=>void;
  bindWallet:()=>void;
  openTestTransfer:()=>void;
  sendReward:(row:any)=>void;
  sendBatchReward:(opts:{demoRound:boolean;poolLamports:number})=>void;
  retryTransfer:(t:any)=>void;
  cancelTransfer:(t:any)=>void;
  retryBatch:(batchId:string,signature?:string)=>void;
  cancelBatch:(batchId:string)=>void;
};

export function SolanaRewards({
  data,busy,testSaves,setTestSaves,testCooks,setTestCooks,
  bindWallet,openTestTransfer,sendReward,sendBatchReward,
  retryTransfer,cancelTransfer,retryBatch,cancelBatch
}:Props){
  const [demoRound,setDemoRound]=useState(false);
  const [poolSol,setPoolSol]=useState('0.001');
  const rewards=data.rewards||{};
  const allocations:any[]=rewards.allocations||[];
  const verifiedProofs:any[]=rewards.verifiedProofs||[];
  const transfers:any[]=data.transfers||[];
  const ownAnchors=(data.versions||[]).filter((v:any)=>v.chain_status==='confirmed'&&v.signature).map((v:any)=>({id:v.id,title:JSON.parse(v.snapshot).title,authorName:data.profile?.name||'あなた',version:v.version,hash:v.hash,signature:v.signature}));
  const publicAnchors=(rewards.verifiedAnchors||[]).map((a:any)=>({id:a.id,title:a.title,authorName:a.authorName||'作者',version:a.version,hash:a.hash,signature:a.signature}));
  const anchoredVersions=Array.from(new Map([...publicAnchors,...ownAnchors].map((x:any)=>[x.signature,x])).values());

  const poolLamports=Math.max(10000,Math.min(10000000,Math.round((Number(poolSol)||0.001)*1e9)));
  const effectivePool=demoRound?poolLamports:Math.max(0,poolLamports-Number(rewards.reservedLamports||0));
  const eligibleBatchRows=allocations.filter(r=>r.wallet&&Number(r.points)>0&&(demoRound||!r.round1Status));
  const eligiblePoints=eligibleBatchRows.reduce((s,r)=>s+Number(r.points),0);
  const previewAmounts=new Map(eligibleBatchRows.map(r=>[r.owner,eligiblePoints>0?Math.floor(effectivePool*Number(r.points)/eligiblePoints):0]));
  const totalPreviewLamports=eligibleBatchRows.reduce((s,r)=>s+(previewAmounts.get(r.owner)||0),0);

  // Group verified proofs by signature so multi-recipient batch tx renders as 1 atomic proof card
  const groupedProofs=Object.values(verifiedProofs.reduce((acc:Record<string,any>,item:any)=>{
    const key=item.signature;
    if(!acc[key])acc[key]={signature:item.signature,batchId:item.batchId,kind:item.kind,period:item.period,round:item.round||1,created:item.created,totalAmount:0,items:[]};
    acc[key].totalAmount+=Number(item.amount||0);
    acc[key].items.push(item);
    return acc;
  },{}));

  // Group pending batches in own transfer history for clean retry/cancel
  const historyEntries=Object.values(transfers.reduce((acc:Record<string,any>,t:any)=>{
    const key=t.batch_id?'batch:'+t.batch_id:'single:'+t.id;
    if(!acc[key])acc[key]={key,isBatch:!!t.batch_id,batchId:t.batch_id,id:t.id,kind:t.kind,status:t.status,signature:t.signature,round:t.round||1,created:t.created,totalAmount:0,items:[]};
    acc[key].totalAmount+=Number(t.amount||0);
    acc[key].items.push(t);
    if(t.status==='pending')acc[key].status='pending';
    return acc;
  },{}));

  return <>
    <section className="page-title">
      <p className="eyebrow">VALUE RETURNS TO THE CREATOR</p>
      <h1>おいしいが、作者に返る。</h1>
      <p>保存と調理のつながりを、Solana Devnetで透明に一括配分します。</p>
    </section>

    <div className="test-notice">
      <Info size={20}/>
      <div>
        <b>Solana Devnet テスト運用（ハッカソン実証）</b>
        <p>広告・課金は未接続です。表示額はテストSOLの試算であり、実売上や法定通貨の報酬ではありません。一方で、原本ハッシュ記録と一括配分送金は実際の Solana Devnet 上で署名・検証されます。</p>
      </div>
    </div>

    <section className="solana-flow-strip" aria-label="Solana配分の仕組み">
      <div className="flow-step"><span>1</span><div><b>使うほど集計</b><small>保存 1pt / 調理 3pt</small></div></div>
      <div className="flow-step"><span>2</span><div><b>比率を自動計算</b><small>自己操作・サンプル除外</small></div></div>
      <div className="flow-step"><span>3</span><div><b>1 Tx で一括按分</b><small>基本手数料 0.000005 SOL</small></div></div>
      <div className="flow-step"><span>4</span><div><b>第三者が検証</b><small>Memo付きでExplorer照合</small></div></div>
    </section>

    <div className="stats-grid">
      <div className="stat-card"><span>今月のあなたの有効ポイント</span><strong>{rewards.myPoints||0}<small>pt</small></strong><p>自分・サンプルへの操作は対象外</p></div>
      <div className="stat-card"><span>テスト分配額の試算</span><strong>{formatSol(rewards.estimateLamports||0)}<small>テストSOL</small></strong><p>変動する試算 · {rewards.period}</p></div>
      <div className="stat-card"><span>今月の全体ポイント</span><strong>{rewards.totalPoints||0}<small>pt</small></strong><p>対象作者 {allocations.length}名 / 配分済ラウンド {rewards.latestRound||0}</p></div>
    </div>

    <section className="panel solana-batch-panel">
      <div className="batch-header">
        <div>
          <p className="eyebrow">ATOMIC BATCH DISTRIBUTION</p>
          <h3><Layers size={18}/> 対象作者へ Solana 1トランザクションで一括配分</h3>
          <p>複数の作者への送金命令と配分IDのMemoを1つのSolanaトランザクションにまとめ、1回の署名で同時着金・オンチェーン検証します。</p>
        </div>
        <div className="batch-controls">
          <label className="pool-input">テスト配分枠（SOL）
            <select value={poolSol} onChange={e=>setPoolSol(e.target.value)} disabled={busy}>
              <option value="0.0005">0.0005 SOL</option>
              <option value="0.001">0.001 SOL（標準）</option>
              <option value="0.002">0.002 SOL</option>
              <option value="0.005">0.005 SOL</option>
            </select>
          </label>
          <label className="checkbox-label batch-demo-toggle">
            <input type="checkbox" checked={demoRound} onChange={e=>setDemoRound(e.target.checked)} disabled={busy}/>
            <span>デモ用に新規ラウンドで再配分する（リハ後の本番実演用）</span>
          </label>
        </div>
      </div>

      {!allocations.length && <p className="muted">他の人による有効な保存・調理報告が入ると、作者ごとの貢献比率と配分額が表示されます。自己利用・サンプル・未連携の外部メモは対象外です。</p>}

      {!!allocations.length && <div className="allocation-list">
        {allocations.map((row:any)=>{
          const paid=row.round1Status==='confirmed';
          const pending=row.round1Status==='pending';
          const batchAmount=previewAmounts.get(row.owner);
          return <div className="allocation-row" key={row.owner}>
            <div className="allocation-main">
              <div className="allocation-top">
                <b>{row.name}</b>
                <span className="share-pill">{row.sharePercent ?? (rewards.totalPoints?Math.round(row.points/rewards.totalPoints*1000)/10:0)}%</span>
                {paid && <span className="badge green"><Check size={12}/> 配分済み{row.paidCount>1?`（${row.paidCount}回）`:''}</span>}
                {!paid && pending && <span className="badge">確認待ち</span>}
                {!paid && !pending && row.wallet && <span className="badge">未配分</span>}
                {!row.wallet && <span className="badge">ウォレット未連携</span>}
              </div>
              <div className="allocation-bar" aria-hidden="true"><span style={{width:`${Math.min(100,Math.max(4,row.sharePercent||0))}%`}}/></div>
              <p className="allocation-meta">
                {row.saves!==undefined?`保存 ${row.saves} · 調理 ${row.cooks} = `:''}<b>{row.points} pt</b>
                {' · '}
                {batchAmount!==undefined?`今回一括配分: ${formatSol(batchAmount)} SOL`:`標準試算: ${formatSol(row.amount)} SOL`}
                {row.wallet?` · ${shortAddr(row.wallet)}`:''}
              </p>
            </div>
            <div className="allocation-actions">
              {row.paidSignature && <a className="text-link" href={explorer(row.paidSignature)} target="_blank" rel="noopener noreferrer">Explorer <ExternalLink size={12}/></a>}
              {!paid && !pending && <button className="secondary" disabled={busy||!row.wallet||!data.profile.wallet} onClick={()=>sendReward(row)}>{row.wallet?'個別送金':'未連携'}</button>}
            </div>
          </div>;
        })}
      </div>}

      <div className="batch-footer">
        <div className="batch-summary">
          <b>一括配分の対象：{eligibleBatchRows.length}名</b>
          <span>合計 {formatSol(totalPreviewLamports)} テストSOL · 署名 1回（{demoRound?`デモ追加ラウンド #${(rewards.latestRound||0)+1}`:'標準ラウンド #1'}）</span>
        </div>
        <button className="primary" disabled={busy||!data.profile.wallet||!eligibleBatchRows.length||totalPreviewLamports<=0} onClick={()=>sendBatchReward({demoRound,poolLamports})}>
          <Sparkles size={16}/>
          {!data.profile.wallet?'先にウォレットを連携':eligibleBatchRows.length&&totalPreviewLamports>0?`${eligibleBatchRows.length}名へ1 Txで一括配分`:'未配分の対象作者なし'}
        </button>
      </div>
    </section>

    <section className="panel solana-proof-panel">
      <div className="panel-title"><ShieldCheck size={20}/><h3>オンチェーン確認済み証跡（Solana Devnet）</h3></div>
      <p>実際の Devnet トランザクションとしてサーバーが署名・送金額・Memo を検証済みの記録です。ウォレット未接続でも Solana Explorer で第三者照合できます。</p>
      {!groupedProofs.length && !anchoredVersions.length && <p className="muted">まだ確認済みのDevnetトランザクションはありません。上で一括配分を実行すると、ここにExplorerリンクが表示されます。</p>}
      {groupedProofs.map((g:any)=><div className="transfer-row proof-row" key={g.signature}>
        <div>
          <div className="allocation-top">
            <span className="badge green"><Check size={12}/> オンチェーン確認済み</span>
            <b>{g.items.length>1?`一括配分（1 Tx → ${g.items.length}名）`:g.kind==='reward'?'テスト分配':'テスト送金'}</b>
            {g.round>1&&<span className="badge">デモ #{g.round}</span>}
          </div>
          <p>{formatSol(g.totalAmount)} テストSOL · 対象: {g.items.map((x:any)=>`${x.authorName} (${formatSol(x.amount)})`).join(' / ')}</p>
          <small className="muted">{new Date(g.created).toLocaleString('ja-JP')} · Tx: {shortAddr(g.signature)}</small>
        </div>
        <a className="secondary" href={explorer(g.signature)} target="_blank" rel="noopener noreferrer">Solana Explorerで照合 <ExternalLink size={14}/></a>
      </div>)}
      {anchoredVersions.map((v:any)=><div className="transfer-row proof-row" key={v.signature}>
        <div>
          <div className="allocation-top">
            <span className="badge green"><ShieldCheck size={12}/> 原本ハッシュ記録</span>
            <b>{v.title} · v{v.version}</b>
            <small className="muted">作者: {v.authorName}</small>
          </div>
          <p>SHA-256: <code>{v.hash.slice(0,18)}…</code></p>
        </div>
        <a className="secondary" href={explorer(v.signature)} target="_blank" rel="noopener noreferrer">Explorerで照合 <ExternalLink size={14}/></a>
      </div>)}
    </section>

    <div className="two-column">
      <section className="panel simulation">
        <p className="eyebrow">TRY THE DISTRIBUTION</p>
        <h3>もし、あなたのレシピが使われたら。</h3>
        <p>入力した数字で分配を試算できます。実際の利用件数には加算しません。</p>
        <label>有効な保存数<input type="number" min="0" max="10000" value={testSaves} onChange={e=>setTestSaves(Math.min(10000,Math.max(0,Number(e.target.value))))}/></label>
        <label>有効な調理報告数<input type="number" min="0" max="10000" value={testCooks} onChange={e=>setTestCooks(Math.min(10000,Math.max(0,Number(e.target.value))))}/></label>
        <div className="calculation">
          <span>{testSaves} + {testCooks} × 3 = <b>{testSaves+testCooks*3} pt</b></span>
          <strong>{((testSaves+testCooks*3)/(100+testSaves+testCooks*3)*.001).toFixed(6)} <small>テストSOL</small></strong>
          <small>仮定：他の作者100pt、分配枠0.001テストSOL</small>
        </div>
      </section>

      <section className="panel">
        <p className="eyebrow">SOLANA CONNECTION</p>
        <h3>あなたのウォレットへ、直接。</h3>
        <p>署名でウォレットを紐づけて、Devnetで一括配分や少額送金を試せます。</p>
        <div className="wallet-detail"><Wallet size={22}/><code>{data.profile.wallet||'ウォレット未接続'}</code></div>
        <div className="stack-buttons">
          <button className="primary" disabled={busy} onClick={bindWallet}><Wallet size={16}/>ウォレットを署名で連携</button>
          <button className="secondary" onClick={openTestTransfer}>Devnetの送金を試す <ArrowUpRight size={15}/></button>
          <a className="text-link" href="https://faucet.solana.com/" target="_blank" rel="noopener noreferrer">DevnetのテストSOLを取得 <ExternalLink size={13}/></a>
        </div>
        <small className="muted">秘密鍵は保存しません。送金元は接続したウォレットで、資金は運営から自動供給されません。</small>
      </section>
    </div>

    <section className="panel">
      <h3><Coins size={18}/> 自分の Devnet 送金履歴</h3>
      {!historyEntries.length && <p className="muted">まだ自分の送金・受取履歴はありません。</p>}
      {historyEntries.map((entry:any)=><div className="transfer-row" key={entry.key}>
        <div>
          <b>{entry.isBatch?`一括配分（${entry.items.length}名 · ラウンド#${entry.round}）`:entry.kind==='reward'?'個別テスト分配':'接続確認用のテスト送金'}</b>
          <p>{formatSol(entry.totalAmount)} テストSOL → {entry.isBatch?`${entry.items.length}ウォレットへ同時送金`:shortAddr(entry.items[0].recipient)}</p>
        </div>
        <div className="allocation-actions">
          <span className={'badge '+(entry.status==='confirmed'?'green':'')}>{entry.status==='confirmed'?'確認済み':entry.status==='cancelled'?'取り消し':'未確認'}</span>
          {entry.signature && <a className="text-link" href={explorer(entry.signature)} target="_blank" rel="noopener noreferrer">Explorer <ExternalLink size={12}/></a>}
          {entry.status==='pending' && (entry.isBatch
            ? <button className="secondary" disabled={busy} onClick={()=>retryBatch(entry.batchId,entry.signature)}>状態を再確認</button>
            : <button className="secondary" disabled={busy} onClick={()=>retryTransfer(entry.items[0])}>状態を再確認</button>
          )}
          {entry.status==='pending' && !entry.signature && (entry.isBatch
            ? <button className="text-link" disabled={busy} onClick={()=>cancelBatch(entry.batchId)}>未送信を一括取消</button>
            : <button className="text-link" disabled={busy} onClick={()=>cancelTransfer(entry.items[0])}>未送信の予定を取り消す</button>
          )}
        </div>
      </div>)}
    </section>

    <p className="sample-note">実際の配分を確定する機能は、広告収入の接続、不正対策、作者との契約・支払い条件の整備後に運用します。</p>
  </>;
}

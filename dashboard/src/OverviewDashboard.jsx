import React, { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
const KEYS={Amazon:'expense-tracker-amazon-v1',Swiggy:'expense-tracker-swiggy-v1',Blinkit:'expense-tracker-blinkit-v1',FirstClub:'buytrail-firstclub-v1'};
const read=(k)=>{try{const v=JSON.parse(localStorage.getItem(k)||'[]');return Array.isArray(v)?v:[]}catch{return[]}};
const num=(v)=>{if(v==null||v==='')return 0;const n=typeof v==='number'?v:Number(String(v).replace(/[^0-9.-]/g,''));return Number.isFinite(n)?n:0};
const money=(n)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:0}).format(n||0);
const date=(v)=>{
 if(!v)return'';
 const s=String(v).trim();
 const iso=s.match(/^(\d{4}-\d{2}-\d{2})/);
 if(iso)return iso[1];
 // FirstClub dates look like "19 December 2026 at 8:29 AM".
 // Parse the day/month/year explicitly because Date.parse rejects "at".
 const text=s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
 if(text){
  const months={january:'01',february:'02',march:'03',april:'04',may:'05',june:'06',july:'07',august:'08',september:'09',october:'10',november:'11',december:'12'};
  const month=months[text[2].toLowerCase()];
  if(month){
   const day=String(Number(text[1])).padStart(2,'0');
   return text[3]+'-'+month+'-'+day;
  }
 }
 const d=new Date(s);
 return Number.isNaN(d.getTime())?'':d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
};
const keyName=(s)=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
const excluded=(o)=>/cancel|refund|return/i.test(String(o.status||o.order_status||o.statusText||''));
const isoLocal=(d)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
function OverviewDashboard(){
 const [person,setPerson]=useState('all');
 const today=new Date();today.setHours(0,0,0,0);
 const rangeEnd=isoLocal(today);
 const rangeStartDate=new Date(today);rangeStartDate.setDate(rangeStartDate.getDate()-59);
 const rangeStart=isoLocal(rangeStartDate);
 const inRange=(d)=>Boolean(d)&&d>=rangeStart&&d<=rangeEnd;
 const data=useMemo(()=>({Amazon:read(KEYS.Amazon),Swiggy:read(KEYS.Swiggy),Blinkit:read(KEYS.Blinkit),FirstClub:read(KEYS.FirstClub)}),[]);
 const orders=useMemo(()=>[
  ...data.Amazon.map(o=>({platform:'Amazon',date:date(o.orderDateText)||date(o.orderDate),owner:o.owner||'Unassigned',total:num(o.orderTotal)})),
  ...data.Swiggy.map(o=>({platform:'Swiggy',date:date(o.order_time||o.orderDate||o.date),owner:o.owner||'Unassigned',total:num(o.total??o.order_total??o.net_total),excluded:excluded(o)})),
  ...data.Blinkit.map(o=>({platform:'Blinkit',date:date(o.order_date||o.orderDate||o.date),owner:o.owner||'Unassigned',total:num(o.total),excluded:excluded(o)})),
  ...data.FirstClub.map(o=>({platform:'FirstClub',date:date(o.orderDateText||o.orderDate),owner:o.owner||'Unassigned',total:num(o.orderTotal),excluded:excluded({statusText:o.statusText})}))
 ],[data]);
 const visible=orders.filter(o=>(person==='all'||o.owner===person)&&!o.excluded&&inRange(o.date));
 const spend=visible.reduce((s,o)=>s+o.total,0);
 // Everyday-app spend includes every tracked non-Amazon platform.
 // Average the rolling 60-day total across two 30-day periods.
 const everydayAppOrders=visible.filter(o=>o.platform!=='Amazon');
 const everydayAppSpend=everydayAppOrders.reduce((s,o)=>s+o.total,0);
 const everydayAppAveragePer30Days=everydayAppSpend/2;
 const items=useMemo(()=>{
  const out=[],matches=o=>person==='all'||(o.owner||'Unassigned')===person;
  data.Amazon.filter(o=>matches(o)&&inRange(date(o.orderDateText)||date(o.orderDate))).forEach(o=>{const seen=new Set();(o.products||[]).forEach(p=>{const asin=String(p.asin||'').trim().toUpperCase(),url=String(p.url||'');if(!/^[A-Z0-9]{10}$/.test(asin)||!(url.includes('/dp/'+asin)||String(p.itemId||'').toUpperCase()===asin)||seen.has(asin))return;seen.add(asin);const name=String(p.title||'').replace(/^Delivered(?:\s+today|\s+\d{1,2}\s+\w+)?\s*/i,'').replace(/\s+Sold by:\s*.*$/i,'').trim(),q=Math.max(1,num(p.quantity)||1),line=p.lineTotal??p.itemAmount;out.push({name,key:keyName(name),q,spend:line!=null?num(line):(p.unitPrice!=null?num(p.unitPrice)*q:0),platform:'Amazon',date:date(o.orderDateText)||date(o.orderDate)});});});
  data.Swiggy.filter(o=>matches(o)&&inRange(date(o.order_time||o.orderDate||o.date))).forEach(o=>(o.items||[]).forEach(i=>{const name=i.name||i.item_name||'Unnamed item',q=Math.max(1,num(i.quantity)||1),line=i.total;out.push({name,key:keyName(name),q,spend:line!=null?num(line):(i.unit_price!=null?num(i.unit_price)*q:0),platform:'Swiggy',date:date(o.order_time||o.orderDate||o.date)});}));
  data.Blinkit.filter(o=>matches(o)&&inRange(date(o.order_date||o.orderDate||o.date))&&!excluded(o)).forEach(o=>(o.items||[]).forEach(i=>{const name=i.name||'Unnamed item',q=Math.max(1,num(i.quantity)||1),line=i.line_total;out.push({name,key:keyName(name),q,spend:line!=null?num(line):(i.unit_price!=null?num(i.unit_price)*q:0),platform:'Blinkit',date:date(o.order_date||o.orderDate||o.date)});}));
  data.FirstClub.filter(o=>matches(o)&&inRange(date(o.orderDateText)||date(o.orderDate))&&!excluded({statusText:o.statusText})).forEach(o=>(o.products||[]).forEach(p=>{const name=p.title||'Unnamed item',q=Math.max(1,num(p.quantity)||1),line=p.lineTotal;out.push({name,key:keyName(name),q,spend:line!=null?num(line):(p.unitPrice!=null?num(p.unitPrice)*q:0),platform:'FirstClub',date:date(o.orderDateText)||date(o.orderDate)});}));
  const grouped=new Map();out.filter(i=>i.key).forEach(i=>{const v=grouped.get(i.key)||{...i,q:0,spend:0,platforms:new Set()};v.q+=i.q;v.spend+=i.spend;v.platforms.add(i.platform);grouped.set(i.key,v);});
  return [...grouped.values()].map(i=>({...i,platforms:[...i.platforms]}));
 },[data,person]);
 const topQty=[...items].sort((a,b)=>b.q-a.q||b.spend-a.spend).slice(0,10),topSpend=[...items].sort((a,b)=>b.spend-a.spend||b.q-a.q).slice(0,10);
 const platformData=['Amazon','Swiggy','Blinkit','FirstClub'].map(platform=>({platform,spend:visible.filter(o=>o.platform===platform).reduce((s,o)=>s+o.total,0),orders:visible.filter(o=>o.platform===platform).length}));
 const monthly=Object.values(visible.reduce((a,o)=>{if(!o.date)return a;const k=o.date.slice(0,7);a[k]||={month:k,spend:0,orders:0};a[k].spend+=o.total;a[k].orders++;return a;},{})).sort((a,b)=>a.month.localeCompare(b.month)).map(r=>({...r,label:new Date(r.month+'-01T12:00:00').toLocaleDateString('en-IN',{month:'short',year:'2-digit'})}));
 const people=[...new Set([...read('buytrail-household-people-v1'),...orders.map(o=>o.owner)])].sort();
 return <div className="platform-content overview-content">
  <div className="platform-heading"><div><p className="eyebrow">BUYTRAIL · HOUSEHOLD VIEW</p><h2>Overview</h2><p className="muted">Your shopping spend across every platform · Last 60 days ({rangeStart} – {rangeEnd}).</p></div><label className="overview-person">Person <select value={person} onChange={e=>setPerson(e.target.value)}><option value="all">Everyone</option>{people.map(p=><option key={p}>{p}</option>)}</select></label></div>
  <section className="stats overview-stats"><article><span>Total spend</span><strong>{money(spend)}</strong><small>Across all platforms · {rangeStart} to {rangeEnd}</small></article><article><span>Orders</span><strong>{visible.length.toLocaleString('en-IN')}</strong><small>Cancelled/refunded/returned orders excluded where status is captured</small></article><article><span>Average per 30 days</span><strong>{money(spend/2)}</strong><small>60-day total divided into two 30-day periods</small></article><article><span>Everyday-app average / 30 days</span><strong>{money(everydayAppAveragePer30Days)}</strong><small>Swiggy Food Delivery, Blinkit &amp; FirstClub · Amazon excluded · {money(everydayAppSpend)} over 60 days</small></article></section>
  <section className="panel"><div className="panel-head"><div><h2>Spend by platform</h2><p className="muted">Order totals counted once per order.</p></div></div><div className="platform-spend-grid">{platformData.map(p=><article key={p.platform}><span>{p.platform}</span><strong>{money(p.spend)}</strong><small>{p.orders} orders</small></article>)}</div></section>
  <section className="panel"><div className="panel-head"><div><h2>Month-over-month spend</h2><p className="muted">Combined monthly order totals · Last 60 days ({rangeStart} – {rangeEnd}).</p></div></div>{monthly.length?<div className="chart"><ResponsiveContainer width="100%" height="270"><BarChart data={monthly} margin={{top:10,right:15,left:8,bottom:5}}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="label" tick={{fontSize:11}}/><YAxis tick={{fontSize:11}} tickFormatter={v=>`₹${Math.round(v/1000)}k`}/><Tooltip formatter={(v,n,p)=>[money(v),`Spend · ${p.payload.orders} orders`]}/><Bar dataKey="spend" name="Monthly spend" fill="#315fba" radius={[6,6,0,0]}/></BarChart></ResponsiveContainer></div>:<div className="empty">Monthly spend will appear after orders are imported.</div>}</section>
  <section className="panel"><div className="panel-head"><div><h2>Top purchases</h2><p className="muted">Grouped by normalized item name across platforms. Rankings are directional.</p></div></div><div className="top-grid"><div><h3>Top 10 · By quantity</h3><Table items={topQty}/></div><div><h3>Top 10 · By total spend</h3><Table items={topSpend}/></div></div><p className="footnote">Item spend uses captured line totals, or quantity × captured unit price when a line total is unavailable. Unpriced items count toward quantity, not spend.</p></section>
  <p className="swiggy-footnote">Overview reads existing platform data in this browser. Nothing is uploaded or moved; purchases and household names remain in local storage.</p>
 </div>;
}
function Table({items}){if(!items.length)return <div className="empty compact">No item data yet.</div>;return <div className="table-wrap top-table"><table><thead><tr><th>Item</th><th>Qty</th><th>Total spend</th></tr></thead><tbody>{items.map(i=><tr key={i.key}><td className="product">{i.name}<small>{i.platforms.join(' · ')}</small></td><td>{i.q.toLocaleString('en-IN')}</td><td>{i.spend?money(i.spend):'—'}</td></tr>)}</tbody></table></div>}
export default OverviewDashboard;

import React, { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

const KEY = 'expense-tracker-blinkit-v1';
const PEOPLE_KEY = 'buytrail-household-people-v1';
const CATEGORIES = ['Groceries', 'Fruits & vegetables', 'Household supplies', 'Personal care', 'Dairy & eggs', 'Meat & seafood', 'Snacks & beverages', 'Pet supplies', 'Other'];
const money = (n) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(n) || 0);
const amount = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const readArray = (key) => { try { const v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const parseDate = (v) => { const m = String(v || '').match(/^(\d{4}-\d{2}-\d{2})/); if (m) return m[1]; const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const getDate = (o) => parseDate(o.order_date || o.orderDate || o.date);
const isExcluded = (o) => /cancel|refund/i.test(String(o.status || o.order_status || ''));
const inferCategory = (name) => {
  const s = String(name || '').toLowerCase();
  if (/detergent|dishwash|cleaner|phenyl|tissue|foil|garbage|scrub|mop|broom|toilet cleaner|surface cleaner/.test(s)) return 'Household supplies';
  if (/shampoo|conditioner|soap|body wash|toothpaste|toothbrush|sanitary|deodorant|cream|lotion/.test(s)) return 'Personal care';
  if (/milk|curd|yogurt|paneer|cheese|butter|ghee|egg/.test(s)) return 'Dairy & eggs';
  if (/chicken|mutton|fish|prawn|meat|liver/.test(s)) return 'Meat & seafood';
  if (/apple|banana|orange|strawberry|mango|grape|vegetable|tomato|onion|potato|spinach|carrot|fruit|cucumber|capsicum|lemon/.test(s)) return 'Fruits & vegetables';
  if (/chips|biscuit|cookie|chocolate|namkeen|snack|juice|cola|coffee|tea|drink/.test(s)) return 'Snacks & beverages';
  if (/cat|dog|pet food|litter/.test(s)) return 'Pet supplies';
  if (/rice|atta|flour|dal|pulse|oats|oil|sugar|salt|masala|spice|bread|pasta|noodle/.test(s)) return 'Groceries';
  return 'Other';
};

export default function BlinkitDashboard() {
  const [orders, setOrders] = useState(() => readArray(KEY));
  const [people, setPeople] = useState(() => readArray(PEOPLE_KEY));
  const [importPerson, setImportPerson] = useState('');
  const [selectedPerson, setSelectedPerson] = useState('all');
  const [month, setMonth] = useState('all');
  const [notice, setNotice] = useState('Import blinkit/blinkit_orders.json from your local Blinkit sync to get started.');

  const personOrders = useMemo(() => selectedPerson === 'all' ? orders : orders.filter(o => (o.owner || 'Unassigned') === selectedPerson), [orders, selectedPerson]);
  const availableMonths = [...new Set(personOrders.map(getDate).filter(Boolean).map(d => d.slice(0,7)))].sort().reverse();
  const filteredOrders = month === 'all' ? personOrders : personOrders.filter(o => getDate(o).startsWith(month));
  const spendOrders = filteredOrders.filter(o => !isExcluded(o));
  const itemRows = filteredOrders.flatMap(order => (Array.isArray(order.items) ? order.items : []).map((item, i) => ({
    id: `${order.order_id || getDate(order)}-${i}`, orderId: order.order_id || 'Unavailable', date: getDate(order),
    name: item.name || 'Unnamed item', quantity: Math.max(1, amount(item.quantity) || 1),
    unitPrice: item.unit_price == null ? null : amount(item.unit_price),
    lineTotal: item.line_total == null ? null : amount(item.line_total),
    category: item.category || inferCategory(item.name), owner: order.owner || 'Unassigned', excluded: isExcluded(order)
  })));
  const spendRows = itemRows.filter(r => !r.excluded);
  const total = spendOrders.reduce((s,o) => s + amount(o.total), 0);
  const monthlySpend = Object.values(personOrders.filter(o => !isExcluded(o)).reduce((acc,o) => {
    const d = getDate(o); if (!d) return acc; const k = d.slice(0,7);
    acc[k] ||= { month:k, spend:0, orders:0 }; acc[k].spend += amount(o.total); acc[k].orders += 1; return acc;
  }, {})).sort((a,b) => a.month.localeCompare(b.month)).map(r => ({...r, label:new Date(`${r.month}-01T12:00:00`).toLocaleDateString('en-IN',{month:'short',year:'2-digit'})}));
  const categoryData = Object.entries(spendRows.reduce((acc,r) => { if (r.lineTotal != null) acc[r.category] = (acc[r.category] || 0) + r.lineTotal; return acc; }, {})).map(([category,spend]) => ({category,spend})).sort((a,b)=>b.spend-a.spend);
  const topItems = Object.values(spendRows.reduce((acc,r) => {
    const key = r.name.toLowerCase().replace(/\s+/g,' ').trim();
    acc[key] ||= {key,name:r.name,quantity:0,spend:0,unitPrices:[]};
    acc[key].quantity += r.quantity;
    if (r.lineTotal != null) acc[key].spend += r.lineTotal;
    else if (r.unitPrice != null) acc[key].unitPrices.push(r.unitPrice);
    return acc;
  }, {})).sort((a,b)=>b.quantity-a.quantity || b.spend-a.spend).slice(0,10);
  const periodLabel = month === 'all' ? 'All time' : new Date(`${month}-01T12:00:00`).toLocaleDateString('en-IN',{month:'long',year:'numeric'});

  function persist(next) { setOrders(next); localStorage.setItem(KEY, JSON.stringify(next)); }
  async function importFile(event) {
    const file = event.target.files?.[0]; if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const incoming = Array.isArray(data) ? data : data.orders;
      if (!Array.isArray(incoming)) throw new Error('Expected a Blinkit export containing an orders array.');
      const owner = importPerson.trim();
      if (!owner) throw new Error('Enter the person’s name before importing this file.');
      const nextPeople = [...new Set([...readArray(PEOPLE_KEY), owner])];
      localStorage.setItem(PEOPLE_KEY, JSON.stringify(nextPeople)); setPeople(nextPeople);
      const byId = new Map(orders.map((o,i) => [`${o.owner || 'Unassigned'}::${String(o.order_id || `legacy-${i}`)}`,o]));
      let added = 0, refreshed = 0, skipped = 0;
      for (const order of incoming) {
        const id = String(order.order_id || ''); if (!id) { skipped++; continue; }
        const key = `${owner}::${id}`, legacyKey = `Unassigned::${id}`;
        const old = byId.get(key) || byId.get(legacyKey);
        if (old) refreshed++; else added++;
        const oldItems = new Map((old?.items || []).map(item => [item.name, item]));
        const mergedItems = (Array.isArray(order.items) ? order.items : []).map(item => {
          const previous = oldItems.get(item.name) || {};
          return {...previous, ...item, category: item.category || previous.category || inferCategory(item.name)};
        });
        byId.delete(legacyKey);
        byId.set(key, {...(old || {}), ...order, items:mergedItems, owner});
      }
      persist([...byId.values()].sort((a,b)=>getDate(b).localeCompare(getDate(a))));
      setNotice(`Added ${added} new order(s), refreshed ${refreshed}, skipped ${skipped} without an order ID.`);
    } catch (e) { setNotice(e.message || 'Could not import this Blinkit file.'); }
    event.target.value = '';
  }
  function updateCategory(rowId, category) {
    const next = orders.map(o => ({...o, items:(o.items || []).map((item,i) => `${o.order_id || getDate(o)}-${i}` === rowId ? {...item,category} : item)}));
    persist(next);
  }
  function clearAll() { if (window.confirm('Delete all locally stored Blinkit orders?')) { persist([]); setNotice('Local Blinkit data cleared.'); } }

  return <div className="platform-content">
    <div className="platform-heading"><div><p className="eyebrow">BLINKIT · QUICK COMMERCE</p><h2>Quick commerce</h2><p className="muted">Order history, item-level spend and household tracking.</p></div>
      <div className="import-stack"><label className="person-entry">Person for this import<input list="buytrail-blinkit-people" value={importPerson} onChange={e=>setImportPerson(e.target.value)} placeholder="Enter a name"/><datalist id="buytrail-blinkit-people">{people.map(p=><option key={p} value={p}/>)}</datalist></label><label className="import"><input type="file" accept="application/json,.json" onChange={importFile}/><span>＋ Import Blinkit JSON</span></label></div>
    </div>
    <p className="notice">{notice}</p>
    <section className="toolbar"><label>Person <select value={selectedPerson} onChange={e=>setSelectedPerson(e.target.value)}><option value="all">Everyone</option>{[...new Set([...people,...orders.map(o=>o.owner || 'Unassigned')])].map(p=><option key={p} value={p}>{p}</option>)}</select></label><label>Period <select value={month} onChange={e=>setMonth(e.target.value)}><option value="all">All time</option>{availableMonths.map(m=><option key={m} value={m}>{new Date(`${m}-01T12:00:00`).toLocaleDateString('en-IN',{month:'long',year:'numeric'})}</option>)}</select></label><button className="quiet" onClick={clearAll}>Clear Blinkit data</button></section>
    <section className="stats"><article><span>Net spend captured</span><strong>{money(total)}</strong><small>Delivered/non-refunded order totals only</small></article><article><span>Orders in view</span><strong>{filteredOrders.length}</strong><small>{spendOrders.length} included in spend · {filteredOrders.length-spendOrders.length} cancelled/refunded</small></article><article><span>Items in view</span><strong>{itemRows.length}</strong><small>Item rows retained, including excluded orders</small></article></section>
    <section className="panel"><div className="panel-head"><div><h2>Month-over-month spend</h2><p className="muted">Order totals counted once; cancelled/refunded orders excluded.</p></div></div>{monthlySpend.length ? <div className="chart"><ResponsiveContainer width="100%" height="270"><BarChart data={monthlySpend} margin={{top:10,right:15,left:8,bottom:5}}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="label" tick={{fontSize:11}}/><YAxis tick={{fontSize:11}} tickFormatter={v=>`₹${Math.round(v/1000)}k`}/><Tooltip formatter={(v,n,p)=>[money(v),`Spend · ${p.payload.orders} orders`]}/><Bar dataKey="spend" name="Monthly spend" fill="#315fba" radius={[6,6,0,0]}/></BarChart></ResponsiveContainer></div> : <div className="empty">Monthly spend will appear after importing orders.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Spend by category</h2><p className="muted">Item line totals · {periodLabel}. Categories are inferred initially and can be edited below.</p></div></div>{categoryData.length ? <div className="chart"><ResponsiveContainer width="100%" height="270"><BarChart data={categoryData} margin={{top:10,right:15,left:8,bottom:5}}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="category" tick={{fontSize:11}}/><YAxis tick={{fontSize:11}} tickFormatter={v=>`₹${Math.round(v/1000)}k`}/><Tooltip formatter={v=>money(v)}/><Bar dataKey="spend" name="Item spend" fill="#20836d" radius={[6,6,0,0]}/></BarChart></ResponsiveContainer></div> : <div className="empty">No item line totals are available for this period.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Top purchases</h2><p className="muted">Ranked by units purchased · {periodLabel}.</p></div></div>{topItems.length ? <div className="table-wrap"><table><thead><tr><th>Product</th><th>Qty</th><th>Captured spend</th></tr></thead><tbody>{topItems.map(item=><tr key={item.key}><td className="product">{item.name}</td><td>{item.quantity}</td><td>{item.spend ? money(item.spend) : '—'}</td></tr>)}</tbody></table></div> : <div className="empty">Top purchases will appear after importing orders.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Orders</h2><p className="muted">Order total is authoritative. Fee components are shown for reference and are not added again.</p></div><span className="count">{filteredOrders.length} orders</span></div>{filteredOrders.length ? <div className="table-wrap"><table><thead><tr><th>Date</th><th>Order</th><th>Status</th><th>Items</th><th>Subtotal</th><th>Fees</th><th>Order total</th></tr></thead><tbody>{filteredOrders.map(o=><tr key={o.order_id}><td>{getDate(o) || 'Unknown'}</td><td>{o.order_id}</td><td>{isExcluded(o) ? <span className="review">{o.status}</span> : <span className="ok">{o.status || '—'}</span>}</td><td>{(o.items || []).length}</td><td>{money(o.item_subtotal)}</td><td>{money((o.fees || []).reduce((s,f)=>s+amount(f.amount),0))}</td><td><strong>{money(o.total)}</strong></td></tr>)}</tbody></table></div> : <div className="empty">Your Blinkit orders will appear here.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Purchased items</h2><p className="muted">Item-level details. Cancelled/refunded items remain visible but are excluded from spend analytics.</p></div><span className="count">{itemRows.length} rows</span></div>{itemRows.length ? <div className="table-wrap"><table><thead><tr><th>Item</th><th>Date</th><th>Qty</th><th>Unit price</th><th>Line total</th><th>Category</th><th>Order status</th></tr></thead><tbody>{itemRows.map(r=><tr key={r.id}><td className="product">{r.name}<small>Order {r.orderId}</small></td><td>{r.date || 'Unknown'}</td><td>{r.quantity}</td><td>{r.unitPrice == null ? '—' : money(r.unitPrice)}</td><td>{r.lineTotal == null ? '—' : money(r.lineTotal)}</td><td><select value={r.category} onChange={e=>updateCategory(r.id,e.target.value)}>{CATEGORIES.map(c=><option key={c}>{c}</option>)}</select></td><td>{r.excluded ? <span className="review">Excluded</span> : <span className="ok">Included</span>}</td></tr>)}</tbody></table></div> : <div className="empty">Your imported Blinkit items will appear here.</div>}</section>
    <p className="swiggy-footnote">Blinkit orders, item categories and household ownership are stored only in this browser’s local storage. Your sync JSON and CSV remain local files.</p>
  </div>;
}

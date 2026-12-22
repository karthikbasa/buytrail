import React, { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

const KEY = 'buytrail-firstclub-v1';
const PEOPLE_KEY = 'buytrail-household-people-v1';
const CATEGORIES = ['Groceries', 'Fruits & vegetables', 'Household supplies', 'Personal care', 'Dairy & eggs', 'Snacks & beverages', 'Pet supplies', 'Other'];
const money = value => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(value) || 0);
const readArray = key => { try { const value = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } };
const parseDate = value => {
  const text = String(value || '').trim();
  const match = text.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (match) {
    const months = { january:'01', february:'02', march:'03', april:'04', may:'05', june:'06', july:'07', august:'08', september:'09', october:'10', november:'11', december:'12' };
    const month = months[match[2].toLowerCase()];
    if (month) return `${match[3]}-${month}-${String(Number(match[1])).padStart(2,'0')}`;
  }
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
};
const getDate = order => parseDate(order.orderDateText || order.orderDate || '');
const amount = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const excluded = order => /cancel|refund|return/i.test(String(order.statusText || ''));

function inferCategory(title) {
  const name = String(title || '').toLowerCase();
  if (/egg|milk|curd|yogurt|paneer|cheese|butter|ghee/.test(name)) return 'Dairy & eggs';
  if (/apple|banana|orange|berry|mango|grape|vegetable|tomato|onion|potato|spinach|carrot|fruit|cucumber|capsicum|lemon|avocado/.test(name)) return 'Fruits & vegetables';
  if (/shampoo|conditioner|soap|toothpaste|toothbrush|sanitary|deodorant|cream|lotion/.test(name)) return 'Personal care';
  if (/detergent|dishwash|cleaner|tissue|foil|garbage|scrub|mop|broom/.test(name)) return 'Household supplies';
  if (/chips|biscuit|cookie|chocolate|namkeen|snack|juice|coffee|tea/.test(name)) return 'Snacks & beverages';
  if (/cat|dog|pet|litter/.test(name)) return 'Pet supplies';
  return 'Groceries';
}

// Preserve previous captured values when a later extraction returns blanks or nulls.
function mergeCapturedFields(previous = {}, incoming = {}) {
  const merged = { ...previous, ...incoming };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === null || value === undefined || value === '') {
      if (Object.prototype.hasOwnProperty.call(previous, key)) merged[key] = previous[key];
    }
  }
  return merged;
}

export default function FirstClubDashboard() {
  const [orders, setOrders] = useState(() => readArray(KEY));
  const [people, setPeople] = useState(() => readArray(PEOPLE_KEY));
  const [importPerson, setImportPerson] = useState('');
  const [selectedPerson, setSelectedPerson] = useState('all');
  const [month, setMonth] = useState('all');
  const [notice, setNotice] = useState('Import a FirstClub capture JSON file to get started.');

  const personOrders = selectedPerson === 'all' ? orders : orders.filter(order => (order.owner || 'Unassigned') === selectedPerson);
  const availableMonths = [...new Set(personOrders.map(getDate).filter(Boolean).map(date => date.slice(0,7)))].sort().reverse();
  const filteredOrders = month === 'all' ? personOrders : personOrders.filter(order => getDate(order).startsWith(month));
  const spendOrders = filteredOrders.filter(order => !excluded(order));
  const itemRows = filteredOrders.flatMap(order => (order.products || []).map((product,index) => ({
    id: `${order.orderId || getDate(order)}-${product.itemId || product.title || index}`,
    orderId: order.orderId || 'Unavailable',
    date: getDate(order),
    title: product.title || 'Unnamed item',
    quantity: Math.max(1, amount(product.quantity) || 1),
    unitPrice: product.unitPrice == null ? null : amount(product.unitPrice),
    originalUnitPrice: product.originalUnitPrice == null ? null : amount(product.originalUnitPrice),
    lineTotal: product.lineTotal == null ? null : amount(product.lineTotal),
    category: product.category || inferCategory(product.title),
    needsReview: product.needsReview !== false,
    owner: order.owner || 'Unassigned',
    excluded: excluded(order)
  })));
  const spendRows = itemRows.filter(row => !row.excluded);
  const total = spendOrders.reduce((sum,order) => sum + amount(order.orderTotal),0);
  const monthlySpend = Object.values(personOrders.filter(order => !excluded(order)).reduce((acc,order) => {
    const date = getDate(order); if (!date) return acc;
    const key = date.slice(0,7);
    acc[key] ||= { month:key, spend:0, orders:0 };
    acc[key].spend += amount(order.orderTotal); acc[key].orders += 1; return acc;
  },{})).sort((a,b)=>a.month.localeCompare(b.month)).map(row=>({...row,label:new Date(`${row.month}-01T12:00:00`).toLocaleDateString('en-IN',{month:'short',year:'2-digit'})}));
  const categoryData = Object.entries(spendRows.reduce((acc,row)=>{ if(row.lineTotal!=null) acc[row.category]=(acc[row.category]||0)+row.lineTotal; return acc; },{})).map(([category,spend])=>({category,spend})).sort((a,b)=>b.spend-a.spend);
  const topItems = Object.values(spendRows.reduce((acc,row)=>{
    const key = row.title.toLowerCase().replace(/\s+/g,' ').trim();
    acc[key] ||= {key,title:row.title,quantity:0,spend:0};
    acc[key].quantity += row.quantity;
    if(row.lineTotal!=null) acc[key].spend += row.lineTotal;
    return acc;
  },{})).sort((a,b)=>b.quantity-a.quantity||b.spend-a.spend).slice(0,10);
  const periodLabel = month==='all'?'All time':new Date(`${month}-01T12:00:00`).toLocaleDateString('en-IN',{month:'long',year:'numeric'});

  function persist(next) { setOrders(next); localStorage.setItem(KEY,JSON.stringify(next)); }
  async function importFile(event) {
    const file = event.target.files?.[0]; if(!file) return;
    try {
      const data = JSON.parse(await file.text());
      if(data.source && data.source !== 'firstclub') throw new Error('This file is not a FirstClub capture.');
      if(!Array.isArray(data.orders)) throw new Error('Expected a FirstClub JSON file with an orders array.');
      const owner = importPerson.trim();
      if(!owner) throw new Error('Enter the person’s name before importing this file.');
      const nextPeople = [...new Set([...readArray(PEOPLE_KEY),owner])];
      localStorage.setItem(PEOPLE_KEY,JSON.stringify(nextPeople)); setPeople(nextPeople);
      const byId = new Map(orders.map((order,index)=>[`${order.owner||'Unassigned'}::${order.orderId||`legacy-${index}`}`,order]));
      let added=0, refreshed=0, skipped=0;
      for(const incoming of data.orders) {
        const id = String(incoming.orderId||'');
        if(!id) { skipped++; continue; }
        const key = `${owner}::${id}`, legacyKey = `Unassigned::${id}`;
        const old = byId.get(key)||byId.get(legacyKey);
        if(old) refreshed++; else added++;
        const oldProducts = Array.isArray(old?.products) ? old.products : [];
        const incomingProducts = Array.isArray(incoming.products) ? incoming.products : [];
        const previousProducts = new Map(oldProducts.map((product,index)=>[product.itemId||product.title||String(index),product]));
        const matchedProductKeys = new Set();
        const products = incomingProducts.map((product,index)=>{
          const productKey = product.itemId||product.title||String(index);
          const previous = previousProducts.get(productKey)||{};
          matchedProductKeys.add(productKey);
          return {
            ...mergeCapturedFields(previous,product),
            unitPrice: product.unitPrice ?? previous.unitPrice ?? null,
            originalUnitPrice: product.originalUnitPrice ?? previous.originalUnitPrice ?? null,
            lineTotal: product.lineTotal ?? previous.lineTotal ?? null,
            category: product.category&&product.category!=='Other'?product.category:(previous.category||inferCategory(product.title||previous.title))
          };
        });
        // Keep older products if this capture failed to extract them.
        for (const [productKey, previous] of previousProducts) {
          if (!matchedProductKeys.has(productKey)) products.push(previous);
        }
        byId.delete(legacyKey);
        const mergedOrder = mergeCapturedFields(old || {},incoming);
        byId.set(key,{...mergedOrder,products,owner,orderDate:getDate(mergedOrder)});
      }
      persist([...byId.values()].sort((a,b)=>getDate(b).localeCompare(getDate(a))));
      setNotice(`Added ${added} new order(s), refreshed ${refreshed}, skipped ${skipped} without an order ID.`);
    } catch(error) { setNotice(error.message||'Could not import this FirstClub file.'); }
    event.target.value='';
  }
  function updateCategory(rowId,category) {
    const next = orders.map(order=>({...order,products:(order.products||[]).map((product,index)=>`${order.orderId||getDate(order)}-${product.itemId||product.title||index}`===rowId?{...product,category}:product)}));
    persist(next);
  }
  function clearAll() { if(window.confirm('Delete all locally stored FirstClub orders?')) { persist([]); setNotice('Local FirstClub data cleared.'); } }

  return <div className="platform-content">
    <div className="platform-heading"><div><p className="eyebrow">FIRSTCLUB · QUICK COMMERCE</p><h2>FirstClub orders</h2><p className="muted">Order history and item-level spend from your visible order details.</p></div>
      <div className="import-stack"><label className="person-entry">Person for this import<input list="buytrail-firstclub-people" value={importPerson} onChange={event=>setImportPerson(event.target.value)} placeholder="Enter a name"/><datalist id="buytrail-firstclub-people">{people.map(person=><option key={person} value={person}/>)}</datalist></label><label className="import"><input type="file" accept="application/json,.json" onChange={importFile}/><span>＋ Import FirstClub JSON</span></label></div>
    </div>
    <p className="notice">{notice}</p>
    <section className="toolbar"><label>Person <select value={selectedPerson} onChange={event=>setSelectedPerson(event.target.value)}><option value="all">Everyone</option>{[...new Set([...people,...orders.map(order=>order.owner||'Unassigned')])].map(person=><option key={person} value={person}>{person}</option>)}</select></label><label>Period <select value={month} onChange={event=>setMonth(event.target.value)}><option value="all">All time</option>{availableMonths.map(value=><option key={value} value={value}>{new Date(`${value}-01T12:00:00`).toLocaleDateString('en-IN',{month:'long',year:'numeric'})}</option>)}</select></label><button className="quiet" onClick={clearAll}>Clear FirstClub data</button></section>
    <section className="stats"><article><span>Net spend captured</span><strong>{money(total)}</strong><small>Order totals counted once · excludes cancelled/refunded/returned</small></article><article><span>Orders in view</span><strong>{filteredOrders.length}</strong><small>{spendOrders.length} included in spend · {filteredOrders.length-spendOrders.length} excluded</small></article><article><span>Items needing review</span><strong>{spendRows.filter(row=>row.needsReview).length}</strong><small>Orders with incomplete item extraction or missing prices</small></article></section>
    <section className="panel"><div className="panel-head"><div><h2>Month-over-month spend</h2><p className="muted">Order totals counted once; cancelled/refunded orders excluded.</p></div></div>{monthlySpend.length?<div className="chart"><ResponsiveContainer width="100%" height="270"><BarChart data={monthlySpend} margin={{top:10,right:15,left:8,bottom:5}}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="label" tick={{fontSize:11}}/><YAxis tick={{fontSize:11}} tickFormatter={value=>`₹${Math.round(value/1000)}k`}/><Tooltip formatter={(value,name,entry)=>[money(value),`Spend · ${entry.payload.orders} orders`]}/><Bar dataKey="spend" name="Monthly spend" fill="#315fba" radius={[6,6,0,0]}/></BarChart></ResponsiveContainer></div>:<div className="empty">Monthly spend will appear after importing FirstClub orders.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Spend by category</h2><p className="muted">Captured item line totals · {periodLabel}. Categories are inferred initially and can be edited below.</p></div></div>{categoryData.length?<div className="chart"><ResponsiveContainer width="100%" height="270"><BarChart data={categoryData} margin={{top:10,right:15,left:8,bottom:5}}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="category" tick={{fontSize:11}}/><YAxis tick={{fontSize:11}} tickFormatter={value=>`₹${Math.round(value/1000)}k`}/><Tooltip formatter={value=>money(value)}/><Bar dataKey="spend" name="Item spend" fill="#20836d" radius={[6,6,0,0]}/></BarChart></ResponsiveContainer></div>:<div className="empty">No item line totals are available for this period.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Top purchases</h2><p className="muted">Ranked by units purchased · {periodLabel}.</p></div></div>{topItems.length?<div className="table-wrap"><table><thead><tr><th>Product</th><th>Qty</th><th>Captured spend</th></tr></thead><tbody>{topItems.map(item=><tr key={item.key}><td className="product">{item.title}</td><td>{item.quantity}</td><td>{item.spend?money(item.spend):'—'}</td></tr>)}</tbody></table></div>:<div className="empty">Top purchases will appear after importing orders.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Orders</h2><p className="muted">Fees and savings are shown for reference and aren't added to the final order total again.</p></div><span className="count">{filteredOrders.length} orders</span></div>{filteredOrders.length?<div className="table-wrap"><table><thead><tr><th>Date</th><th>Order ID</th><th>Status</th><th>Items</th><th>Original items</th><th>Items total</th><th>Delivery</th><th>Handling</th><th>Saved</th><th>Order total</th></tr></thead><tbody>{filteredOrders.map(order=><tr key={order.orderId}><td>{getDate(order)||'Unknown'}</td><td>{order.orderId}</td><td>{excluded(order)?<span className="review">{order.statusText}</span>:<span className="ok">{order.statusText||'—'}</span>}</td><td>{order.itemCount??(order.products||[]).length}</td><td>{order.itemsTotalOriginal==null?'—':money(order.itemsTotalOriginal)}</td><td>{order.itemsTotal==null?'—':money(order.itemsTotal)}</td><td>{order.deliveryFee==null?'—':money(order.deliveryFee)}</td><td>{order.handlingFee==null?'—':money(order.handlingFee)}</td><td>{order.savings==null?'—':money(order.savings)}</td><td><strong>{money(order.orderTotal)}</strong></td></tr>)}</tbody></table></div>:<div className="empty">Your FirstClub orders will appear here.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Purchased items</h2><p className="muted">Line totals are captured from the visible detail page. Missing prices are never guessed.</p></div><span className="count">{itemRows.length} rows</span></div>{itemRows.length?<div className="table-wrap"><table><thead><tr><th>Item</th><th>Date</th><th>Qty</th><th>Original unit</th><th>Unit price</th><th>Line total</th><th>Category</th><th>Order status</th></tr></thead><tbody>{itemRows.map(row=><tr key={row.id}><td className="product">{row.title}<small>Order {row.orderId}</small></td><td>{row.date||'Unknown'}</td><td>{row.quantity}</td><td>{row.originalUnitPrice==null?'—':money(row.originalUnitPrice)}</td><td>{row.unitPrice==null?'—':money(row.unitPrice)}</td><td>{row.lineTotal==null?'—':money(row.lineTotal)}</td><td><select value={row.category} onChange={event=>updateCategory(row.id,event.target.value)}>{CATEGORIES.map(category=><option key={category}>{category}</option>)}</select></td><td>{row.excluded?<span className="review">Excluded</span>:row.needsReview?<span className="review">Check item</span>:<span className="ok">Captured</span>}</td></tr>)}</tbody></table></div>:<div className="empty">Your FirstClub items will appear here.</div>}</section>
    <p className="swiggy-footnote">FirstClub orders, item categories and household ownership are stored only in this browser’s local storage.</p>
  </div>;
}

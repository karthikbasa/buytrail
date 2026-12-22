import React, { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import './style.css';
import SwiggyDashboard from './SwiggyDashboard.jsx';
import BlinkitDashboard from './BlinkitDashboard.jsx';
import FirstClubDashboard from './FirstClubDashboard.jsx';
import OverviewDashboard from './OverviewDashboard.jsx';

const KEY = 'expense-tracker-amazon-v1';
const PEOPLE_KEY = 'buytrail-household-people-v1';
const readPeople = () => { try { const value = JSON.parse(localStorage.getItem(PEOPLE_KEY) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } };
const savePerson = (name) => { const clean = String(name || '').trim(); if (!clean) return readPeople(); const next = [...new Set([...readPeople(), clean])]; localStorage.setItem(PEOPLE_KEY, JSON.stringify(next)); return next; };
const categories = ['Household', 'Personal care', 'Electronics', 'Groceries', 'Pet supplies', 'Clothing', 'Books', 'Other'];
const money = (n) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n || 0);
const readSaved = () => { try { const saved = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(saved) ? saved.map(normalizeOrderDate) : []; } catch { return []; } };

// Preserve previously captured values when a later extraction is blank or incomplete.
// Explicit values such as 0 and false remain valid incoming updates.
function mergeCapturedFields(previous = {}, incoming = {}) {
  const merged = { ...previous, ...incoming };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === null || value === undefined || value === '') {
      if (Object.prototype.hasOwnProperty.call(previous, key)) merged[key] = previous[key];
    }
  }
  return merged;
}

function App() {
  const [orders, setOrders] = useState(readSaved);
  const [notice, setNotice] = useState('Import an Amazon capture JSON file to get started.');
  const [month, setMonth] = useState('all');
  const [platform, setPlatform] = useState('overview');
  const [people, setPeople] = useState(readPeople);
  const [importPerson, setImportPerson] = useState('');
  const [selectedPerson, setSelectedPerson] = useState('all');

  const rows = useMemo(() => orders.flatMap(order => {
    const rawProducts = Array.isArray(order.products) ? order.products : [];
    const seen = new Set();

    // A real purchased item in this Amazon export has an ASIN and a product
    // detail URL. Summary headings, address blocks and fee rows have neither.
    const products = rawProducts.filter(p => {
      const asin = String(p.asin || '').trim().toUpperCase();
      const url = String(p.url || '');
      const isAmazonProduct = /^[A-Z0-9]{10}$/.test(asin) &&
        (url.includes(`/dp/${asin}`) || String(p.itemId || '').toUpperCase() === asin);
      if (!isAmazonProduct || seen.has(asin)) return false;
      seen.add(asin);
      return true;
    });

    return products.map((p, i) => {
      let title = String(p.title || '').trim();
      title = title
        .replace(/^Delivered(?:\s+today|\s+\d{1,2}\s+\w+)?\s*/i, '')
        .replace(/^Package was handed to resident\s*/i, '')
        .replace(/\s+Sold by:\s*.*$/i, '')
        .replace(/\s+Return window closed on\s+.*$/i, '')
        .trim();
      return {
        id: `${order.orderId || order.orderDateText}-${p.asin || i}`,
        itemId: p.asin,
        date: getOrderDate(order),
        title,
        quantity: Number(p.quantity || 1),
        unitPrice: p.unitPrice == null ? null : Number(p.unitPrice),
        amount: p.lineTotal != null ? Number(p.lineTotal) : (p.itemAmount != null ? Number(p.itemAmount) : 0),
        category: p.category || 'Other',
        needsReview: p.needsReview !== false,
        orderId: order.orderId,
        owner: order.owner || 'Unassigned',
        status: order.statusText || ''
      };
    });
  }), [orders]);
  const personOrders = selectedPerson === 'all' ? orders : orders.filter(o => (o.owner || 'Unassigned') === selectedPerson);
  const personRows = selectedPerson === 'all' ? rows : rows.filter(r => r.owner === selectedPerson);
  const availableMonths = [...new Set(personOrders.map(o => getOrderDate(o)?.slice(0, 7)).filter(Boolean))].sort().reverse();
  const filteredRows = (month === 'all' ? personRows : personRows.filter(r => r.date?.startsWith(month)));
  const filteredOrders = month === 'all' ? personOrders : personOrders.filter(o => getOrderDate(o)?.startsWith(month));
  const categoryData = Object.entries(filteredRows.reduce((acc, r) => { acc[r.category] = (acc[r.category] || 0) + r.amount; return acc; }, {})).map(([category, amount]) => ({ category, amount })).sort((a,b) => b.amount-a.amount);
  // Aggregate repeat purchases by ASIN (fallback: normalized title). Quantities are
  // summed across orders; spend uses captured line totals only, never quantity × price.
  const aggregateTopPurchases = (sourceRows) => {
    const grouped = new Map();
    for (const row of sourceRows) {
      const key = row.itemId || row.title.toLowerCase().replace(/\s+/g, ' ').trim();
      if (!key) continue;
      const current = grouped.get(key) || { key, title: row.title || 'Unnamed item', quantity: 0, spend: 0, pricedQuantity: 0, unitPriceFallback: [] };
      const qty = Number.isFinite(row.quantity) && row.quantity > 0 ? row.quantity : 1;
      current.quantity += qty;
      if (Number.isFinite(row.amount) && row.amount > 0) {
        current.spend += row.amount;
        current.pricedQuantity += qty;
      } else if (Number.isFinite(row.unitPrice) && row.unitPrice > 0) {
        current.unitPriceFallback.push(row.unitPrice);
      }
      grouped.set(key, current);
    }
    return [...grouped.values()].map(item => ({
      ...item,
      averagePrice: item.pricedQuantity ? item.spend / item.pricedQuantity : (item.unitPriceFallback.length ? item.unitPriceFallback.reduce((a,b)=>a+b,0) / item.unitPriceFallback.length : null)
    })).sort((a,b) => b.quantity-a.quantity || b.spend-a.spend).slice(0, 5);
  };
  const topOverall = aggregateTopPurchases(personRows);
  const topPeriod = aggregateTopPurchases(filteredRows);
  const periodLabel = month === 'all' ? 'All time' : new Date(`${month}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  // Month-over-month chart is always based on all captured orders, independent of the table's period filter.
  // Each order contributes its total exactly once.
  const monthlySpend = Object.values(personOrders.reduce((acc, order) => {
    const date = getOrderDate(order);
    const key = date?.slice(0, 7);
    if (!key) return acc;
    acc[key] ||= { month: key, spend: 0, orders: 0 };
    acc[key].spend += Number(order.orderTotal || 0);
    acc[key].orders += 1;
    return acc;
  }, {})).sort((a, b) => a.month.localeCompare(b.month)).map((entry, index, all) => {
    const previous = index > 0 ? all[index - 1].spend : null;
    return { ...entry, label: new Date(`${entry.month}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }), previous, changePct: previous && previous !== 0 ? ((entry.spend - previous) / previous) * 100 : null };
  });
  // Order totals are counted once per order; item amounts are used only for category analysis.
  const total = filteredOrders.reduce((s, o) => s + Number(o.orderTotal || 0), 0);
  const needsReview = filteredRows.filter(r => r.needsReview).length;

  function persist(next) { setOrders(next); localStorage.setItem(KEY, JSON.stringify(next)); }
  async function importFile(event) {
    const file = event.target.files?.[0]; if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.orders)) throw new Error('This does not look like an Amazon capture JSON file.');
      const owner = importPerson.trim();
      if (!owner) throw new Error('Enter the person’s name before importing this file.');
      const nextPeople = savePerson(owner); setPeople(nextPeople);
      const byId = new Map(orders.map((order, index) => [`${order.owner || 'Unassigned'}::${order.orderId || `legacy-${index}`}`, order]));
      let added = 0;
      let refreshed = 0;
      for (const incomingOrder of data.orders) {
        const orderId = incomingOrder.orderId || `unidentified-${added}`;
        const key = `${owner}::${orderId}`;
        const legacyKey = `Unassigned::${orderId}`;
        const existingOrder = byId.get(key) || byId.get(legacyKey);
        if (!existingOrder) {
          byId.set(key, normalizeOrderDate({ ...incomingOrder, owner }));
          added++;
          continue;
        }
        const oldProducts = Array.isArray(existingOrder.products) ? existingOrder.products : [];
        const incomingProducts = Array.isArray(incomingOrder.products) ? incomingOrder.products : [];
        const oldItems = new Map(oldProducts.map((item, index) => [item.itemId || item.url || item.title || String(index), item]));
        const matchedItemKeys = new Set();
        const mergedItems = incomingProducts.map((item, index) => {
          const itemKey = item.itemId || item.url || item.title || String(index);
          const old = oldItems.get(itemKey) || {};
          matchedItemKeys.add(itemKey);
          return { ...mergeCapturedFields(old, item),
            unitPrice: item.unitPrice ?? old.unitPrice ?? null,
            lineTotal: item.lineTotal ?? old.lineTotal ?? old.itemAmount ?? null,
            category: item.category && item.category !== 'Other' ? item.category : (old.category || item.category || 'Other')
          };
        });
        // Keep previously captured products that this import did not extract.
        for (const [itemKey, oldItem] of oldItems) {
          if (!matchedItemKeys.has(itemKey)) mergedItems.push(oldItem);
        }
        byId.delete(legacyKey);
        byId.set(key, normalizeOrderDate({
          ...mergeCapturedFields(existingOrder, incomingOrder),
          owner,
          products: mergedItems
        }));
        refreshed++;
      }
      persist([...byId.values()]);
      setNotice(`Added ${added} new order(s) and refreshed ${refreshed} existing order(s).`);
    } catch (e) { setNotice(e.message || 'Could not import file.'); }
    event.target.value = '';
  }
  function updateCategory(id, category) {
    const next = orders.map(o => ({ ...o, products: (o.products || []).map((p, i) => `${o.orderId || o.orderDateText}-${p.itemId || i}-${p.title}` === id ? { ...p, category } : p) }));
    persist(next);
  }
  function clearAll() { if (confirm('Delete all locally stored imported orders?')) { persist([]); setNotice('Local purchase data cleared.'); } }

  if (platform === 'overview') return <main className="shell"><PlatformTabs active={platform} onChange={setPlatform}/><OverviewDashboard/></main>;
  if (platform === 'swiggy') return <main className="shell"><PlatformTabs active={platform} onChange={setPlatform}/><SwiggyDashboard/></main>;
  if (platform === 'blinkit') return <main className="shell"><PlatformTabs active={platform} onChange={setPlatform}/><BlinkitDashboard/></main>;
  if (platform === 'firstclub') return <main className="shell"><PlatformTabs active={platform} onChange={setPlatform}/><FirstClubDashboard/></main>;

  return <main className="shell">
    <PlatformTabs active={platform} onChange={setPlatform}/>
    <header><div><p className="eyebrow">YOUR ONLINE PURCHASES, IN ONE PLACE</p><h1 className="brand-title">buytrail</h1><p className="muted">Every purchase leaves a trail.</p></div><div className="import-stack"><label className="person-entry">Person for this import<input list="buytrail-people" value={importPerson} onChange={e=>setImportPerson(e.target.value)} placeholder="Enter a name"/><datalist id="buytrail-people">{people.map(name=><option key={name} value={name}/>)}</datalist></label><label className="import"><input type="file" accept="application/json,.json" onChange={importFile}/><span>＋ Import Amazon JSON</span></label></div></header>
    <p className="notice">{notice}</p>
    <section className="toolbar"><label>Person <select value={selectedPerson} onChange={e=>setSelectedPerson(e.target.value)}><option value="all">Everyone</option>{[...new Set([...people, ...orders.map(o=>o.owner || 'Unassigned')])].map(name=><option key={name} value={name}>{name}</option>)}</select></label><label>Period <select value={month} onChange={e=>setMonth(e.target.value)}><option value="all">All time</option>{availableMonths.map(m=><option key={m} value={m}>{new Date(`${m}-01T12:00:00`).toLocaleDateString('en-IN',{month:'long',year:'numeric'})}</option>)}</select></label><button className="quiet" onClick={clearAll}>Clear local data</button></section>
    <section className="stats"><article><span>Net spend captured</span><strong>{money(total)}</strong><small>Sum of unique captured order totals</small></article><article><span>Orders imported</span><strong>{filteredOrders.length}</strong><small>Unique Amazon order IDs</small></article><article><span>Needs review</span><strong>{needsReview}</strong><small>Items without confirmed line prices</small></article></section>
    <section className="panel"><div className="panel-head"><div><h2>Month-over-month spend</h2><p className="muted">Monthly order totals across all captured months. Each order is counted once.</p></div></div>{monthlySpend.length ? <div className="chart"><ResponsiveContainer width="100%" height="270"><BarChart data={monthlySpend} margin={{top:10,right:15,left:8,bottom:5}}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="label" tick={{fontSize:11}}/><YAxis tick={{fontSize:11}} tickFormatter={v => `₹${Math.round(v / 1000)}k`}/><Tooltip labelFormatter={(label) => `Month: ${label}`} formatter={(value, name, item) => [money(value), `Spend · ${item.payload.orders} orders`]}/><Bar dataKey="spend" name="Monthly spend" fill="#315fba" radius={[6,6,0,0]}/></BarChart></ResponsiveContainer></div> : <div className="empty">Monthly spend will appear once orders with dates are imported.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Spending by category</h2><p className="muted">Item-level spend grouped by category · {periodLabel}. Uses captured line totals.</p></div></div>{categoryData.length ? <div className="chart"><ResponsiveContainer width="100%" height="270"><BarChart data={categoryData} margin={{top:10,right:15,left:8,bottom:5}}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="category" tick={{fontSize:11}}/><YAxis tick={{fontSize:11}} tickFormatter={v=>`₹${Math.round(v/1000)}k`}/><Tooltip formatter={v=>money(v)}/><Bar dataKey="amount" name="Category spend" fill="#20836d" radius={[6,6,0,0]}/></BarChart></ResponsiveContainer></div> : <div className="empty">No item-level prices available for this period. Import a capture, then review the extracted items below.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Top purchases</h2><p className="muted">Ranked by total units purchased. Repeat buys of the same ASIN are combined.</p></div></div><div className="top-grid"><div><h3>Overall · Top 5</h3><TopPurchasesTable items={topOverall}/></div><div><h3>{periodLabel} · Top 5</h3><TopPurchasesTable items={topPeriod}/></div></div><p className="footnote">Average price is based on captured line totals ÷ quantity where available; otherwise it uses the captured unit price. Missing prices are left blank.</p></section>
    <section className="panel"><div className="panel-head"><div><h2>Imported items</h2><p className="muted">Only purchased products with a valid Amazon ASIN are shown. Order fees and summary rows are excluded.</p></div><span className="count">{filteredRows.length} rows</span></div>{filteredRows.length ? <div className="table-wrap"><table><thead><tr><th>Purchase</th><th>Date</th><th>Qty</th><th>Unit price</th><th>Line total</th><th>Category</th><th>Review</th></tr></thead><tbody>{filteredRows.map(r=><tr key={r.id}><td className="product">{r.title || 'Unnamed item'}<small>Order {r.orderId || 'ID unavailable'}</small></td><td>{r.date || r.status || 'Unknown'}</td><td>{r.quantity}</td><td>{r.unitPrice != null ? money(r.unitPrice) : '—'}</td><td>{r.amount ? money(r.amount) : '—'}</td><td><select value={r.category} onChange={e=>updateCategory(r.id,e.target.value)}>{categories.map(c=><option key={c}>{c}</option>)}</select></td><td>{r.needsReview ? <span className="review">Check price</span> : <span className="ok">Confirmed</span>}</td></tr>)}</tbody></table></div> : <div className="empty">Your imported products will appear here.</div>}</section>
    <footer>Person names and expense ownership are stored only in this browser's local storage. Data stays in this browser's local storage. Export/backup and refund reconciliation are planned for a later iteration.</footer>
  </main>;
}
function PlatformTabs({ active, onChange }) {
  return <nav className="platform-tabs" aria-label="Shopping platforms"><button className={active === 'overview' ? 'active' : ''} onClick={() => onChange('overview')}>Overview</button><button className={active === 'amazon' ? 'active' : ''} onClick={() => onChange('amazon')}>Amazon</button><button className={active === 'swiggy' ? 'active' : ''} onClick={() => onChange('swiggy')}>Swiggy</button><button className={active === 'blinkit' ? 'active' : ''} onClick={() => onChange('blinkit')}>Blinkit</button><button className={active === 'firstclub' ? 'active' : ''} onClick={() => onChange('firstclub')}>FirstClub</button></nav>;
}

function TopPurchasesTable({ items }) {
  if (!items.length) return <div className="empty compact">No purchase data for this period.</div>;
  return <div className="table-wrap top-table"><table><thead><tr><th>Product</th><th>Qty</th><th>Avg. price</th><th>Total spend</th></tr></thead><tbody>{items.map(item=><tr key={item.key}><td className="product">{item.title}</td><td>{item.quantity}</td><td>{item.averagePrice != null ? money(item.averagePrice) : '—'}</td><td>{item.spend ? money(item.spend) : '—'}</td></tr>)}</tbody></table></div>;
}

function parseDate(value) {
  if (!value) return '';
  const s = String(value).trim();
  // Amazon's printable summary uses dates such as "28 November 2026".
  // Parse these explicitly so browser locale/time-zone rules cannot shift a day.
  const textMatch = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (textMatch) {
    const months = { january: '01', february: '02', march: '03', april: '04', may: '05', june: '06', july: '07', august: '08', september: '09', october: '10', november: '11', december: '12' };
    const month = months[textMatch[2].toLowerCase()];
    if (!month) return '';
    const day = String(Number(textMatch[1])).padStart(2, '0');
    const year = textMatch[3];
    const candidate = `${year}-${month}-${day}`;
    const check = new Date(`${candidate}T12:00:00Z`);
    return check.getUTCFullYear() === Number(year) && check.getUTCMonth() + 1 === Number(month) && check.getUTCDate() === Number(day) ? candidate : '';
  }
  // Preserve the calendar date of ISO values rather than converting through UTC.
  const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function getOrderDate(order) { return parseDate(order?.orderDateText) || parseDate(order?.orderDate) || ''; }
function normalizeOrderDate(order) { return { ...order, orderDate: getOrderDate(order) }; }

createRoot(document.getElementById('root')).render(<App/>);

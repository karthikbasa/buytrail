import React, { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

const KEY = 'expense-tracker-swiggy-v1';
const PEOPLE_KEY = 'buytrail-household-people-v1';
const readPeople = () => { try { const value = JSON.parse(localStorage.getItem(PEOPLE_KEY) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } };
const savePerson = (name) => { const clean = String(name || '').trim(); if (!clean) return readPeople(); const next = [...new Set([...readPeople(), clean])]; localStorage.setItem(PEOPLE_KEY, JSON.stringify(next)); return next; };
const money = (n) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(n) || 0);
const amount = (v) => {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const parsed = Number(String(v).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
};
const parseDate = (value) => {
  if (!value) return '';
  const s = String(value).trim();
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const getDate = (order) => parseDate(order.order_time || order.orderDate || order.date);
const readSaved = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
};

export default function SwiggyDashboard() {
  const [orders, setOrders] = useState(readSaved);
  const [month, setMonth] = useState('all');
  const [notice, setNotice] = useState('Import swiggy_orders.json from your local Swiggy sync to get started.');
  const [people, setPeople] = useState(readPeople);
  const [importPerson, setImportPerson] = useState('');
  const [selectedPerson, setSelectedPerson] = useState('all');

  const personOrders = selectedPerson === 'all' ? orders : orders.filter(o => (o.owner || 'Unassigned') === selectedPerson);
  const availableMonths = [...new Set(personOrders.map(getDate).filter(Boolean).map(d => d.slice(0, 7)))].sort().reverse();
  const filteredOrders = month === 'all' ? personOrders : personOrders.filter(o => getDate(o).startsWith(month));
  const rows = filteredOrders.flatMap(order => (Array.isArray(order.items) ? order.items : []).map((item, index) => ({
    id: `${order.order_id || order.orderId || getDate(order)}-${index}`,
    date: getDate(order),
    orderId: order.order_id || order.orderId || 'Unavailable',
    restaurant: order.restaurant || order.restaurant_name || 'Unknown restaurant',
    area: order.area || order.restaurant_locality || '',
    name: item.name || item.item_name || 'Unnamed item',
    category: item.category || item.sub_category || 'Uncategorised',
    quantity: Math.max(1, amount(item.quantity) || 1),
    unitPrice: item.unit_price == null ? null : amount(item.unit_price),
    itemTotal: item.total == null ? null : amount(item.total)
  })));
  const total = filteredOrders.reduce((sum, order) => sum + amount(order.total ?? order.order_total ?? order.net_total), 0);
  const categoryData = Object.entries(rows.reduce((acc, row) => {
    if (row.itemTotal != null) acc[row.category] = (acc[row.category] || 0) + row.itemTotal;
    return acc;
  }, {})).map(([category, spend]) => ({ category, spend })).sort((a, b) => b.spend - a.spend);
  const restaurantData = Object.entries(filteredOrders.reduce((acc, order) => {
    const name = order.restaurant || order.restaurant_name || 'Unknown restaurant';
    acc[name] = (acc[name] || 0) + amount(order.total ?? order.order_total ?? order.net_total);
    return acc;
  }, {})).map(([restaurant, spend]) => ({ restaurant, spend })).sort((a, b) => b.spend - a.spend).slice(0, 5);
  const monthlySpend = Object.values(personOrders.reduce((acc, order) => {
    const date = getDate(order);
    if (!date) return acc;
    const key = date.slice(0, 7);
    acc[key] ||= { month: key, spend: 0, orders: 0 };
    acc[key].spend += amount(order.total ?? order.order_total ?? order.net_total);
    acc[key].orders += 1;
    return acc;
  }, {})).sort((a, b) => a.month.localeCompare(b.month)).map(row => ({
    ...row,
    label: new Date(`${row.month}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
  }));

  function persist(next) {
    setOrders(next);
    localStorage.setItem(KEY, JSON.stringify(next));
  }

  async function importFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const incoming = Array.isArray(data) ? data : data.orders;
      if (!Array.isArray(incoming)) throw new Error('Expected a Swiggy export containing an orders array.');
      const owner = importPerson.trim();
      if (!owner) throw new Error('Enter the person’s name before importing this file.');
      const nextPeople = savePerson(owner); setPeople(nextPeople);
      const byId = new Map(orders.map((order, index) => [`${order.owner || 'Unassigned'}::${String(order.order_id || order.orderId || `legacy-${index}`)}`, order]));
      let added = 0;
      let refreshed = 0;
      for (const order of incoming) {
        const id = String(order.order_id || order.orderId || '');
        if (!id) continue;
        const key = `${owner}::${id}`;
        const legacyKey = `Unassigned::${id}`;
        const existing = byId.get(key) || byId.get(legacyKey);
        if (existing) refreshed++;
        else added++;
        byId.delete(legacyKey);
        byId.set(key, { ...(existing || {}), ...order, owner });
      }
      persist([...byId.values()].sort((a, b) => getDate(b).localeCompare(getDate(a))));
      setNotice(`Added ${added} new order(s) and refreshed ${refreshed} existing order(s). Skipped ${incoming.length - added - refreshed} without an order ID.`);
    } catch (error) {
      setNotice(error.message || 'Could not import this Swiggy file.');
    }
    event.target.value = '';
  }

  function clearAll() {
    if (confirm('Delete all locally stored Swiggy orders?')) {
      persist([]);
      setNotice('Local Swiggy data cleared.');
    }
  }

  const periodLabel = month === 'all' ? 'All time' : new Date(`${month}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const feeTotal = filteredOrders.reduce((sum, order) => sum + amount(order.delivery_fee) + amount(order.packing_fee) + amount(order.taxes) + amount(order.convenience_fee), 0);

  return <div className="platform-content">
    <div className="platform-heading">
      <div><p className="eyebrow">SWIGGY · FOOD DELIVERY</p><h2>Food Delivery</h2><p className="muted">Restaurant orders, item spend and order-level totals.</p></div>
      <div className="import-stack"><label className="person-entry">Person for this import<input list="buytrail-swiggy-people" value={importPerson} onChange={e=>setImportPerson(e.target.value)} placeholder="Enter a name"/><datalist id="buytrail-swiggy-people">{people.map(name=><option key={name} value={name}/>)}</datalist></label><label className="import"><input type="file" accept="application/json,.json" onChange={importFile}/><span>＋ Import Swiggy JSON</span></label></div>
    </div>
    <p className="notice">{notice}</p>
    <section className="toolbar"><label>Person <select value={selectedPerson} onChange={e=>setSelectedPerson(e.target.value)}><option value="all">Everyone</option>{[...new Set([...people, ...orders.map(o=>o.owner || 'Unassigned')])].map(name=><option key={name} value={name}>{name}</option>)}</select></label><label>Period <select value={month} onChange={e => setMonth(e.target.value)}><option value="all">All time</option>{availableMonths.map(m => <option key={m} value={m}>{new Date(`${m}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</option>)}</select></label><button className="quiet" onClick={clearAll}>Clear Swiggy data</button></section>
    <section className="stats">
      <article><span>Net spend captured</span><strong>{money(total)}</strong><small>Sum of unique Swiggy order totals</small></article>
      <article><span>Orders imported</span><strong>{filteredOrders.length}</strong><small>Unique Swiggy order IDs</small></article>
      <article><span>Item rows</span><strong>{rows.length}</strong><small>Captured food items in this period</small></article>
    </section>
    <section className="panel"><div className="panel-head"><div><h2>Month-over-month spend</h2><p className="muted">Order totals counted once, independent of the period filter.</p></div></div>{monthlySpend.length ? <div className="chart"><ResponsiveContainer width="100%" height="270"><BarChart data={monthlySpend} margin={{ top: 10, right: 15, left: 8, bottom: 5 }}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="label" tick={{ fontSize: 11 }}/><YAxis tick={{ fontSize: 11 }} tickFormatter={v => `₹${Math.round(v / 1000)}k`}/><Tooltip formatter={(value, name, item) => [money(value), `Spend · ${item.payload.orders} orders`]}/><Bar dataKey="spend" name="Monthly spend" fill="#315fba" radius={[6, 6, 0, 0]}/></BarChart></ResponsiveContainer></div> : <div className="empty">Monthly Swiggy spend will appear after importing orders.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Food spend by category</h2><p className="muted">Captured item totals · {periodLabel}. Missing item prices are not estimated.</p></div></div>{categoryData.length ? <div className="chart"><ResponsiveContainer width="100%" height="270"><BarChart data={categoryData} margin={{ top: 10, right: 15, left: 8, bottom: 5 }}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="category" tick={{ fontSize: 11 }}/><YAxis tick={{ fontSize: 11 }} tickFormatter={v => `₹${Math.round(v / 1000)}k`}/><Tooltip formatter={v => money(v)}/><Bar dataKey="spend" name="Item spend" fill="#20836d" radius={[6, 6, 0, 0]}/></BarChart></ResponsiveContainer></div> : <div className="empty">No item-level prices are available for this period.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Top restaurants</h2><p className="muted">Ranked by order total · {periodLabel}.</p></div></div>{restaurantData.length ? <div className="table-wrap"><table><thead><tr><th>Restaurant</th><th>Order spend</th></tr></thead><tbody>{restaurantData.map(r => <tr key={r.restaurant}><td className="product">{r.restaurant}</td><td>{money(r.spend)}</td></tr>)}</tbody></table></div> : <div className="empty">Restaurant spend will appear after importing orders.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Food orders</h2><p className="muted">Order-level totals are authoritative. Fee components are shown for reference only and are never added again to spend.</p></div><span className="count">{filteredOrders.length} orders</span></div>{filteredOrders.length ? <div className="table-wrap"><table><thead><tr><th>Date</th><th>Restaurant</th><th>Items</th><th>Food</th><th>Fees & taxes</th><th>Discount</th><th>Order total</th></tr></thead><tbody>{filteredOrders.map((order, index) => {
      const orderItems = Array.isArray(order.items) ? order.items : [];
      const id = order.order_id || order.orderId || `order-${index}`;
      const feeParts = [amount(order.delivery_fee), amount(order.packing_fee), amount(order.taxes), amount(order.convenience_fee)];
      const feeSum = feeParts.reduce((a, b) => a + b, 0);
      return <tr key={id}><td>{getDate(order) || 'Unknown'}</td><td className="product">{order.restaurant || order.restaurant_name || 'Unknown restaurant'}<small>{order.area || order.city || ''}</small></td><td>{orderItems.reduce((sum, item) => sum + (amount(item.quantity) || 1), 0)}</td><td>{money(order.food)}</td><td>{feeSum ? money(feeSum) : '—'}</td><td>{amount(order.discount) ? money(order.discount) : '—'}</td><td><strong>{money(order.total ?? order.order_total ?? order.net_total)}</strong></td></tr>;
    })}</tbody></table></div> : <div className="empty">Your Swiggy food orders will appear here.</div>}</section>
    <section className="panel"><div className="panel-head"><div><h2>Imported food items</h2><p className="muted">Item-level detail from the Swiggy export.</p></div><span className="count">{rows.length} rows</span></div>{rows.length ? <div className="table-wrap"><table><thead><tr><th>Item</th><th>Restaurant</th><th>Date</th><th>Qty</th><th>Unit price</th><th>Item total</th><th>Category</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><td className="product">{row.name}<small>Order {row.orderId}</small></td><td>{row.restaurant}</td><td>{row.date || 'Unknown'}</td><td>{row.quantity}</td><td>{row.unitPrice == null ? '—' : money(row.unitPrice)}</td><td>{row.itemTotal == null ? '—' : money(row.itemTotal)}</td><td>{row.category}</td></tr>)}</tbody></table></div> : <div className="empty">Item details will appear after importing a Swiggy export.</div>}</section>
    <p className="swiggy-footnote">Swiggy data and household ownership are stored in this browser's local storage. Instamart is not included in this food-delivery importer.</p>
  </div>;
}

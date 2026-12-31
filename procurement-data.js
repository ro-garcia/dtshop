(function (host) {
  'use strict';
  const MAX = 100000000000;
  function integer(value) {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || Math.abs(n) > MAX) throw Error('El importe supera el límite permitido.');
    return n;
  }
  function amount(value, optional = false) {
    const text = String(value ?? '').trim();
    if (optional && !text) return null;
    if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw Error('Usa importes positivos con hasta dos decimales.');
    const [whole, decimal = ''] = text.split('.');
    return integer(Number(whole) * 100 + Number(decimal.padEnd(2, '0')));
  }
  function estimate(body) {
    let total = 0, cost = 0, reserve = 0, incomplete = false;
    for (const line of body.lines || []) {
      const qty = Number(line.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 10000) throw Error('La cantidad debe estar entre 1 y 10,000.');
      if (line.price_cents == null) incomplete = true;
      total = integer(total + integer(line.price_cents ?? 0) * qty);
      for (const key of ['buy_cents', 'freight_cents', 'other_cents']) {
        if (line[key] == null) incomplete = true;
        cost = integer(cost + integer(line[key] ?? 0) * qty);
      }
      reserve = integer(reserve + integer(line.buffer_cents ?? 0) * qty);
    }
    const deposit = integer(body.deposit_value || 0);
    if (deposit < 0 || body.deposit_type === 'percent' && deposit > 10000) throw Error('El porcentaje del anticipo debe estar entre 0 y 100.');
    const advance = body.deposit_type === 'amount' ? deposit : Math.round(total * deposit / 10000);
    if (advance > total && !incomplete) throw Error('El anticipo excede el precio propuesto.');
    const margin = total - cost, conservative = margin - reserve;
    return { total, cost, reserve, advance, margin, conservative, incomplete,
      percent: total ? conservative * 100 / total : null, funding: Math.max(0, cost + reserve - advance) };
  }
  function distribute(total, rows) {
    integer(total);
    if (total < 0 || !rows.length || rows.some(r => !Number.isSafeInteger(r.weight) || r.weight < 0)) throw Error('Base de reparto inválida.');
    const base = rows.reduce((s, r) => s + BigInt(r.weight), 0n);
    if (!base) throw Error('Se necesita una base positiva para repartir.');
    const parts = rows.map(r => ({ id: r.id, amount: Number(BigInt(total) * BigInt(r.weight) / base), remainder: BigInt(total) * BigInt(r.weight) % base }));
    parts.sort((a, b) => a.remainder === b.remainder ? String(a.id).localeCompare(String(b.id)) : a.remainder > b.remainder ? -1 : 1);
    let left = total - parts.reduce((s, p) => s + p.amount, 0);
    for (const part of parts) if (left-- > 0) part.amount++;
    return parts.map(({ id, amount }) => ({ id, amount }));
  }
  function purchaseCosts(snapshot) {
    const costs = new Map();
    for (const p of snapshot.purchases) {
      const lines = snapshot.lines.filter(l => l.purchase_id === p.id);
      const total = lines.reduce((s, l) => s + Number(l.cost_cents), 0);
      const payments = snapshot.payments.filter(x => x.purchase_id === p.id);
      const paid = payments.reduce((s, x) => s + Number(x.invoice_cents), 0);
      const actual = payments.reduce((s, x) => s + Number(x.gtq_cents), 0);
      const gtq = integer(actual + Math.round((total - paid) * Number(p.exchange_rate)));
      for (const part of distribute(gtq, lines.map(l => ({ id: l.id, weight: Number(l.cost_cents) })))) costs.set(part.id, { amount: part.amount, pendingExchange: paid < total && p.currency !== 'GTQ' });
    }
    return costs;
  }
  function quoteCosts(snapshot, quote) {
    const costs = purchaseCosts(snapshot), lines = snapshot.lines.filter(l => l.quote_id === quote.id);
    let total = 0, incomplete = false;
    for (const line of quote.body.lines) {
      if (lines.filter(l => l.quote_line_id === line.id).reduce((s, l) => s + Number(l.qty), 0) < Number(line.qty)) incomplete = true;
      // Other costs remain estimates until an explicit invoice includes them in the purchase cost.
      if (line.other_cents == null || Number(line.other_cents) > 0) incomplete = true;
    }
    for (const l of lines) {
      total += costs.get(l.id)?.amount || 0;
      if (costs.get(l.id)?.pendingExchange) incomplete = true;
      const packed = snapshot.contents.filter(c => c.line_id === l.id);
      if (packed.reduce((s, c) => s + Number(c.qty), 0) < Number(l.qty)) incomplete = true;
      for (const id of new Set(packed.map(c => snapshot.packages.find(p => p.id === c.package_id)?.import_id))) {
        const im = snapshot.imports.find(i => i.id === id);
        const allocation = snapshot.allocations.find(a => a.import_id === id && a.line_id === l.id);
        if (!im || im.freight_cents == null || !allocation) incomplete = true;
        else total += Number(allocation.amount_cents);
      }
    }
    return { total: integer(total), incomplete, margin: integer(Number(quote.financial?.total || 0) - total) };
  }
  function pendingImportPurchases(snapshot) {
    const assigned = new Map();
    for (const c of snapshot.contents) assigned.set(c.line_id, (assigned.get(c.line_id) || 0) + Number(c.qty));
    const grouped = new Map();
    for (const line of snapshot.lines) {
      if (!grouped.has(line.purchase_id)) grouped.set(line.purchase_id, []);
      grouped.get(line.purchase_id).push({ ...line, assignedQty: assigned.get(line.id) || 0, remainingQty: Math.max(0, Number(line.qty) - (assigned.get(line.id) || 0)) });
    }
    return snapshot.purchases.map(purchase => {
      const lines = grouped.get(purchase.id) || [];
      return { purchase, lines: lines.filter(l => l.remainingQty > 0), totalQty: lines.reduce((s, l) => s + Number(l.qty), 0),
        assignedQty: lines.reduce((s, l) => s + l.assignedQty, 0), remainingQty: lines.reduce((s, l) => s + l.remainingQty, 0) };
    }).filter(p => p.remainingQty > 0);
  }
  function importProgress(packages) {
    const counts = { purchased: 0, miami: 0, transit: 0, guatemala: 0 };
    for (const p of packages) {
      if (!Object.hasOwn(counts, p.state)) throw Error('El estado de un paquete no es válido. Actualiza las importaciones.');
      counts[p.state]++;
    }
    const active = Object.keys(counts).filter(k => counts[k] > 0);
    return { state: active.length === 0 ? 'empty' : active.length === 1 ? active[0] : 'mixed', counts, total: packages.length };
  }
  function importStateMatches(progress, filter) {
    if (filter === 'all') return true;
    if (filter === 'empty' || filter === 'mixed') return progress.state === filter;
    return Object.hasOwn(progress.counts, filter) && progress.counts[filter] > 0;
  }
  const api = Object.freeze({ integer, amount, estimate, distribute, purchaseCosts, quoteCosts, pendingImportPurchases, importProgress, importStateMatches });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else host.ProcurementData = api;
})(typeof window === 'object' ? window : globalThis);

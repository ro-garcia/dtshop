(function (host) {
  'use strict';
  const D = typeof module === 'object' && module.exports ? require('./procurement-data.js') : host.ProcurementData;
  const sum = (rows, fn) => rows.reduce((s, x) => {
    const n = s + Number(fn(x)); if (!Number.isSafeInteger(n)) throw Error('Un total supera la precisión monetaria permitida.'); return n;
  }, 0);
  const group = (rows, key) => { const m = new Map(); for (const x of rows) { if (!m.has(x[key])) m.set(x[key], []); m.get(x[key]).push(x); } return m; };
  function report(s, options = {}) {
    const from = options.from || '', to = options.to || '', filtered = Boolean(from || to);
    const validDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
    if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to) || from > s.today || to > s.today) throw Error('Revisa el rango de fechas de compra.');
    const purchases = s.purchases.filter(p => (!from || p.business_date >= from) && (!to || p.business_date <= to));
    const purchaseIds = new Set(purchases.map(p => p.id)), lines = s.lines.filter(l => purchaseIds.has(l.purchase_id));
    const lineIds = new Set(lines.map(l => l.id)), byQuote = group(s.lines, 'quote_id'), contents = group(s.contents, 'line_id');
    const packages = new Map(s.packages.map(p => [p.id, p])), imports = new Map(s.imports.map(i => [i.id, i]));
    const allocations = group(s.allocations, 'line_id'), purchaseCosts = D.purchaseCosts(s);
    const freightByLine = new Map();
    for (const l of s.lines) freightByLine.set(l.id, sum((allocations.get(l.id) || []).filter(a => imports.get(a.import_id)?.freight_cents != null), a => a.amount_cents));
    const costOf = l => (purchaseCosts.get(l.id)?.amount || 0) + (freightByLine.get(l.id) || 0);
    const packageRows = s.packages.map(p => {
      const selected = s.contents.filter(c => c.package_id === p.id && (!filtered || lineIds.has(c.line_id)));
      return { ...p, units: sum(selected, c => c.qty), lines: selected.map(c => ({ ...s.lines.find(l => l.id === c.line_id), packageQty: Number(c.qty) })) };
    }).filter(p => !filtered || p.units > 0);
    const importIds = new Set(packageRows.map(p => p.import_id));
    const selectedImports = s.imports.filter(i => !filtered || importIds.has(i.id));
    const packageStates = Object.fromEntries(['purchased', 'miami', 'transit', 'guatemala'].map(k => [k, { packages: 0, units: 0 }]));
    for (const p of packageRows) { packageStates[p.state].packages++; packageStates[p.state].units += p.units; }
    const selectedQuotes = s.quotes.filter(q => !filtered || (byQuote.get(q.id) || []).some(l => lineIds.has(l.id)));
    const quoteStates = {}, quoteRows = [];
    let sales = 0, directCollected = 0, courierCollected = 0, due = 0, refundPending = 0, deliveredMargin = 0, projectedMargin = 0, deliveredCount = 0, projectedCount = 0, unknownCount = 0, deliveredUnknownCount = 0;
    for (const q of selectedQuotes) {
      const allLines = byQuote.get(q.id) || [], selectedLines = allLines.filter(l => !filtered || lineIds.has(l.id));
      const expectedQty = sum(q.body.lines, l => l.qty), boughtQty = sum(allLines, l => l.qty), finishedQty = sum(allLines, l => l.finished_qty);
      let stage = q.state;
      if (q.state === 'confirmed') {
        if (finishedQty >= expectedQty) stage = 'delivered';
        else if (finishedQty > 0) stage = 'partial_delivery';
        else if (!boughtQty) stage = 'pending_purchase';
        else if (boughtQty < expectedQty) stage = 'partial_purchase';
        else {
          const locations = new Set();
          for (const l of allLines) {
            const packed = contents.get(l.id) || [];
            if (sum(packed, c => c.qty) < Number(l.qty)) locations.add('purchased');
            for (const c of packed) locations.add(packages.get(c.package_id)?.state || 'purchased');
          }
          stage = ['purchased', 'miami', 'transit', 'guatemala'].find(k => locations.has(k)) || 'purchased';
        }
      }
      quoteStates[stage] = (quoteStates[stage] || 0) + 1;
      if (!q.financial) continue;
      const f = q.financial, netDirect = Number(f.collected) - Number(f.refunded), grossCourier = Number(f.total) - Number(f.due) - netDirect;
      if (grossCourier < 0) throw Error('El estado financiero del encargo no cuadra. Actualiza las estadísticas.');
      const weights = [];
      for (const l of q.body.lines) {
        const bought = allLines.filter(x => x.quote_line_id === l.id);
        for (const x of bought) weights.push({ id: x.id, weight: Number(l.price_cents) * Number(x.qty) });
        const missing = Number(l.qty) - sum(bought, x => x.qty);
        if (missing > 0) weights.push({ id: 'pending:' + l.id, weight: Number(l.price_cents) * missing });
      }
      const portion = total => !filtered ? Number(total) : sum(D.distribute(Number(total), weights).filter(p => lineIds.has(p.id)), p => p.amount);
      const rowDue = portion(f.due), rowDirect = portion(netDirect), rowCourier = portion(grossCourier), rowSales = rowDue + rowDirect + rowCourier;
      directCollected += rowDirect; courierCollected += rowCourier;
      if (q.state === 'confirmed') { sales += rowSales; due += rowDue; }
      if (q.state === 'cancelled') refundPending += rowDirect;
      let incomplete = q.body.lines.some(l => l.other_cents == null || Number(l.other_cents) > 0 || sum(allLines.filter(x => x.quote_line_id === l.id), x => x.qty) < Number(l.qty));
      for (const l of allLines) {
        if (purchaseCosts.get(l.id)?.pendingExchange) incomplete = true;
        const packed = contents.get(l.id) || [];
        if (sum(packed, c => c.qty) < Number(l.qty)) incomplete = true;
        for (const id of new Set(packed.map(c => packages.get(c.package_id)?.import_id))) {
          if (imports.get(id)?.freight_cents == null || !(allocations.get(l.id) || []).some(a => a.import_id === id)) incomplete = true;
        }
      }
      const cost = sum(selectedLines, costOf), margin = !incomplete && q.state === 'confirmed' ? rowSales - cost : null;
      const delivered = q.state === 'confirmed' && stage === 'delivered';
      if (q.state === 'confirmed') {
        if (incomplete) { unknownCount++; if (delivered) deliveredUnknownCount++; }
        else if (delivered) { deliveredMargin += margin; deliveredCount++; }
        else { projectedMargin += margin; projectedCount++; }
      }
      quoteRows.push({ id: q.id, reference: q.reference, customer: q.body.customer, stage, sales: q.state === 'confirmed' ? rowSales : 0, collected: rowDirect + rowCourier, due: rowDue,
        cost, margin, incomplete, delivered, selectedQty: filtered ? sum(selectedLines, l => l.qty) : expectedQty, totalQty: expectedQty, prorated: filtered && sum(selectedLines, l => l.qty) < expectedQty });
    }
    const goods = sum(lines, l => purchaseCosts.get(l.id)?.amount || 0), freight = sum(lines, l => freightByLine.get(l.id) || 0);
    let freightPaid = 0;
    for (const i of selectedImports) {
      const amount = sum(s.payments.filter(p => p.import_id === i.id), p => p.gtq_cents);
      if (!amount) continue;
      if (!filtered) freightPaid += amount;
      else freightPaid += sum(D.distribute(amount, s.allocations.filter(a => a.import_id === i.id).map(a => ({ id: a.line_id, weight: Number(a.amount_cents) }))).filter(p => lineIds.has(p.id)), p => p.amount);
    }
    const goodsPaid = sum(s.payments.filter(p => purchaseIds.has(p.purchase_id)), p => p.gtq_cents);
    const pendingPurchases = D.pendingImportPurchases(s).filter(p => purchaseIds.has(p.purchase.id));
    const overdue = selectedImports.filter(i => i.expected_on && i.expected_on < s.today && (!packageRows.some(p => p.import_id === i.id) || packageRows.some(p => p.import_id === i.id && p.state !== 'guatemala')));
    const totals = { goods, freight, investment: goods + freight, goodsPaid, freightPaid, paid: goodsPaid + freightPaid, goodsDue: goods - goodsPaid, freightDue: freight - freightPaid,
      sales, directCollected, courierCollected, collected: directCollected + courierCollected, due, refundPending, deliveredMargin, projectedMargin, deliveredCount, projectedCount, unknownCount, deliveredUnknownCount,
      ownInventoryCost: sum(lines.filter(l => !l.quote_id), costOf), estimatedExchangePurchases: purchases.filter(p => p.currency === 'USD' && s.lines.some(l => l.purchase_id === p.id && purchaseCosts.get(l.id)?.pendingExchange)).length,
      pendingFreight: selectedImports.filter(i => i.freight_cents == null).length, pendingPurchases: pendingPurchases.length, unassignedUnits: sum(pendingPurchases, p => p.remainingQty),
      packagesInTransit: packageStates.transit.packages, packages: packageRows.length, imports: selectedImports.length, overdueImports: overdue.length,
      pendingRequests: s.requests.filter(r => r.status === 'pending' && (!filtered || purchaseIds.has(r.payload?.purchase_id) || importIds.has(r.payload?.import_id) || selectedQuotes.some(q => q.id === r.payload?.quote_id || q.sale_id && q.sale_id === r.payload?.sale_id))).length };
    for (const value of Object.values(totals)) if (!Number.isSafeInteger(value)) throw Error('Un total de estadísticas supera el rango permitido.');
    return { totals, purchases, lines, imports: selectedImports, packages: packageRows, packageStates, quoteStates, quotes: quoteRows, filtered, from, to, today: s.today };
  }
  function business(s, options = {}) {
    const r = report(s, options), costs = D.purchaseCosts(s);
    const quoteById = new Map(s.quotes.map(q => [q.id, q]));
    const freight = id => sum(s.allocations.filter(a => a.line_id === id && s.imports.find(i => i.id === a.import_id)?.freight_cents != null), a => a.amount_cents);
    const lineCost = l => (costs.get(l.id)?.amount || 0) + freight(l.id);
    const months = new Map();
    let pendingDeliveryCost = 0;
    for (const p of r.purchases) {
      const month = p.business_date.slice(0, 7);
      if (!months.has(month)) months.set(month, { month, purchases: 0, goods: 0, freight: 0, investment: 0 });
      const m = months.get(month), lines = r.lines.filter(l => l.purchase_id === p.id);
      m.purchases++; m.goods += sum(lines, l => costs.get(l.id)?.amount || 0); m.freight += sum(lines, l => freight(l.id)); m.investment = m.goods + m.freight;
      for (const l of lines) if (quoteById.get(l.quote_id)?.state === 'confirmed') {
        pendingDeliveryCost += D.distribute(lineCost(l), [{ id: 'pending', weight: Number(l.qty) - Number(l.finished_qty) }, { id: 'finished', weight: Number(l.finished_qty) }]).find(x => x.id === 'pending').amount;
      }
    }
    const orders = r.quotes.filter(q => quoteById.get(q.id)?.state === 'confirmed').map(q => {
      const original = quoteById.get(q.id), selected = r.lines.filter(l => l.quote_id === q.id);
      let estimatedCost = 0, estimateIncomplete = false;
      for (const l of original.body.lines) {
        const qty = r.filtered ? sum(selected.filter(x => x.quote_line_id === l.id), x => x.qty) : Number(l.qty);
        if (!qty) continue;
        for (const k of ['buy_cents', 'freight_cents', 'other_cents']) {
          if (l[k] == null) estimateIncomplete = true;
          else estimatedCost += Number(l[k]) * qty;
        }
      }
      return { ...q, estimatedCost: estimateIncomplete ? null : estimatedCost, costDifference: !estimateIncomplete && !q.incomplete ? q.cost - estimatedCost : null, marginPercent: q.margin != null && q.sales > 0 ? q.margin * 100 / q.sales : null };
    });
    const collections = orders.filter(q => q.due > 0).sort((a, b) => Number(b.delivered) - Number(a.delivered) || b.due - a.due || a.id.localeCompare(b.id));
    const days = (from, to) => {
      const start = Date.parse(from), end = Date.parse(to);
      return Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.floor((end - start) / 86400000) : null;
    };
    const packages = r.packages.map(p => {
      const im = r.imports.find(i => i.id === p.import_id);
      const created = (s.events || []).filter(e => e.entity_id === p.id && e.action === 'add_package').sort((a, b) => a.business_date.localeCompare(b.business_date))[0];
      return { ...p, reference: im.reference, carrier: im.carrier, mode: im.mode, expected: im.expected_on,
        daysInStage: days(p.event_on, r.today), arrivalDays: p.state === 'guatemala' && created ? days(created.business_date, p.event_on) : null,
        late: Boolean(im.expected_on && im.expected_on < r.today && p.state !== 'guatemala') };
    }).sort((a, b) => Number(b.late) - Number(a.late) || (b.daysInStage ?? -1) - (a.daysInStage ?? -1) || a.id.localeCompare(b.id));
    const carriers = new Map();
    for (const im of r.imports) {
      const key = JSON.stringify([im.carrier, im.mode]);
      if (!carriers.has(key)) carriers.set(key, { carrier: im.carrier, mode: im.mode, imports: 0, packages: 0, pendingFreight: 0, freight: 0, knownUnits: 0, arrivalSamples: 0, arrivalDays: 0, late: 0 });
      const c = carriers.get(key), pkgs = packages.filter(p => p.import_id === im.id);
      c.imports++; c.packages += pkgs.length; c.late += pkgs.filter(p => p.late).length;
      if (im.freight_cents == null) c.pendingFreight++;
      else {
        c.freight += sum(s.allocations.filter(a => a.import_id === im.id && r.lines.some(l => l.id === a.line_id)), a => a.amount_cents);
        c.knownUnits += sum(pkgs, p => p.units);
      }
      for (const p of pkgs) if (p.arrivalDays != null) { c.arrivalSamples++; c.arrivalDays += p.arrivalDays; }
    }
    const completeDelivered = orders.filter(q => q.delivered && q.margin != null);
    const deliveredSales = sum(completeDelivered, q => q.sales);
    return { ...r, pendingDeliveryCost, months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)), orders, collections, packages,
      carriers: [...carriers.values()].map(c => ({ ...c, avgArrivalDays: c.arrivalSamples ? c.arrivalDays / c.arrivalSamples : null, freightPerUnit: c.knownUnits ? Math.round(c.freight / c.knownUnits) : null })).sort((a, b) => a.carrier.localeCompare(b.carrier) || String(a.mode).localeCompare(String(b.mode))),
      deliveredMarginPercent: deliveredSales > 0 ? r.totals.deliveredMargin * 100 / deliveredSales : null,
      deliveredDue: sum(collections.filter(q => q.delivered), q => q.due) };
  }
  const api = Object.freeze({ report, business });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else host.ProcurementReport = api;
})(typeof window === 'object' ? window : globalThis);

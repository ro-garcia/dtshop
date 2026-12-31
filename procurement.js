(() => {
  'use strict';
  const D = window.ProcurementData, api = window.Procurement;
  const root = document.querySelector('#procurementRoot'), status = document.querySelector('#procurementStatus');
  const refresh = document.querySelector('#refreshProcurement');
  if (!root) return;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = (v, cur = 'GTQ') => new Intl.NumberFormat('es-GT', { style: 'currency', currency: cur }).format(Number(v || 0) / 100);
  const decimal = v => v == null ? '' : (Number(v) / 100).toFixed(2);
  const states = { draft: 'Borrador', confirmed: 'Confirmado', discarded: 'Descartado', cancelled: 'Cancelado', purchased: 'Comprado', miami: 'En Miami', transit: 'En tránsito a Guatemala', guatemala: 'Recibido en Guatemala' };
  const actions = { save_quote: 'Cotización guardada', confirm_quote: 'Encargo confirmado', discard_quote: 'Borrador descartado', cancel_quote: 'Encargo cancelado', create_purchase: 'Compra registrada', create_import: 'Importación registrada', add_package: 'Paquete agregado', package_event: 'Avance de paquete', import_cost: 'Factura y reparto de transporte', finish_line: 'Entrega / ingreso de inventario' };
  actions.cancel_quote = 'Cancelación solicitada'; actions.cancel_confirmed = 'Encargo cancelado';
  let snapshot = null, ready = false, busy = false, revision = 0, tab = 'summary', search = '', importSearch = '', importStateFilter = 'all', filter = 'all', model = null;
  const importStateLabels = { empty: 'Sin paquetes', purchased: 'Comprado', miami: 'En Miami', transit: 'En tránsito a Guatemala', guatemala: 'Recibido en Guatemala', mixed: 'Estados mixtos' };
  const openCards = new Set();
  const dialog = document.createElement('dialog'); dialog.className = 'proc-dialog'; dialog.setAttribute('aria-labelledby', 'procDialogTitle');
  dialog.innerHTML = '<header><h2 id="procDialogTitle"></h2><button type="button" data-proc-close aria-label="Cerrar formulario">×</button></header><form class="proc-form"><div id="procFields"></div><p role="alert" id="procError"></p><div class="proc-actions"><button type="submit" class="admin-button admin-button-dark" id="procSubmit">Guardar</button><button type="button" class="admin-button admin-button-quiet" data-proc-close>Volver</button></div></form>';
  document.body.append(dialog);
  const form = dialog.querySelector('form'), fields = dialog.querySelector('#procFields'), error = dialog.querySelector('#procError');
  const ops = () => ['partner_ops', 'admin'].includes(window.adminIdentity?.role);
  const finance = () => ['partner_finance', 'admin'].includes(window.adminIdentity?.role);
  const today = () => snapshot?.today || window.Accounting.today();
  const row = (name, value) => `<div class="proc-row"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
  const metrics = items => `<div class="proc-metrics">${items.map(([name, value]) => `<article><span>${esc(name)}</span><strong>${esc(value)}</strong></article>`).join('')}</div>`;
  function button(action, label, id = '', permission = 'ops') {
    const shortcut = action === 'new_quote' ? button('new_direct', '＋ Nuevo encargo directo') : '';
    return shortcut + `<button type="button" class="admin-button ${action === 'new_direct' ? 'admin-button-dark' : 'admin-button-quiet'}" data-proc-action="${action}" data-id="${esc(id)}"${!ready || busy || (permission === 'ops' ? !ops() : permission === 'finance' ? !finance() : false) ? ' disabled' : ''}>${esc(label)}</button>`;
  }
  const quote = id => snapshot.quotes.find(q => q.id === id);
  const purchaseLines = id => snapshot.lines.filter(l => l.purchase_id === id);
  const paid = (type, id) => snapshot.payments.filter(p => p[type + '_id'] === id).reduce((s, p) => s + Number(p.invoice_cents), 0);
  const reimbursed = id => snapshot.repayments.filter(p => p.payment_id === id).reduce((s, p) => s + Number(p.amount_cents), 0);
  const titleLine = l => `${l.name} · ${l.quote_id ? quote(l.quote_id)?.body.customer || 'Cliente' : l.product_id ? 'Inventario propio' : 'Inventario interno · sin catálogo'}`;
  const contentForImport = id => snapshot.contents.filter(c => snapshot.packages.some(p => p.id === c.package_id && p.import_id === id));
  const requestsForQuote = q => snapshot.requests.filter(r => r.payload?.sale_id === q.sale_id || r.payload?.quote_id === q.id);
  function note(text, failed = false) { status.textContent = text; status.dataset.state = failed ? 'error' : 'quiet'; }
  function card(id, heading, meta, contents) {
    const q = snapshot.quotes.find(q => q.id === id && q.state === 'confirmed');
    if (q) {
      meta += `<span class="proc-badge">${esc(quoteLocation(q))}</span>`;
      const advance = D.estimate(q.body).advance;
      contents = row('Anticipo acordado', (q.body.deposit_type === 'percent' ? (Number(q.body.deposit_value) / 100) + '% · ' : '') + money(advance)) + contents;
    }
    if (snapshot.imports.some(i => i.id === id)) {
      const progress = D.importProgress(snapshot.packages.filter(p => p.import_id === id));
      const short = { purchased: 'por llegar', miami: 'en Miami', transit: 'en tránsito', guatemala: 'en Guatemala' };
      const breakdown = progress.state === 'mixed' ? Object.entries(progress.counts).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${short[k]}`).join(' · ') : '';
      meta = `<span class="proc-import-meta"><span class="proc-import-progress"><span class="proc-import-state proc-import-state-${progress.state}" data-import-status="${progress.state}">${esc(importStateLabels[progress.state])}</span>${breakdown ? `<span class="proc-import-breakdown">${esc(breakdown)}</span>` : ''}</span>${meta}</span>`;
    }
    return `<details class="proc-card" data-proc-card="${esc(id)}"${openCards.has(id) ? ' open' : ''}><summary><h2>${esc(heading)}</h2>${meta}</summary><div class="proc-panel">${contents}</div></details>`;
  }
  function quoteLocation(q) {
    const expected = q.body.lines.reduce((sum, l) => sum + Number(l.qty), 0);
    const bought = snapshot.lines.filter(l => l.quote_id === q.id);
    const finished = bought.reduce((sum, l) => sum + Number(l.finished_qty), 0);
    if (finished >= expected) return 'Entregado';
    if (finished > 0) return `Entrega parcial · ${finished}/${expected}`;
    const purchased = bought.reduce((sum, l) => sum + Number(l.qty), 0);
    if (!purchased) return 'Por comprar';
    if (purchased < expected) return `Compra parcial · ${purchased}/${expected}`;
    const steps = [];
    for (const line of bought) {
      const packed = snapshot.contents.filter(c => c.line_id === line.id);
      if (packed.reduce((sum, c) => sum + Number(c.qty), 0) < Number(line.qty)) steps.push('purchased');
      for (const c of packed) steps.push(snapshot.packages.find(p => p.id === c.package_id)?.state || 'purchased');
    }
    const first = ['purchased', 'miami', 'transit', 'guatemala'].find(s => steps.includes(s)) || 'purchased';
    return states[first] + (new Set(steps).size > 1 ? ' · llegada parcial' : '');
  }
  function filterImports() {
    let shown = 0;
    const cards = root.querySelectorAll('[data-proc-card]');
    for (const card of cards) {
      const i = snapshot.imports.find(i => i.id === card.dataset.procCard); if (!i) continue;
      const packages = snapshot.packages.filter(p => p.import_id === i.id);
      const lines = contentForImport(i.id).map(c => snapshot.lines.find(l => l.id === c.line_id));
      const text = [i.reference, i.carrier, ...packages.map(p => p.tracking), ...lines.map(l => titleLine(l))].join(' ').toLocaleLowerCase('es');
      const progress = D.importProgress(packages);
      card.hidden = Boolean(importSearch && !text.includes(importSearch)) || !D.importStateMatches(progress, importStateFilter); if (!card.hidden) shown++;
    }
    root.querySelector('#procImportEmpty').hidden = !cards.length || shown > 0;
  }
  function history(ids) {
    const events = snapshot.events.filter(e => ids.includes(e.entity_id));
    return events.length ? `<details><summary>Fechas e historial (${events.length})</summary><ol class="proc-history">${events.map(e => `<li><strong>${esc(e.business_date)} · ${esc(actions[e.action] || e.action)}</strong>${e.detail.payload?.state ? ' · ' + esc(states[e.detail.payload.state]) : ''}${e.detail.payload?.reason ? ' · ' + esc(e.detail.payload.reason) : ''}<br><span class="proc-meta">Registrado ${esc(e.created_at)} · responsable ${esc(e.actor_id)}</span></li>`).join('')}</ol></details>` : '';
  }
  function lineProgress(l) {
    const contents = snapshot.contents.filter(c => c.line_id === l.id);
    const counts = { purchased: Number(l.qty) - contents.reduce((s, c) => s + Number(c.qty), 0), miami: 0, transit: 0, guatemala: 0 };
    for (const c of contents) counts[snapshot.packages.find(p => p.id === c.package_id)?.state || 'purchased'] += Number(c.qty);
    return `${Object.entries(counts).filter(([, n]) => n).map(([k, n]) => `${n} ${states[k].toLowerCase()}`).join(' · ')} · ${l.finished_qty}/${l.qty} ${l.quote_id ? 'entregados' : 'ingresados a stock'}`;
  }
  function pendingImportMarkup(pending) {
    return `<section class="proc-panel" id="procPendingPurchases"><h2>Compras pendientes de importar</h2><p class="proc-meta">Compras con unidades que todavía no están asignadas a paquetes de una importación.</p>${pending.length ? pending.map(p => `<article class="proc-pending-purchase" data-pending-purchase="${esc(p.purchase.id)}"><div class="proc-pending-heading"><div><h3>${esc(p.purchase.reference)} · ${esc(p.purchase.supplier)}</h3><p class="proc-meta">${esc(p.purchase.business_date)} · ${p.assignedQty ? 'Asignación parcial' : 'Sin importación'}</p></div><strong>${p.remainingQty} de ${p.totalQty} unidades pendientes</strong></div><ul class="proc-pending-lines">${p.lines.map(l => `<li><span>${esc(titleLine(l))}</span><strong>${l.remainingQty} de ${l.qty} sin asignar</strong></li>`).join('')}</ul><div class="proc-actions">${button('import_purchase', 'Agregar a importación', p.purchase.id)}</div></article>`).join('') : '<p>No hay unidades pendientes de asignar a una importación.</p>'}</section>`;
  }
  function render() {
    document.querySelectorAll('[data-proc-tab]').forEach(b => { if (b.dataset.procTab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    refresh.disabled = !window.adminIdentity || busy;
    if (!snapshot) { root.innerHTML = '<div class="proc-empty">Las cotizaciones y encargos aparecerán al cargar la sección. No hay registros de ejemplo.</div>'; return; }
    if (tab === 'summary') {
      const active = snapshot.quotes.filter(q => q.state === 'confirmed');
      const due = active.reduce((s, q) => s + Number(q.financial.due), 0);
      const refunds = snapshot.quotes.filter(q => q.state === 'cancelled').reduce((s, q) => s + Number(q.financial.collected) - Number(q.financial.refunded), 0);
      const pending = snapshot.requests.filter(r => r.status === 'pending');
      const personal = snapshot.payments.filter(p => p.method === 'personal' && Number(p.source_cents) > reimbursed(p.id));
      const unbought = active.filter(q => q.body.lines.reduce((s, l) => s + Number(l.qty), 0) > snapshot.lines.filter(l => l.quote_id === q.id).reduce((s, l) => s + Number(l.qty), 0));
      const late = snapshot.imports.filter(i => i.expected_on && i.expected_on < today() && (!snapshot.packages.some(p => p.import_id === i.id) || snapshot.packages.some(p => p.import_id === i.id && p.state !== 'guatemala')));
      root.innerHTML = metrics([['Por cobrar a clientes', money(due)], ['Borradores para evaluar', String(snapshot.quotes.filter(q => q.state === 'draft').length)], ['Solicitudes pendientes', String(pending.length)]]) + `<div class="proc-actions">${button('new_quote', '＋ Nueva cotización')}${button('approvals', 'Ver aprobaciones', '', 'all')}</div><div class="proc-grid"><article class="proc-panel"><h2>Por atender</h2>${row('Encargos por comprar', unbought.length)}${row('Importaciones atrasadas', late.length)}${row('Transportes con costo pendiente', snapshot.imports.filter(i => i.freight_cents == null).length)}${row('Devoluciones a clientes pendientes', money(refunds))}${button('tab_quotes', 'Abrir encargos', '', 'all')}${button('tab_imports', 'Abrir importaciones', '', 'all')}</article><article class="proc-panel"><h2>Dinero personal por devolver</h2>${personal.map(p => row(p.person, money(Number(p.source_cents) - reimbursed(p.id), p.source_currency)) + button('repay', 'Proponer reembolso', p.id, 'finance')).join('') || '<p>Sin reembolsos pendientes.</p>'}<p class="proc-meta">Las deudas de tarjeta y sus pagos se consultan en Contabilidad → Obligaciones. Los importes en monedas distintas se mantienen separados.</p></article></div>`;
    } else if (tab === 'quotes') {
      const visible = snapshot.quotes.filter(q => (filter === 'all' || q.state === filter) && (!search || [q.reference, q.body.customer, q.body.phone, ...q.body.lines.map(l => l.name)].join(' ').toLocaleLowerCase('es').includes(search)));
      root.innerHTML = `<div class="proc-toolbar">${button('new_quote', '＋ Nueva cotización')}<label class="admin-search"><span aria-hidden="true">⌕</span><input type="search" id="procSearch" aria-label="Buscar encargos" placeholder="Cliente, teléfono, referencia o artículo" value="${esc(search)}"></label><select id="procFilter" aria-label="Estado del encargo">${[['all', 'Todos'], ...Object.entries(states).filter(([k]) => ['draft', 'confirmed', 'discarded', 'cancelled'].includes(k))].map(([k, label]) => `<option value="${k}"${filter === k ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></div><div id="procQuoteList">${visible.map(quoteCard).join('') || '<div class="proc-empty">No hay encargos en esta selección. Empieza evaluando una cotización en borrador.</div>'}</div>`;
    } else if (tab === 'purchases') {
      root.innerHTML = `<div class="proc-actions">${button('new_purchase', '＋ Registrar compra')}</div>${snapshot.purchases.map(p => {
        const lines = purchaseLines(p.id), total = lines.reduce((s, l) => s + Number(l.cost_cents), 0);
        return card(p.id, p.reference + ' · ' + p.supplier, `<span>${esc(money(total, p.currency))}</span>`, `<p class="proc-meta">${esc(p.business_date)} · ${esc(p.currency)} · Tipo de cambio de referencia: ${esc(p.exchange_rate)} GTQ</p>${lines.map(l => `<div class="proc-package"><strong>${esc(titleLine(l))}</strong><p>${esc(lineProgress(l))}</p>${row('Costo de compra · todas las unidades', money(l.cost_cents, p.currency))}${Number(l.finished_qty) < Number(l.qty) ? button('finish', l.quote_id ? 'Registrar entrega parcial / total' : 'Ingresar a inventario', l.id) : ''}</div>`).join('')}${row('Pagado al proveedor', money(paid('purchase', p.id), p.currency))}${row('Pendiente al proveedor', money(total - paid('purchase', p.id), p.currency))}<div class="proc-actions">${button('pay_purchase', 'Proponer pago', p.id, 'finance')}</div>${paymentHistory('purchase', p.id)}${history([p.id, ...lines.map(l => l.id)])}`);
      }).join('') || '<div class="proc-empty">Registra una compra con artículos de clientes, inventario propio o ambos.</div>'}`;
    } else {
      root.innerHTML = `<div class="proc-actions">${button('new_import', '＋ Nueva importación')}</div>${snapshot.imports.map(i => {
        const packages = snapshot.packages.filter(p => p.import_id === i.id), quantity = contentForImport(i.id).reduce((s, c) => s + Number(c.qty), 0);
        const late = i.expected_on && i.expected_on < today() && (!packages.length || packages.some(p => p.state !== 'guatemala'));
        const equivalent = i.weight_base_cents != null && Number(i.rate_cents) > 0 ? Number(i.weight_base_cents) / Number(i.rate_cents) : null;
        return card(i.id, i.reference + ' · ' + i.carrier, `<span class="proc-badge">${i.mode === 'air' ? 'Aéreo' : 'Económico'} · ${packages.length} ${packages.length === 1 ? 'paquete' : 'paquetes'}</span>`, `<p class="${late ? 'proc-warning' : 'proc-meta'}">Llegada estimada: ${esc(i.expected_on || 'Sin fecha')} ${late ? '· Atrasada' : ''} · ${quantity} artículos</p>${row('Transporte real', i.freight_cents == null ? 'Pendiente' : money(i.freight_cents))}${row('Libras informadas', i.reported_lb == null ? 'No disponibles' : i.reported_lb + ' lb')}${equivalent != null ? row('Equivalente por tarifa · estimación', equivalent.toFixed(3) + ' lb') : ''}${i.weight_note ? `<p class="proc-meta">${esc(i.weight_note)}</p>` : ''}<div class="proc-actions">${button('package', 'Agregar paquete y contenido', i.id)}${button('cost', 'Factura y reparto de transporte', i.id)}${button('pay_import', 'Proponer pago de transporte', i.id, 'finance')}</div>${packages.map(p => `<div class="proc-package"><strong>Tracking ${esc(p.tracking)}</strong><p>${esc(states[p.state])} · ${esc(p.event_on)} · fecha real</p><p class="proc-meta">${snapshot.contents.filter(c => c.package_id === p.id).map(c => `${c.qty} × ${titleLine(snapshot.lines.find(l => l.id === c.line_id))}`).map(esc).join('<br>')}</p>${p.state !== 'guatemala' ? button('advance', 'Registrar siguiente avance', p.id) : ''}</div>`).join('')}${snapshot.allocations.filter(a => a.import_id === i.id).map(a => row('Flete · ' + titleLine(snapshot.lines.find(l => l.id === a.line_id)), money(a.amount_cents))).join('')}${row('Transporte pagado', money(paid('import', i.id)))}${paymentHistory('import', i.id)}${history([i.id, ...packages.map(p => p.id)])}`);
      }).join('') || '<div class="proc-empty">Crea una importación y agrega paquetes con su tracking y artículos.</div>'}`;
    }
    if (tab === 'quotes' && root.querySelector('.proc-empty')) root.querySelector('.proc-empty').textContent = 'Registra un encargo directo si ya está acordado, o crea una cotización para evaluarlo primero.';
    attachImportSearch();
    const pendingImports = D.pendingImportPurchases(snapshot);
    if (tab === 'imports') root.insertAdjacentHTML('afterbegin', pendingImportMarkup(pendingImports));
    if (tab === 'summary' && pendingImports.length) root.insertAdjacentHTML('beforeend', `<article class="proc-panel"><h2>Compras pendientes de importar</h2>${row('Compras con unidades sin asignar', pendingImports.length)}${row('Unidades pendientes', pendingImports.reduce((s, p) => s + p.remainingQty, 0))}<div class="proc-actions">${button('tab_imports', 'Ver compras pendientes', '', 'all')}</div></article>`);
  }
  function attachImportSearch() {
    if (tab !== 'imports' || !snapshot) return;
    root.insertAdjacentHTML('afterbegin', `<div class="proc-toolbar"><label class="admin-search"><span aria-hidden="true">⌕</span><input id="procImportSearch" type="search" aria-label="Buscar importaciones" placeholder="Tracking, cliente, transportista o referencia" value="${esc(importSearch)}"></label><label class="proc-import-state-filter">Estado de los paquetes<select id="procImportState" aria-label="Filtrar importaciones por estado">${[['all', 'Todos los estados'], ...Object.entries(importStateLabels)].map(([key, label]) => `<option value="${key}"${key === importStateFilter ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label></div><p class="proc-meta">El filtro incluye importaciones que tengan al menos un paquete en ese estado.</p><p id="procImportEmpty" class="proc-empty" hidden>No encontramos una importación con esos datos o estado.</p>`);
    filterImports();
  }
  function paymentHistory(type, id) {
    return snapshot.payments.filter(p => p[type + '_id'] === id).map(p => `<p class="proc-meta">${esc(p.business_date)} · ${esc({ bank: 'Cuenta empresarial', card: 'Tarjeta empresarial', personal: 'Adelanto personal: ' + p.person }[p.method])} · ${esc(money(p.source_cents, p.source_currency))} · Equivalente ${esc(money(p.gtq_cents))}${p.method === 'personal' ? ' · Por devolver ' + esc(money(Number(p.source_cents) - reimbursed(p.id), p.source_currency)) : ''}</p>`).join('');
  }
  function quoteCard(q) {
    const e = D.estimate(q.body), f = q.financial, lines = snapshot.lines.filter(l => l.quote_id === q.id);
    const costs = f ? D.quoteCosts(snapshot, q) : null;
    const reqs = requestsForQuote(q);
    return card(q.id, q.reference + ' · ' + (q.body.customer || 'Cliente por definir'), `<span class="proc-badge">${esc(states[q.state])}</span><strong>${esc(money(f ? f.total : e.total))}</strong>`, `<p class="proc-meta">${esc(q.body.phone || '')} · Precio ${q.body.price_mode === 'open' ? 'abierto' : 'cerrado'} · ${q.body.lines.reduce((s, l) => s + Number(l.qty), 0)} artículos</p>${q.body.lines.map(l => `<div class="proc-row"><span>${esc(l.qty)} × ${esc(l.name)} ${esc(l.variant || '')}${l.url ? '<br><a href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer">Ver referencia del artículo</a>' : ''}</span><strong>${l.price_cents == null ? 'Por cotizar' : esc(money(Number(l.price_cents) * Number(l.qty)))}</strong></div>`).join('')}${f ? `${row('Precio original', money(e.total))}${row('Ajustes aprobados', money(Number(f.total) - e.total))}${row('Cobros confirmados', money(Number(f.collected) - Number(f.refunded)))}${row('Saldo del cliente', money(f.due))}${row('Costo de artículos y transporte identificado', money(costs.total))}${row(costs.incomplete ? 'Margen provisional · costos pendientes' : 'Margen antes de gastos generales e impuestos', money(costs.margin))}` : `${row('Costos previstos', e.incomplete ? 'Estimación incompleta · ' + money(e.cost) + ' identificados' : money(e.cost))}${row('Reserva para imprevistos', money(e.reserve))}${row('Margen estimado con reserva', e.incomplete ? 'Por confirmar' : money(e.conservative))}${row('Anticipo propuesto', money(e.advance))}${row('Fondos adicionales · aproximación', e.incomplete ? 'Por confirmar' : money(e.funding))}<p class="proc-meta">Supone cubrir costos y reserva antes de cobrar el saldo; el anticipo todavía no está recibido.</p>`}${q.body.notes ? `<p>${esc(q.body.notes)}</p>` : ''}${lines.map(l => `<p class="proc-meta">${esc(titleLine(l))}: ${esc(lineProgress(l))}</p>`).join('')}<div class="proc-actions">${q.state === 'draft' ? button('edit_quote', 'Editar borrador', q.id) + button('confirm', 'Revisar y proceder', q.id) + button('discard', 'Descartar borrador', q.id) : q.state === 'confirmed' ? button('collect', 'Registrar anticipo / cobro', q.id, 'all') + button('adjust', 'Proponer diferencia de precio', q.id, 'all') + button('cancel', 'Cancelar encargo', q.id) : q.state === 'cancelled' && Number(f.collected) > Number(f.refunded) ? button('refund', 'Proponer devolución al cliente', q.id, 'finance') : ''}</div>${reqs.length ? `<details><summary>Solicitudes de cobros y ajustes (${reqs.length})</summary>${reqs.map(r => `<p class="proc-meta">${esc(r.business_date || r.payload.business_date)} · ${esc(r.operation)} · ${esc({ pending: 'Pendiente de aprobación', approved: 'Aprobada', rejected: 'Rechazada' }[r.status])} · ${esc(money(r.payload.amount_cents))}</p>`).join('')}${button('approvals', 'Abrir aprobaciones', '', 'all')}</details>` : ''}${history([q.id])}`);
  }
  async function load() {
    if (!window.adminIdentity || busy) return;
    const ticket = ++revision, user = window.adminIdentity.id;
    busy = true; ready = false; render(); note('Cargando encargos e importaciones…');
    try { const next = await api.load(); if (ticket !== revision || user !== window.adminIdentity?.id) return; snapshot = next; ready = true; note('Encargos actualizados.'); }
    catch (e) { if (ticket === revision) note('No se pudo actualizar. Los datos visibles pueden ser anteriores. ' + (e.message || 'Reintenta.'), true); }
    finally { if (ticket === revision) { busy = false; render(); } }
  }
  function input(label, name, value = '', options = {}) {
    return `<label${options.wide ? ' class="proc-wide"' : ''}>${esc(label)}<input name="${esc(name)}" type="${options.type || 'text'}" value="${esc(value)}"${options.required ? ' required' : ''}${options.min != null ? ' min="' + esc(options.min) + '"' : ''}${options.max != null ? ' max="' + esc(options.max) + '"' : ''}${options.step ? ' step="' + esc(options.step) + '"' : ''} maxlength="${options.length || 150}"></label>`;
  }
  function select(label, name, options, value = '') { return `<label>${esc(label)}<select name="${name}">${options.map(([id, text]) => `<option value="${esc(id)}"${id === value ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`; }
  const textArea = (label, name, value = '', required = false) => `<label class="proc-wide">${esc(label)}<textarea name="${name}" maxlength="2000"${required ? ' required' : ''}>${esc(value)}</textarea></label>`;
  const dateField = () => input('Fecha real', 'business_date', today(), { type: 'date', required: true, max: today() });
  const moneyInput = (label, name, value = '', required = false) => input(label, name, value, { type: 'number', min: 0, step: '0.01', required, max: 1000000000 });
  const fileField = () => '<label class="proc-wide">Comprobante privado (opcional)<input name="receiptFile" type="file" accept="image/jpeg,image/png,image/webp,application/pdf"></label>';
  function show(kind, id, title, markup, submit = 'Guardar') {
    model = { kind, id, key: crypto.randomUUID(), signature: null };
    dialog.querySelector('#procDialogTitle').textContent = title; fields.innerHTML = markup;
    error.textContent = ''; dialog.querySelector('#procSubmit').textContent = submit;
    form.querySelectorAll('button,input,select,textarea').forEach(b => { b.disabled = false; });
    if (!dialog.open) dialog.showModal();
  }
  function quoteLine(l = {}) {
    return `<fieldset class="proc-line proc-quote-line" data-line-id="${esc(l.id || crypto.randomUUID())}"><legend>Artículo · valores por unidad</legend><div class="proc-fields">${input('Nombre', 'line_name', l.name, { required: true, length: 110 })}${input('Talla / variante', 'variant', l.variant, { length: 40 })}${input('Cantidad', 'qty', l.qty || 1, { type: 'number', min: 1, max: 10000, required: true })}${input('Enlace de referencia (opcional)', 'url', l.url, { type: 'url', length: 1000, wide: true })}${moneyInput('Precio al cliente · Q', 'price', decimal(l.price_cents))}${moneyInput('Compra estimada · Q', 'buy', decimal(l.buy_cents))}${moneyInput('Flete estimado · Q', 'freight', decimal(l.freight_cents))}${moneyInput('Otros costos · Q', 'other', decimal(l.other_cents ?? 0))}${moneyInput('Reserva de imprevistos · Q', 'buffer', decimal(l.buffer_cents ?? 0))}</div><button type="button" class="text-button" data-remove-proc-line>Quitar artículo</button></fieldset>`;
  }
  function foldDirectCosts(line) {
    if (!line || line.dataset.directCosts) return;
    line.dataset.directCosts = 'true';
    const details = document.createElement('details');
    details.innerHTML = '<summary>Costos estimados (opcional)</summary><div class="proc-fields"></div>';
    for (const name of ['buy', 'freight', 'other', 'buffer']) details.querySelector('.proc-fields').append(line.querySelector(`[name="${name}"]`).closest('label'));
    line.insertBefore(details, line.querySelector('[data-remove-proc-line]'));
  }
  function syncManualFields() {
    fields.querySelectorAll('.proc-buy-line').forEach(line => {
      const extra = line.querySelector('[data-manual-item]'); if (!extra) return;
      extra.hidden = line.querySelector('[name="destination"]').value !== 'manual';
      extra.querySelectorAll('input').forEach(i => { i.disabled = extra.hidden; });
    });
  }
  function syncPurchaseCurrency() {
    if (model?.kind !== 'purchase') return;
    const currency = form.elements.namedItem('currency').value;
    const rate = form.elements.namedItem('exchange_rate');
    rate.closest('label').hidden = currency !== 'USD';
    rate.disabled = currency !== 'USD';
    rate.required = currency === 'USD';
    fields.querySelectorAll('.proc-buy-line [name="cost"]').forEach(el => {
      el.closest('label').firstChild.textContent = 'Costo total de estas unidades · ' + currency;
    });
  }
  function quoteBody() {
    const value = n => form.elements.namedItem(n)?.value || '';
    return { customer: value('customer').trim(), phone: value('phone').trim(), price_mode: value('price_mode'), deposit_type: value('deposit_type'), deposit_value: D.amount(value('deposit_value')),
      notes: value('notes').trim(), lines: [...fields.querySelectorAll('.proc-quote-line')].map(el => {
        const v = n => el.querySelector(`[name="${n}"]`).value;
        return { id: el.dataset.lineId, name: v('line_name').trim(), variant: v('variant').trim(), qty: Number(v('qty')), url: v('url').trim(), price_cents: D.amount(v('price'), true), buy_cents: D.amount(v('buy'), true), freight_cents: D.amount(v('freight'), true), other_cents: D.amount(v('other'), true), buffer_cents: D.amount(v('buffer'), true) };
      }) };
  }
  function updateEstimate() {
    const preview = fields.querySelector('#procEstimate'); if (!preview) return;
    try {
      const e = D.estimate(quoteBody());
      if (model?.kind === 'direct') {
        preview.textContent = `Precio acordado ${money(e.total)} · Anticipo acordado ${money(e.advance)}. Registrar el encargo no registra un cobro ni una compra. Los costos pueden completarse después.`;
        return;
      }
      preview.textContent = e.incomplete ? `Estimación incompleta. Precio identificado ${money(e.total)}; costos identificados ${money(e.cost)}. Completa los costos para evaluar el margen.` : `Precio ${money(e.total)} · Costo ${money(e.cost)} · Reserva ${money(e.reserve)} · Margen con reserva ${money(e.conservative)} (${e.percent == null ? 'sin porcentaje' : e.percent.toFixed(1) + '% sobre venta'}) · Anticipo propuesto ${money(e.advance)} · Fondos adicionales previstos ${money(e.funding)}. Supone cubrir todo antes del saldo. No incluye gastos generales ni impuestos no cargados.`;
    } catch (e) { preview.textContent = e.message; }
  }
  function purchaseLine() {
    const options = snapshot.manual_items_enabled ? [['manual', 'Artículo nuevo · inventario interno']] : [];
    for (const q of snapshot.quotes.filter(q => q.state === 'confirmed')) for (const l of q.body.lines) {
      const used = snapshot.lines.filter(x => x.quote_id === q.id && x.quote_line_id === l.id).reduce((s, x) => s + Number(x.qty), 0);
      if (used < Number(l.qty)) options.push([`quote:${q.id}:${l.id}`, `${q.body.customer} · ${l.name} ${l.variant || ''} · faltan ${Number(l.qty) - used}`]);
    }
    for (const p of snapshot.products) options.push(['stock:' + p.id, 'Inventario propio · ' + p.name]);
    return `<fieldset class="proc-line proc-buy-line"><legend>Artículo de la compra</legend><div class="proc-fields">${select('Destino', 'destination', options)}${input('Cantidad', 'qty', 1, { type: 'number', min: 1, max: 10000, required: true })}${moneyInput('Costo total de estas unidades · moneda de factura', 'cost', '', true)}</div>${snapshot.manual_items_enabled ? `<div class="proc-fields" data-manual-item>${input('Nombre del artículo nuevo', 'manual_name', '', { required: true, length: 100 })}${input('Talla / variante (opcional)', 'manual_variant', '', { length: 40 })}</div>` : ''}<button class="text-button" type="button" data-remove-proc-line>Quitar artículo</button></fieldset>`;
  }
  function openPurchaseImport(purchaseId, importId) {
    const pending = D.pendingImportPurchases(snapshot).find(p => p.purchase.id === purchaseId);
    if (!pending) { note('Esta compra ya tiene todas sus unidades asignadas. Actualiza para revisar los paquetes.', true); return; }
    if (importId === 'new') {
      openAction('new_import', ''); model.pendingPurchaseId = purchaseId;
      fields.insertAdjacentHTML('afterbegin', `<p class="proc-preview">Compra ${esc(pending.purchase.reference)} · ${esc(pending.purchase.supplier)}. Después de crear la importación podrás registrar el tracking y su contenido.</p>`);
      return;
    }
    importSearch = ''; importStateFilter = 'all';
    openAction('package', importId);
    const quantities = new Map(pending.lines.map(l => [l.id, l.remainingQty]));
    fields.querySelectorAll('[data-package-line]').forEach(el => { el.querySelector('input').value = quantities.get(el.dataset.packageLine) || 0; });
    fields.insertAdjacentHTML('afterbegin', `<p class="proc-preview">Compra ${esc(pending.purchase.reference)} · ${esc(pending.purchase.supplier)}. Las ${pending.remainingQty} unidades pendientes están seleccionadas; puedes cambiar las cantidades de este paquete.</p>`);
  }
  function openAction(action, id) {
    if (!ready || busy) return;
    if (action.startsWith('tab_')) { tab = action.slice(4); render(); return; }
    if (action === 'approvals') { document.querySelector('[data-view="accounting"]').click(); document.querySelector('[data-cash-tab="approvals"]').click(); return; }
    if (action === 'import_purchase') {
      const pending = D.pendingImportPurchases(snapshot).find(p => p.purchase.id === id);
      if (!pending) { note('Esta compra ya no tiene unidades pendientes de asignar.', true); return; }
      const available = snapshot.imports.filter(i => i.freight_cents == null);
      if (!available.length) { openPurchaseImport(id, 'new'); return; }
      show('choose_import', id, 'Agregar compra a una importación', `<p>${esc(pending.purchase.reference)} · ${esc(pending.purchase.supplier)} · ${pending.remainingQty} unidades pendientes</p><div class="proc-fields">${select('Importación de destino', 'import_id', [...available.map(i => [i.id, i.reference + ' · ' + i.carrier]), ['new', 'Crear una nueva importación']])}</div><p class="proc-meta">Las importaciones con factura de transporte cerrada ya no admiten nuevos paquetes. En el siguiente paso ingresarás el tracking y revisarás las cantidades.</p>`, 'Continuar');
      return;
    }
    const q = quote(id);
    if (['new_quote', 'edit_quote', 'new_direct'].includes(action)) {
      const b = q?.body || { customer: '', phone: '', price_mode: 'closed', deposit_type: 'percent', deposit_value: 3000, notes: '', lines: [] };
      show('quote', q?.id, 'Cotización en borrador', `<p class="proc-meta">Los costos vacíos quedan pendientes. Guardar este borrador no crea ventas, cobros, compras ni stock. Todos los precios y costos son por unidad en GTQ.</p><div class="proc-fields">${input('Cliente (opcional en borrador)', 'customer', b.customer, { length: 100 })}${input('Teléfono', 'phone', b.phone, { length: 40 })}${select('Precio propuesto', 'price_mode', [['closed', 'Cerrado'], ['open', 'Abierto']], b.price_mode)}${select('Tipo de anticipo', 'deposit_type', [['percent', 'Porcentaje'], ['amount', 'Monto en Q']], b.deposit_type)}${moneyInput('Anticipo propuesto · % o Q según el tipo', 'deposit_value', decimal(b.deposit_value), true)}${textArea('Notas y costos no incluidos', 'notes', b.notes)}</div><div id="procQuoteLines">${b.lines.length ? b.lines.map(quoteLine).join('') : quoteLine()}</div><button type="button" class="admin-button admin-button-quiet" data-add-quote-line>＋ Otro artículo</button><div class="proc-preview" id="procEstimate" aria-live="polite"></div>`, 'Guardar borrador');
      model.expected = q?.revision; updateEstimate();
      if (action === 'new_direct') {
        model.kind = 'direct'; model.confirmKey = crypto.randomUUID();
        dialog.querySelector('#procDialogTitle').textContent = 'Nuevo encargo directo';
        dialog.querySelector('#procSubmit').textContent = 'Registrar encargo';
        fields.querySelector('p').textContent = 'Para compras ya acordadas con el cliente. Completa cliente, artículos, precio y anticipo; podrás registrar costos y pagos después.';
        form.elements.namedItem('customer').required = true;
        fields.querySelector('label:has([name="customer"])').firstChild.textContent = 'Cliente';
        fields.querySelector('.proc-fields').insertAdjacentHTML('beforeend', dateField());
        fields.querySelectorAll('.proc-quote-line').forEach(foldDirectCosts);
        updateEstimate();
      }
    } else if (['confirm', 'discard', 'cancel'].includes(action)) {
      const e = D.estimate(q.body);
      show(action, id, { confirm: 'Revisar antes de proceder', discard: 'Descartar borrador', cancel: 'Cancelar encargo' }[action], `<p><strong>${esc(q.reference)} · ${esc(q.body.customer || 'Sin cliente')}</strong></p>${row('Precio propuesto', money(e.total))}${row('Margen estimado con reserva', e.incomplete ? 'Incompleto: faltan costos' : money(e.conservative))}<p class="proc-meta">${action === 'confirm' ? 'Confirma el precio y el anticipo acordados. Se crea una venta vinculada; no se cobra ni se compra automáticamente.' : action === 'cancel' ? 'Se conserva lo cobrado y se elimina el saldo no cobrado. Las devoluciones se proponen por separado. Encargos con compras o mensajería requieren resolver primero esos registros.' : 'Se conservará el borrador descartado en el historial.'}</p><div class="proc-fields">${dateField()}${textArea('Motivo / acuerdo con el cliente', 'reason', '', action !== 'confirm' || e.incomplete)}</div>`, { confirm: 'Confirmar encargo', discard: 'Descartar borrador', cancel: 'Confirmar cancelación' }[action]); model.expected = q.revision;
    } else if (['collect', 'adjust', 'refund'].includes(action)) {
      const collect = action === 'collect';
      show(action, id, collect ? 'Anticipo o cobro' : action === 'refund' ? 'Devolución al cliente' : 'Diferencia de precio', `<p>${esc(q.reference)} · ${esc(q.body.customer)}</p>${row('Saldo del cliente', money(q.financial.due))}<div class="proc-fields">${dateField()}${moneyInput(action === 'adjust' ? 'Diferencia · Q' : 'Monto · Q', 'amount', '', true)}${action === 'adjust' ? select('Ajuste', 'direction', [['increase', 'Aumentar'], ['decrease', 'Reducir']]) + textArea('Motivo y acuerdo con el cliente', 'reason', '', true) : select('Cuenta receptora / de salida · GTQ', 'account_id', snapshot.accounts.filter(a => a.currency === 'GTQ').map(a => [a.id, a.name])) + (collect ? input('Referencia del cobro', 'reference') : textArea('Motivo de devolución', 'reason', '', true))}${action === 'adjust' ? '' : fileField()}</div><p class="proc-meta">Se utiliza el flujo financiero actual. Los socios requieren revisión del otro socio; el administrador aplica directamente.</p>`, 'Enviar operación');
    } else if (action === 'new_purchase') {
      show('purchase', '', 'Registrar compra al proveedor', `<p class="proc-meta">La compra registra artículos y su costo; sus pagos se proponen por separado. Incluye en el costo descuentos, envío del proveedor y cargos atribuibles.</p><div class="proc-fields">${input('Proveedor', 'supplier', '', { required: true })}${input('Referencia (opcional)', 'reference')}${dateField()}${select('Moneda de la factura', 'currency', [['GTQ', 'GTQ'], ['USD', 'USD']])}${input('GTQ por USD · referencia para estimar costos', 'exchange_rate', '7.70', { type: 'number', min: '0.000001', step: '0.000001', required: true })}${textArea('Notas', 'notes')}</div><div id="procBuyLines">${purchaseLine()}</div><button type="button" class="admin-button admin-button-quiet" data-add-buy-line>＋ Otro artículo</button>`, 'Guardar compra');
      form.elements.namedItem('exchange_rate').value = '';
      syncPurchaseCurrency();
    } else if (action === 'new_import') {
      show('import', '', 'Nueva importación', `<div class="proc-fields">${input('Transportista', 'carrier', '', { required: true })}${input('Referencia (opcional)', 'reference')}${select('Modalidad', 'mode', [['air', 'Aéreo'], ['economy', 'Económico']])}${input('Llegada estimada a Guatemala', 'expected_on', '', { type: 'date' })}</div>`, 'Crear importación');
    } else if (action === 'package') {
      const available = snapshot.lines.map(l => ({ ...l, available: Number(l.qty) - snapshot.contents.filter(c => c.line_id === l.id).reduce((s, c) => s + Number(c.qty), 0) })).filter(l => l.available > 0);
      show('package', id, 'Paquete y contenido', `<div class="proc-fields">${input('Tracking', 'tracking', '', { required: true })}${dateField()}</div><p class="proc-meta">Indica cuántas unidades de cada artículo contiene este paquete; cero excluye el artículo.</p>${available.map(l => `<div class="proc-line" data-package-line="${esc(l.id)}">${input(titleLine(l) + ' · disponibles ' + l.available, 'packqty', 0, { type: 'number', min: 0, max: l.available, required: true })}</div>`).join('') || '<p>No hay artículos comprados sin asignar a paquetes.</p>'}`, 'Agregar paquete');
    } else if (action === 'advance') {
      const p = snapshot.packages.find(x => x.id === id), next = { purchased: 'miami', miami: 'transit', transit: 'guatemala' }[p.state];
      show('advance', id, states[next], `<p>Tracking ${esc(p.tracking)} · ${esc(states[p.state])} → ${esc(states[next])}</p><div class="proc-fields">${dateField()}${textArea('Nota', 'reason')}</div>`, 'Registrar avance'); model.expected = p.state; model.next = next;
    } else if (action === 'cost') {
      const i = snapshot.imports.find(i => i.id === id), ids = [...new Set(contentForImport(id).map(c => c.line_id))];
      show('cost', id, 'Factura y reparto de transporte', `<p class="proc-meta">Factura en GTQ. El equivalente en libras es una estimación sobre la base de flete, no el peso físico. Excluye cargos fijos de la base y deja nota de mínimos o peso volumétrico.</p><div class="proc-fields">${moneyInput('Costo total real · Q', 'freight', decimal(i.freight_cents), true)}${input('Libras informadas (opcional)', 'reported_lb', i.reported_lb ?? '', { type: 'number', min: '0.001', step: '0.001' })}${moneyInput('Tarifa por libra · Q (opcional)', 'rate', decimal(i.rate_cents))}${moneyInput('Base exclusivamente por peso · Q (opcional)', 'weight_base', decimal(i.weight_base_cents))}${textArea('Fuente de peso / mínimos / observaciones', 'weight_note', i.weight_note)}</div><p>Distribución manual por artículo</p><button type="button" class="admin-button admin-button-quiet" data-distribute-cost>Repartir según valor de compra</button>${ids.map(lineId => `<div class="proc-line" data-allocation-line="${esc(lineId)}">${moneyInput(titleLine(snapshot.lines.find(l => l.id === lineId)) + ' · Q', 'allocation', decimal(snapshot.allocations.find(a => a.import_id === id && a.line_id === lineId)?.amount_cents ?? 0), true)}</div>`).join('')}<p class="proc-meta">Repartir no genera débitos. El pago del transporte se propone después.</p>`, 'Guardar factura y reparto'); model.expected = i.revision;
    } else if (action === 'finish') {
      const l = snapshot.lines.find(l => l.id === id);
      show('finish', id, l.quote_id ? 'Registrar entrega' : 'Ingreso a inventario', `<p>${esc(titleLine(l))}</p><p class="proc-meta">Solo admite unidades recibidas en Guatemala. ${l.quote_id ? 'La entrega conserva el saldo por cobrar si existe.' : 'El stock aumenta una sola vez por cada unidad ingresada.'}</p><div class="proc-fields">${dateField()}${input('Unidades', 'qty', Number(l.qty) - Number(l.finished_qty), { type: 'number', min: 1, max: Number(l.qty) - Number(l.finished_qty), required: true })}${textArea('Nota / motivo si se entrega con saldo', 'reason')}</div>`, 'Registrar');
      if (!l.quote_id && !l.product_id) fields.querySelector('.proc-meta').textContent = 'Solo admite unidades recibidas en Guatemala. Registra inventario interno; no crea un producto público ni modifica el stock de un producto del catálogo.';
    } else if (['pay_purchase', 'pay_import'].includes(action)) {
      const isPurchase = action === 'pay_purchase', p = (isPurchase ? snapshot.purchases : snapshot.imports).find(x => x.id === id);
      const currency = isPurchase ? p.currency : 'GTQ';
      const total = isPurchase ? purchaseLines(id).reduce((s, l) => s + Number(l.cost_cents), 0) : p.freight_cents;
      if (total == null) { note('Primero registra la factura y su reparto de transporte.', true); return; }
      const due = Number(total) - paid(isPurchase ? 'purchase' : 'import', id), gtq = Math.round(due * (isPurchase ? Number(p.exchange_rate) : 1));
      const firstAccount = snapshot.accounts[0];
      show('payment', id, 'Pago de compra / transporte', `<p>${esc(p.reference)} · Pendiente ${esc(money(due, currency))}</p><div class="proc-fields">${dateField()}${moneyInput('Monto aplicado a la factura · ' + currency, 'invoice', decimal(due), true)}${select('Medio utilizado', 'method', [['bank', 'Cuenta / débito empresarial'], ['card', 'Tarjeta de crédito empresarial'], ['personal', 'Dinero / tarjeta personal']])}<div data-payment-bank>${select('Cuenta empresarial', 'account_id', snapshot.accounts.map(a => [a.id, a.name + ' · ' + a.currency]))}</div><div data-payment-card hidden>${select('Tarjeta empresarial', 'obligation_id', snapshot.cards.map(a => [a.id, a.name + ' · ' + a.currency]))}</div><div data-payment-personal hidden>${input('Persona a quien se deberá reembolsar', 'person', '', { length: 100 })}${select('Moneda del adelanto personal', 'source_currency', [['GTQ', 'GTQ'], ['USD', 'USD']])}</div>${moneyInput('Monto pagado · moneda del medio seleccionado', 'amount', decimal(firstAccount?.currency === 'USD' ? due : gtq), true)}${moneyInput('Equivalente real en GTQ · para pagos en USD', 'gtq', decimal(gtq))}${input('Referencia', 'reference')}${fileField()}</div><p class="proc-meta">Si factura y medio tienen distinta moneda, indica ambos importes reales. Un adelanto personal crea deuda al socio; no modifica el banco de la empresa.</p>`, 'Enviar pago a Contabilidad'); model.isPurchase = isPurchase;
    } else if (action === 'repay') {
      const p = snapshot.payments.find(p => p.id === id);
      show('repay', id, 'Reembolsar adelanto personal', `<p>${esc(p.person)} · Pendiente ${esc(money(Number(p.source_cents) - reimbursed(p.id), p.source_currency))}</p><div class="proc-fields">${dateField()}${select('Cuenta de salida', 'account_id', snapshot.accounts.filter(a => a.currency === p.source_currency).map(a => [a.id, a.name]))}${moneyInput('Importe · ' + p.source_currency, 'amount', decimal(Number(p.source_cents) - reimbursed(p.id)), true)}${fileField()}</div>`, 'Enviar reembolso');
    }
  }
  async function submit(event) {
    event.preventDefault(); if (!model || busy || !ready) return;
    const current = model, user = window.adminIdentity?.id, ticket = revision;
    const v = n => form.elements.namedItem(n)?.value || '';
    let payload, action, operation, file = form.elements.namedItem('receiptFile')?.files?.[0];
    try {
      if (current.kind === 'choose_import') { openPurchaseImport(current.id, v('import_id')); return; }
      if (current.kind === 'quote' || current.kind === 'direct') {
        const body = current.directBody || quoteBody(); D.estimate(body);
        if (!body.lines.length || body.lines.length > 30) throw Error('Agrega entre 1 y 30 artículos.');
        if (current.kind === 'direct' && (!body.customer.trim() || body.lines.some(l => !l.name.trim() || l.price_cents == null || l.price_cents <= 0))) throw Error('Completa el cliente, el nombre y el precio positivo de cada artículo.');
        payload = { body, ...(current.id ? { id: current.id, revision: current.expected } : {}) }; action = 'save_quote';
      } else if (['confirm', 'discard', 'cancel'].includes(current.kind)) {
        action = { confirm: 'confirm_quote', discard: 'discard_quote', cancel: 'cancel_quote' }[current.kind];
        payload = { id: current.id, revision: current.expected, business_date: v('business_date'), reason: v('reason').trim() };
      } else if (current.kind === 'purchase') {
        action = 'create_purchase'; payload = { supplier: v('supplier').trim(), reference: v('reference').trim(), currency: v('currency'), exchange_rate: v('currency') === 'GTQ' ? '1' : v('exchange_rate'), business_date: v('business_date'), notes: v('notes'), lines: [...fields.querySelectorAll('.proc-buy-line')].map(el => {
          const get = n => el.querySelector(`[name="${n}"]`).value;
          const [type, target, lineId] = get('destination').split(':');
          if (type === 'manual') {
            const name = get('manual_name').trim(), variant = get('manual_variant').trim();
            if (!name) throw Error('Escribe el nombre del artículo nuevo.');
            return { name: [name, variant].filter(Boolean).join(' / '), qty: Number(get('qty')), cost_cents: D.amount(get('cost')) };
          }
          const line = type === 'quote' ? quote(target).body.lines.find(l => l.id === lineId) : snapshot.products.find(p => p.id === target);
          if (!line) throw Error('Selecciona un artículo o escribe uno nuevo.');
          return { name: line.name, qty: Number(get('qty')), cost_cents: D.amount(get('cost')), ...(type === 'quote' ? { quote_id: target, quote_line_id: lineId } : { product_id: target }) };
        }) };
      } else if (current.kind === 'import') { action = 'create_import'; payload = { carrier: v('carrier').trim(), reference: v('reference').trim(), mode: v('mode'), expected_on: v('expected_on') }; }
      else if (current.kind === 'package') { action = 'add_package'; payload = { import_id: current.id, tracking: v('tracking').trim(), business_date: v('business_date'), lines: [...fields.querySelectorAll('[data-package-line]')].map(el => ({ line_id: el.dataset.packageLine, qty: Number(el.querySelector('input').value) })).filter(l => l.qty > 0) }; }
      else if (current.kind === 'advance') { action = 'package_event'; payload = { id: current.id, expected: current.expected, state: current.next, business_date: v('business_date'), reason: v('reason') }; }
      else if (current.kind === 'cost') { action = 'import_cost'; payload = { id: current.id, revision: current.expected, freight_cents: D.amount(v('freight')), reported_lb: v('reported_lb'), rate_cents: D.amount(v('rate'), true), weight_base_cents: D.amount(v('weight_base'), true), weight_note: v('weight_note'), allocations: [...fields.querySelectorAll('[data-allocation-line]')].map(el => ({ line_id: el.dataset.allocationLine, amount_cents: D.amount(el.querySelector('input').value) })) }; }
      else if (current.kind === 'finish') { action = 'finish_line'; payload = { id: current.id, qty: Number(v('qty')), business_date: v('business_date'), reason: v('reason') }; }
      else if (current.kind === 'collect') { operation = 'collect'; payload = { saleId: quote(current.id).sale_id, accountId: v('account_id'), date: v('business_date'), amount: v('amount'), reference: v('reference') }; }
      else if (current.kind === 'adjust') { operation = 'adjust'; payload = { saleId: quote(current.id).sale_id, date: v('business_date'), amount: v('amount'), direction: v('direction'), reason: v('reason') }; }
      else if (current.kind === 'refund') { operation = 'encargo_refund'; payload = { quote_id: current.id, account_id: v('account_id'), business_date: v('business_date'), amount_cents: D.amount(v('amount')), reason: v('reason') }; }
      else if (current.kind === 'repay') { operation = 'personal_repayment'; payload = { payment_id: current.id, account_id: v('account_id'), business_date: v('business_date'), amount_cents: D.amount(v('amount')) }; }
      else if (current.kind === 'payment') {
        operation = 'procurement_payment'; payload = { [current.isPurchase ? 'purchase_id' : 'import_id']: current.id, business_date: v('business_date'), method: v('method'), invoice_cents: D.amount(v('invoice')), amount_cents: D.amount(v('amount')), gtq_cents: D.amount(v('gtq'), true), reference: v('reference'), ...(v('method') === 'bank' ? { account_id: v('account_id') } : v('method') === 'card' ? { obligation_id: v('obligation_id') } : { person: v('person').trim(), source_currency: v('source_currency') }) };
      }
      const signature = JSON.stringify({ action, operation, payload, file: file ? [file.name, file.size, file.lastModified] : null });
      if (current.signature && current.signature !== signature) current.key = crypto.randomUUID();
      current.signature = signature;
      busy = true; form.querySelectorAll('button,input,select,textarea').forEach(e => { e.disabled = true; });
      error.textContent = ''; let result;
      if (current.kind === 'direct') {
        current.directBody ||= structuredClone(payload.body);
        current.directDate ||= v('business_date');
        current.directStarted = true;
        result = await api.createDirect(current.directBody, current.directDate, current.key, current.confirmKey);
      }
      else if (action) result = await api.command(action, payload, current.key);
      else if (operation === 'collect') result = await window.Finance.cash.collect({ ...payload, requestKey: current.key }, file);
      else if (operation === 'adjust') result = await window.Finance.cash.adjustSale({ ...payload, requestKey: current.key });
      else result = await api.request(operation, payload, current.key, file);
      if (ticket !== revision || user !== window.adminIdentity?.id) return;
      dialog.close(); model = null; fields.replaceChildren(); busy = false;
      if (action === 'save_quote') { tab = 'quotes'; openCards.add(result); }
      if (action === 'create_purchase') tab = 'purchases';
      if (action === 'create_import') { tab = 'imports'; importSearch = ''; importStateFilter = 'all'; openCards.add(result); }
      await load();
      if (action === 'create_import' && current.pendingPurchaseId && ready) { openPurchaseImport(current.pendingPurchaseId, result); return; }
      if (ready) note(result?.pending || action === 'cancel_quote' && window.adminIdentity?.role !== 'admin' ? 'Solicitud enviada. No modifica saldos hasta su aprobación en Contabilidad.' : 'Registro guardado.');
    } catch (e) {
      if (ticket !== revision || user !== window.adminIdentity?.id) return;
      busy = false; form.querySelectorAll('button,input,select,textarea').forEach(el => { el.disabled = false; });
      syncManualFields();
      syncPurchaseCurrency();
      error.textContent = (e.message || 'No se pudo guardar.') + ' Si se interrumpió la conexión, reintenta con los mismos datos para evitar duplicados.';
      if (current.kind === 'direct' && current.directStarted) {
        form.querySelectorAll('input,select,textarea,[data-add-quote-line],[data-remove-proc-line]').forEach(el => { el.disabled = true; });
        error.textContent += ' Se conservan los datos del intento. Si cierras el formulario, actualiza para ver si quedó como encargo o borrador.';
      }
    }
  }
  root.addEventListener('click', e => { const b = e.target.closest('[data-proc-action]'); if (b && !b.disabled) openAction(b.dataset.procAction, b.dataset.id); });
  root.addEventListener('toggle', e => { const id = e.target.dataset.procCard; if (id) { if (e.target.open) openCards.add(id); else openCards.delete(id); } }, true);
  root.addEventListener('input', e => {
    if (e.target.id === 'procImportSearch') { importSearch = e.target.value.toLocaleLowerCase('es').trim(); filterImports(); return; }
    if (e.target.id !== 'procSearch') return;
    search = e.target.value.toLocaleLowerCase('es').trim();
    const visible = snapshot.quotes.filter(q => (filter === 'all' || q.state === filter) && [q.reference, q.body.customer, q.body.phone, ...q.body.lines.map(l => l.name)].join(' ').toLocaleLowerCase('es').includes(search));
    root.querySelector('#procQuoteList').innerHTML = visible.map(quoteCard).join('') || '<div class="proc-empty">No encontramos ese encargo.</div>';
  });
  root.addEventListener('change', e => {
    if (e.target.id === 'procFilter') { filter = e.target.value; render(); }
    if (e.target.id === 'procImportState') { importStateFilter = e.target.value; filterImports(); }
  });
  document.querySelector('#procurementNav').addEventListener('click', e => { const b = e.target.closest('[data-proc-tab]'); if (b) { tab = b.dataset.procTab; render(); } });
  dialog.addEventListener('click', e => {
    if (e.target.closest('[data-proc-close]') && !busy) { const reload = model?.directStarted; dialog.close(); model = null; fields.replaceChildren(); if (reload) load(); return; }
    if (busy) return;
    if (e.target.closest('[data-add-quote-line]')) { if (fields.querySelectorAll('.proc-quote-line').length >= 30) return; fields.querySelector('#procQuoteLines').insertAdjacentHTML('beforeend', quoteLine()); if (model?.kind === 'direct') foldDirectCosts(fields.querySelector('#procQuoteLines').lastElementChild); updateEstimate(); }
    if (e.target.closest('[data-add-buy-line]')) { if (fields.querySelectorAll('.proc-buy-line').length >= 100) return; fields.querySelector('#procBuyLines').insertAdjacentHTML('beforeend', purchaseLine()); syncPurchaseCurrency(); }
    if (e.target.closest('[data-remove-proc-line]')) { e.target.closest('.proc-line').remove(); updateEstimate(); }
    if (e.target.closest('[data-distribute-cost]')) {
      try {
        const total = D.amount(form.elements.namedItem('freight').value), costs = D.purchaseCosts(snapshot);
        const parts = [...fields.querySelectorAll('[data-allocation-line]')].map(el => { const l = snapshot.lines.find(l => l.id === el.dataset.allocationLine); const qty = contentForImport(model.id).filter(c => c.line_id === l.id).reduce((s, c) => s + Number(c.qty), 0); return { id: l.id, weight: Math.round(costs.get(l.id).amount * qty / Number(l.qty)) }; });
        for (const p of D.distribute(total, parts)) fields.querySelector(`[data-allocation-line="${p.id}"] input`).value = decimal(p.amount);
      } catch (e) { error.textContent = e.message; }
    }
  });
  form.addEventListener('input', () => { if (model?.kind === 'quote') updateEstimate(); });
  form.addEventListener('input', () => { if (model?.kind === 'direct') updateEstimate(); });
  form.addEventListener('change', event => {
    if (model?.kind === 'purchase' && event.target.name === 'currency') syncPurchaseCurrency();
    if (model?.kind === 'purchase' && event.target.name === 'destination') {
      syncManualFields();
    }
    if (model?.kind !== 'payment') return;
    const method = form.elements.namedItem('method').value;
    for (const kind of ['bank', 'card', 'personal']) fields.querySelector('[data-payment-' + kind + ']').hidden = method !== kind;
  });
  form.addEventListener('submit', submit);
  dialog.addEventListener('cancel', e => { if (busy) e.preventDefault(); else { const reload = model?.directStarted; model = null; fields.replaceChildren(); if (reload) load(); } });
  refresh.addEventListener('click', load);
  document.addEventListener('procurement:navigate', event => {
    if (!window.adminIdentity || !['summary', 'quotes', 'purchases', 'imports'].includes(event.detail?.tab)) return;
    tab = event.detail.tab;
    if (tab === 'imports' && event.detail.id) { importSearch = ''; importStateFilter = 'all'; }
    if (event.detail.id) openCards.add(event.detail.id);
    document.querySelector('[data-view="procurement"]').click(); render();
    const item = [...root.querySelectorAll('[data-proc-card]')].find(el => el.dataset.procCard === event.detail.id);
    if (item) item.scrollIntoView({ block: 'start' });
  });
  document.addEventListener('finance:changed', () => { if (window.adminIdentity && !busy) load(); });
  document.addEventListener('dirtytask:auth', e => {
    revision++; busy = false; ready = false; snapshot = null; model = null; openCards.clear(); search = ''; filter = 'all'; tab = 'summary';
    importSearch = ''; importStateFilter = 'all';
    if (dialog.open) dialog.close(); fields.replaceChildren(); error.textContent = ''; note(''); render();
    if (e.detail) load();
  });
  render(); if (window.adminIdentity) load();
})();

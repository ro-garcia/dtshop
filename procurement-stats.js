(() => {
  'use strict';
  const root = document.querySelector('#procurementStats'); if (!root) return;
  const R = window.ProcurementReport;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = v => new Intl.NumberFormat('es-GT', { style: 'currency', currency: 'GTQ' }).format(Number(v) / 100);
  const packageLabels = { purchased: 'Comprado / por llegar a Miami', miami: 'En Miami', transit: 'En tránsito a Guatemala', guatemala: 'Recibido en Guatemala' };
  const stages = { draft: 'Borrador', pending_purchase: 'Por comprar', partial_purchase: 'Compra parcial', purchased: 'Comprado', miami: 'En Miami', transit: 'En tránsito', guatemala: 'En Guatemala', partial_delivery: 'Entrega parcial', delivered: 'Entregado', cancelled: 'Cancelado', discarded: 'Descartado' };
  let data = null, revision = 0, loading = false, again = false, filters = { from: '', to: '' }, location = 'all';
  root.innerHTML = '<div class="proc-stats-heading"><div><p class="admin-kicker">COMPRAS / ENCARGOS / IMPORTACIONES</p><h2>La operación, a la vista.</h2></div><button id="refreshProcurementStats" class="refresh-icon" type="button" aria-label="Actualizar estadísticas de compras" title="Actualizar estadísticas de compras">↻</button></div><form id="procStatsFilters" class="proc-stats-filters"><label>Compras desde<input type="date" name="from" aria-label="Compras desde"></label><label>Compras hasta<input type="date" name="to" aria-label="Compras hasta"></label><button class="admin-button admin-button-dark" type="submit">Ver período</button><button class="admin-button admin-button-quiet" id="procStatsAll" type="button">Todo el historial</button></form><p class="proc-meta">El filtro selecciona compras por su fecha. Los saldos, costos y ubicaciones muestran su situación actual; no son un corte histórico.</p><p id="procStatsStatus" class="section-feedback" role="status"></p><div id="procStatsBody"></div>';
  const form = root.querySelector('form'), status = root.querySelector('#procStatsStatus'), body = root.querySelector('#procStatsBody'), refresh = root.querySelector('#refreshProcurementStats');
  const row = (label, value) => `<div class="proc-row"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;
  const open = (tab, id, label) => `<button type="button" class="text-button" data-proc-stat-tab="${tab}" data-id="${esc(id || '')}">${esc(label)}</button>`;
  const metric = (id, label, value, hint, negative = false) => `<article class="proc-stat-kpi"><span>${esc(label)}</span><strong data-proc-stat="${id}"${negative ? ' class="proc-stat-negative"' : ''}>${esc(value)}</strong><small>${esc(hint)}</small></article>`;
  function setStatus(text, error = false) { status.textContent = text; status.dataset.state = error ? 'error' : 'quiet'; document.dispatchEvent(new CustomEvent('procurement:statistics-status', { detail: { text, error } })); }
  function render() {
    document.dispatchEvent(new CustomEvent('procurement:statistics', { detail: { snapshot: data } }));
    refresh.disabled = !window.adminIdentity || loading;
    form.querySelectorAll('input,button').forEach(el => { el.disabled = !data; });
    if (!data) { body.replaceChildren(); return; }
    const r = R.report(data, filters), t = r.totals;
    const uncertain = t.pendingFreight || t.estimatedExchangePurchases || t.unassignedUnits;
    const marginLabel = !t.deliveredCount && t.deliveredUnknownCount ? 'Por confirmar' : money(t.deliveredMargin);
    body.innerHTML = `<div class="proc-stats-kpis">${metric('investment', 'Inversión registrada', money(t.investment), uncertain ? 'Mercadería + flete identificado; hay costos por confirmar.' : 'Mercadería + transporte, sin duplicar sus pagos.')}${metric('collected', 'Cobrado a clientes', money(t.collected), 'Neto de devoluciones; puede incluir dinero de mensajería.')}${metric('due', 'Saldo por cobrar', money(t.due), 'Encargos activos; solicitudes pendientes excluidas.')}${metric('margin', 'Margen de encargos entregados', marginLabel, `${t.deliveredCount} con costos completos · ${t.deliveredUnknownCount} entregados por confirmar.`, t.deliveredMargin < 0)}${metric('transit', 'Paquetes en tránsito', String(t.packagesInTransit), `${t.packages} paquetes en total · ${t.overdueImports} importaciones atrasadas.`)}${metric('unassigned', 'Unidades por importar', String(t.unassignedUnits), `${t.pendingPurchases} compras con unidades aún sin asignar.`)}</div><p class="proc-stats-explanation">El margen es venta menos compra y transporte de los encargos entregados completos. Se muestra antes de mensajería local, comisiones de venta, gastos generales e impuestos; no equivale al dinero disponible ni incluye ganancias por vender inventario propio.</p>
      <div class="proc-grid"><article class="proc-panel"><h3>Inversión y pagos</h3>${row('Costo de mercadería', money(t.goods))}${row('Transporte registrado / asignado', money(t.freight))}${row('Pagado a proveedores y transportistas', money(t.paid))}${row('Pendiente a proveedores · equivalente GTQ', money(t.goodsDue))}${row('Transporte pendiente de pago', money(t.freightDue))}${row('Compras destinadas a inventario propio', money(t.ownInventoryCost))}${row('Compras USD con cambio aún estimado', t.estimatedExchangePurchases)}${row('Importaciones con flete por confirmar', t.pendingFreight)}<p class="proc-meta">Los pagos incluyen tarjeta y adelantos personales. Pagar después la tarjeta o reembolsar al socio no vuelve a sumar inversión. El saldo USD sin pagar se valora al cambio de referencia.</p>${open('purchases', '', 'Ver compras')}</article><article class="proc-panel"><h3>Ventas, cobros y margen</h3>${row('Ventas acordadas · encargos activos', money(t.sales))}${row('Cobros directos netos', money(t.directCollected))}${row('Cobrado al cliente por mensajería', money(t.courierCollected))}${row('Devoluciones a clientes pendientes', money(t.refundPending))}${row('Margen previsto · costos completos, sin entregar', money(t.projectedMargin))}${row('Encargos con costos pendientes', t.unknownCount)}${row('Solicitudes pendientes · sin efecto en saldos', t.pendingRequests)}<p class="proc-meta">Los encargos sin costo completo no aportan una ganancia confirmada. Los importes retenidos por mensajería y otros gastos se revisan en Contabilidad.</p>${open('quotes', '', 'Ver encargos')}</article></div>
      <div class="proc-grid"><article class="proc-panel"><h3>¿Dónde están los paquetes?</h3><p class="proc-meta">Selecciona una ubicación para filtrar el listado de paquetes.</p><div class="proc-stat-locations" role="group" aria-label="Ubicación de paquetes"><button type="button" data-proc-stat-location="all" aria-pressed="${location === 'all'}">Todos · ${t.packages} paquetes</button>${Object.entries(packageLabels).map(([key, label]) => { const item = r.packageStates[key], max = Math.max(1, ...Object.values(r.packageStates).map(s => s.packages)); return `<button type="button" data-proc-stat-location="${key}" aria-pressed="${location === key}"><span><span>${esc(label)}</span><strong>${item.packages} ${item.packages === 1 ? 'paquete' : 'paquetes'} · ${item.units} ${item.units === 1 ? 'unidad' : 'unidades'}</strong></span><span class="stats-bar"><i style="width:${Math.round(item.packages / max * 100)}%"></i></span></button>`; }).join('')}</div><p class="proc-meta">La ubicación es el último avance del paquete. La entrega al cliente se muestra por separado en el estado del encargo.</p>${open('imports', '', 'Ver importaciones y compras pendientes')}</article><article class="proc-panel"><h3>Encargos por estado</h3><div class="proc-stat-stages">${Object.entries(stages).filter(([key]) => r.quoteStates[key]).map(([key, label]) => row(label, r.quoteStates[key])).join('') || '<p>No hay encargos vinculados a esta selección.</p>'}</div><p class="proc-meta">${r.filtered ? 'Solo encargos vinculados con compras del período.' : 'Incluye borradores y cancelados; estos no se suman a las ventas activas.'}</p></article></div>
      ${packageTable(r)}${quoteTable(r)}${r.filtered ? '<p class="proc-stats-explanation">Cuando un paquete o encargo reúne compras de distintos períodos, se muestran las unidades y los importes de la selección. Los cobros y ventas compartidos se prorratean por el precio de sus artículos; el transporte utiliza el reparto registrado.</p>' : ''}`;
  }
  function packageTable(r) {
    const rows = r.packages.filter(p => location === 'all' || p.state === location).map(p => {
      const im = r.imports.find(i => i.id === p.import_id);
      const late = im.expected_on && im.expected_on < r.today && p.state !== 'guatemala';
      const destinations = [...new Set(p.lines.map(l => l.quote_id ? data.quotes.find(q => q.id === l.quote_id)?.body.customer || 'Cliente' : 'Inventario propio'))];
      return { p, im, late, destinations };
    }).sort((a, b) => Number(b.late) - Number(a.late) || a.p.event_on.localeCompare(b.p.event_on) || a.p.id.localeCompare(b.p.id));
    return `<article class="proc-panel proc-stats-table"><h3>Paquetes · ${esc(location === 'all' ? 'todas las ubicaciones' : packageLabels[location])}</h3><div class="table-wrap"><table class="admin-table"><thead><tr><th>PAQUETE / IMPORTACIÓN</th><th>TRANSPORTISTA</th><th>CONTENIDO</th><th>UBICACIÓN / FECHA REAL</th><th>LLEGADA ESTIMADA</th><th></th></tr></thead><tbody>${rows.map(({ p, im, late, destinations }) => `<tr><td><strong>${esc(p.tracking)}</strong><small>${esc(im.reference)}</small></td><td>${esc(im.carrier)}<small>${im.mode === 'air' ? 'Aéreo' : 'Económico'}</small></td><td>${p.units} ${p.units === 1 ? 'unidad' : 'unidades'}<small>${destinations.map(esc).join(' · ')}</small></td><td>${esc(packageLabels[p.state])}<small>${esc(p.event_on)}</small></td><td${late ? ' class="proc-stat-negative"' : ''}>${esc(im.expected_on || 'Sin fecha')}${late ? '<small>Atrasada</small>' : ''}</td><td>${open('imports', im.id, 'Ver importación')}</td></tr>`).join('') || '<tr><td colspan="6">No hay paquetes en esta selección.</td></tr>'}</tbody></table></div></article>`;
  }
  function quoteTable(r) {
    return `<article class="proc-panel proc-stats-table"><h3>Rentabilidad y saldos por encargo</h3><div class="table-wrap"><table class="admin-table"><thead><tr><th>ENCARGO / CLIENTE</th><th>ESTADO</th><th>VENTA</th><th>COSTO IDENTIFICADO</th><th>MARGEN</th><th>COBRADO / PENDIENTE</th></tr></thead><tbody>${r.quotes.map(q => `<tr><td>${open('quotes', q.id, q.reference)}<small>${esc(q.customer)}</small>${q.prorated ? `<small>${q.selectedQty} de ${q.totalQty} unidades · importes prorrateados</small>` : ''}</td><td>${esc(stages[q.stage] || q.stage)}</td><td>${esc(money(q.sales))}</td><td>${esc(money(q.cost))}${q.incomplete ? '<small>Parcial · faltan costos</small>' : ''}</td><td${q.margin < 0 ? ' class="proc-stat-negative"' : ''}>${q.stage === 'cancelled' ? 'No aplica' : q.margin == null ? 'Por confirmar' : esc(money(q.margin))}${q.margin != null ? '<small>' + (q.delivered ? 'Entregado · costos completos' : 'Previsto · pendiente de entrega') + '</small>' : ''}</td><td>${esc(money(q.collected))}<small>Pendiente: ${esc(money(q.due))}</small></td></tr>`).join('') || '<tr><td colspan="6">No hay encargos confirmados vinculados a esta selección.</td></tr>'}</tbody></table></div></article>`;
  }
  async function load() {
    if (!window.adminIdentity) return;
    if (loading) { again = true; return; }
    const ticket = ++revision, user = window.adminIdentity.id;
    loading = true; refresh.disabled = true; setStatus('Actualizando estadísticas…');
    try {
      const next = await window.Procurement.load();
      if (ticket !== revision || user !== window.adminIdentity?.id) return;
      data = next; form.querySelectorAll('input').forEach(el => { el.max = data.today; }); render();
      setStatus('Datos actualizados · ' + new Intl.DateTimeFormat('es-GT', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Guatemala' }).format(new Date()));
    } catch (e) { if (ticket === revision && user === window.adminIdentity?.id) setStatus('No se pudieron actualizar las estadísticas. ' + (data ? 'Los datos visibles pueden ser anteriores. ' : '') + (e.message || 'Reintenta.'), true); }
    finally { if (ticket === revision) { loading = false; refresh.disabled = false; if (again) { again = false; load(); } } }
  }
  form.addEventListener('submit', e => {
    e.preventDefault(); if (!data) return;
    const next = { from: form.elements.from.value, to: form.elements.to.value };
    try { R.report(data, next); filters = next; render(); setStatus('Filtro aplicado a las compras. Los estados y saldos son actuales.'); }
    catch (error) { setStatus('Filtro no aplicado. ' + error.message, true); }
  });
  root.querySelector('#procStatsAll').addEventListener('click', () => { filters = { from: '', to: '' }; form.reset(); render(); setStatus('Todo el historial · estados y saldos actuales.'); });
  refresh.addEventListener('click', load);
  root.addEventListener('click', e => {
    const filter = e.target.closest('[data-proc-stat-location]'); if (filter) { location = filter.dataset.procStatLocation; render(); return; }
    const link = e.target.closest('[data-proc-stat-tab]'); if (link) document.dispatchEvent(new CustomEvent('procurement:navigate', { detail: { tab: link.dataset.procStatTab, id: link.dataset.id } }));
  });
  document.addEventListener('finance:changed', load);
  document.addEventListener('finance:loaded', load);
  document.addEventListener('dirtytask:auth', e => { revision++; loading = false; again = false; data = null; filters = { from: '', to: '' }; location = 'all'; form.reset(); setStatus(''); render(); if (e.detail) load(); });
  render(); if (window.adminIdentity) load();
})();

window.Procurement = (() => {
  'use strict';
  let generation = 0;
  const staff = () => ['partner_ops', 'partner_finance', 'admin'].includes(window.adminIdentity?.role);
  async function rpc(name, args = {}, optional = false) {
    if (!staff() || !window.dirtytaskSupabase) throw Error('Inicia sesión con una cuenta autorizada.');
    const revision = generation, id = window.adminIdentity.id;
    const { data, error } = await window.dirtytaskSupabase.schema('dtshop').rpc(name, args);
    if (revision !== generation || id !== window.adminIdentity?.id) throw Error('La sesión cambió. Vuelve a cargar Encargos.');
    if (['PGRST202', '42883', '42P01'].includes(error?.code)) {
      if (optional) return null;
      throw Error('Encargos aún no está habilitado. Instala sql/procurement-integration.sql después de las integraciones financiera y de roles.');
    }
    if (error) throw error;
    return data;
  }
  document.addEventListener('dirtytask:auth', () => { generation++; });
  return Object.freeze({
    async load() {
      const [data, manual] = await Promise.all([rpc('procurement_snapshot'), rpc('procurement_manual_enabled', {}, true)]);
      for (const key of ['quotes', 'purchases', 'lines', 'imports', 'packages', 'contents', 'allocations', 'payments', 'repayments', 'events', 'requests', 'accounts', 'cards', 'products']) {
        if (!Array.isArray(data?.[key])) throw Error('La respuesta de Encargos está incompleta.');
      }
      return { ...data, manual_items_enabled: manual === true };
    },
    async command(action, payload, key) {
      if (!['partner_ops', 'admin'].includes(window.adminIdentity?.role)) throw Error('La gestión de encargos corresponde a Operaciones.');
      const id = await rpc('procurement_command', { p_key: key, p_action: action, p_payload: payload });
      document.dispatchEvent(new Event('finance:changed'));
      if (action === 'finish_line') document.dispatchEvent(new Event('dirtytask:order-stock-updated'));
      return id;
    },
    async createDirect(body, date, saveKey, confirmKey) {
      if (!['partner_ops', 'admin'].includes(window.adminIdentity?.role)) throw Error('La gestión de encargos corresponde a Operaciones.');
      if (!saveKey || !confirmKey || saveKey === confirmKey) throw Error('Faltan las claves de registro del encargo.');
      const id = await rpc('procurement_command', { p_key: saveKey, p_action: 'save_quote', p_payload: { body } });
      await rpc('procurement_command', { p_key: confirmKey, p_action: 'confirm_quote', p_payload: {
        id, revision: 1, business_date: date,
        reason: 'Encargo directo acordado con el cliente. Los costos pendientes se completarán en Compras e Importaciones.'
      } });
      document.dispatchEvent(new Event('finance:changed'));
      return id;
    },
    async request(operation, payload, key, file) {
      return window.Finance.procurementRequest({ operation, payload, requestKey: key }, file);
    }
  });
})();

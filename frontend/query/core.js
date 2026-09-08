/* core.js — 全平台查询总线（壳窗口持有）。
 * 各能力页把本页 API register(id, api)；助手只读 PA.query.get(id)。
 * 不算数、不读 CSV。挂载与恢复见 host.js。保留名不可当作数据源 id。
 */
(function (root, factory) {
  var bus = factory();
  root.PA = root.PA || {};
  root.PA.query = bus;
  if (typeof module !== 'undefined' && module.exports) { module.exports = bus; }
})(typeof globalThis !== 'undefined' ? globalThis
    : typeof window !== 'undefined' ? window
    : typeof self !== 'undefined' ? self
    : this,
function () {
  'use strict';

  var RESERVED = {
    register: 1, unregister: 1, get: 1, has: 1, list: 1
  };
  var sources = Object.create(null);

  function normId(id) {
    return String(id == null ? '' : id).trim();
  }

  function register(id, api) {
    var key = normId(id);
    if (!key || RESERVED[key]) return false;
    if (!api || (typeof api !== 'object' && typeof api !== 'function')) return false;
    sources[key] = api;
    bus[key] = api;
    return true;
  }

  function unregister(id) {
    var key = normId(id);
    if (!key || !Object.prototype.hasOwnProperty.call(sources, key)) return false;
    delete sources[key];
    delete bus[key];
    return true;
  }

  function get(id) {
    var key = normId(id);
    return key && Object.prototype.hasOwnProperty.call(sources, key) ? sources[key] : null;
  }

  function has(id) {
    return get(id) != null;
  }

  function list() {
    return Object.keys(sources);
  }

  var bus = {
    register: register,
    unregister: unregister,
    get: get,
    has: has,
    list: list
  };
  return bus;
});

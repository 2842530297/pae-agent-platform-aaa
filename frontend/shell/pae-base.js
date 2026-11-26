/* 从当前地址算出应用根。部署前缀只存在于浏览器地址栏，镜像里不写死。 */
(function (root) {
  var APP = {
    shell: 1, agent: 1, query: 1, skills: 1, assets: 1, gradio_api: 1, api: 1,
    'workload-analysis': 1, 'kv-calculator': 1, 'vllm-scheduler': 1,
    'host-analysis': 1, 'vllm-model-visualize': 1, 'community-daily': 1, guide: 1
  };

  function appRoot() {
    var parts = String(root.location.pathname || '/').split('/').filter(Boolean);
    var last = parts[parts.length - 1] || '';
    if (last && /\.[a-z0-9]+$/i.test(last)) parts.pop();
    last = parts[parts.length - 1] || '';
    if (APP[last]) parts.pop();
    return root.location.origin + '/' + parts.join('/') + (parts.length ? '/' : '');
  }

  root.paeAppRoot = appRoot;
  root.paeUrl = function (path) {
    return new URL(String(path || '').replace(/^\/+/, ''), appRoot()).href;
  };
})(window);

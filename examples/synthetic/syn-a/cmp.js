// SYN-A consent shim (stands in for the site's CMP). The choice lives in the site's own sessionStorage under a
// site key; trackmaru itself stores no consent. On every page load it re-applies the stored choice.
(function () {
  var KEY = 'syn_a_cmp_choice';
  function apply(choice) {
    if (typeof window.trackmaru === 'function') window.trackmaru('consent', choice);
  }
  window.synCmp = function (choice) {
    try { sessionStorage.setItem(KEY, choice); } catch { /* storage blocked */ }
    apply(choice);
  };
  var saved = null;
  try { saved = sessionStorage.getItem(KEY); } catch { /* storage blocked */ }
  if (saved === 'granted' || saved === 'denied') apply(saved);
})();

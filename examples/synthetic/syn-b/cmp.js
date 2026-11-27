// SYN-B consent shim (stands in for the site's CMP). The choice lives in the site's own sessionStorage under a
// site key; trackmaru itself stores no consent. On every document load it re-applies the stored choice.
(function () {
  var KEY = 'syn_b_cmp_choice';
  function apply(choice) {
    if (typeof window.trackmaru === 'function') window.trackmaru('consent', choice);
  }
  function choose(choice) {
    try { sessionStorage.setItem(KEY, choice); } catch { /* storage blocked */ }
    apply(choice);
  }
  document.addEventListener('click', function (e) {
    if (e.target.id === 'cmp-accept') choose('granted');
    if (e.target.id === 'cmp-decline') choose('denied');
  });
  var saved = null;
  try { saved = sessionStorage.getItem(KEY); } catch { /* storage blocked */ }
  if (saved === 'granted' || saved === 'denied') apply(saved);
})();

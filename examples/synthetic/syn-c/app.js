// SYN-C app: native Web Components (customElements.define + attachShadow) under a strict CSP (no inline script or
// style anywhere; this file and cmp.js come from the site's own origin). Hash routes (#/…) only change what
// <syn-view> shows; the SDK reads the route itself (data-hash-routing="on").
(function () {
  function route() {
    var h = location.hash;
    if (h.indexOf('#/u/') === 0) return 'orders';
    if (h.indexOf('#/catalog') === 0) return 'catalog';
    return 'home';
  }

  class SynView extends HTMLElement {
    connectedCallback() {
      this.render = () => { this.textContent = 'View: ' + route(); };
      addEventListener('hashchange', this.render);
      this.render();
    }
    disconnectedCallback() {
      removeEventListener('hashchange', this.render);
    }
  }

  class SynCard extends HTMLElement {
    constructor() {
      super();
      var root = this.attachShadow({ mode: 'open' });
      var h = document.createElement('h2');
      h.textContent = 'Catalog';
      var p = document.createElement('p');
      p.textContent = 'SENTINEL_TEXT';
      root.append(h, p, document.createElement('slot'));
    }
  }

  class SynChatButton extends HTMLElement {
    constructor() {
      super();
      var root = this.attachShadow({ mode: 'open' });
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Chat';
      b.addEventListener('click', function () { b.textContent = 'Chat opened'; });
      root.append(b);
    }
  }

  customElements.define('syn-view', SynView);
  customElements.define('syn-card', SynCard);
  customElements.define('syn-chat-button', SynChatButton);
})();

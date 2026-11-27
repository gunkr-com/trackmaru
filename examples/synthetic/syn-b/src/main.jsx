// SYN-B React app (React 19, react-dom/client). History-API router with hooks, a section rendered LATE_MS after
// the home view mounts (useEffect + setTimeout), async forms that render their data-tm-success element after the
// site backend answers, a modal form, outbound links. Bundled in memory by e2e/support/react-fixture.ts and
// served as /app.js. Synthetic content only; hosts are reserved names.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

const LATE_MS = 2000;

function useRoute() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  const go = (to) => {
    if (to !== location.pathname) history.pushState(null, '', to);
    setPath(to);
  };
  return [path, go];
}

function Link({ to, go, ...rest }) {
  return (
    <a
      href={to}
      onClick={(e) => {
        e.preventDefault();
        go(to);
      }}
      {...rest}
    />
  );
}

/** POST the form to the site backend; `onOk` runs after a successful response. */
async function send(path, form, onOk) {
  const body = JSON.stringify(Object.fromEntries(new FormData(form)));
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  if ((await r.json()).ok) onOk();
}

function Home() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), LATE_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <>
      <section data-tm-section="hero" className="hero">
        <h1>Synthetic studio</h1>
        <p>SENTINEL_TEXT</p>
      </section>
      {late && (
        <section data-tm-section="late_offers" className="late">
          <h2>Late offers</h2>
        </section>
      )}
      <div className="filler" />
    </>
  );
}

function Services({ go }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(0);
  return (
    <>
      <section data-tm-section="services" className="services">
        <h1>Services</h1>
        <p>
          <Link id="cta-contact" to="/b" go={go} data-tm-click="cta_contact">
            Contact us
          </Link>
        </p>
        <p>
          <button id="open-modal" type="button" data-tm-click="open_modal" onClick={() => setOpen(true)}>
            Newsletter
          </button>
        </p>
        <p>
          <a id="out-chat" href="https://chat.example/syn-b" target="_blank" rel="noopener">
            Chat with us
          </a>{' '}
          <a id="out-social" href="https://social.example/syn-b?ref=SENTINEL_Q" data-tm-click="social">
            Follow us
          </a>
        </p>
        {open && (
          <div id="modal" className="modal" role="dialog" aria-label="Newsletter">
            <form
              id="newsletter"
              data-tm-form="newsletter"
              onSubmit={(e) => {
                e.preventDefault();
                void send('/subscribe', e.currentTarget, () => setDone((n) => n + 1));
              }}
            >
              <input id="nl-email" name="email" defaultValue="sentinel.input@syn-b.example" /> <button id="nl-send">Subscribe</button>
            </form>
            {done > 0 && (
              <p key={done} data-tm-success="newsletter">
                Subscribed.
              </p>
            )}
          </div>
        )}
      </section>
      <div className="filler" />
    </>
  );
}

function Contact() {
  const [done, setDone] = useState(0);
  return (
    <>
      <section data-tm-section="contact" className="contact">
        <h1>Contact</h1>
        <form
          id="inquiry"
          data-tm-form="inquiry"
          onSubmit={(e) => {
            e.preventDefault();
            void send('/inquiry', e.currentTarget, () => setDone((n) => n + 1));
          }}
        >
          <input id="email" name="email" defaultValue="sentinel.input@syn-b.example" />
          <textarea id="msg" name="message" defaultValue="SENTINEL_MSG" /> <button id="send">Send</button>
        </form>
        {/* a new element per answered submit: success must still count once per page and label */}
        {done > 0 && (
          <p key={done} data-tm-success="inquiry">
            Thanks, we will reply soon.
          </p>
        )}
        <p>
          <button id="apply-utm" type="button" onClick={() => history.replaceState(null, '', location.pathname + '?utm_source=x')}>
            Show newsletter visitors
          </button>{' '}
          <a id="to-top" href="#top">
            Back to top
          </a>
        </p>
      </section>
      <div className="filler" />
    </>
  );
}

function App() {
  const [path, go] = useRoute();
  return (
    <>
      <nav id="top">
        <Link id="nav-home" to="/" go={go}>
          Home
        </Link>{' '}
        <Link id="nav-services" to="/a" go={go}>
          Services
        </Link>{' '}
        <Link id="nav-contact" to="/b" go={go}>
          Contact
        </Link>{' '}
        <a id="nav-help" href="/away/">
          Help center
        </a>
      </nav>
      <main>{path === '/a' ? <Services go={go} /> : path === '/b' ? <Contact /> : <Home key={path} />}</main>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);

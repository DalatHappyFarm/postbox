/* Postbox web widget loader. Works as a classic or a module script:
   <script src="https://<your-postbox>/widget.js" data-key="pbk_..." referrerpolicy="no-referrer" async></script>
   Without data-key, call Postbox.init({ key, endpoint }) from your own code.
   Calls to Postbox.identify(), setContext(), reset(), open() and setScreen() before the widget has loaded are queued and run in order. */
(() => {
  if (window.Postbox) return;
  const me = document.currentScript || document.querySelector('script[src*="/widget.js"][data-key]') || document.querySelector('script[src*="/widget.js"]');
  if (!me) return console.warn("Postbox: the widget script tag was not found.");
  const queue = [];
  let started = false;
  const start = (init) => {
    if (started) return;
    started = true;
    import(new URL("widget/app.js", me.src).href)
      .then((m) => m.start(me, queue, init))
      .catch((e) => console.warn("Postbox: the widget could not load.", e));
  };
  const api = { init: (options) => (options && options.key ? start(options) : console.warn("Postbox: init needs a key.")) };
  for (const m of ["open", "setScreen", "identify", "setContext", "reset"]) api[m] = (...args) => { queue.push([m, args]); };
  window.Postbox = api;
  if (me.dataset.key) start({});
  else setTimeout(() => started || console.warn("Postbox: add data-key to the widget script tag, or call Postbox.init({ key })."), 3000);
})();

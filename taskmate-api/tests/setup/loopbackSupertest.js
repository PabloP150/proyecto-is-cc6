// supertest starts each app with listen(0), which binds every interface (::), and then sends
// the request to 127.0.0.1. On macOS another program (Docker, a local LLM server, the
// editor...) may already be listening on that same port at 127.0.0.1, and the request reaches
// that program instead: a random test failed with a 404 or "socket hang up" about once in five
// runs. Here the app listens on 127.0.0.1, so the system picks a port that is free there.
// Listening on a given address is asynchronous, so the request waits for it before it is sent.
const Test = require('supertest/lib/test');

const { serverAddress, end } = Test.prototype;
const PENDING = Symbol('loopbackListening');

Test.prototype.serverAddress = function loopbackServerAddress(app, path) {
    if (app.address()) return serverAddress.call(this, app, path);
    if (!app[PENDING]) {
        // This request started the app, so it closes it when it ends, as supertest does.
        this._server = app;
        app[PENDING] = new Promise((resolve, reject) => {
            app.once('error', reject);
            app.listen(0, '127.0.0.1', () => {
                app.off('error', reject);
                delete app[PENDING];
                resolve();
            });
        });
    }
    this._loopback = { listening: app[PENDING], path };
    return `http://127.0.0.1${path}`; // replaced by the real address once the app listens
};

Test.prototype.end = function loopbackEnd(fn) {
    const pending = this._loopback;
    if (!pending) return end.call(this, fn);
    this._loopback = null;
    pending.listening.then(
        () => {
            this.url = serverAddress.call(this, this.app, pending.path);
            end.call(this, fn);
        },
        (err) => fn(err)
    );
    return this;
};

// See tests/setup/loopbackSupertest.js: the app under test must listen on 127.0.0.1 only.
const http = require('http');
const request = require('supertest');

test('supertest starts the app on 127.0.0.1, where its requests go', async () => {
    const server = http.createServer((req, res) => res.end(server.address().address));

    const res = await request(server).get('/');

    expect(res.text).toBe('127.0.0.1');
    expect(server.listening).toBe(false); // closed after the request, as before
});

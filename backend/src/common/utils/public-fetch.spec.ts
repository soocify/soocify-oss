import axios from 'axios';
import * as http from 'http';
import { AddressInfo } from 'net';
import { publicFetchOptions, PrivateAddressError } from './public-fetch';

describe('publicFetchOptions', () => {
  let server: http.Server;
  let port: number;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/bounce') {
        res.writeHead(302, { Location: `http://127.0.0.1:${port}/secret` });
        return res.end();
      }
      res.end('internal secret');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it.each(['http://127.0.0.1/x', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://localhost/', 'file:///etc/passwd'])(
    'refuses %s before connecting',
    (url) => {
      expect(() => publicFetchOptions(url)).toThrow(PrivateAddressError);
    },
  );

  it('refuses a name that resolves to a private address (checked in the socket lookup)', async () => {
    const guarded = publicFetchOptions('http://example.com/');
    // "localhost" reaches the agent's lookup here because the literal check ran on another URL.
    await expect(axios.get(`http://localhost:${port}/secret`, guarded)).rejects.toThrow(/private network/);
  });

  it('refuses a redirect into a private address', async () => {
    const guarded = publicFetchOptions('http://example.com/');
    // The first hop is the test server itself, so bypass its lookup to reach the redirect.
    const { httpAgent, ...rest } = guarded;
    await expect(axios.get(`http://127.0.0.1:${port}/bounce`, rest)).rejects.toThrow(/private network/);
  });

  it('allows own local media files with maxRedirects: 0 in non-production, but blocks own redirecting routes like /s/:code', () => {
    process.env.API_URL = 'http://localhost:3001';
    expect(publicFetchOptions('http://localhost:3001/api/v1/media/files/a/b.jpg')).toEqual({
      maxRedirects: 0,
    });
    expect(() => publicFetchOptions('http://localhost:3001/s/abc')).toThrow(PrivateAddressError);
    delete process.env.API_URL;
  });
});

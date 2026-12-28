import { isPrivateAddress } from './mcp-media';

describe('isPrivateAddress', () => {
  it('lets ordinary public addresses through', () => {
    for (const address of ['104.16.1.1', '8.8.8.8', '172.67.1.1', '2606:4700::6810:1', '::ffff:104.16.1.1']) {
      expect(isPrivateAddress(address)).toBe(false);
    }
  });

  it('refuses loopback, private, link-local and metadata addresses', () => {
    for (const address of [
      '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
      '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', 'not-an-ip',
    ]) {
      expect(isPrivateAddress(address)).toBe(true);
    }
  });
});

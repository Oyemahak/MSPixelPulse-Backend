import test from 'node:test';
import assert from 'node:assert/strict';
import { AuditInputError, MAX_URL_LENGTH, ipv6Groups, isPublicAddress, normalizeAuditUrl, validateTarget } from './netGuard.js';

const blockedV4 = {
  '0.0.0.0/8': ['0.0.0.0', '0.1.2.3', '0.255.255.255'],
  '10.0.0.0/8': ['10.0.0.0', '10.0.0.1', '10.255.255.255'],
  '100.64.0.0/10': ['100.64.0.0', '100.64.0.1', '100.100.100.100', '100.127.255.255'],
  '127.0.0.0/8': ['127.0.0.0', '127.0.0.1', '127.1.2.3', '127.255.255.255'],
  '169.254.0.0/16': ['169.254.0.0', '169.254.0.1', '169.254.169.254', '169.254.255.255'],
  '172.16.0.0/12': ['172.16.0.0', '172.16.0.1', '172.20.10.5', '172.31.255.255'],
  '192.0.0.0/24': ['192.0.0.0', '192.0.0.8', '192.0.0.255'],
  '192.0.2.0/24': ['192.0.2.0', '192.0.2.1', '192.0.2.255'],
  '192.88.99.0/24': ['192.88.99.1'],
  '192.168.0.0/16': ['192.168.0.0', '192.168.0.1', '192.168.1.1', '192.168.255.255'],
  '198.18.0.0/15': ['198.18.0.0', '198.18.0.1', '198.19.255.255'],
  '198.51.100.0/24': ['198.51.100.0', '198.51.100.7', '198.51.100.255'],
  '203.0.113.0/24': ['203.0.113.0', '203.0.113.9', '203.0.113.255'],
  '224.0.0.0/4': ['224.0.0.0', '224.0.0.1', '239.255.255.255'],
  '240.0.0.0/4': ['240.0.0.0', '240.0.0.1', '255.255.255.254', '255.255.255.255'],
};

for (const [range, addresses] of Object.entries(blockedV4)) {
  test(`IPv4 ${range} is not public`, () => {
    for (const address of addresses) assert.equal(isPublicAddress(address), false, address);
  });
}

test('addresses just outside each blocked IPv4 range are public', () => {
  const edges = [
    '1.0.0.0', '9.255.255.255', '11.0.0.0', '100.63.255.255', '100.128.0.0', '126.255.255.255', '128.0.0.0',
    '169.253.255.255', '169.255.0.0', '172.15.255.255', '172.32.0.0', '191.255.255.255', '192.0.1.0', '192.0.3.0',
    '192.88.98.255', '192.88.100.0', '192.167.255.255', '192.169.0.0', '198.17.255.255', '198.20.0.0',
    '198.51.99.255', '198.51.101.0', '203.0.112.255', '203.0.114.0', '223.255.255.255',
  ];
  for (const address of edges) assert.equal(isPublicAddress(address), true, address);
});

test('ordinary public IPv4 and IPv6 addresses are public', () => {
  for (const address of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '208.80.154.224', '2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:81b::200e', '[2606:4700:4700::1111]']) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

const blockedV6 = {
  'unspecified ::': ['::', '0:0:0:0:0:0:0:0'],
  'loopback ::1': ['::1', '0:0:0:0:0:0:0:1', '[::1]'],
  'unique-local fc00::/7': ['fc00::', 'fc00::1', 'fd12:3456:789a::1', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  'link-local fe80::/10': ['fe80::', 'fe80::1', 'fe80::1%eth0', 'febf:ffff::1'],
  'site-local fec0::/10 (deprecated)': ['fec0::1'],
  'multicast ff00::/8': ['ff00::', 'ff02::1', 'ff0e::1', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  'IPv4-mapped ::ffff:a.b.c.d': ['::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::ffff:192.168.1.1', '::ffff:8.8.8.8', '::ffff:7f00:1', '::ffff:808:808', '0:0:0:0:0:ffff:7f00:1'],
  'IPv4-compatible ::a.b.c.d': ['::127.0.0.1', '::10.0.0.1', '::8.8.8.8', '::7f00:1'],
  'NAT64 64:ff9b::/96': ['64:ff9b::', '64:ff9b::7f00:1', '64:ff9b::127.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b::8.8.8.8', '64:ff9b:1::1'],
  'documentation 2001:db8::/32': ['2001:db8::', '2001:db8::1', '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff', '3fff::1'],
  'Teredo / IETF 2001::/23': ['2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:1ff::1'],
  '6to4 2002::/16': ['2002::1', '2002:7f00:1::1', '2002:c0a8:101::1'],
  'outside global unicast': ['100::1', '4000::1', 'a000::1', 'e000::1'],
};

for (const [label, addresses] of Object.entries(blockedV6)) {
  test(`IPv6 ${label} is not public`, () => {
    for (const address of addresses) assert.equal(isPublicAddress(address), false, address);
  });
}

test('anything that is not an IP address is not public', () => {
  for (const value of ['', 'localhost', 'example.com', '1.2.3', '1.2.3.4.5', '256.1.1.1', '01.2.3.4', 'gggg::1', ':::', '1.2.3.4:80', null, undefined, 42, {}]) {
    assert.equal(isPublicAddress(value), false, String(value));
  }
});

test('ipv6Groups expands compressed, full and dotted forms', () => {
  assert.deepEqual(ipv6Groups('::1'), [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(ipv6Groups('::ffff:127.0.0.1'), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
  assert.deepEqual(ipv6Groups('2001:db8::8:800:200c:417a'), [0x2001, 0xdb8, 0, 0, 8, 0x800, 0x200c, 0x417a]);
  assert.equal(ipv6Groups('1:2:3'), null);
  assert.equal(ipv6Groups('1:2:3:4:5:6:7:8:9'), null);
  assert.equal(ipv6Groups('12345::1'), null);
});

const rejects = (input, reason) => assert.throws(() => normalizeAuditUrl(input), (error) => {
  assert.ok(error instanceof AuditInputError, `${input} should throw AuditInputError`);
  if (reason) assert.equal(error.reason, reason, `${input} reason`);
  return true;
}, String(input));

test('bare domains are normalised to https', () => {
  assert.equal(normalizeAuditUrl('example.com').url.href, 'https://example.com/');
  assert.equal(normalizeAuditUrl('example.com').assumedScheme, true);
  assert.equal(normalizeAuditUrl('  WWW.Example.COM/Pricing?a=1#top  ').url.href, 'https://www.example.com/Pricing?a=1');
  assert.equal(normalizeAuditUrl('//example.com/x').url.href, 'https://example.com/x');
  assert.equal(normalizeAuditUrl('example.com.').url.hostname, 'example.com.');
});

test('explicit http and https addresses are kept, default ports included', () => {
  assert.equal(normalizeAuditUrl('http://example.com').url.href, 'http://example.com/');
  assert.equal(normalizeAuditUrl('http://example.com').assumedScheme, false);
  assert.equal(normalizeAuditUrl('HTTPS://Example.com/a').url.href, 'https://example.com/a');
  assert.equal(normalizeAuditUrl('https://example.com:443/a').url.href, 'https://example.com/a');
  assert.equal(normalizeAuditUrl('http://example.com:80/').url.href, 'http://example.com/');
  assert.equal(normalizeAuditUrl('https://münchen.example.org/').url.hostname, 'xn--mnchen-3ya.example.org');
  assert.equal(normalizeAuditUrl('https://8.8.8.8/').url.hostname, '8.8.8.8');
  assert.equal(normalizeAuditUrl('https://[2606:4700:4700::1111]/').url.hostname, '[2606:4700:4700::1111]');
});

test('only http and https schemes are accepted', () => {
  for (const input of ['file:///etc/passwd', 'file:/etc/passwd', 'ftp://example.com/', 'gopher://example.com/', 'javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'mailto:someone@example.com', 'ws://example.com/', 'jar:http://example.com!/', 'view-source:http://example.com', 'chrome://settings', 'about:blank', 'dict://example.com:11211/']) {
    rejects(input, 'invalid');
  }
});

test('credentials in the address are refused', () => {
  for (const input of ['https://user@example.com/', 'https://user:pass@example.com/', 'http://example.com@127.0.0.1/', 'user:pass@example.com', 'https://:pass@example.com/']) rejects(input);
});

test('only the default web ports are accepted', () => {
  for (const input of ['http://example.com:8080/', 'https://example.com:8443/', 'example.com:3000', 'http://example.com:443/', 'https://example.com:80/', 'http://example.com:22/', 'http://example.com:6379/', 'https://example.com:0/', 'http://localhost:3000']) rejects(input);
});

test('length limits and empty input', () => {
  rejects('');
  rejects('   ');
  rejects(`https://example.com/${'a'.repeat(MAX_URL_LENGTH)}`);
  rejects(`https://${'a'.repeat(64)}.com/`);
  rejects(`https://${Array(60).fill('abcde').join('.')}.com/`);
  for (const value of [undefined, null, 42, {}, [], ['https://example.com'], true]) rejects(value);
});

test('whitespace, control characters and backslashes are refused', () => {
  for (const input of ['https://exa mple.com/', 'https://example.com/a b', 'https://example.com\\@127.0.0.1/', 'https:\\\\example.com', 'https://example.com/\u0000', 'https://example.com\t.evil.com/', 'https://example.com/\r\nHost: x']) rejects(input);
});

test('localhost, internal names and single-label hosts are refused', () => {
  for (const input of [
    'http://localhost', 'https://LOCALHOST/', 'localhost', 'http://foo.localhost/', 'http://localhost./',
    'http://printer.local/', 'http://db.internal/', 'http://metadata.google.internal/computeMetadata/v1/', 'http://router.lan/', 'http://nas.home.arpa/',
    'http://intranet/', 'http://kubernetes/', 'https://server/', 'http://app.corp/', 'http://thing.test/', 'http://x.invalid/', 'http://abc.onion/',
  ]) rejects(input, 'blocked');
});

test('literal private and reserved IP hosts are refused', () => {
  for (const input of [
    'http://127.0.0.1', 'http://127.0.0.1/', 'https://127.1/', 'http://10.0.0.1/', 'http://172.16.0.1/', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/', 'http://0.0.0.0/', 'http://255.255.255.255/', 'http://224.0.0.1/', 'http://198.18.0.1/', 'http://192.0.2.1/',
    'http://[::1]', 'http://[::1]/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[::ffff:169.254.169.254]/', 'http://[fc00::1]/', 'http://[fd00::1]/',
    'http://[fe80::1]/', 'http://[ff02::1]/', 'http://[64:ff9b::7f00:1]/', 'http://[2001:db8::1]/', 'http://[::127.0.0.1]/', 'http://[2002:7f00:1::]/',
  ]) rejects(input, 'blocked');
});

test('alternative spellings of loopback and metadata addresses are refused', () => {
  // The URL parser canonicalises these to dotted IPv4 before the policy runs.
  for (const input of ['http://2130706433/', 'http://0x7f000001/', 'http://0x7f.0.0.1/', 'http://0177.0.0.1/', 'http://127.0.1/', 'http://0/', 'http://2852039166/', 'http://0xa9fea9fe/', 'http://①②⑦.⓪.⓪.①/', 'http://127。0。0。1/']) rejects(input, 'blocked');
});

test('malformed host names are refused', () => {
  for (const input of ['https://-example.com/', 'https://example-.com/', 'https://exa_mple.com/', 'https://example..com/', 'https://.example.com/', 'https://example.123/', 'https:///', 'https://', 'http://', '://example.com', 'https://exa%mple.com/', 'https://*.example.com/']) rejects(input);
});

test('validateTarget applies the same policy to redirect targets', () => {
  assert.equal(validateTarget('https://example.com/next#frag').href, 'https://example.com/next');
  assert.equal(validateTarget(new URL('http://example.com/')).href, 'http://example.com/');
  for (const input of ['http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://localhost/', 'ftp://example.com/', 'file:///etc/passwd', 'https://user:pw@example.com/', 'https://example.com:8443/', 'http://internal/']) {
    assert.throws(() => validateTarget(input), AuditInputError, input);
  }
});

test('test seams relax only what they are given', () => {
  const allowPort = (port) => port === '' || port === '8123';
  const isAllowedAddress = (address) => address === '127.0.0.1';
  assert.equal(validateTarget('http://127.0.0.1:8123/', { allowPort, isAllowedAddress }).port, '8123');
  assert.throws(() => validateTarget('http://127.0.0.1:8124/', { allowPort, isAllowedAddress }), AuditInputError);
  assert.throws(() => validateTarget('http://127.0.0.2:8123/', { allowPort, isAllowedAddress }), AuditInputError);
  assert.throws(() => validateTarget('http://localhost:8123/', { allowPort, isAllowedAddress }), AuditInputError);
  // Default policy is unaffected.
  assert.throws(() => validateTarget('http://127.0.0.1:8123/'), AuditInputError);
});

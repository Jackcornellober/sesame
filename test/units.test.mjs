import { test } from 'node:test';
import assert from 'node:assert/strict';
import { covers, foldSites, parseSites } from '../extension/lib/sites.js';
import { readLogins } from '../extension/lib/csv.js';

const sites = (t) => parseSites(t).sites, bad = (t) => parseSites(t).bad.length;
test('addresses and ranges', () => {
  assert.equal(sites('10.1.20.10-60').length, 51);
  assert.equal(sites('10.1.20.10 - 60').length, 51);
  assert.equal(sites('10.1.20.10–60').length, 51);
  assert.deepEqual(sites('10.1.1.0/30'), ['http://10.1.1.1', 'http://10.1.1.2']);
  assert.deepEqual(sites('phone:8080 https://nas/login?x=1 github.com'), ['http://phone:8080', 'https://nas', 'https://github.com']);
  for (const t of ['10.1.20.10, 11', '10.1.20', '10.1.20.60-10', '10.1.20.0/8', '-']) assert.ok(bad(t), t);
});
test('ranges fold and unfold', () => {
  const list = sites('10.1.20.10-14 10.1.20.20 10.1.20.21 https://10.1.20.10-12');
  const back = sites(foldSites(list).join('\n'));
  assert.deepEqual(back.sort(), list.sort());
});
test('an http login covers https on the same host, not the reverse', () => {
  assert.ok(covers('http://a', 'https://a'));
  assert.ok(!covers('https://a', 'http://a'));
  assert.ok(!covers('http://a:8080', 'https://a:8443'));
  assert.ok(!covers('http://a', 'http://a.evil'));
});
test('password exports', () => {
  assert.deepEqual(readLogins('name,url,username,password,note\n"A, B",https://a.com/x,jack,"p""q,1",\n')[0], { name: 'A, B', url: 'https://a.com/x', username: 'jack', password: 'p"q,1', note: '' });
  assert.deepEqual(readLogins('name,login_uri,login_username,login_password\nx,"https://a.com,https://b.com",j,p\n').map((l) => l.url), ['https://a.com', 'https://b.com']);
  assert.equal(readLogins('name;url;username;password\nx;nas.local;j;p\n')[0].url, 'https://nas.local');
  assert.equal(readLogins('a,b\n1,2\n'), null);
});

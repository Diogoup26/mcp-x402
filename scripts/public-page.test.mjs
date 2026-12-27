import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicIp, pinnedLookup, resolvePublicUrl } from "../dist/public-page.js";

test("private, reserved, mapped and translated addresses cannot reach the downloader", async () => {
  for (const address of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.0.1", "169.254.169.254",
    "100.64.0.1", "192.0.2.1", "198.18.0.1", "224.1.1.1", "240.0.0.1",
    "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a00:1", "::ffff:c0a8:1",
    "64:ff9b::7f00:1", "fc00::1", "fe80::1", "ff00::1", "2002:7f00:1::1", "2001:db8::1",
  ]) {
    assert.equal(isPublicIp(address), false, address);
    const url = new URL("https://" + (address.includes(":") ? "[" + address + "]" : address) + "/");
    await assert.rejects(resolvePublicUrl(url, () => { throw Error("literal must not resolve DNS"); }), /privada ou reservada/);
  }
  for (const url of ["https://2130706433/", "https://0x7f000001/", "http://localhost./", "https://foo.local/", "https://a:b@example.com/", "file:///etc/passwd"]) {
    await assert.rejects(resolvePublicUrl(new URL(url), () => { throw Error("must not resolve DNS"); }), /privada|locais|permitid/);
  }
  for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) assert.equal(isPublicIp(ip), true);
});

test("all DNS answers must be public, with correct address family", async () => {
  const url = new URL("https://example.com");
  for (const records of [[], [{address:"8.8.8.8",family:4},{address:"::ffff:7f00:1",family:6}],
    [{address:"8.8.8.8",family:6}], [{address:"invalid",family:4}]]) {
    await assert.rejects(resolvePublicUrl(url, async () => records), /privada ou reservada/);
  }
});

test("connection DNS is pinned to checked snapshot; redirect requires a new check", async () => {
  let calls = 0;
  const original = [{ address: "93.184.216.34", family: 4 }, { address: "2606:4700:4700::1111", family: 6 }];
  const resolver = async () => ++calls === 1 ? original : [{ address: "127.0.0.1", family: 4 }];
  const url = new URL("https://example.com");
  const target = await resolvePublicUrl(url, resolver);
  const lookup = pinnedLookup(target);
  original[0].address = "127.0.0.1";
  target.addresses[0].address = "127.0.0.1";
  function resolve(host, options) {
    return new Promise((ok, reject) => lookup(host, options, (err, address, family) =>
      err ? reject(err) : ok({address, family})));
  }
  assert.deepEqual(await resolve("example.com", { family: 4 }), { address: "93.184.216.34", family: 4 });
  assert.deepEqual((await resolve("example.com", { all: true })).address, [
    { address: "93.184.216.34", family: 4 }, { address: "2606:4700:4700::1111", family: 6 },
  ]);
  await assert.rejects(resolve("other.example", {}), /não foi autorizado/);
  assert.equal(calls, 1);
  await assert.rejects(resolvePublicUrl(new URL("/redirect", url), resolver), /privada ou reservada/);
  assert.equal(calls, 2);
});

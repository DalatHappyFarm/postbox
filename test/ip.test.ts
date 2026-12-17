import { describe, expect, it } from "vitest";
import { clientIp, ipGroup } from "../lib/ip.ts";
import type { Platform } from "../lib/platform.ts";

describe("ipGroup", () => {
  it("keeps IPv4 and anything that is not an address", () => {
    expect(ipGroup("1.2.3.4")).toBe("1.2.3.4");
    expect(ipGroup("unknown")).toBe("unknown");
  });

  it("groups IPv6 by /64, whatever the spelling", () => {
    const same = ["2001:db8::1", "2001:db8::ffff:0:0:2", "2001:DB8:0:0:1:2:3:4", "2001:0db8:0000:0000:0000:0000:0000:0001", "2001:db8:0:0::", "2001:db8::", "2001:db8::1%eth0"];
    expect(new Set(same.map(ipGroup))).toEqual(new Set(["2001:db8:0:0::/64"]));
    expect(ipGroup("2001:db8:0:1::1")).toBe("2001:db8:0:1::/64");
    expect(ipGroup("2001:db8:abcd:12::")).toBe("2001:db8:abcd:12::/64");
    expect(ipGroup("1:2:3:4:5:6:7:8")).toBe("1:2:3:4::/64");
    expect(ipGroup("1:2:3:4:5:6:7::")).toBe("1:2:3:4::/64");
    expect(ipGroup("::1")).toBe("0:0:0:0::/64");
    expect(ipGroup("::")).toBe("0:0:0:0::/64");
  });

  it("treats an IPv4-mapped address as that IPv4 address", () => {
    for (const mapped of ["::ffff:1.2.3.4", "::FFFF:1.2.3.4", "::ffff:0102:0304", "0:0:0:0:0:ffff:1.2.3.4", "0000:0000:0000:0000:0000:ffff:0102:0304"]) expect(ipGroup(mapped), mapped).toBe("1.2.3.4");
    expect(ipGroup("::fffe:1.2.3.4")).toBe("0:0:0:0::/64"); // not the mapped prefix
    expect(ipGroup("1:2:3:4:5:6:7.8.9.10")).toBe("1:2:3:4::/64"); // dotted tail on a full address
  });

  it("returns invalid text unchanged", () => {
    for (const bad of ["2001:db8::1::2", "12345::1", "gggg::1", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7:8::", "::ffff:1.2.3.999", ":::", "[::1]", "1:2:3"]) expect(ipGroup(bad), bad).toBe(bad);
  });
});

describe("clientIp", () => {
  const ip = (headers: Record<string, string>, platform: Platform, setting?: string) => clientIp(new Headers(headers), platform, setting);
  const [cloudflare, vercel, node] = [{ name: "cloudflare" }, { name: "vercel" }, { name: "node", remoteAddress: "198.51.100.7" }] as Platform[];

  it("reads the header of the host: cf-connecting-ip, x-real-ip, or the socket address on Node", () => {
    const all = { "cf-connecting-ip": "1.1.1.1", "x-real-ip": "2.2.2.2", "x-forwarded-for": "3.3.3.3" };
    expect(ip(all, cloudflare)).toBe("1.1.1.1");
    expect(ip(all, vercel)).toBe("2.2.2.2");
    expect(ip(all, node)).toBe("198.51.100.7"); // a client can send any header, so Node trusts none by default
    expect(ip(all, { name: "node" })).toBe("unknown");
    expect(ip({ "cf-connecting-ip": "1.1.1.1" }, vercel)).toBe("unknown"); // the header of another host is not read
  });

  it("CLIENT_IP_HEADER names the header, in any case, on every host", () => {
    expect(ip({ "x-client": "4.4.4.4", "cf-connecting-ip": "1.1.1.1" }, cloudflare, " X-Client ")).toBe("4.4.4.4");
    expect(ip({ "true-client-ip": "5.5.5.5" }, node, "true-client-ip")).toBe("5.5.5.5");
    expect(ip({}, node, "true-client-ip")).toBe("unknown"); // a named header that is missing does not fall back to the socket
    expect(ip({ "cf-connecting-ip": "1.1.1.1" }, cloudflare, "  ")).toBe("1.1.1.1"); // blank means the default
  });

  it("x-forwarded-for: the right-most address, the one that the nearest proxy added", () => {
    const xff = (value: string) => ip({ "x-forwarded-for": value }, node, "x-forwarded-for");
    expect(xff("203.0.113.9")).toBe("203.0.113.9");
    expect(xff("6.6.6.6, 203.0.113.9")).toBe("203.0.113.9"); // the first one is what the client claimed
    expect(xff("1.1.1.1,2.2.2.2 , 203.0.113.9")).toBe("203.0.113.9");
    expect(xff("203.0.113.9, 2001:db8::1")).toBe("2001:db8::1");
    expect(xff("203.0.113.9, not-an-address")).toBe("unknown");
    expect(xff("203.0.113.9,")).toBe("unknown");
    const twoLines = new Headers();
    twoLines.append("x-forwarded-for", "6.6.6.6");
    twoLines.append("x-forwarded-for", "203.0.113.9");
    expect(clientIp(twoLines, node, "x-forwarded-for")).toBe("203.0.113.9");
  });

  it("a value that is not an address is unknown", () => {
    for (const bad of ["", "unknown", "1.2.3", "1.2.3.256", "1.2.3.4.5", "1.2.3.4:80", "[::1]", "::g", "1.1.1.1 2.2.2.2", "<script>", "a".repeat(500)])
      expect(ip({ "cf-connecting-ip": bad }, cloudflare), bad).toBe("unknown");
    for (const good of ["1.2.3.4", "255.255.255.255", "::1", "2001:db8::1", "::ffff:1.2.3.4", "fe80::1%eth0"]) expect(ip({ "cf-connecting-ip": good }, cloudflare), good).toBe(good);
  });
});

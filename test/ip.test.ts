import { describe, expect, it } from "vitest";
import { ipGroup } from "../lib/ip.ts";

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

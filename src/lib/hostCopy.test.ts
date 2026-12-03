import { describe, expect, it } from "vitest";
import { ADDRESS_EXAMPLE_ERROR, EXAMPLE_HOST, NOT_HOSTED_PAIR_WARNING, ZONE_SITE_ERROR } from "./hostCopy";
import { hostedLabelOf } from "./hostedZones";

describe("address copy", () => {
  it("the example host is a real hosted address in the k5.dev zone", () => {
    expect(EXAMPLE_HOST).toBe("your-name.k5.dev");
    expect(hostedLabelOf(EXAMPLE_HOST)).toEqual({ label: "your-name", zone: "k5.dev" });
  });

  it("the messages use the one example and name no zone of their own", () => {
    expect(ADDRESS_EXAMPLE_ERROR).toBe("Enter a server address like your-name.k5.dev");
    expect(NOT_HOSTED_PAIR_WARNING).toBe("This isn't a hosted server address. Only pair with a computer you own or trust.");
    expect(NOT_HOSTED_PAIR_WARNING).not.toMatch(/k2\.dev|k5\.dev/);
    expect(ZONE_SITE_ERROR).toBe("That's the website, not a server. Enter a server address like your-name.k5.dev");
  });
});

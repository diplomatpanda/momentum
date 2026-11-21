import { expect, test } from "@playwright/test";
import { rejectCrossOriginWrite } from "../lib/db/http";

const proxy = "https://192.0.2.10:3043";

test("accepts the configured HTTPS proxy and rejects foreign browser writes", () => {
  const previous = process.env.MOMENTUM_HTTPS_ORIGIN;
  process.env.MOMENTUM_HTTPS_ORIGIN = proxy;
  try {
    const request = (
      origin: string,
      host: string,
      proto: string,
      site: string,
    ) =>
      new Request("http://web:3000/api/library", {
        method: "POST",
        headers: {
          host,
          origin,
          "x-forwarded-proto": proto,
          "sec-fetch-site": site,
        },
      });
    const host = new URL(proxy).host;
    expect(
      rejectCrossOriginWrite(request(proxy, host, "https", "same-origin")),
    ).toBeUndefined();
    expect(
      rejectCrossOriginWrite(request(proxy, host, "http", "same-origin"))
        ?.status,
    ).toBe(403);
    expect(
      rejectCrossOriginWrite(request(proxy, host, "https", "cross-site"))
        ?.status,
    ).toBe(403);
    expect(
      rejectCrossOriginWrite(
        request("https://other.example", host, "https", "same-site"),
      )?.status,
    ).toBe(403);
    expect(
      rejectCrossOriginWrite(
        request(proxy, "192.0.2.10:3031", "https", "same-site"),
      )?.status,
    ).toBe(403);
    expect(
      rejectCrossOriginWrite(
        request(
          "http://192.0.2.10:3031",
          "192.0.2.10:3031",
          "http",
          "same-origin",
        ),
      ),
    ).toBeUndefined();
  } finally {
    if (previous === undefined) delete process.env.MOMENTUM_HTTPS_ORIGIN;
    else process.env.MOMENTUM_HTTPS_ORIGIN = previous;
  }
});

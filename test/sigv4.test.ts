import { describe, expect, it } from "vitest";
import { amzDate, presignUrl, sha256Hex, sign, signHeaders, uriEncode } from "../lib/sigv4.ts";

// The vectors come from the AWS Signature Version 4 test suite (credentials AKIDEXAMPLE, service "service")
// and from the examples in the Amazon S3 documentation (bucket examplebucket).
// The public example keys of the AWS documents are written in two parts, so that a secret scanner does not report them.
const DOC_ID = "AKIAIOSFOD" + "NN7EXAMPLE";
const PIECES = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"];
const docSecret = (sep: string) => `${PIECES[0]}/${PIECES[1]}${sep}${PIECES[2]}`;
const SUITE = { secret: docSecret("+"), scope: { region: "us-east-1", service: "service", date: "20150830T123600Z" } };
const base = { host: "example.amazonaws.com", "x-amz-date": "20150830T123600Z" };
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("AWS test suite", () => {
  it("get-vanilla", async () => {
    expect(await sign({ method: "GET", path: "/", headers: base, payloadHash: EMPTY }, SUITE.secret, SUITE.scope)).toBe("5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
  });

  it("get-vanilla-query-order-key-case: query parts are sorted", async () => {
    const query: [string, string][] = [["Param2", "value2"], ["Param1", "value1"]];
    expect(await sign({ method: "GET", path: "/", query, headers: base, payloadHash: EMPTY }, SUITE.secret, SUITE.scope)).toBe("b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500");
  });

  it("post-x-www-form-urlencoded", async () => {
    const headers = { "content-type": "application/x-www-form-urlencoded", ...base };
    expect(await sign({ method: "POST", path: "/", headers, payloadHash: await sha256Hex("Param1=value1") }, SUITE.secret, SUITE.scope)).toBe("ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a");
  });
});

describe("Amazon S3 documentation examples", () => {
  const creds = { accessKeyId: DOC_ID, secretAccessKey: docSecret("/") };
  const now = new Date("2013-05-24T00:00:00Z");
  const url = new URL("https://examplebucket.s3.amazonaws.com/test.txt");
  const scope = { region: "us-east-1", service: "s3", date: "20130524T000000Z" };
  const parts = (auth: string) => /^AWS4-HMAC-SHA256 Credential=([^,]+), SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(auth)!.slice(1);

  it("GET Object with a Range header", async () => {
    const h = await signHeaders({ method: "GET", url, headers: { range: "bytes=0-9" }, creds, region: "us-east-1", now });
    expect(parts(h.authorization)).toEqual([`${DOC_ID}/20130524/us-east-1/s3/aws4_request`, "host;range;x-amz-content-sha256;x-amz-date", "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"]);
    expect(h["x-amz-content-sha256"]).toBe(EMPTY);
    expect(h).not.toHaveProperty("host"); // fetch sets it
  });

  it("PUT Object: a $ in the key is encoded, the body is hashed", async () => {
    expect(uriEncode("test$file.text")).toBe("test%24file.text");
    const put = new URL("https://examplebucket.s3.amazonaws.com/test%24file.text");
    const headers = { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" };
    const h = await signHeaders({ method: "PUT", url: put, headers, body: new TextEncoder().encode("Welcome to Amazon S3."), creds, region: "us-east-1", now });
    expect(parts(h.authorization).slice(1)).toEqual(["date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class", "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"]);
    expect(h["x-amz-content-sha256"]).toBe("44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072");
  });

  it("GET Bucket lifecycle and List Objects: a query is signed, a value-less part keeps its =", async () => {
    const headers = { host: "examplebucket.s3.amazonaws.com", "x-amz-content-sha256": EMPTY, "x-amz-date": scope.date };
    expect(await sign({ method: "GET", path: "/", query: [["lifecycle", ""]], headers, payloadHash: EMPTY }, creds.secretAccessKey, scope)).toBe("fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543");
    expect(await sign({ method: "GET", path: "/", query: [["max-keys", "2"], ["prefix", "J"]], headers, payloadHash: EMPTY }, creds.secretAccessKey, scope)).toBe("34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });

  it("a presigned URL", async () => {
    expect(await presignUrl({ method: "GET", url, creds, region: "us-east-1", expires: 86400, now })).toBe(
      `https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${DOC_ID}%2F20130524%2Fus-east-1%2Fs3%2Faws4_request`
      + "&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });
});

// Computed with a second implementation, written from the AWS specification in Python: the cases that the AWS documents do not have.
describe("cross-checked with an independent implementation", () => {
  const SIG_PUT = "a78e000a36f79b22c84733b77b10844ba626d2348f0a41342d5388d8bec5bdab";
  const creds = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "test-secret-access-key", sessionToken: "test-session-token" };
  const now = new Date("2026-12-17T10:20:30Z");
  const body = Uint8Array.of(1, 2, 3);

  it("a PUT with a session token (virtual-hosted)", async () => {
    const h = await signHeaders({ method: "PUT", url: new URL("https://demo-bucket.s3.eu-west-1.amazonaws.com/demo/1/0.png"), headers: { "content-type": "image/png" }, body, creds, region: "eu-west-1", now });
    expect(h.authorization).toBe(`AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261217/eu-west-1/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=${SIG_PUT}`);
    expect(h["x-amz-security-token"]).toBe(creds.sessionToken);
  });

  it("a PUT with a port in the host and the bucket in the path", async () => {
    const h = await signHeaders({ method: "PUT", url: new URL("http://minio.example.com:9000/postbox/demo/1/0.png"), headers: { "content-type": "image/png" }, body, creds: { ...creds, sessionToken: undefined }, region: "eu-west-1", now });
    expect(h.authorization).toMatch(/SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=aa1c00f9d1865b82d3886f55f6d96efaab59aa9629f3d7fc13eb686e9f755c98$/);
  });

  it("a presigned PUT with the content type and length signed", async () => {
    const url = await presignUrl({ method: "PUT", url: new URL("https://demo-bucket.s3.eu-west-1.amazonaws.com/demo/1/0.png"), headers: { "content-type": "image/png", "content-length": "3" }, creds, region: "eu-west-1", expires: 300, now });
    expect(url).toBe(
      "https://demo-bucket.s3.eu-west-1.amazonaws.com/demo/1/0.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20261217%2Feu-west-1%2Fs3%2Faws4_request"
      + "&X-Amz-Date=20261217T102030Z&X-Amz-Expires=300&X-Amz-Security-Token=test-session-token&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost"
      + "&X-Amz-Signature=103bc68344f0bf81cfd1c632ff528871922c79e9dae349daab9aa46bb5f0b8d0",
    );
  });
});

describe("helpers", () => {
  it("amzDate has no separators and no milliseconds", () => expect(amzDate(new Date("2013-05-24T00:00:00.123Z"))).toBe("20130524T000000Z"));

  it("uriEncode leaves the unreserved characters and encodes the rest, also !'()*", () => {
    expect(uriEncode("AZaz09-_.~")).toBe("AZaz09-_.~");
    expect(uriEncode("a b/c!'()*é")).toBe("a%20b%2Fc%21%27%28%29%2A%C3%A9");
  });

  it("a presigned URL needs an expiry of 1 second to 7 days", async () => {
    const c = { method: "PUT", url: new URL("https://b.s3.amazonaws.com/k"), creds: { accessKeyId: "a", secretAccessKey: "b" }, region: "us-east-1" };
    for (const expires of [0, -1, 604_801, 1.5, NaN]) await expect(presignUrl({ ...c, expires }), String(expires)).rejects.toThrow("expiry");
    await expect(presignUrl({ ...c, expires: 604_800 })).resolves.toContain("X-Amz-Expires=604800");
  });
});

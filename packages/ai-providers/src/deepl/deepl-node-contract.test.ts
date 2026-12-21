import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { DeepLClient, TooManyRequestsError } from "deepl-node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProviderError } from "../errors.js";
import { guardProviderCall } from "../guard.js";

type Handler = (request: IncomingMessage, body: string, response: ServerResponse) => void;

let server: Server;
let handler: Handler;
let serverUrl: string;

beforeEach(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => handler(request, Buffer.concat(chunks).toString("utf8"), response));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function clientFor(options: { minTimeout?: number } = {}): DeepLClient {
  return new DeepLClient("contract-key:fx", { serverUrl, maxRetries: 0, ...options });
}

function respondJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function captured(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to reject");
}

async function guarded(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await guardProviderCall(run);
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to reject");
}

describe("deepl-node wire contract", () => {
  it("sends the masked-wire options as a JSON body with ignore_tags as an array", async () => {
    let captured: { contentType: string | undefined; body: Record<string, unknown> } | undefined;
    handler = (request, body, response) => {
      captured = {
        contentType: request.headers["content-type"],
        body: JSON.parse(body) as Record<string, unknown>,
      };
      respondJson(response, 200, {
        translations: [{ text: "<x>1</x> Hallo", detected_source_language: "EN" }],
      });
    };

    const result = await clientFor().translateText(["{n} Hello"], null, "de", {
      tagHandling: "xml",
      tagHandlingVersion: "v2",
      ignoreTags: ["x"],
      outlineDetection: false,
      formality: "prefer_more",
      glossary: "g-1",
    });

    expect(result[0]?.text).toBe("<x>1</x> Hallo");
    expect(captured?.contentType).toContain("application/json");
    expect(captured?.body).toMatchObject({
      text: ["{n} Hello"],
      target_lang: "de",
      tag_handling: "xml",
      tag_handling_version: "v2",
      ignore_tags: ["x"],
      outline_detection: false,
      formality: "prefer_more",
      glossary_id: "g-1",
    });
    expect(captured?.body).not.toHaveProperty("source_lang");
  });

  it("exposes no Translator export, so the provider must construct a DeepLClient", async () => {
    const module = await import("deepl-node");
    expect("Translator" in module).toBe(false);
    expect(typeof module.DeepLClient).toBe("function");
  });
});

describe("deepl-node error failures reach guardProviderCall as structured ProviderErrors", () => {
  it.each([
    [429, "RATE_LIMITED"],
    [403, "AUTH_FAILED"],
  ])("classifies a real HTTP %i response as %s", async (status, code) => {
    handler = (_request, _body, response) => respondJson(response, status, { message: "no" });

    const error = await guarded(() => clientFor().translateText("a", null, "de"));

    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code, status });
  });

  it.each([500, 503])(
    "keeps the HTTP status of a %i response on the ProviderError",
    async (status) => {
      handler = (_request, _body, response) => respondJson(response, status, { message: "down" });

      const error = await guarded(() => clientFor().translateText("a", null, "de"));

      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ status });
    },
  );

  it("names the rate limit class and keeps the status the guard reads", async () => {
    handler = (_request, _body, response) => respondJson(response, 429, { message: "slow down" });

    const error = await captured(() => clientFor().translateText("a", null, "de"));

    expect(error).toBeInstanceOf(TooManyRequestsError);
    expect((error as { httpStatusCode?: number }).httpStatusCode).toBe(429);
  });

  it("classifies an attempt that exceeds minTimeout as TIMEOUT", async () => {
    handler = () => undefined;

    const error = await guarded(() => clientFor({ minTimeout: 50 }).translateText("a", null, "de"));

    expect(error).toMatchObject({ code: "TIMEOUT" });
  });

  it("classifies a refused connection as PROVIDER_ERROR, not TIMEOUT", async () => {
    const unusedPort = (server.address() as AddressInfo).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const refused = new DeepLClient("contract-key:fx", {
      serverUrl: `http://127.0.0.1:${unusedPort}`,
      maxRetries: 0,
    });
    server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    const error = await guarded(() => refused.translateText("a", null, "de"));

    expect(error).toMatchObject({ code: "PROVIDER_ERROR" });
  });
});

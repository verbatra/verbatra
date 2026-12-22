import { chromium } from "playwright";

const baseUrl = process.argv[2] ?? "http://localhost:3000";

const PAGES = [
  { path: "/", html: true },
  { path: "/de", html: true },
  { path: "/docs", html: true, search: true, navigate: true },
  { path: "/docs/quickstart", html: true },
  { path: "/fr/docs/quickstart", html: true },
  { path: "/docs/quickstart/react", html: true },
  { path: "/de/docs/quickstart/flutter", html: true },
  { path: "/docs/connect-an-mcp-client", html: true },
  { path: "/de/docs/start-with-ai", html: true },
  { path: "/docs/sdk/run", html: true },
  { path: "/contact", html: true },
  { path: "/de/imprint", html: true },
  { path: "/licenses", html: true },
  { path: "/privacy", html: true },
  { path: "/docs/does-not-exist", html: true },
  { path: "/docs/quickstart.md", html: false },
  { path: "/es/docs/quickstart/nextjs.md", html: false },
  { path: "/llms.txt", html: false },
];

const COLLECT_VIOLATIONS = () => {
  window.__cspViolations = [];
  document.addEventListener("securitypolicyviolation", (event) => {
    window.__cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`);
  });
};

const STEP_TIMEOUT_MS = 10_000;
const STATIC_ASSET = "/_next/static/";
const PAGE_ORIGIN = new URL(baseUrl).origin;
const NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);
const CSP_HEADER = "content-security-policy";

async function searchWorks(page) {
  const searched = page
    .waitForResponse((response) => response.url().includes("/api/search"), {
      timeout: STEP_TIMEOUT_MS,
    })
    .then((response) => response.ok())
    .catch(() => false);
  try {
    await page.locator("button[data-search-full]").first().click({ timeout: STEP_TIMEOUT_MS });
    await page
      .locator('[role="dialog"] input')
      .first()
      .fill("provider", { timeout: STEP_TIMEOUT_MS });
  } catch {
    return false;
  }
  return searched;
}

function isPageviewPayload(body) {
  try {
    return JSON.parse(body ?? "").e === "pageview";
  } catch {
    return false;
  }
}

async function softNavigationReported(page) {
  const bodies = new WeakMap();
  await page.route("**/api/e", async (route) => {
    bodies.set(route.request(), route.request().postData());
    await route.continue();
  });
  const reported = page
    .waitForResponse(
      (response) => {
        const request = response.request();
        return (
          new URL(response.url()).pathname === "/api/e" &&
          request.method() === "POST" &&
          isPageviewPayload(bodies.get(request))
        );
      },
      { timeout: STEP_TIMEOUT_MS },
    )
    .then((response) => response.status() === 204)
    .catch(() => false);
  try {
    await page.locator("header a[href='/'], header a[href$='/']").first().click({
      timeout: STEP_TIMEOUT_MS,
    });
  } catch {
    return false;
  }
  return reported;
}

async function holds(page, predicate) {
  try {
    await page.waitForFunction(predicate, undefined, { timeout: STEP_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

const HYDRATED = () =>
  Object.keys(document.body ?? {}).some((key) => key.startsWith("__reactFiber$"));

function policyProblems(headers) {
  const policies = headers.filter(({ name }) => name.toLowerCase() === CSP_HEADER);
  if (policies.length !== 1) return [`${policies.length} ${CSP_HEADER} headers, expected 1`];
  const scriptSrc =
    policies[0].value.split("; ").find((directive) => directive.startsWith("script-src ")) ?? "";
  const problems = [];
  if (!scriptSrc.includes("'sha256-")) problems.push("script-src carries no sha256 hash");
  if (scriptSrc.includes("'unsafe-inline'")) problems.push("script-src allows unsafe-inline");
  return problems;
}

function watchStaticAssets(page) {
  const failures = [];
  page.on("response", (response) => {
    if (response.url().includes(STATIC_ASSET) && response.status() >= 400) {
      failures.push(`${response.status()} ${response.url()}`);
    }
  });
  page.on("requestfailed", (request) => {
    if (request.url().includes(STATIC_ASSET)) {
      failures.push(`${request.failure()?.errorText ?? "failed"} ${request.url()}`);
    }
  });
  return failures;
}

function watchThirdPartyRequests(page) {
  const requests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (NETWORK_SCHEMES.has(url.protocol) && url.origin !== PAGE_ORIGIN) {
      requests.push(request.url());
    }
  });
  return requests;
}

async function visit(context, { path, html, search = false, navigate = false }) {
  const page = await context.newPage();
  const consoleViolations = [];
  page.on("console", (message) => {
    if (/content security policy/i.test(message.text())) consoleViolations.push(message.text());
  });
  const staticFailures = watchStaticAssets(page);
  const thirdPartyRequests = watchThirdPartyRequests(page);
  const response = await page.goto(`${baseUrl}${path}`, { waitUntil: "networkidle" });
  const headerProblems = html && response ? policyProblems(await response.headersArray()) : [];
  const hydrated = html ? await holds(page, HYDRATED) : null;
  const searched = search ? await searchWorks(page) : null;
  if (search) await page.keyboard.press("Escape");
  const relayed = navigate ? await softNavigationReported(page) : null;
  const pageViolations = await page.evaluate(() => window.__cspViolations ?? []);
  const result = {
    path,
    violations: [...new Set([...pageViolations, ...consoleViolations])],
    staticFailures,
    headerProblems,
    hydrated,
    thirdPartyRequests,
    searched,
    relayed,
  };
  await page.close();
  return result;
}

const browser = await chromium.launch();
const context = await browser.newContext();
await context.addInitScript(COLLECT_VIOLATIONS);
const results = [];
for (const target of PAGES) results.push(await visit(context, target));

await browser.close();

function note(value, passed, failed) {
  if (value === null) return "n/a";
  return value ? passed : failed;
}

function failedChecks({
  violations,
  staticFailures,
  headerProblems,
  hydrated,
  thirdPartyRequests,
  searched,
  relayed,
}) {
  return [
    ...violations.map((violation) => `CSP violation: ${violation}`),
    ...staticFailures.map((failure) => `static asset failed: ${failure}`),
    ...headerProblems.map((problem) => `header: ${problem}`),
    ...(hydrated === false ? ["did not hydrate"] : []),
    ...thirdPartyRequests.map((url) => `request to a third-party origin: ${url}`),
    ...(searched === false ? ["search did not answer"] : []),
    ...(relayed === false ? ["the soft-navigation pageview did not reach /api/e with a 204"] : []),
  ];
}

let failures = 0;
for (const result of results) {
  const { path, violations, staticFailures, hydrated, thirdPartyRequests, searched, relayed } =
    result;
  console.log(
    `${path}: ${violations.length} CSP violations, ${staticFailures.length} failed static assets, hydration ${note(hydrated, "ok", "MISSING")}, ${thirdPartyRequests.length} third-party requests, search ${note(searched, "works", "BROKEN")}, relay ${note(relayed, "ok", "BROKEN")}`,
  );
  const checks = failedChecks(result);
  for (const check of checks) console.log(`  ${check}`);
  if (checks.length > 0) failures += 1;
}

console.log(failures === 0 ? "csp-smoke: passed" : `csp-smoke: ${failures} pages failed`);
process.exit(failures === 0 ? 0 : 1);

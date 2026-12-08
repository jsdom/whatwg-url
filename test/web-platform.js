"use strict";
const { describe, before, test } = require("node:test");
const path = require("node:path");
const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { directlyRunnableTests, resourceDependentTests } = require("./web-platform-test-files.mjs");
const testharness = require("./testharness.js");

const { basicURLParse } = require("..");
const { URL, URLSearchParams } = require("..");

const idnaTestV2Data = require("./web-platform-tests/resources/IdnaTestV2.json");
const idnaTestV2RemovedData = require("./web-platform-tests/resources/IdnaTestV2-removed.json");
const urlTestData = require("./web-platform-tests/resources/urltestdata.json");
const urlTestDataJavaScriptOnly = require("./web-platform-tests/resources/urltestdata-javascript-only.json");
const settersData = require("./web-platform-tests/resources/setters_tests.json");
const percentEncodingData = require("./web-platform-tests/resources/percent-encoding.json");
const toASCIIData = require("./web-platform-tests/resources/toascii.json");

describe("Directly-runnable web platform tests", () => {
  for (const testFile of directlyRunnableTests) {
    runWPT(testFile);
  }
});

describe("Data file-based web platform tests", () => {
  before(() => {
    assert.deepEqual(
      resourceDependentTests,
      [
        "IdnaTestV2.any.js",
        "IdnaTestV2-removed.any.js",
        "url-constructor.any.js",
        "url-origin.any.js",
        "url-setters.any.js",
      ],
      "The list of resource-dependent tests should be updated if new tests are added",
    );
  });

  runWPT("IdnaTestV2.any.js", (sandbox) => {
    sandbox.runTests(idnaTestV2Data);
  });

  runWPT("IdnaTestV2-removed.any.js", (sandbox) => {
    sandbox.runTests(idnaTestV2RemovedData);
  });

  runWPT("url-constructor.any.js", (sandbox) => {
    sandbox.runURLTests(urlTestData);
    sandbox.runURLTests(urlTestDataJavaScriptOnly);
  });

  runWPT("url-origin.any.js", (sandbox) => {
    sandbox.runURLTests(urlTestData);
    sandbox.runURLTests(urlTestDataJavaScriptOnly);
  });

  runWPT("url-setters.any.js", (sandbox) => {
    sandbox.runURLSettersTests(settersData);
  });
});

describe("Manually recreated web platform tests", () => {
  // Last sync:
  // https://github.com/web-platform-tests/wpt/blob/53cc0a6499c4a6644ac4b443fd01cfa615804b99/url/failure.html
  describe("failure.html", () => {
    for (const data of [...urlTestData, ...urlTestDataJavaScriptOnly]) {
      // Skip comments, inputs we expect to pass, and relative URLs.
      if (typeof data === "string" || !data.failure || data.base !== null) {
        continue;
      }

      const name = `${data.input} should throw`;

      test(`URL's constructor's base argument: ${name}`, () => {
        // URL's constructor's first argument is tested by url-constructor.html
        // If a URL fails to parse with any valid base, it must also fail to parse with no base, i.e.
        // when used as a base URL itself.
        assert.throws(() => new URL("about:blank", data.input), TypeError);
      });

      test(`URL's href: ${name}`, () => {
        const original = "http://user:pass@example.com:8080/path?query#fragment";
        const url = new URL(original);
        assert.throws(() => {
          url.href = data.input;
        }, TypeError);
        const expected = new URL(original);
        for (const property of [
          "href",
          "origin",
          "protocol",
          "username",
          "password",
          "host",
          "hostname",
          "port",
          "pathname",
          "search",
          "hash",
        ]) {
          assert.equal(url[property], expected[property], property);
        }
        url.hash = "changed";
        assert.equal(url.href, "http://user:pass@example.com:8080/path?query#changed");
      });
    }
  });

  // Last sync:
  // https://github.com/web-platform-tests/wpt/blob/06c4589623bf8f8c92fda5afabe44059a01465dc/url/percent-encoding.window.js
  describe("percent-encoding.window.js", () => {
    for (const testUnit of percentEncodingData) {
      // Ignore comments
      if (typeof testUnit === "string") {
        continue;
      }

      for (const encoding of Object.keys(testUnit.output)) {
        test(`Input ${testUnit.input} with encoding ${encoding}`, () => {
          // Simulate the WPT test which creates a document with a given encoding and then parses
          // a URL with that document's encoding. We use basicURLParse with the encoding option.
          const url = basicURLParse(
            `https://doesnotmatter.invalid/?${testUnit.input}#${testUnit.input}`,
            { encoding },
          );

          // Test that the fragment is always UTF-8 encoded
          assert.equal(url.fragment, testUnit.output["utf-8"], "fragment");

          // Test that the query uses the specified encoding
          assert.equal(url.query, testUnit.output[encoding], "query");
        });
      }
    }
  });

  // Last sync:
  // https://github.com/web-platform-tests/wpt/blob/06c4589623bf8f8c92fda5afabe44059a01465dc/url/toascii.window.js
  describe("toascii.window.js", () => {
    for (const data of toASCIIData) {
      if (typeof data === "string") {
        continue;
      }

      test(`${data.input} (using URL)`, () => {
        if (data.output !== null) {
          const url = new URL(`https://${data.input}/x`);
          assert.equal(url.host, data.output);
          assert.equal(url.hostname, data.output);
          assert.equal(url.pathname, "/x");
          assert.equal(url.href, `https://${data.output}/x`);

          const url2 = new URL("https://x/x");
          url2.hostname = data.input;
          assert.equal(url2.hostname, data.output);

          const url3 = new URL("https://x/x");
          url3.host = data.input;
          assert.equal(url3.host, data.output);
        } else {
          assert.throws(() => new URL(`https://${data.input}/x`), TypeError);
        }
      });

      for (const val of ["host", "hostname"]) {
        test(`${data.input} (using URL's ${val} setter)`, () => {
          const url = new URL(`https://x/x`);
          url[val] = data.input;
          if (data.output !== null) {
            assert.equal(url[val], data.output);
          } else {
            assert.equal(url[val], "x");
          }
        });
      }
    }
  });
});

function runWPT(testFile, extraAction = () => {}) {
  describe(testFile, () => {
    const filePath = path.resolve(__dirname, "web-platform-tests", testFile);
    const code = fs.readFileSync(filePath, { encoding: "utf-8" });

    const sandbox = vm.createContext({
      URL,
      URLSearchParams,
      DOMException,
      TextEncoder,
      fetch: fakeFetch,
      ...testharness,
    });

    vm.runInContext(code, sandbox, {
      filename: testFile,
      displayErrors: true,
    });

    extraAction(sandbox);
  });
}

function fakeFetch(url) {
  const filePath = path.resolve(__dirname, "web-platform-tests", url);
  return Promise.resolve({
    json() {
      return fs.promises.readFile(filePath, { encoding: "utf-8" }).then(JSON.parse);
    },
  });
}

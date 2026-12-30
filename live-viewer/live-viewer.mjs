import whatwgURL from "./whatwg-url.mjs";
// exposes the library to the browser console.
// can be helpful for debugging to see the inner struct field values
window.whatwgURL = whatwgURL;

const inputEl = document.querySelector("#input");
const inputEscapedEl = document.querySelector("#input-escaped");
const baseEl = document.querySelector("#base");

const te = new TextEncoder();
const td = new TextDecoder();

const components = [
  "href",
  "protocol",
  "username",
  "password",
  "host",
  "port",
  "hostname",
  "pathname",
  "search",
  "hash",
  "origin",
];

inputEl.addEventListener("input", updateEscaped);
inputEscapedEl.addEventListener("input", updateUnescaped);

inputEl.addEventListener("input", update);
inputEscapedEl.addEventListener("input", update);
baseEl.addEventListener("input", update);

window.addEventListener("hashchange", setFromFragment);
setFromFragment();
update();

function update() {
  const browserResult = getBrowserResult();
  const jsdomResult = getJsdomResult();
  const jsdomValidationResult = getJsdomValidationResult();
  const mismatchedComponents = getMismatchedComponents(browserResult, jsdomResult);

  setResult("browser", browserResult, mismatchedComponents);
  setResult("jsdom", jsdomResult, mismatchedComponents);
  setValidationErrors(jsdomValidationResult, jsdomResult instanceof Error);
  updateFragmentForSharing();
}

function setResult(kind, result, mismatchedComponents) {
  const output = document.querySelector(`#${kind}-output`);
  const error = document.querySelector(`#${kind}-error`);

  if (result instanceof Error) {
    output.hidden = true;
    error.hidden = false;
    error.textContent = result.toString();
  } else {
    output.hidden = false;
    error.hidden = true;
    for (const component of components) {
      const componentEl = output.querySelector(`.${component}`).querySelector("td");
      setComponentElValue(componentEl, result[component]);
      setComponentElMismatch(componentEl, mismatchedComponents.has(component));
    }
  }
}

function updateEscaped() {
  inputEscapedEl.value = escape(inputEl.value);
}

function updateUnescaped() {
  inputEl.value = unescape(inputEscapedEl.value);
}

function setComponentElValue(componentEl, value) {
  const isEmptyString = value === "";

  componentEl.textContent = isEmptyString ? "(empty string)" : value;
  componentEl.classList.toggle("empty-string", isEmptyString);
}

function setComponentElMismatch(componentEl, isMismatched) {
  componentEl.classList.toggle("pass", !isMismatched);
  componentEl.classList.toggle("fail", isMismatched);
}

function setValidationErrors(result, hasParseError) {
  const validationErrorsEl = document.querySelector("#jsdom-validation-errors");
  const urlStringValidityEl = validationErrorsEl.querySelector(".url-string-validity");
  const urlStringValidityNoteEl = validationErrorsEl.querySelector(".url-string-validity-note");
  const headingEl = validationErrorsEl.querySelector("h3");
  const listEl = validationErrorsEl.querySelector("ol");
  const { validationErrors } = result;
  const showURLStringValidityNote =
    !result.isUnavailable && result.isValidURLString !== result.isParserValid;

  validationErrorsEl.parentElement.classList.toggle("has-parse-error", hasParseError);
  validationErrorsEl.classList.toggle("has-parse-error", hasParseError);
  validationErrorsEl.classList.toggle("unavailable", result.isUnavailable);
  validationErrorsEl.classList.toggle(
    "valid",
    validationErrors.length === 0 && result.isValidURLString === true && !hasParseError,
  );
  urlStringValidityEl.classList.toggle("pass", result.isValidURLString === true);
  urlStringValidityEl.classList.toggle("fail", result.isValidURLString === false);
  urlStringValidityEl.classList.toggle("unavailable", result.isUnavailable);
  urlStringValidityNoteEl.hidden = !showURLStringValidityNote;

  if (result.isUnavailable) {
    urlStringValidityEl.textContent = "URL string validity unavailable";
    headingEl.textContent = "Validation unavailable";
    listEl.replaceChildren();
    listEl.hidden = true;
    return;
  }

  urlStringValidityEl.textContent = `URL string: ${result.isValidURLString ? "valid" : "invalid"}`;
  headingEl.textContent = `${validationErrors.length} validation ${validationErrors.length === 1 ? "error" : "errors"}`;
  listEl.replaceChildren();
  listEl.hidden = validationErrors.length === 0;

  for (const error of validationErrors) {
    const item = document.createElement("li");
    const errorName = document.createElement("code");
    errorName.textContent = error;
    item.append(errorName);
    listEl.append(item);
  }
}

function getMismatchedComponents(result1, result2) {
  const mismatched = new Set();
  for (const component of components) {
    if (result1[component] !== result2[component]) {
      mismatched.add(component);
    }
  }
  return mismatched;
}

function getBrowserResult() {
  try {
    return new URL(inputEl.value, baseEl.value);
  } catch (e) {
    return e;
  }
}

function getJsdomResult() {
  try {
    return new whatwgURL.URL(inputEl.value, baseEl.value);
  } catch (e) {
    return e;
  }
}

function getJsdomValidationResult() {
  const baseURL = whatwgURL.parseURL(baseEl.value);

  if (baseURL === null) {
    return {
      validationErrors: [],
      isValidURLString: null,
      isParserValid: null,
      isUnavailable: true,
    };
  }

  const result = whatwgURL.parseURLWithValidationErrors(inputEl.value, { baseURL });

  return {
    validationErrors: result.validationErrors,
    isValidURLString: whatwgURL.isValidURLString(inputEl.value, { baseURL }),
    isParserValid: result.url !== null && result.validationErrors.length === 0,
    isUnavailable: false,
  };
}

// We use "url=" in the fragment for backward-compatibility, even though "input=" would be a bit more correct.
function updateFragmentForSharing() {
  history.replaceState(
    undefined,
    "",
    `#url=${encodeToBase64(inputEl.value)}&base=${encodeToBase64(baseEl.value)}`,
  );
}

function setFromFragment() {
  const pieces = /#url=([^&]*)&base=(.*)/v.exec(location.hash);
  if (!pieces) {
    return;
  }
  const [, urlEncoded, baseEncoded] = pieces;
  try {
    inputEl.value = decodeFromBase64(urlEncoded);
  } catch {
    // eslint-disable-next-line no-console
    console.warn("url hash parameter was not deserializable.");
  }

  try {
    baseEl.value = decodeFromBase64(baseEncoded);
  } catch {
    // eslint-disable-next-line no-console
    console.warn("base hash parameter was not deserializable.");
  }

  updateEscaped();
  update();
}

// btoa / atob don't work on Unicode.
// This version is a superset of btoa / atob, so it maintains compatibility with older versions of
// the live viewer which used btoa / atob directly.
function encodeToBase64(originalString) {
  const bytes = te.encode(originalString);
  const byteString = Array.from(bytes, (byte) => String.fromCodePoint(byte)).join("");
  const encoded = btoa(byteString);
  return encoded;
}

function decodeFromBase64(encoded) {
  const byteString = atob(encoded);
  const bytes = Uint8Array.from(byteString, (char) => char.codePointAt(0));
  const originalString = td.decode(bytes);
  return originalString;
}

function escape(rawString) {
  return rawString
    .replaceAll("\\u", "\\\\u")
    .replaceAll(
      /[^\u{0021}-\u{007E}]/gv,
      (c) => `\\u{${c.codePointAt(0).toString(16).padStart(4, "0")}}`,
    );
}

function unescape(escapedString) {
  return escapedString
    .replaceAll(/(?<!\\)\\u\{([0-9a-fA-F]+)\}/gv, (_, c) =>
      String.fromCodePoint(Number.parseInt(c, 16)),
    )
    .replaceAll("\\\\u", "\\u");
}

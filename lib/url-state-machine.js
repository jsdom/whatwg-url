"use strict";
require("@exodus/bytes/encoding.js"); // for legacy multi-byte encodings
const { percentEncodeAfterEncoding } = require("@exodus/bytes/whatwg.js");

const infra = require("./infra.js");
const { utf8DecodeWithoutBOM } = require("./encoding.js");
const {
  containsForbiddenHostCodePoint,
  containsPercentEncodedByte,
  defaultPort,
  domainParser,
  endsInANumber,
  failure,
  isInvalidURLCodePoint,
  isNormalizedWindowsDriveLetterString,
  isSpecialScheme,
  isWindowsDriveLetterCodePoints,
  isWindowsDriveLetterString,
  parseIPv4Number,
  p,
} = require("./url-miscellaneous.js");
const {
  percentDecodeString,
  utf8PercentEncodeCodePoint,
  utf8PercentEncodeString,
  isC0ControlPercentEncode,
  isFragmentPercentEncode,
  extraQueryPercentEncodeChars,
  extraSpecialQueryPercentEncodeChars,
  isPathPercentEncode,
  isUserinfoPercentEncode,
} = require("./percent-encoding.js");

function countSymbols(str) {
  return [...str].length;
}

function at(input, idx) {
  const c = input[idx];
  return isNaN(c) ? undefined : String.fromCodePoint(c);
}

function isSingleDot(buffer) {
  return buffer === "." || buffer.toLowerCase() === "%2e";
}

function isDoubleDot(buffer) {
  buffer = buffer.toLowerCase();
  return buffer === ".." || buffer === "%2e." || buffer === ".%2e" || buffer === "%2e%2e";
}

function isInvalidPercentEncoding(input, pointer) {
  return (
    input[pointer] === p("%") &&
    (!infra.isASCIIHex(input[pointer + 1]) || !infra.isASCIIHex(input[pointer + 2]))
  );
}

function validateURLUnits(input, validationErrors = null) {
  if (validationErrors === null) {
    return;
  }

  const codePoints = Array.from(input, (c) => c.codePointAt(0));
  if (codePoints.some(isInvalidURLCodePoint)) {
    validationErrors.push("invalid-URL-unit");
  }
  if (codePoints.some((_, i) => isInvalidPercentEncoding(codePoints, i))) {
    validationErrors.push("invalid-URL-unit");
  }
}

function isSpecial(url) {
  return isSpecialScheme(url.scheme);
}

function isNotSpecial(url) {
  return !isSpecialScheme(url.scheme);
}

function parseIPv4(input, validationErrors = null) {
  const parts = input.split(".");
  if (parts[parts.length - 1] === "") {
    validationErrors?.push("IPv4-empty-part");
    if (parts.length > 1) {
      parts.pop();
    }
  }

  if (parts.length > 4) {
    validationErrors?.push("IPv4-too-many-parts");
    return failure;
  }

  if (parts.length < 4) {
    validationErrors?.push("IPv4-too-few-parts");
  }

  const numbers = [];
  for (const part of parts) {
    const n = parseIPv4Number(part, validationErrors);
    if (n === failure) {
      validationErrors?.push("IPv4-non-numeric-part");
      return failure;
    }

    numbers.push(n);
  }

  if (validationErrors !== null && numbers.some((n) => n > 255)) {
    validationErrors.push("IPv4-out-of-range-part");
  }
  for (let i = 0; i < numbers.length - 1; ++i) {
    if (numbers[i] > 255) {
      return failure;
    }
  }
  if (numbers[numbers.length - 1] >= 256 ** (5 - numbers.length)) {
    return failure;
  }

  let ipv4 = numbers.pop();
  let counter = 0;

  for (const n of numbers) {
    ipv4 += n * 256 ** (3 - counter);
    ++counter;
  }

  return ipv4;
}

function serializeIPv4(address) {
  let output = "";
  let n = address;

  for (let i = 1; i <= 4; ++i) {
    output = String(n % 256) + output;
    if (i !== 4) {
      output = `.${output}`;
    }
    n = Math.floor(n / 256);
  }

  return output;
}

function parseIPv6(input, validationErrors = null) {
  const address = [0, 0, 0, 0, 0, 0, 0, 0];
  let pieceIndex = 0;
  let compress = null;
  let pointer = 0;

  input = Array.from(input, (c) => c.codePointAt(0));

  if (input[pointer] === p(":")) {
    if (input[pointer + 1] !== p(":")) {
      validationErrors?.push("IPv6-invalid-compression");
      return failure;
    }

    pointer += 2;
    ++pieceIndex;
    compress = pieceIndex;
  }

  while (pointer < input.length) {
    if (pieceIndex === 8) {
      validationErrors?.push("IPv6-too-many-pieces");
      return failure;
    }

    if (input[pointer] === p(":")) {
      if (compress !== null) {
        validationErrors?.push("IPv6-multiple-compression");
        return failure;
      }
      ++pointer;
      ++pieceIndex;
      compress = pieceIndex;
      continue;
    }

    let value = 0;
    let length = 0;

    while (length < 4 && infra.isASCIIHex(input[pointer])) {
      value = value * 0x10 + parseInt(at(input, pointer), 16);
      ++pointer;
      ++length;
    }

    if (input[pointer] === p(".")) {
      if (length === 0) {
        validationErrors?.push("IPv4-in-IPv6-invalid-code-point");
        return failure;
      }

      pointer -= length;

      if (pieceIndex > 6) {
        validationErrors?.push("IPv4-in-IPv6-too-many-pieces");
        return failure;
      }

      let numbersSeen = 0;

      while (input[pointer] !== undefined) {
        let ipv4Piece = null;

        if (numbersSeen > 0) {
          if (input[pointer] === p(".") && numbersSeen < 4) {
            ++pointer;
          } else {
            validationErrors?.push("IPv4-in-IPv6-invalid-code-point");
            return failure;
          }
        }

        if (!infra.isASCIIDigit(input[pointer])) {
          validationErrors?.push("IPv4-in-IPv6-invalid-code-point");
          return failure;
        }

        while (infra.isASCIIDigit(input[pointer])) {
          const number = parseInt(at(input, pointer), 10);
          if (ipv4Piece === null) {
            ipv4Piece = number;
          } else if (ipv4Piece === 0) {
            validationErrors?.push("IPv4-in-IPv6-invalid-code-point");
            return failure;
          } else {
            ipv4Piece = ipv4Piece * 10 + number;
          }
          if (ipv4Piece > 255) {
            validationErrors?.push("IPv4-in-IPv6-out-of-range-part");
            return failure;
          }
          ++pointer;
        }

        address[pieceIndex] = address[pieceIndex] * 0x100 + ipv4Piece;

        ++numbersSeen;

        if (numbersSeen === 2 || numbersSeen === 4) {
          ++pieceIndex;
        }
      }

      if (numbersSeen !== 4) {
        validationErrors?.push("IPv4-in-IPv6-too-few-parts");
        return failure;
      }

      break;
    } else if (input[pointer] === p(":")) {
      ++pointer;
      if (input[pointer] === undefined) {
        validationErrors?.push("IPv6-invalid-code-point");
        return failure;
      }
    } else if (input[pointer] !== undefined) {
      validationErrors?.push("IPv6-invalid-code-point");
      return failure;
    }

    if (length > 1 && value < 0x10 ** (length - 1)) {
      validationErrors?.push("IPv6-piece-leading-zero");
    }

    address[pieceIndex] = value;
    ++pieceIndex;
  }

  if (compress !== null) {
    let swaps = pieceIndex - compress;
    pieceIndex = 7;
    while (pieceIndex !== 0 && swaps > 0) {
      const temp = address[compress + swaps - 1];
      address[compress + swaps - 1] = address[pieceIndex];
      address[pieceIndex] = temp;
      --pieceIndex;
      --swaps;
    }
  } else if (compress === null && pieceIndex !== 8) {
    validationErrors?.push("IPv6-too-few-pieces");
    return failure;
  }

  return address;
}

function serializeIPv6(address) {
  let output = "";
  const compress = findTheIPv6AddressCompressedPieceIndex(address);
  let ignore0 = false;

  for (let pieceIndex = 0; pieceIndex <= 7; ++pieceIndex) {
    if (ignore0 && address[pieceIndex] === 0) {
      continue;
    } else if (ignore0) {
      ignore0 = false;
    }

    if (compress === pieceIndex) {
      const separator = pieceIndex === 0 ? "::" : ":";
      output += separator;
      ignore0 = true;
      continue;
    }

    output += address[pieceIndex].toString(16);

    if (pieceIndex !== 7) {
      output += ":";
    }
  }

  return output;
}

function parseHost(input, validationErrors = null, isOpaque = false) {
  if (input[0] === "[") {
    if (input[input.length - 1] !== "]") {
      validationErrors?.push("IPv6-unclosed");
      return failure;
    }

    return parseIPv6(input.slice(1, -1), validationErrors);
  }

  if (isOpaque) {
    return parseOpaqueHost(input, validationErrors);
  }

  if (validationErrors && containsPercentEncodedByte(input)) {
    validationErrors.push("domain-percent-encoded");
  }

  const domain = utf8DecodeWithoutBOM(percentDecodeString(input));
  const asciiDomain = domainParser(domain, validationErrors);
  if (asciiDomain === failure) {
    return failure;
  }

  if (endsInANumber(asciiDomain)) {
    if (!infra.isASCIIString(domain)) {
      validationErrors?.push("IPv4-non-ASCII-input");
    }
    return parseIPv4(asciiDomain, validationErrors);
  }

  return asciiDomain;
}

function parseOpaqueHost(input, validationErrors) {
  if (containsForbiddenHostCodePoint(input)) {
    validationErrors?.push("host-invalid-code-point");
    return failure;
  }

  validateURLUnits(input, validationErrors);

  return utf8PercentEncodeString(input, isC0ControlPercentEncode);
}

function findTheIPv6AddressCompressedPieceIndex(address) {
  let longestIndex = null;
  let longestSize = 1; // only find elements > 1
  let foundIndex = null;
  let foundSize = 0;

  for (let pieceIndex = 0; pieceIndex < address.length; ++pieceIndex) {
    if (address[pieceIndex] !== 0) {
      if (foundSize > longestSize) {
        longestIndex = foundIndex;
        longestSize = foundSize;
      }

      foundIndex = null;
      foundSize = 0;
    } else {
      if (foundIndex === null) {
        foundIndex = pieceIndex;
      }
      ++foundSize;
    }
  }

  if (foundSize > longestSize) {
    return foundIndex;
  }

  return longestIndex;
}

function serializeHost(host) {
  if (typeof host === "number") {
    return serializeIPv4(host);
  }

  // IPv6 serializer
  if (host instanceof Array) {
    return `[${serializeIPv6(host)}]`;
  }

  return host;
}

function trimControlChars(string) {
  // Avoid using regexp because of this V8 bug: https://issues.chromium.org/issues/42204424

  let start = 0;
  let end = string.length;
  for (; start < end; ++start) {
    if (string.charCodeAt(start) > 0x20) {
      break;
    }
  }
  for (; end > start; --end) {
    if (string.charCodeAt(end - 1) > 0x20) {
      break;
    }
  }
  return string.slice(start, end);
}

function trimTabAndNewline(url) {
  return url.replace(/\u0009|\u000A|\u000D/gv, "");
}

function shortenPath(url) {
  const { path } = url;
  if (path.length === 0) {
    return;
  }
  if (url.scheme === "file" && path.length === 1 && isNormalizedWindowsDriveLetterString(path[0])) {
    return;
  }

  path.pop();
}

function includesCredentials(url) {
  return url.username !== "" || url.password !== "";
}

function cannotHaveAUsernamePasswordPort(url) {
  return url.host === null || url.host === "" || url.scheme === "file";
}

function hasAnOpaquePath(url) {
  return typeof url.path === "string";
}

const fileOtherwiseCodePoints = new Set([p("/"), p("\\"), p("?"), p("#")]);

function startsWithWindowsDriveLetter(input, pointer) {
  const length = input.length - pointer;
  return (
    length >= 2 &&
    isWindowsDriveLetterCodePoints(input[pointer], input[pointer + 1]) &&
    (length === 2 || fileOtherwiseCodePoints.has(input[pointer + 2]))
  );
}

function validateURLUnit(codePoints, pointer, validationErrors) {
  if (validationErrors === null) {
    return;
  }

  if (isInvalidURLCodePoint(codePoints[pointer])) {
    validationErrors.push("invalid-URL-unit");
  }
  if (isInvalidPercentEncoding(codePoints, pointer)) {
    validationErrors.push("invalid-URL-unit");
  }
}

// https://url.spec.whatwg.org/#concept-basic-url-parser
function basicURLParseInternal(input, options = {}, validationErrors = null) {
  const base = options.baseURL || null;
  let encoding = options.encoding || "utf-8";
  let { url } = options;
  const { stateOverride } = options;

  if (!url) {
    url = {
      scheme: "",
      username: "",
      password: "",
      host: null,
      port: null,
      path: [],
      query: null,
      fragment: null,
    };

    const trimmed = trimControlChars(input);
    if (trimmed !== input) {
      validationErrors?.push("invalid-URL-unit");
    }
    input = trimmed;
  }

  const trimmed = trimTabAndNewline(input);
  if (trimmed !== input) {
    validationErrors?.push("invalid-URL-unit");
  }

  const codePoints = Array.from(trimmed, (c) => c.codePointAt(0));
  let state = stateOverride || "scheme start";
  let buffer = "";
  let atSignSeen = false;
  let insideBrackets = false;
  let passwordTokenSeen = false;

  for (let pointer = 0; pointer <= codePoints.length; ++pointer) {
    const c = codePoints[pointer];

    switch (state) {
      case "scheme start": {
        if (infra.isASCIIAlpha(c)) {
          buffer += String.fromCodePoint(c).toLowerCase();
          state = "scheme";
        } else if (!stateOverride) {
          state = "no scheme";
          --pointer;
        } else {
          return null;
        }
        break;
      }

      case "scheme": {
        if (infra.isASCIIAlphanumeric(c) || c === p("+") || c === p("-") || c === p(".")) {
          buffer += String.fromCodePoint(c).toLowerCase();
        } else if (c === p(":")) {
          if (stateOverride) {
            if (isSpecial(url) && !isSpecialScheme(buffer)) {
              return url;
            }

            if (!isSpecial(url) && isSpecialScheme(buffer)) {
              return url;
            }

            if ((includesCredentials(url) || url.port !== null) && buffer === "file") {
              return url;
            }

            if (url.scheme === "file" && url.host === "") {
              return url;
            }
          }
          url.scheme = buffer;
          if (stateOverride) {
            if (url.port === defaultPort(url.scheme)) {
              url.port = null;
            }
            return url;
          }
          buffer = "";
          if (url.scheme === "file") {
            if (codePoints[pointer + 1] !== p("/") || codePoints[pointer + 2] !== p("/")) {
              validationErrors?.push("special-scheme-missing-following-solidus");
            }
            state = "file";
          } else if (isSpecial(url) && base !== null && base.scheme === url.scheme) {
            state = "special relative or authority";
          } else if (isSpecial(url)) {
            state = "special authority slashes";
          } else if (codePoints[pointer + 1] === p("/")) {
            state = "path or authority";
            ++pointer;
          } else {
            url.path = "";
            state = "opaque path";
          }
        } else if (!stateOverride) {
          buffer = "";
          state = "no scheme";
          pointer = -1;
        } else {
          return null;
        }
        break;
      }

      case "no scheme": {
        if (base === null || (hasAnOpaquePath(base) && c !== p("#"))) {
          validationErrors?.push("missing-scheme-non-relative-URL");
          return null;
        } else if (hasAnOpaquePath(base) && c === p("#")) {
          url.scheme = base.scheme;
          url.path = base.path;
          url.query = base.query;
          url.fragment = "";
          state = "fragment";
        } else if (base.scheme === "file") {
          state = "file";
          --pointer;
        } else {
          state = "relative";
          --pointer;
        }
        break;
      }

      case "special relative or authority": {
        if (c === p("/") && codePoints[pointer + 1] === p("/")) {
          state = "special authority ignore slashes";
          ++pointer;
        } else {
          validationErrors?.push("special-scheme-missing-following-solidus");
          state = "relative";
          --pointer;
        }
        break;
      }

      case "path or authority": {
        if (c === p("/")) {
          state = "authority";
        } else {
          state = "path";
          --pointer;
        }
        break;
      }

      case "relative": {
        url.scheme = base.scheme;
        if (c === p("/")) {
          state = "relative slash";
        } else if (isSpecial(url) && c === p("\\")) {
          validationErrors?.push("invalid-reverse-solidus");
          state = "relative slash";
        } else {
          url.username = base.username;
          url.password = base.password;
          url.host = base.host;
          url.port = base.port;
          url.path = base.path.slice();
          url.query = base.query;
          if (c === p("?")) {
            url.query = "";
            state = "query";
          } else if (c === p("#")) {
            url.fragment = "";
            state = "fragment";
          } else if (c !== undefined) {
            url.query = null;
            url.path.pop();
            state = "path";
            --pointer;
          }
        }
        break;
      }

      case "relative slash": {
        if (isSpecial(url) && (c === p("/") || c === p("\\"))) {
          if (c === p("\\")) {
            validationErrors?.push("invalid-reverse-solidus");
          }
          state = "special authority ignore slashes";
        } else if (c === p("/")) {
          state = "authority";
        } else {
          url.username = base.username;
          url.password = base.password;
          url.host = base.host;
          url.port = base.port;
          state = "path";
          --pointer;
        }
        break;
      }

      case "special authority slashes": {
        if (c === p("/") && codePoints[pointer + 1] === p("/")) {
          state = "special authority ignore slashes";
          ++pointer;
        } else {
          validationErrors?.push("special-scheme-missing-following-solidus");
          state = "special authority ignore slashes";
          --pointer;
        }
        break;
      }

      case "special authority ignore slashes": {
        if (c !== p("/") && c !== p("\\")) {
          state = "authority";
          --pointer;
        } else {
          validationErrors?.push("special-scheme-missing-following-solidus");
        }
        break;
      }

      case "authority": {
        if (c === p("@")) {
          validationErrors?.push("invalid-credentials");
          if (atSignSeen) {
            buffer = `%40${buffer}`;
          }
          atSignSeen = true;

          // Iterate over the buffer's code points independently of `pointer`.
          for (const codePointStr of buffer) {
            const codePoint = codePointStr.codePointAt(0);

            if (codePoint === p(":") && !passwordTokenSeen) {
              passwordTokenSeen = true;
              continue;
            }
            const encodedCodePoints = utf8PercentEncodeCodePoint(
              codePoint,
              isUserinfoPercentEncode,
            );
            if (passwordTokenSeen) {
              url.password += encodedCodePoints;
            } else {
              url.username += encodedCodePoints;
            }
          }
          buffer = "";
        } else if (
          c === undefined ||
          c === p("/") ||
          c === p("?") ||
          c === p("#") ||
          (isSpecial(url) && c === p("\\"))
        ) {
          if (atSignSeen && buffer === "") {
            validationErrors?.push("host-missing");
            return null;
          }
          pointer -= countSymbols(buffer) + 1;
          buffer = "";
          state = "host";
        } else {
          buffer += String.fromCodePoint(c);
        }
        break;
      }

      case "host":
      case "hostname": {
        if (stateOverride && url.scheme === "file") {
          --pointer;
          state = "file host";
        } else if (c === p(":") && !insideBrackets) {
          if (buffer === "") {
            validationErrors?.push("host-missing");
            return null;
          }

          if (stateOverride === "hostname") {
            return null;
          }

          const host = parseHost(buffer, validationErrors, isNotSpecial(url));
          if (host === failure) {
            return null;
          }

          url.host = host;
          buffer = "";
          state = "port";
        } else if (
          c === undefined ||
          c === p("/") ||
          c === p("?") ||
          c === p("#") ||
          (isSpecial(url) && c === p("\\"))
        ) {
          --pointer;
          if (isSpecial(url) && buffer === "") {
            validationErrors?.push("host-missing");
            return null;
          } else if (
            stateOverride &&
            buffer === "" &&
            (includesCredentials(url) || url.port !== null)
          ) {
            return null;
          }

          const host = parseHost(buffer, validationErrors, isNotSpecial(url));
          if (host === failure) {
            return null;
          }

          url.host = host;
          buffer = "";
          state = "path start";
          if (stateOverride) {
            return url;
          }
        } else {
          if (c === p("[")) {
            insideBrackets = true;
          } else if (c === p("]")) {
            insideBrackets = false;
          }
          buffer += String.fromCodePoint(c);
        }
        break;
      }

      case "port": {
        if (infra.isASCIIDigit(c)) {
          buffer += String.fromCodePoint(c);
        } else if (
          c === undefined ||
          c === p("/") ||
          c === p("?") ||
          c === p("#") ||
          (isSpecial(url) && c === p("\\")) ||
          stateOverride
        ) {
          if (buffer !== "") {
            const port = parseInt(buffer, 10);
            if (port > 2 ** 16 - 1) {
              validationErrors?.push("port-out-of-range");
              return null;
            }
            url.port = port === defaultPort(url.scheme) ? null : port;
            buffer = "";
            if (stateOverride) {
              return url;
            }
          }
          if (stateOverride) {
            return null;
          }
          state = "path start";
          --pointer;
        } else {
          validationErrors?.push("port-invalid");
          return null;
        }
        break;
      }

      case "file": {
        url.scheme = "file";
        url.host = "";

        if (c === p("/") || c === p("\\")) {
          if (c === p("\\")) {
            validationErrors?.push("invalid-reverse-solidus");
          }
          state = "file slash";
        } else if (base !== null && base.scheme === "file") {
          url.host = base.host;
          url.path = base.path.slice();
          url.query = base.query;
          if (c === p("?")) {
            url.query = "";
            state = "query";
          } else if (c === p("#")) {
            url.fragment = "";
            state = "fragment";
          } else if (c !== undefined) {
            url.query = null;
            if (!startsWithWindowsDriveLetter(codePoints, pointer)) {
              shortenPath(url);
            } else {
              validationErrors?.push("file-invalid-Windows-drive-letter");
              url.path = [];
            }

            state = "path";
            --pointer;
          }
        } else {
          state = "path";
          --pointer;
        }
        break;
      }

      case "file slash": {
        if (c === p("/") || c === p("\\")) {
          if (c === p("\\")) {
            validationErrors?.push("invalid-reverse-solidus");
          }
          state = "file host";
        } else {
          if (base !== null && base.scheme === "file") {
            if (
              !startsWithWindowsDriveLetter(codePoints, pointer) &&
              isNormalizedWindowsDriveLetterString(base.path[0])
            ) {
              url.path.push(base.path[0]);
            }
            url.host = base.host;
          }
          state = "path";
          --pointer;
        }
        break;
      }

      case "file host": {
        if (c === undefined || c === p("/") || c === p("\\") || c === p("?") || c === p("#")) {
          --pointer;
          if (!stateOverride && isWindowsDriveLetterString(buffer)) {
            validationErrors?.push("file-invalid-Windows-drive-letter-host");
            state = "path";
          } else if (buffer === "") {
            url.host = "";
            if (stateOverride) {
              return url;
            }
            state = "path start";
          } else {
            let host = parseHost(buffer, validationErrors, isNotSpecial(url));
            if (host === failure) {
              return null;
            }
            if (host === "localhost") {
              host = "";
            }
            url.host = host;

            if (stateOverride) {
              return url;
            }

            buffer = "";
            state = "path start";
          }
        } else {
          buffer += String.fromCodePoint(c);
        }
        break;
      }

      case "path start": {
        if (isSpecial(url)) {
          if (c === p("\\")) {
            validationErrors?.push("invalid-reverse-solidus");
          }
          state = "path";

          if (c !== p("/") && c !== p("\\")) {
            --pointer;
          }
        } else if (!stateOverride && c === p("?")) {
          url.query = "";
          state = "query";
        } else if (!stateOverride && c === p("#")) {
          url.fragment = "";
          state = "fragment";
        } else if (c !== undefined) {
          state = "path";
          if (c !== p("/")) {
            --pointer;
          }
        } else if (stateOverride && url.host === null) {
          url.path.push("");
        }
        break;
      }

      case "path": {
        if (
          c === undefined ||
          c === p("/") ||
          (isSpecial(url) && c === p("\\")) ||
          (!stateOverride && (c === p("?") || c === p("#")))
        ) {
          if (isSpecial(url) && c === p("\\")) {
            validationErrors?.push("invalid-reverse-solidus");
          }

          if (isDoubleDot(buffer)) {
            shortenPath(url);
            if (c !== p("/") && !(isSpecial(url) && c === p("\\"))) {
              url.path.push("");
            }
          } else if (isSingleDot(buffer) && c !== p("/") && !(isSpecial(url) && c === p("\\"))) {
            url.path.push("");
          } else if (!isSingleDot(buffer)) {
            if (
              url.scheme === "file" &&
              url.path.length === 0 &&
              isWindowsDriveLetterString(buffer)
            ) {
              buffer = `${buffer[0]}:`;
            }
            url.path.push(buffer);
          }
          buffer = "";
          if (c === p("?")) {
            url.query = "";
            state = "query";
          }
          if (c === p("#")) {
            url.fragment = "";
            state = "fragment";
          }
        } else {
          validateURLUnit(codePoints, pointer, validationErrors);

          buffer += utf8PercentEncodeCodePoint(c, isPathPercentEncode);
        }
        break;
      }

      case "opaque path": {
        if (c === p("?")) {
          url.query = "";
          state = "query";
        } else if (c === p("#")) {
          url.fragment = "";
          state = "fragment";
        } else if (c === p(" ")) {
          validationErrors?.push("invalid-URL-unit");

          const remaining = codePoints[pointer + 1];
          if (remaining === p("?") || remaining === p("#")) {
            url.path += "%20";
          } else {
            url.path += " ";
          }
        } else if (c !== undefined) {
          validateURLUnit(codePoints, pointer, validationErrors);

          url.path += utf8PercentEncodeCodePoint(c, isC0ControlPercentEncode);
        }
        break;
      }

      case "query": {
        if (!isSpecial(url) || url.scheme === "ws" || url.scheme === "wss") {
          encoding = "utf-8";
        }

        if ((!stateOverride && c === p("#")) || c === undefined) {
          const percentEncodeSet = isSpecial(url)
            ? extraSpecialQueryPercentEncodeChars
            : extraQueryPercentEncodeChars;
          url.query += percentEncodeAfterEncoding(encoding, buffer, percentEncodeSet);

          buffer = "";

          if (c === p("#")) {
            url.fragment = "";
            state = "fragment";
          }
        } else if (c !== undefined) {
          validateURLUnit(codePoints, pointer, validationErrors);

          buffer += String.fromCodePoint(c);
        }
        break;
      }

      case "fragment": {
        if (c !== undefined) {
          validateURLUnit(codePoints, pointer, validationErrors);

          url.fragment += utf8PercentEncodeCodePoint(c, isFragmentPercentEncode);
        }
        break;
      }

      default: {
        throw new TypeError(`Unknown URL parser state: ${state}`);
      }
    }
  }

  return url;
}

function serializeURL(url, excludeFragment) {
  let output = `${url.scheme}:`;
  if (url.host !== null) {
    output += "//";

    if (url.username !== "" || url.password !== "") {
      output += url.username;
      if (url.password !== "") {
        output += `:${url.password}`;
      }
      output += "@";
    }

    output += serializeHost(url.host);

    if (url.port !== null) {
      output += `:${url.port}`;
    }
  }

  if (url.host === null && !hasAnOpaquePath(url) && url.path.length > 1 && url.path[0] === "") {
    output += "/.";
  }
  output += serializePath(url);

  if (url.query !== null) {
    output += `?${url.query}`;
  }

  if (!excludeFragment && url.fragment !== null) {
    output += `#${url.fragment}`;
  }

  return output;
}

function serializeOrigin(tuple) {
  let result = `${tuple.scheme}://`;
  result += serializeHost(tuple.host);

  if (tuple.port !== null) {
    result += `:${tuple.port}`;
  }

  return result;
}

function serializePath(url) {
  if (hasAnOpaquePath(url)) {
    return url.path;
  }

  let output = "";
  for (const segment of url.path) {
    output += `/${segment}`;
  }
  return output;
}

exports.serializeURL = serializeURL;

exports.serializePath = serializePath;

exports.serializeURLOrigin = function serializeURLOrigin(url) {
  // https://url.spec.whatwg.org/#concept-url-origin
  switch (url.scheme) {
    case "blob": {
      const pathURL = exports.parseURL(serializePath(url));
      if (pathURL === null) {
        return "null";
      }
      if (pathURL.scheme !== "http" && pathURL.scheme !== "https") {
        return "null";
      }
      return exports.serializeURLOrigin(pathURL);
    }
    case "ftp":
    case "http":
    case "https":
    case "ws":
    case "wss": {
      return serializeOrigin({
        scheme: url.scheme,
        host: url.host,
        port: url.port,
      });
    }
    case "file": {
      // The spec says:
      // > Unfortunate as it is, this is left as an exercise to the reader. When in doubt, return a new opaque origin.
      // Browsers tested so far:
      // - Chrome says "file://", but treats file: URLs as cross-origin for most (all?) purposes; see e.g.
      //   https://bugs.chromium.org/p/chromium/issues/detail?id=37586
      // - Firefox says "null", but treats file: URLs as same-origin sometimes based on directory stuff; see
      //   https://developer.mozilla.org/en-US/docs/Archive/Misc_top_level/Same-origin_policy_for_file:_URIs
      return "null";
    }
    default: {
      // serializing an opaque origin returns "null"
      return "null";
    }
  }
};

exports.basicURLParse = function basicURLParse(input, options = {}) {
  return basicURLParseInternal(input, options);
};

exports.setTheUsername = function setTheUsername(url, username) {
  url.username = utf8PercentEncodeString(username, isUserinfoPercentEncode);
};

exports.setThePassword = function setThePassword(url, password) {
  url.password = utf8PercentEncodeString(password, isUserinfoPercentEncode);
};

exports.serializeHost = serializeHost;

exports.cannotHaveAUsernamePasswordPort = cannotHaveAUsernamePasswordPort;

exports.hasAnOpaquePath = hasAnOpaquePath;

exports.serializeInteger = function serializeInteger(integer) {
  return String(integer);
};

exports.parseURL = function parseURL(input, options = {}) {
  // We don't handle blobs, so this just delegates:
  return exports.basicURLParse(input, {
    baseURL: options.baseURL,
    encoding: options.encoding,
  });
};

exports.parseURLWithValidationErrors = function parseURLWithValidationErrors(input, options = {}) {
  const validationErrors = [];

  // We don't handle blobs, so this just delegates:
  const url = basicURLParseInternal(
    input,
    {
      baseURL: options.baseURL,
      encoding: options.encoding,
    },
    validationErrors,
  );

  return { url, validationErrors };
};

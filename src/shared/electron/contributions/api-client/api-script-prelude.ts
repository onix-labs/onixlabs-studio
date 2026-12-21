// The script API a request's pre-request and post-response scripts see (#1669), written in plain
// JavaScript because it runs inside the QuickJS sandbox, not here. It is evaluated first in each fresh
// context, and evaluates to the function the host calls afterwards to collect what the script did.
//
// The host gives it three things and nothing else: `__input` (the run, as JSON text), `__log` (a
// console line) and `__crypto` (hashing, HMAC, UUIDs and base64, done by the host). It takes them off
// the global object before the user's script runs, so the script reaches the host only through the API
// below. That is not a wall: a script can change a built-in prototype (String.prototype.slice, say)
// that the API calls, and so hand the host callbacks what it likes. That is harmless by design: every
// callback checks what it is given (type, length, the run's deadline) as if the script had called it
// directly.

/**
 * The prelude. It defines `req`, `res`, `variables`, `crypto`, `console`, `test` and a chai-style
 * `expect` on the global object, and evaluates to the collecting function.
 */
export const SCRIPT_PRELUDE: string = String.raw`
(function () {
  'use strict';
  var hostLog = globalThis.__log;
  var hostCrypto = globalThis.__crypto;
  var input = JSON.parse(globalThis.__input);
  delete globalThis.__log;
  delete globalThis.__crypto;
  delete globalThis.__input;

  var MAX_WRITES = input.limits.writes;
  var MAX_VALUE = input.limits.value;
  var MAX_TESTS = input.limits.tests;
  var MAX_SHOWN = input.limits.shown;
  var MAX_LINE = input.limits.line;
  var tests = [];
  var runtime = {};
  var runtimeCount = 0;
  var edits = [];

  function show(value) {
    if (typeof value === 'string') return JSON.stringify(value);
    if (value === undefined) return 'undefined';
    if (typeof value === 'function') return '[function]';
    if (value instanceof RegExp) return String(value);
    try {
      var json = JSON.stringify(value);
      return json === undefined ? String(value) : json;
    } catch (error) {
      return String(value);
    }
  }

  function clip(text) {
    return text.length <= MAX_SHOWN ? text : text.slice(0, MAX_SHOWN) + '…';
  }

  function plain(value) {
    return typeof value === 'string' ? value : show(value);
  }

  function writable(value, what) {
    var text = String(value);
    if (text.length > MAX_VALUE) throw new Error(what + ' is too long.');
    return text;
  }

  function write(edit) {
    if (edits.length >= MAX_WRITES) throw new Error('The script changed the request too many times.');
    edits.push(edit);
  }

  function logger(level) {
    return function () {
      var parts = [];
      for (var i = 0; i < arguments.length; i++) parts.push(plain(arguments[i]));
      var line = parts.join(' ');
      hostLog(level, line.length > MAX_LINE ? line.slice(0, MAX_LINE) + '…' : line);
    };
  }

  globalThis.console = {
    log: logger('log'),
    info: logger('info'),
    warn: logger('warn'),
    error: logger('error'),
    debug: logger('log'),
  };

  function AssertionError(message) {
    this.name = 'AssertionError';
    this.message = message;
  }
  AssertionError.prototype = Object.create(Error.prototype);
  AssertionError.prototype.constructor = AssertionError;

  function deepEqual(left, right) {
    if (left === right) return true;
    if (typeof left === 'number' && typeof right === 'number') return left !== left && right !== right;
    if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
      return false;
    }
    if (Array.isArray(left) !== Array.isArray(right)) return false;
    var leftKeys = Object.keys(left);
    var rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (var i = 0; i < leftKeys.length; i++) {
      var key = leftKeys[i];
      if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
      if (!deepEqual(left[key], right[key])) return false;
    }
    return true;
  }

  function lengthOf(value) {
    if (typeof value === 'string' || Array.isArray(value)) return value.length;
    if (value !== null && typeof value === 'object') return Object.keys(value).length;
    return undefined;
  }

  function typeName(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    if (value instanceof RegExp) return 'regexp';
    return typeof value;
  }

  function Assertion(value) {
    this.value = value;
    this.negated = false;
    this.deepFlag = false;
  }

  Assertion.prototype.check = function (passed, words, expected) {
    var ok = this.negated ? !passed : passed;
    if (!ok) {
      var message = 'expected ' + clip(show(this.value)) + (this.negated ? ' not ' : ' ') + words;
      if (arguments.length > 2) message += ' ' + clip(show(expected));
      throw new AssertionError(message);
    }
    return this;
  };

  ['to', 'be', 'been', 'is', 'that', 'which', 'and', 'has', 'have', 'with', 'at', 'of', 'same', 'does']
    .forEach(function (word) {
      Object.defineProperty(Assertion.prototype, word, {
        get: function () {
          return this;
        },
      });
    });

  Object.defineProperty(Assertion.prototype, 'not', {
    get: function () {
      this.negated = !this.negated;
      return this;
    },
  });

  Object.defineProperty(Assertion.prototype, 'deep', {
    get: function () {
      this.deepFlag = true;
      return this;
    },
  });

  var flags = {
    ok: function (value) { return !!value; },
    true: function (value) { return value === true; },
    false: function (value) { return value === false; },
    null: function (value) { return value === null; },
    undefined: function (value) { return value === undefined; },
    exist: function (value) { return value !== null && value !== undefined; },
    NaN: function (value) { return value !== value; },
    empty: function (value) { return lengthOf(value) === 0; },
  };
  Object.keys(flags).forEach(function (name) {
    Object.defineProperty(Assertion.prototype, name, {
      get: function () {
        return this.check(flags[name](this.value), name === 'exist' ? 'to exist' : 'to be ' + name);
      },
    });
  });

  Assertion.prototype.equal = function (expected) {
    return this.deepFlag
      ? this.check(deepEqual(this.value, expected), 'to deeply equal', expected)
      : this.check(this.value === expected, 'to equal', expected);
  };
  Assertion.prototype.equals = Assertion.prototype.equal;
  Assertion.prototype.eq = Assertion.prototype.equal;
  Assertion.prototype.eql = function (expected) {
    return this.check(deepEqual(this.value, expected), 'to deeply equal', expected);
  };
  Assertion.prototype.above = function (limit) {
    return this.check(this.value > limit, 'to be above', limit);
  };
  Assertion.prototype.greaterThan = Assertion.prototype.above;
  Assertion.prototype.gt = Assertion.prototype.above;
  Assertion.prototype.least = function (limit) {
    return this.check(this.value >= limit, 'to be at least', limit);
  };
  Assertion.prototype.gte = Assertion.prototype.least;
  Assertion.prototype.below = function (limit) {
    return this.check(this.value < limit, 'to be below', limit);
  };
  Assertion.prototype.lessThan = Assertion.prototype.below;
  Assertion.prototype.lt = Assertion.prototype.below;
  Assertion.prototype.most = function (limit) {
    return this.check(this.value <= limit, 'to be at most', limit);
  };
  Assertion.prototype.lte = Assertion.prototype.most;
  Assertion.prototype.within = function (low, high) {
    return this.check(this.value >= low && this.value <= high, 'to be within', [low, high]);
  };
  Assertion.prototype.include = function (expected) {
    var value = this.value;
    var held;
    if (typeof value === 'string') held = value.indexOf(String(expected)) >= 0;
    else if (Array.isArray(value)) {
      held = value.some(function (item) {
        return deepEqual(item, expected);
      });
    } else if (value !== null && typeof value === 'object') {
      held = Object.prototype.hasOwnProperty.call(value, String(expected));
    } else held = false;
    return this.check(held, 'to include', expected);
  };
  Assertion.prototype.includes = Assertion.prototype.include;
  Assertion.prototype.contain = Assertion.prototype.include;
  Assertion.prototype.contains = Assertion.prototype.include;
  Assertion.prototype.property = function (name, expected) {
    var value = this.value;
    var has = value !== null && value !== undefined && Object.prototype.hasOwnProperty.call(Object(value), name);
    if (arguments.length < 2) return this.check(has, 'to have property', name);
    var same = has && (this.deepFlag ? deepEqual(value[name], expected) : value[name] === expected);
    return this.check(same, 'to have property ' + show(name) + ' of', expected);
  };
  Assertion.prototype.length = function (expected) {
    return this.check(lengthOf(this.value) === expected, 'to have length', expected);
  };
  Assertion.prototype.lengthOf = Assertion.prototype.length;
  Assertion.prototype.match = function (pattern) {
    var regex = pattern instanceof RegExp ? pattern : new RegExp(String(pattern));
    return this.check(typeof this.value === 'string' && regex.test(this.value), 'to match', regex);
  };
  Assertion.prototype.matches = Assertion.prototype.match;
  Assertion.prototype.a = function (type) {
    return this.check(typeName(this.value) === String(type).toLowerCase(), 'to be a', type);
  };
  Assertion.prototype.an = Assertion.prototype.a;
  Assertion.prototype.oneOf = function (list) {
    var self = this;
    var found = Array.isArray(list) && list.some(function (item) {
      return self.deepFlag ? deepEqual(item, self.value) : item === self.value;
    });
    return this.check(found, 'to be one of', list);
  };
  Assertion.prototype.status = function (code) {
    var status = this.value !== null && typeof this.value === 'object' ? this.value.status : undefined;
    return this.check(status === code, 'to have status', code);
  };

  globalThis.expect = function (value) {
    return new Assertion(value);
  };

  function record(name, passed, error) {
    if (tests.length >= MAX_TESTS) return;
    var entry = { name: clip(String(name)), passed: passed };
    if (!passed) entry.message = clip(error && error.message ? String(error.message) : plain(error));
    tests.push(entry);
  }

  globalThis.test = function (name, body) {
    try {
      var result = body();
      if (result && typeof result.then === 'function') {
        result.then(
          function () { record(name, true); },
          function (error) { record(name, false, error); }
        );
      } else {
        record(name, true);
      }
    } catch (error) {
      record(name, false, error);
    }
  };

  function lookup(name) {
    var key = String(name);
    if (Object.prototype.hasOwnProperty.call(runtime, key)) return runtime[key];
    if (Object.prototype.hasOwnProperty.call(input.variables, key)) return input.variables[key];
    return undefined;
  }

  globalThis.variables = {
    get: lookup,
    has: function (name) {
      return lookup(name) !== undefined;
    },
    set: function (name, value) {
      var key = String(name).trim();
      if (key === '' || key.length > 256) throw new Error('A variable needs a name of 1 to 256 characters.');
      if (!Object.prototype.hasOwnProperty.call(runtime, key)) {
        if (runtimeCount >= MAX_WRITES) throw new Error('The script set too many variables.');
        runtimeCount += 1;
      }
      runtime[key] = writable(value, 'The value of ' + key);
    },
    replaceIn: function (text) {
      return String(text).replace(/\{\{([^{}]*)\}\}/g, function (whole, name) {
        var value = lookup(name.trim());
        return value === undefined ? whole : value;
      });
    },
  };

  function digest(op) {
    return function () {
      var args = [op];
      for (var i = 0; i < arguments.length; i++) args.push(arguments[i] === undefined ? undefined : String(arguments[i]));
      return hostCrypto.apply(undefined, args);
    };
  }

  globalThis.crypto = {
    sha256: digest('sha256'),
    sha1: digest('sha1'),
    sha384: digest('sha384'),
    sha512: digest('sha512'),
    md5: digest('md5'),
    hmac: digest('hmac'),
    randomUUID: digest('uuid'),
    base64Encode: digest('base64encode'),
    base64Decode: digest('base64decode'),
  };

  var request = input.request;
  var headers = Object.assign({}, request.headers);
  var query = Object.assign({}, request.query);
  var req = {};
  Object.defineProperty(req, 'method', { enumerable: true, get: function () { return request.method; } });
  Object.defineProperty(req, 'url', { enumerable: true, get: function () { return request.url; } });
  Object.defineProperty(req, 'headers', { enumerable: true, get: function () { return Object.assign({}, headers); } });
  Object.defineProperty(req, 'query', { enumerable: true, get: function () { return Object.assign({}, query); } });
  Object.defineProperty(req, 'body', { enumerable: true, get: function () { return request.body; } });

  function findName(record, name) {
    var lower = String(name).toLowerCase();
    var keys = Object.keys(record);
    for (var i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === lower) return keys[i];
    return undefined;
  }

  req.header = function (name) {
    var key = findName(headers, name);
    return key === undefined ? undefined : headers[key];
  };

  if (input.phase === 'pre') {
    req.setUrl = function (url) {
      request.url = writable(url, 'The address');
      write({ kind: 'url', value: request.url });
    };
    req.setMethod = function (method) {
      request.method = String(method).toUpperCase();
      write({ kind: 'method', value: request.method });
    };
    req.setHeader = function (name, value) {
      var key = String(name).trim();
      if (key === '') throw new Error('A header needs a name.');
      var old = findName(headers, key);
      if (old !== undefined) delete headers[old];
      headers[key] = writable(value, 'The header ' + key);
      write({ kind: 'header', name: key, value: headers[key] });
    };
    req.removeHeader = function (name) {
      var old = findName(headers, name);
      if (old !== undefined) delete headers[old];
      write({ kind: 'header', name: String(name), value: null });
    };
    req.setQuery = function (name, value) {
      var key = String(name);
      query[key] = writable(value, 'The parameter ' + key);
      write({ kind: 'query', name: key, value: query[key] });
    };
    req.removeQuery = function (name) {
      delete query[String(name)];
      write({ kind: 'query', name: String(name), value: null });
    };
    req.setBody = function (body) {
      request.body = writable(typeof body === 'string' ? body : JSON.stringify(body), 'The body');
      write({ kind: 'body', value: request.body });
    };
  }
  Object.freeze(req);
  globalThis.req = req;

  if (input.response !== undefined) {
    var response = input.response;
    var res = {
      status: response.status,
      code: response.status,
      statusText: response.statusText,
      headers: response.headers,
      body: response.body,
      responseTime: response.responseTime,
      header: function (name) {
        var key = findName(response.headers, name);
        return key === undefined ? undefined : response.headers[key];
      },
      text: function () {
        return response.body;
      },
      json: function () {
        return JSON.parse(response.body);
      },
    };
    Object.freeze(res);
    globalThis.res = res;
  }

  return function () {
    return JSON.stringify({ tests: tests, runtime: runtime, edits: edits });
  };
})()
`;

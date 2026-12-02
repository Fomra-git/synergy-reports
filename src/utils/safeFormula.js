// Safety check for formula expressions before they are evaluated with `new Function`.
//
// Formulas are built from the template text plus values taken from uploaded Excel files, so the final expression
// must never be able to run arbitrary code. This accepts only: numbers, quoted strings, arithmetic / comparison /
// logical operators, brackets for grouping/calls, and a fixed list of harmless identifiers
// (Math, the report formula functions, number/string helpers). Anything else (constructor, window, fetch,
// eval, import, property access by [..], template strings, braces, ';' ...) is rejected - the caller's
// existing try/catch then returns the same empty value as for any invalid formula.

const SAFE_NAMES = new Set([
  // values / globals
  'Math', 'Number', 'String', 'Boolean', 'Date', 'parseFloat', 'parseInt', 'isNaN', 'isFinite',
  'Infinity', 'NaN', 'undefined', 'null', 'true', 'false',
  // Math members
  'abs', 'ceil', 'floor', 'round', 'trunc', 'max', 'min', 'pow', 'sqrt', 'cbrt', 'exp', 'log', 'log10', 'log2',
  'sign', 'sin', 'cos', 'tan', 'atan', 'atan2', 'PI', 'E', 'hypot',
  // number / string / date helpers
  'toFixed', 'toString', 'toUpperCase', 'toLowerCase', 'trim', 'substring', 'substr', 'slice', 'replace',
  'includes', 'indexOf', 'charAt', 'padStart', 'padEnd', 'length', 'startsWith', 'endsWith',
  'getTime', 'getFullYear', 'getMonth', 'getDate', 'getDay', 'now',
]);

export function assertSafeExpression(expr, extraNames = []) {
  const extra = new Set(extraNames);
  let s = String(expr);

  // 1. remove complete quoted string literals (their content can't execute)
  s = s.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, ' ');
  // 2. remove numbers (incl. decimals and exponents)
  s = s.replace(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g, ' ');
  // 3. every remaining identifier must be whitelisted
  const ids = s.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || [];
  for (const id of ids) {
    if (!SAFE_NAMES.has(id) && !extra.has(id)) throw new Error('Formula contains a disallowed name: ' + id);
  }
  // 4. only plain operator characters may be left
  const rest = s.replace(/[A-Za-z_$][A-Za-z0-9_$]*/g, ' ');
  if (/[^\s+\-*/%().,<>=!&|?:~^]/.test(rest)) throw new Error('Formula contains a disallowed character');
}

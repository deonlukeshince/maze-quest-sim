import { BrakeMode, ControlCommand, DEFAULT_PIN_MAP, FirmwarePinMap, SensorReading } from '../sim/types';

export { DEFAULT_PIN_MAP };
export type { FirmwarePinMap };

export interface PreprocessResult {
  code: string;
  isArduinoStyle: boolean;
  warnings: string[];
}

const C_INT_TYPE =
  '(?:unsigned\\s+long|unsigned\\s+int|unsigned\\s+short|unsigned\\s+char|int|long|short|byte|char|size_t|uint8_t|uint16_t|uint32_t|int8_t|int16_t|int32_t)';
const C_FLOAT_TYPE = '(?:float|double)';
const C_BASE_TYPE = `(?:${C_INT_TYPE}|${C_FLOAT_TYPE}|bool|boolean|String)`;

/**
 * Masks comments and string/character literals so source transforms and security checks
 * never mutate or misread text inside comments or strings.
 */
export function maskCommentsAndStrings(raw: string): { masked: string; literals: string[] } {
  const literals: string[] = [];
  const masked = raw.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    (match) => {
      const idx = literals.length;
      literals.push(match);
      return `__MZ_LIT_${idx}__`;
    }
  );
  return { masked, literals };
}

export function unmaskCommentsAndStrings(masked: string, literals: string[]): string {
  return masked.replace(/__MZ_LIT_(\d+)__/g, (_m, idxStr: string) => literals[Number(idxStr)] ?? '');
}

interface FnSpan {
  name: string;
  headerStart: number;
  bodyStart: number; // index of '{'
  bodyEnd: number;   // index of matching '}'
}

function findFunctionSpans(src: string): FnSpan[] {
  const spans: FnSpan[] = [];
  const fnHeaderRe = /\bfunction\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = fnHeaderRe.exec(src)) !== null) {
    const bodyStart = m.index + m[0].length - 1;
    let depth = 0;
    let bodyEnd = -1;
    for (let i = bodyStart; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') {
        depth--;
        if (depth === 0) {
          bodyEnd = i;
          break;
        }
      }
    }
    if (bodyEnd > bodyStart) {
      spans.push({ name: m[1], headerStart: m.index, bodyStart, bodyEnd });
    }
  }
  return spans;
}

function wrapCallExpressions(body: string, fnName: string, wrapperPrefix: string): string {
  const re = new RegExp(`\\b${fnName}\\s*\\(`, 'g');
  let out = '';
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const callStart = m.index;
    const before = body.slice(Math.max(0, callStart - 20), callStart);
    if (callStart > 0 && body[callStart - 1] === '.') continue;
    if (/function\*?\s*$/.test(before)) continue;

    const openParen = m.index + m[0].length - 1;
    let depth = 0;
    let closeParen = -1;
    for (let i = openParen; i < body.length; i++) {
      if (body[i] === '(') depth++;
      else if (body[i] === ')') {
        depth--;
        if (depth === 0) {
          closeParen = i;
          break;
        }
      }
    }
    if (closeParen < 0) continue;
    const args = body.slice(openParen + 1, closeParen);
    out += body.slice(pos, callStart) + `(${wrapperPrefix}(${args}))`;
    pos = closeParen + 1;
    re.lastIndex = pos;
  }
  return out + body.slice(pos);
}

/**
 * Rewrites `loop()` and any helper functions calling `delay(ms)` into resumable
 * JS generators so `digitalWrite(HIGH); delay(500); digitalWrite(LOW);` holds state
 * across simulated time accurately.
 */
function transformResumableDelay(src: string, warnings: string[]): string {
  if (!/\bdelay\s*\(/.test(src)) return src;

  const spans = findFunctionSpans(src);
  const genFns = new Set<string>();

  for (const sp of spans) {
    const body = src.slice(sp.bodyStart, sp.bodyEnd + 1);
    if (/\bdelay\s*\(/.test(body)) {
      if (sp.name === 'setup') {
        warnings.push('Firmware adapter: delay() inside setup() does not suspend; move timed sequences into loop().');
      } else {
        genFns.add(sp.name);
      }
    }
  }

  // Transitive closure: any non-setup function calling a generator helper also becomes a generator
  let changed = true;
  while (changed) {
    changed = false;
    for (const sp of spans) {
      if (sp.name === 'setup' || genFns.has(sp.name)) continue;
      const body = src.slice(sp.bodyStart, sp.bodyEnd + 1);
      for (const callee of genFns) {
        if (new RegExp(`\\b${callee}\\s*\\(`).test(body)) {
          genFns.add(sp.name);
          changed = true;
          break;
        }
      }
    }
  }

  if (genFns.size === 0) return src;

  // Rewrite matched functions from right-to-left to preserve character offsets
  const targets = spans
    .filter((sp) => genFns.has(sp.name))
    .sort((a, b) => b.headerStart - a.headerStart);

  let out = src;
  for (const sp of targets) {
    const header = out.slice(sp.headerStart, sp.bodyStart).replace(/^function\s+/, 'function* ');
    let body = out.slice(sp.bodyStart, sp.bodyEnd + 1);
    body = wrapCallExpressions(body, 'delay', 'yield __mz_delay');
    for (const callee of genFns) {
      body = wrapCallExpressions(body, callee, `yield* ${callee}`);
    }
    out = out.slice(0, sp.headerStart) + header + body + out.slice(sp.bodyEnd + 1);
  }

  return out;
}

/**
 * Hoists `static <type> <name> (= <init>)?;` inside function blocks (brace depth >= 1)
 * to persistent bindings scoped uniquely to that block.
 */
function hoistStaticLocals(
  src: string,
  intVars: Set<string>,
  floatVars: Set<string>
): { code: string; hoisted: string[] } {
  const hoisted: string[] = [];
  const staticRe = new RegExp(
    `\\bstatic\\s+(${C_BASE_TYPE})\\s+([A-Za-z_]\\w*)(?:\\s*=\\s*([^;]+))?\\s*;`
  );
  const intTypeRe = new RegExp(`^${C_INT_TYPE}$`);
  const floatTypeRe = new RegExp(`^${C_FLOAT_TYPE}$`);

  let code = src;
  let guard = 0;

  while (guard++ < 64) {
    let foundMatch: RegExpExecArray | null = null;
    let blockStart = -1;

    const globalRe = new RegExp(staticRe.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = globalRe.exec(code)) !== null) {
      const openStack: number[] = [];
      for (let i = 0; i < m.index; i++) {
        if (code[i] === '{') openStack.push(i);
        else if (code[i] === '}') openStack.pop();
      }
      if (openStack.length >= 1) {
        foundMatch = m;
        blockStart = openStack[openStack.length - 1];
        break;
      }
    }

    if (!foundMatch || blockStart < 0) break;

    let bDepth = 0;
    let blockEnd = code.length - 1;
    for (let i = blockStart; i < code.length; i++) {
      if (code[i] === '{') bDepth++;
      else if (code[i] === '}') {
        bDepth--;
        if (bDepth === 0) {
          blockEnd = i;
          break;
        }
      }
    }

    const typeStr = foundMatch[1];
    const varName = foundMatch[2];
    const initExpr = foundMatch[3]?.trim();
    const uid = `__static_${hoisted.length}_${varName}`;

    const isBool = /\bbool(?:ean)?\b/.test(typeStr);
    const isString = /\bString\b/.test(typeStr);
    const isInt = intTypeRe.test(typeStr);
    const isFloat = floatTypeRe.test(typeStr);
    if (isInt) intVars.add(uid);
    if (isFloat) floatVars.add(uid);

    let defaultVal = '0';
    if (initExpr !== undefined && initExpr.length > 0) {
      defaultVal = initExpr;
    } else if (isBool) {
      defaultVal = 'false';
    } else if (isString) {
      defaultVal = '""';
    }

    hoisted.push(`let ${uid} = ${defaultVal};`);

    const declStartInBlock = foundMatch.index - blockStart;
    const declEndInBlock = declStartInBlock + foundMatch[0].length;
    const blockBody = code.slice(blockStart, blockEnd + 1);
    const beforeDecl = blockBody.slice(0, declStartInBlock);
    const afterDecl = blockBody.slice(declEndInBlock);

    const renameId = (segment: string) =>
      segment.replace(new RegExp(`\\b${varName}\\b`, 'g'), (match, offset: number, full: string) =>
        offset > 0 && full[offset - 1] === '.' ? match : uid
      );

    const renamedBlock = renameId(beforeDecl) + '/* hoisted static */' + renameId(afterDecl);
    code = code.slice(0, blockStart) + renamedBlock + code.slice(blockEnd + 1);
  }

  return { code, hoisted };
}

/**
 * Constrained Arduino-C to JavaScript preprocessor.
 * Protects comments/strings, preserves static locals, applies type-aware C integer truncation,
 * supports resumable delay() in loop()/helpers, and warns on unsupported C++ constructs.
 */
export function preprocessArduinoSource(raw: string): PreprocessResult {
  const warnings: string[] = [];
  const { masked, literals } = maskCommentsAndStrings(raw);

  const hasVoidSetupLoop = /\bvoid\s+(setup|loop)\s*\(/.test(masked);
  const hasJsSetupLoop = /\bfunction\s+loop\s*\(/.test(masked);
  const hasStepFn = /\bfunction\s+step\s*\(/.test(masked);

  if (hasStepFn && !hasVoidSetupLoop) {
    return { code: raw, isArduinoStyle: false, warnings };
  }
  if (!hasVoidSetupLoop && !hasJsSetupLoop) {
    return { code: raw, isArduinoStyle: false, warnings };
  }
  if (!hasVoidSetupLoop && hasJsSetupLoop) {
    return { code: raw, isArduinoStyle: true, warnings };
  }

  if (/^\s*#\s*include\b/m.test(masked)) {
    warnings.push('Firmware adapter: #include directives were stripped (use built-in GPIO/sensor helpers instead of external C++ headers).');
  }
  if (/\bclass\s+\w+/.test(masked) || /\bstruct\s+\w+/.test(masked)) {
    warnings.push('Firmware adapter: C++ classes/structs are not supported by the constrained transpiler.');
  }
  if (/\btemplate\s*</.test(masked)) {
    warnings.push('Firmware adapter: C++ templates are not supported.');
  }
  if (/\w+\s*\*\s*\w+\s*=/.test(masked) || /->/.test(masked)) {
    warnings.push('Firmware adapter: raw pointers / -> dereferencing are not supported.');
  }
  if (/\battachInterrupt\s*\(/.test(masked)) {
    warnings.push('Firmware adapter: true hardware interrupts are not simulated; use cooperative setTimer(fn, ms) instead.');
  }

  const intVars = new Set<string>();
  const floatVars = new Set<string>();
  const intParamRe = new RegExp(`^(?:const\\s+)?${C_INT_TYPE}\\s+([A-Za-z_]\\w*)`);
  const floatParamRe = new RegExp(`^(?:const\\s+)?${C_FLOAT_TYPE}\\s+([A-Za-z_]\\w*)`);
  const paramTypeRe = new RegExp(`^(?:const\\s+)?${C_BASE_TYPE}\\s+`);

  let out = masked;
  out = out.replace(/^\s*#\s*include[^\n]*$/gm, '// [stripped include]');

  out = out.replace(/^\s*#\s*define\s+([A-Za-z_]\w*)\s+([^\r\n]+)$/gm, (_m, name: string, val: string) => {
    const clean = val.replace(/__MZ_LIT_\d+__$/g, '').trim();
    if (/^-?\d+$/.test(clean)) intVars.add(name);
    else if (/^-?\d+\.\d+f?$/.test(clean)) floatVars.add(name);
    return `const ${name} = ${clean};`;
  });

  const protoRe = new RegExp(`^\\s*(?:static\\s+)?(?:void|${C_BASE_TYPE})\\s+[A-Za-z_]\\w*\\s*\\([^)]*\\)\\s*;\\s*$`, 'gm');
  out = out.replace(protoRe, '// [stripped prototype]');

  // Convert typed function definitions and record parameter types
  const fnRe = new RegExp(`\\b(?:static\\s+)?(?:void|${C_BASE_TYPE})\\s+([A-Za-z_]\\w*)\\s*\\(([^)]*)\\)\\s*\\{`, 'g');
  out = out.replace(fnRe, (_m, name: string, params: string) => {
    const cleanParams = params
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const im = p.match(intParamRe);
        if (im) intVars.add(im[1]);
        const fm = p.match(floatParamRe);
        if (fm) floatVars.add(fm[1]);
        return p.replace(paramTypeRe, '').replace(/\[\s*\d*\s*\]$/, '').trim();
      })
      .join(', ');
    return `function ${name}(${cleanParams}) {`;
  });

  // Preserve static local variables inside functions
  const staticRes = hoistStaticLocals(out, intVars, floatVars);
  out = (staticRes.hoisted.length > 0 ? staticRes.hoisted.join('\n') + '\n' : '') + staticRes.code;

  // Convert C-style arrays BEFORE scalar declarations
  const constArrRe = new RegExp(
    `\\bconst\\s+${C_BASE_TYPE}\\s+([A-Za-z_]\\w*)\\s*\\[[^\\]]*\\]\\s*=\\s*\\{([^}]*)\\}`,
    'g'
  );
  out = out.replace(constArrRe, 'const $1 = [$2]');

  const mutArrInitRe = new RegExp(
    `\\b(?:static\\s+)?${C_BASE_TYPE}\\s+([A-Za-z_]\\w*)\\s*\\[[^\\]]*\\]\\s*=\\s*\\{([^}]*)\\}`,
    'g'
  );
  out = out.replace(mutArrInitRe, 'let $1 = [$2]');

  const mutArrEmptyRe = new RegExp(
    `\\b(?:static\\s+)?${C_BASE_TYPE}\\s+([A-Za-z_]\\w*)\\s*\\[\\s*([^\\]]+)\\s*\\]\\s*;`,
    'g'
  );
  out = out.replace(mutArrEmptyRe, 'let $1 = new Array($2).fill(0);');

  // Zero-initialize uninitialized C declarations
  out = out.replace(/^\s*(?:static\s+)?(?:bool|boolean)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*;/gm, (_m, list: string) =>
    `let ${list.split(',').map((n) => `${n.trim()} = false`).join(', ')};`
  );
  out = out.replace(/^\s*(?:static\s+)?String\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*;/gm, (_m, list: string) =>
    `let ${list.split(',').map((n) => `${n.trim()} = ""`).join(', ')};`
  );
  const uninitIntRe = new RegExp(
    `^\\s*(?:static\\s+)?${C_INT_TYPE}\\s+([A-Za-z_]\\w*(?:\\s*,\\s*[A-Za-z_]\\w*)*)\\s*;`,
    'gm'
  );
  out = out.replace(uninitIntRe, (_m, list: string) => {
    const names = list.split(',').map((n) => n.trim());
    names.forEach((n) => intVars.add(n));
    return `let ${names.map((n) => `${n} = 0`).join(', ')};`;
  });
  const uninitFloatRe = new RegExp(
    `^\\s*(?:static\\s+)?${C_FLOAT_TYPE}\\s+([A-Za-z_]\\w*(?:\\s*,\\s*[A-Za-z_]\\w*)*)\\s*;`,
    'gm'
  );
  out = out.replace(uninitFloatRe, (_m, list: string) => {
    const names = list.split(',').map((n) => n.trim());
    names.forEach((n) => floatVars.add(n));
    return `let ${names.map((n) => `${n} = 0`).join(', ')};`;
  });

  // Record remaining int and float scalar variable names before stripping types
  const constIntRe = new RegExp(`\\bconst\\s+${C_INT_TYPE}\\s+([A-Za-z_]\\w*)`, 'g');
  out = out.replace(constIntRe, (_m, name: string) => { intVars.add(name); return `const ${name}`; });

  const mutIntRe = new RegExp(`\\b(?:static\\s+)?${C_INT_TYPE}\\s+([A-Za-z_]\\w*)`, 'g');
  out = out.replace(mutIntRe, (_m, name: string) => { intVars.add(name); return `let ${name}`; });

  const constFloatRe = new RegExp(`\\bconst\\s+${C_FLOAT_TYPE}\\s+([A-Za-z_]\\w*)`, 'g');
  out = out.replace(constFloatRe, (_m, name: string) => { floatVars.add(name); return `const ${name}`; });

  const mutFloatRe = new RegExp(`\\b(?:static\\s+)?${C_FLOAT_TYPE}\\s+([A-Za-z_]\\w*)`, 'g');
  out = out.replace(mutFloatRe, (_m, name: string) => { floatVars.add(name); return `let ${name}`; });

  const constVarRe = new RegExp(`\\bconst\\s+${C_BASE_TYPE}\\s+([A-Za-z_]\\w*)`, 'g');
  out = out.replace(constVarRe, 'const $1');

  const mutVarRe = new RegExp(`\\b(?:static\\s+)?${C_BASE_TYPE}\\s+([A-Za-z_]\\w*)`, 'g');
  out = out.replace(mutVarRe, 'let $1');

  // Strip float literal suffixes (e.g. 2.0f -> 2.0) and simple C casts BEFORE numeric analysis
  out = out.replace(/(\d+\.\d+|\d+)f\b/g, '$1');
  out = out.replace(/\(\s*(?:float|double|int|long|unsigned\s+long|byte)\s*\)/g, '');

  // Type-aware C integer division: truncate pure integer-operand divisions (e.g. 5 / 2, a / b)
  // while leaving floating-point divisions (us / 58.0, 5 / 2.0) untouched
  out = out.replace(
    /([A-Za-z_]\w*|\d+(?:\.\d+)?)\s*\/\s*([A-Za-z_]\w*|\d+(?:\.\d+)?)/g,
    (match, lhs: string, rhs: string, offset: number, full: string) => {
      const prevCh = offset > 0 ? full[offset - 1] : '';
      const nextCh = full[offset + match.length] ?? '';
      if (prevCh === '.' || nextCh === '.') return match;
      const lhsIsInt = /^\d+$/.test(lhs) || intVars.has(lhs);
      const rhsIsInt = /^\d+$/.test(rhs) || intVars.has(rhs);
      if (lhsIsInt && rhsIsInt) {
        return `Math.trunc((${lhs}) / (${rhs}))`;
      }
      return match;
    }
  );

  // Truncate final value assigned to an integer variable if RHS involves division, decimals, or floats
  if (intVars.size > 0) {
    const namesPat = Array.from(intVars).join('|');
    const floatVarPat = floatVars.size > 0 ? new RegExp(`\\b(?:${Array.from(floatVars).join('|')})\\b`) : null;
    const intAssignRe = new RegExp(`(^|[;{\\n]\\s*)((?:const|let)\\s+)?(${namesPat})\\s*=\\s*([^=;\\n]+);`, 'g');
    out = out.replace(intAssignRe, (fullMatch, prefix: string, declKw: string | undefined, name: string, rhsRaw: string) => {
      const rhs = rhsRaw.trim();
      const mayProduceFloat = rhs.includes('/') || /\d+\.\d+/.test(rhs) || Boolean(floatVarPat && floatVarPat.test(rhs));
      if (!mayProduceFloat) return fullMatch;
      return `${prefix}${declKw ?? ''}${name} = Math.trunc(${rhs});`;
    });
  }

  // Transform delay() inside loop() and helpers into resumable generator yields
  out = transformResumableDelay(out, warnings);

  return { code: unmaskCommentsAndStrings(out, literals), isArduinoStyle: true, warnings };
}

export function detectPinsFromSketch(
  code: string,
  sensorIds: string[],
  fallback: FirmwarePinMap = DEFAULT_PIN_MAP
): { pinMap: FirmwarePinMap; detectedCount: number; note: string | null } {
  const { masked } = maskCommentsAndStrings(code);
  const next: FirmwarePinMap = {
    ...fallback,
    sensorEchoPins: { ...fallback.sensorEchoPins },
    sensorTrigPins: { ...fallback.sensorTrigPins },
  };
  let detected = 0;

  const findScalarPin = (patterns: RegExp[]): number | null => {
    for (const re of patterns) {
      const m = masked.match(re);
      if (m) {
        const n = Number(m[1]);
        if (Number.isInteger(n) && n >= 0 && n <= 99) return n;
      }
    }
    return null;
  };

  const motorSpecs: [keyof Pick<FirmwarePinMap, 'ENA' | 'IN1' | 'IN2' | 'ENB' | 'IN3' | 'IN4'>, RegExp[]][] = [
    ['ENA', [/\b(?:PIN_)?enA\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?enA\s+(\d+)/i]],
    ['IN1', [/\b(?:PIN_)?in1\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?in1\s+(\d+)/i]],
    ['IN2', [/\b(?:PIN_)?in2\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?in2\s+(\d+)/i]],
    ['ENB', [/\b(?:PIN_)?enB\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?enB\s+(\d+)/i]],
    ['IN3', [/\b(?:PIN_)?in3\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?in3\s+(\d+)/i]],
    ['IN4', [/\b(?:PIN_)?in4\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?in4\s+(\d+)/i]],
  ];

  for (const [key, res] of motorSpecs) {
    const val = findScalarPin(res);
    if (val !== null) {
      next[key] = val;
      detected++;
    }
  }

  let note: string | null = null;
  const echoArrMatch = masked.match(/\bechoPins\s*\[[^\]]*\]\s*=\s*\{([^}]+)\}/i);
  if (echoArrMatch) {
    const nums = echoArrMatch[1]
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 99);
    if (nums.length > 0) {
      const mapped: Record<number, string> = {};
      nums.forEach((pin, idx) => {
        if (idx < sensorIds.length) mapped[pin] = sensorIds[idx];
      });
      next.sensorEchoPins = mapped;
      detected += nums.length;
      note = `Mapped echoPins[${nums.join(', ')}] -> [${sensorIds.slice(0, nums.length).join(', ')}]. Verify sensor order matches your sketch.`;
    }
  } else {
    const namedEcho: Record<string, RegExp[]> = {
      F: [/\b(?:PIN_)?echo_?(?:F|Front)\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?echo_?(?:F|Front)\s+(\d+)/i],
      L: [/\b(?:PIN_)?echo_?(?:L|Left)\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?echo_?(?:L|Left)\s+(\d+)/i],
      R: [/\b(?:PIN_)?echo_?(?:R|Right)\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?echo_?(?:R|Right)\s+(\d+)/i],
      DL: [/\b(?:PIN_)?echo_?DL\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?echo_?DL\s+(\d+)/i],
      DR: [/\b(?:PIN_)?echo_?DR\b\s*=\s*(\d+)/i, /#define\s+(?:PIN_)?echo_?DR\s+(\d+)/i],
    };
    const foundNamed: Record<number, string> = {};
    for (const [sId, res] of Object.entries(namedEcho)) {
      const val = findScalarPin(res);
      if (val !== null) {
        foundNamed[val] = sId;
        detected++;
      }
    }
    if (Object.keys(foundNamed).length > 0) {
      next.sensorEchoPins = foundNamed;
    }
  }

  return { pinMap: next, detectedCount: detected, note };
}

interface CoopTimer {
  id: number;
  fn: () => void;
  periodMs: number;
  nextRunMs: number;
}

export interface FirmwareRuntime {
  env: Record<string, unknown>;
  beginTick: (sensors: Record<string, SensorReading>, simTimeMs: number) => void;
  runCooperativeTimers: (simTimeMs: number) => void;
  readMotorCommand: () => ControlCommand;
  reset: () => void;
}

export function createFirmwareRuntime(
  logFn: (msg: string) => void,
  pinMap: FirmwarePinMap = DEFAULT_PIN_MAP
): FirmwareRuntime {
  const pinModes = new Map<number, number>();
  const digitalState = new Map<number, number>();
  const analogState = new Map<number, number>();
  const warnedPins = new Set<number>();
  let currentSensors: Record<string, SensorReading> = {};
  let currentSimTimeMs = 0;
  let pendingDelayMs = 0;
  let debugStateLabel = 'ARDUINO_LOOP';
  let timers: CoopTimer[] = [];
  let nextTimerId = 1;
  let prngState = 123456789;

  const knownMotorPins = new Set<number>([
    pinMap.ENA, pinMap.IN1, pinMap.IN2, pinMap.ENB, pinMap.IN3, pinMap.IN4,
  ]);

  const warnUnmappedOnce = (pin: number, kind: 'PWM' | 'pulseIn') => {
    if (warnedPins.has(pin)) return;
    warnedPins.add(pin);
    logFn(`[PIN MAP] ${kind} on unmapped pin ${pin}. Open "Pin Map" in the Code tab and click "Auto-Fill from Sketch".`);
  };

  const reset = () => {
    pinModes.clear();
    digitalState.clear();
    analogState.clear();
    warnedPins.clear();
    currentSensors = {};
    currentSimTimeMs = 0;
    pendingDelayMs = 0;
    debugStateLabel = 'ARDUINO_LOOP';
    timers = [];
    nextTimerId = 1;
    prngState = 123456789;
  };

  const pinMode = (pin: number, mode: number) => {
    pinModes.set(pin, mode);
  };

  const digitalWrite = (pin: number, value: number) => {
    digitalState.set(pin, value ? 1 : 0);
  };

  const digitalRead = (pin: number): number => {
    return digitalState.get(pin) ?? 0;
  };

  const analogWrite = (pin: number, value: number) => {
    if (!knownMotorPins.has(pin)) warnUnmappedOnce(pin, 'PWM');
    const clamped = Number.isFinite(value) ? Math.max(0, Math.min(255, value)) : 0;
    analogState.set(pin, clamped);
  };

  const pulseIn = (echoPin: number, _state = 1, timeoutUs = 25000): number => {
    const sensorId = pinMap.sensorEchoPins[echoPin];
    if (!sensorId) {
      warnUnmappedOnce(echoPin, 'pulseIn');
      return 0;
    }
    const s = currentSensors[sensorId];
    if (!s || s.status !== 'VALID' || s.distMm < 0) return 0;
    const echoUs = (s.distMm * 2) / 0.343;
    return echoUs <= timeoutUs ? Math.round(echoUs) : 0;
  };

  const readSensorMm = (id: string): number => {
    const s = currentSensors[id];
    if (!s) return -1;
    if (s.status === 'VALID') return s.distMm;
    if (s.status === 'OPEN') return s.maxRangeMm;
    return -1;
  };

  const millis = () => Math.floor(currentSimTimeMs);
  const micros = () => Math.floor(currentSimTimeMs * 1000);
  const __mz_delay = (ms: number): number => (Number.isFinite(ms) && ms > 0 ? Math.min(5000, ms) : 0);
  const delay = (ms: number) => {
    if (Number.isFinite(ms) && ms > 0) {
      pendingDelayMs = Math.min(5000, pendingDelayMs + ms);
    }
  };
  const delayMicroseconds = (us: number) => {
    if (Number.isFinite(us) && us >= 1000) {
      pendingDelayMs = Math.min(5000, pendingDelayMs + us / 1000);
    }
  };

  const setTimer = (fn: () => void, periodMs: number): number => {
    const id = nextTimerId++;
    const p = Math.max(5, Number(periodMs) || 10);
    timers.push({ id, fn, periodMs: p, nextRunMs: currentSimTimeMs + p });
    return id;
  };

  const clearTimer = (id: number) => {
    timers = timers.filter((t) => t.id !== id);
  };

  const setDebugState = (label: string) => {
    debugStateLabel = String(label || 'ARDUINO_LOOP').slice(0, 40);
  };

  const constrain = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
  const map = (x: number, inMin: number, inMax: number, outMin: number, outMax: number) =>
    inMax === inMin ? outMin : ((x - inMin) * (outMax - outMin)) / (inMax - inMin) + outMin;

  const random = (a: number, b?: number): number => {
    prngState = (Math.imul(prngState, 1664525) + 1013904223) >>> 0;
    const u = prngState / 4294967296;
    if (b === undefined) return Math.floor(u * Math.max(1, a));
    return Math.floor(a + u * Math.max(1, b - a));
  };

  const Serial = {
    begin: (_baud?: number) => {},
    print: (...args: unknown[]) => logFn(args.map(String).join(' ')),
    println: (...args: unknown[]) => logFn(args.map(String).join(' ')),
  };

  const env: Record<string, unknown> = {
    HIGH: 1,
    LOW: 0,
    INPUT: 0,
    OUTPUT: 1,
    INPUT_PULLUP: 2,
    A0: 14, A1: 15, A2: 16, A3: 17, A4: 18, A5: 19,
    PIN_ENA: pinMap.ENA,
    PIN_IN1: pinMap.IN1,
    PIN_IN2: pinMap.IN2,
    PIN_ENB: pinMap.ENB,
    PIN_IN3: pinMap.IN3,
    PIN_IN4: pinMap.IN4,
    PIN_TRIG_F: Number(Object.entries(pinMap.sensorTrigPins).find(([, id]) => id === 'F')?.[0] ?? 5),
    PIN_ECHO_F: Number(Object.entries(pinMap.sensorEchoPins).find(([, id]) => id === 'F')?.[0] ?? 18),
    PIN_TRIG_L: Number(Object.entries(pinMap.sensorTrigPins).find(([, id]) => id === 'L')?.[0] ?? 19),
    PIN_ECHO_L: Number(Object.entries(pinMap.sensorEchoPins).find(([, id]) => id === 'L')?.[0] ?? 21),
    PIN_TRIG_R: Number(Object.entries(pinMap.sensorTrigPins).find(([, id]) => id === 'R')?.[0] ?? 22),
    PIN_ECHO_R: Number(Object.entries(pinMap.sensorEchoPins).find(([, id]) => id === 'R')?.[0] ?? 23),
    PIN_TRIG_DL: Number(Object.entries(pinMap.sensorTrigPins).find(([, id]) => id === 'DL')?.[0] ?? 32),
    PIN_ECHO_DL: Number(Object.entries(pinMap.sensorEchoPins).find(([, id]) => id === 'DL')?.[0] ?? 33),
    PIN_TRIG_DR: Number(Object.entries(pinMap.sensorTrigPins).find(([, id]) => id === 'DR')?.[0] ?? 4),
    PIN_ECHO_DR: Number(Object.entries(pinMap.sensorEchoPins).find(([, id]) => id === 'DR')?.[0] ?? 15),
    pinMode,
    digitalWrite,
    digitalRead,
    analogWrite,
    ledcWrite: analogWrite,
    pulseIn,
    pulseInLong: pulseIn,
    readSensorMm,
    millis,
    micros,
    delay,
    __mz_delay,
    delayMicroseconds,
    setTimer,
    clearTimer,
    setDebugState,
    constrain,
    map,
    random,
    abs: Math.abs,
    min: Math.min,
    max: Math.max,
    sqrt: Math.sqrt,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    atan2: Math.atan2,
    pow: Math.pow,
    sq: (x: number) => x * x,
    radians: (d: number) => (d * Math.PI) / 180,
    degrees: (r: number) => (r * 180) / Math.PI,
    Serial,
  };

  const readChannel = (enPin: number, inA: number, inB: number): { pwm: number; brake: boolean } => {
    const a = digitalState.get(inA) ?? 0;
    const b = digitalState.get(inB) ?? 0;
    const duty = analogState.get(enPin) ?? 0;
    if (a === 1 && b === 0) return { pwm: duty, brake: false };
    if (a === 0 && b === 1) return { pwm: -duty, brake: false };
    if (a === 1 && b === 1) return { pwm: 0, brake: true };
    return { pwm: 0, brake: false };
  };

  return {
    env,
    reset,
    beginTick(sensors, simTimeMs) {
      currentSensors = sensors;
      currentSimTimeMs = simTimeMs;
      pendingDelayMs = 0;
    },
    runCooperativeTimers(simTimeMs) {
      currentSimTimeMs = simTimeMs;
      for (const t of timers) {
        if (simTimeMs + 1e-6 >= t.nextRunMs) {
          t.fn();
          t.nextRunMs = simTimeMs + t.periodMs;
        }
      }
    },
    readMotorCommand(): ControlCommand {
      const left = readChannel(pinMap.ENA, pinMap.IN1, pinMap.IN2);
      const right = readChannel(pinMap.ENB, pinMap.IN3, pinMap.IN4);
      const brakeMode: BrakeMode = left.brake || right.brake ? 'brake' : 'coast';
      return {
        pwmL: left.pwm,
        pwmR: right.pwm,
        brakeMode,
        debugState: debugStateLabel,
        delayMs: pendingDelayMs > 0 ? pendingDelayMs : undefined,
      };
    },
  };
}
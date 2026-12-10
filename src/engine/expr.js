/**
 * 白名单表达式求值器。
 *
 * 不做 eval / new Function / 不引入第三方依赖：先分词，再用 Pratt 解析器建 AST，
 * 最后在一组固定操作符与固定函数表上求值。数据文件里的 expr 只可能表达
 * 「比较 / 逻辑 / 四则 / 取值 / 少数几个内置函数」，写错就在编译期抛错。
 */

const PREC = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '>': 4,
  '<=': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6
};

const TWO_CHAR = new Set(['==', '!=', '<=', '>=', '&&', '||']);
const ONE_CHAR = new Set(['<', '>', '+', '-', '*', '/', '%', '!']);

const IDENT_START = /[\p{L}_$]/u;
const IDENT_PART = /[\p{L}\p{N}_$]/u;

export class ExprError extends SyntaxError {}

function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (c === '(' || c === ')' || c === ',') {
      out.push({ t: 'punct', v: c });
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      const quote = c;
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== quote) {
        if (src[j] === '\\' && j + 1 < src.length) {
          s += src[j + 1];
          j += 2;
          continue;
        }
        s += src[j];
        j += 1;
      }
      if (j >= src.length) throw new ExprError('字符串未闭合: ' + src);
      out.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (c >= '0' && c <= '9') {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j += 1;
      const raw = src.slice(i, j);
      const num = Number(raw);
      if (!Number.isFinite(num)) throw new ExprError('非法数字: ' + raw);
      out.push({ t: 'num', v: num });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO_CHAR.has(two)) {
      out.push({ t: 'op', v: two });
      i += 2;
      continue;
    }
    if (ONE_CHAR.has(c)) {
      out.push({ t: 'op', v: c });
      i += 1;
      continue;
    }
    if (c === '=') throw new ExprError("赋值不被允许，请用 '==' 表示相等: " + src);
    if (IDENT_START.test(c)) {
      let j = i;
      while (j < src.length && (IDENT_PART.test(src[j]) || src[j] === '.')) j += 1;
      out.push({ t: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    throw new ExprError('无法识别的字符 "' + c + '": ' + src);
  }
  return out;
}

class Parser {
  constructor(tokens, src) {
    this.tokens = tokens;
    this.src = src;
    this.pos = 0;
  }

  peek() {
    return this.tokens[this.pos];
  }

  take() {
    return this.tokens[this.pos++];
  }

  parse() {
    if (this.tokens.length === 0) throw new ExprError('空表达式');
    const node = this.expression(0);
    if (this.pos < this.tokens.length) {
      throw new ExprError('多余的符号 "' + this.peek().v + '": ' + this.src);
    }
    return node;
  }

  expression(minPrec) {
    let left = this.unary();
    for (;;) {
      const tk = this.peek();
      if (!tk || tk.t !== 'op' || !(tk.v in PREC)) break;
      const prec = PREC[tk.v];
      if (prec < minPrec) break;
      this.take();
      const right = this.expression(prec + 1);
      left = { type: 'bin', op: tk.v, l: left, r: right };
    }
    return left;
  }

  unary() {
    const tk = this.peek();
    if (!tk) throw new ExprError('表达式意外结束: ' + this.src);
    if (tk.t === 'op' && (tk.v === '!' || tk.v === '-')) {
      this.take();
      return { type: 'un', op: tk.v, v: this.unary() };
    }
    if (tk.t === 'punct' && tk.v === '(') {
      this.take();
      const node = this.expression(0);
      const close = this.take();
      if (!close || close.v !== ')') throw new ExprError('缺少右括号: ' + this.src);
      return node;
    }
    if (tk.t === 'num' || tk.t === 'str') {
      this.take();
      return { type: 'lit', v: tk.v };
    }
    if (tk.t === 'id') {
      this.take();
      const nxt = this.peek();
      if (nxt && nxt.t === 'punct' && nxt.v === '(') {
        this.take();
        const args = [];
        const first = this.peek();
        if (!(first && first.t === 'punct' && first.v === ')')) {
          for (;;) {
            args.push(this.expression(0));
            const sep = this.peek();
            if (sep && sep.t === 'punct' && sep.v === ',') {
              this.take();
              continue;
            }
            break;
          }
        }
        const close = this.take();
        if (!close || close.v !== ')') throw new ExprError('函数缺少右括号: ' + tk.v);
        return { type: 'call', name: tk.v, args };
      }
      if (tk.v === 'true') return { type: 'lit', v: true };
      if (tk.v === 'false') return { type: 'lit', v: false };
      if (tk.v === 'null') return { type: 'lit', v: null };
      if (tk.v.includes('..')) throw new ExprError('非法路径: ' + tk.v);
      return { type: 'path', path: tk.v };
    }
    throw new ExprError('无法解析的符号 "' + tk.v + '": ' + this.src);
  }
}

export function truthy(v) {
  if (v === false || v === null || v === undefined || v === 0 || v === '') return false;
  if (Array.isArray(v) && v.length === 0) return false;
  return true;
}

const FUNCS = {
  has: (v) => truthy(v),
  len: (v) => {
    if (Array.isArray(v)) return v.length;
    if (typeof v === 'string') return [...v].length;
    if (v && typeof v === 'object') return Object.keys(v).length;
    return 0;
  },
  rand: (_v, ctx) => ctx.rng(),
  chance: (p, ctx) => ctx.rng() < Number(p),
  min: (a, b) => Math.min(a, b),
  max: (a, b) => Math.max(a, b),
  abs: (a) => Math.abs(a),
  floor: (a) => Math.floor(a),
  ceil: (a) => Math.ceil(a),
  round: (a) => Math.round(a)
};

export function getPath(obj, path) {
  const parts = path.split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function setPath(obj, path, value) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (cur[key] === null || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

function evaluate(node, ctx) {
  switch (node.type) {
    case 'lit':
      return node.v;
    case 'path':
      return ctx.get(node.path);
    case 'un': {
      const v = evaluate(node.v, ctx);
      return node.op === '!' ? !truthy(v) : -Number(v);
    }
    case 'bin': {
      if (node.op === '&&') {
        const l = evaluate(node.l, ctx);
        return truthy(l) ? evaluate(node.r, ctx) : l;
      }
      if (node.op === '||') {
        const l = evaluate(node.l, ctx);
        return truthy(l) ? l : evaluate(node.r, ctx);
      }
      const a = evaluate(node.l, ctx);
      const b = evaluate(node.r, ctx);
      switch (node.op) {
        case '==':
          return a === b;
        case '!=':
          return a !== b;
        case '<':
          return a < b;
        case '>':
          return a > b;
        case '<=':
          return a <= b;
        case '>=':
          return a >= b;
        case '+':
          return a + b;
        case '-':
          return a - b;
        case '*':
          return a * b;
        case '/':
          return b === 0 ? 0 : a / b;
        case '%':
          return b === 0 ? 0 : a % b;
        default:
          throw new ExprError('未知运算符: ' + node.op);
      }
    }
    case 'call': {
      const fn = FUNCS[node.name];
      if (!fn) throw new ExprError('未授权的函数: ' + node.name);
      const args = node.args.map((a) => evaluate(a, ctx));
      return fn(args[0], ctx, args[1]);
    }
    default:
      throw new ExprError('未知节点类型: ' + node.type);
  }
}

const cache = new Map();

export function compile(source) {
  if (typeof source !== 'string' || source.trim() === '') return () => true;
  const key = source;
  if (cache.has(key)) return cache.get(key);
  const ast = new Parser(tokenize(source), source).parse();
  const fn = (root, rng) => {
    const ctx = {
      get: (path) => getPath(root, path),
      rng: typeof rng === 'function' ? rng : Math.random
    };
    return evaluate(ast, ctx);
  };
  cache.set(key, fn);
  return fn;
}

export function evalExpr(source, root, rng) {
  return truthy(compile(source)(root, rng));
}

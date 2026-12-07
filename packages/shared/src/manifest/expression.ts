// The small expression language a provider manifest is written in. A value is plain JSON; an
// object whose only key starts with `$` is an operator and is replaced by what it works out to.
//
//   {"$ref": "request.prompt"}                         a value from the context, by dotted path;
//                                                       a number picks from a list (data.0.id)
//   {"$coalesce": [a, b]}                               the first that is not empty
//   {"$if": {"condition": c, "then": a, "else": b}}     c is true when not empty and not false
//   {"$includes": [text, part]}                         whether text contains part
//   {"$startsWith": [text, start]}                      whether text starts with start
//   {"$concat": [a, b]}                                 text joined
//   {"$after": [text, mark]}                            text after the first mark, or all of it
//   {"$gt": [a, b]}                                     whether number a is more than b
//   {"$lookup": {"key": k, "in": {...}, "default": d}}  a value from a table
//   {"$min": [a, b]}, {"$max": [a, b]}, {"$round": a}   numbers
//   {"$concatArrays": [a, b]}                           one list from several
//   {"$map": {"from": list, "as": "x", "in": e}}        e for each item, the item named x

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Context = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0);

function lookUp(context: Context, path: string): unknown {
  let value: unknown = context;
  for (const part of path.split('.')) {
    if (Array.isArray(value) && /^\d+$/.test(part)) value = value[Number(part)];
    else if (isObject(value) && Object.hasOwn(value, part)) value = value[part];
    else return undefined;
  }
  return value;
}

function list(value: unknown, op: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${op} 需要一个列表`);
  return value;
}

function number(value: unknown, op: string): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${op} 需要数字`);
  return n;
}

const OPERATORS: Record<string, (arg: unknown, context: Context) => unknown> = {
  $coalesce: arg => list(arg, '$coalesce').find(item => !isEmpty(item)) ?? null,
  $if: (arg, context) => {
    if (!isObject(arg)) throw new Error('$if 需要 condition、then、else');
    const yes = evaluate(arg.condition as Json, context);
    return evaluate((isEmpty(yes) || yes === false ? arg.else : arg.then) as Json, context);
  },
  $includes: arg => {
    const [text, part] = list(arg, '$includes');
    return String(text ?? '').includes(String(part));
  },
  $startsWith: arg => {
    const [text, start] = list(arg, '$startsWith');
    return String(text ?? '').startsWith(String(start));
  },
  $concat: arg =>
    list(arg, '$concat')
      .map(part => String(part ?? ''))
      .join(''),
  $after: arg => {
    const [text, mark] = list(arg, '$after').map(part => String(part ?? ''));
    const at = text.indexOf(mark);
    return at < 0 ? text : text.slice(at + mark.length);
  },
  $gt: arg => {
    const [a, b] = list(arg, '$gt');
    return number(a, '$gt') > number(b, '$gt');
  },
  $lookup: (arg, context) => {
    if (!isObject(arg) || !isObject(arg.in)) throw new Error('$lookup 需要 key 和 in');
    const key = String(evaluate(arg.key as Json, context));
    return Object.hasOwn(arg.in, key)
      ? evaluate(arg.in[key] as Json, context)
      : evaluate((arg.default ?? null) as Json, context);
  },
  $min: arg => Math.min(...list(arg, '$min').map(n => number(n, '$min'))),
  $max: arg => Math.max(...list(arg, '$max').map(n => number(n, '$max'))),
  $round: arg => Math.round(number(arg, '$round')),
  $concatArrays: arg => list(arg, '$concatArrays').flatMap(item => list(item, '$concatArrays')),
  $map: (arg, context) => {
    if (!isObject(arg) || typeof arg.as !== 'string') throw new Error('$map 需要 from、as、in');
    const name = arg.as;
    return list(evaluate(arg.from as Json, context), '$map').map(item =>
      evaluate(arg.in as Json, { ...context, [name]: item }),
    );
  },
};

/** Every operator a manifest may use. */
export const OPERATOR_NAMES: ReadonlySet<string> = new Set(['$ref', ...Object.keys(OPERATORS)]);

/** These look at their argument themselves, before it is worked out. */
const LAZY = new Set(['$if', '$lookup', '$map']);

export function evaluate(value: Json, context: Context): unknown {
  if (Array.isArray(value)) return value.map(item => evaluate(item, context));
  if (!isObject(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0].startsWith('$')) {
    const op = keys[0];
    if (op === '$ref') return lookUp(context, String(value.$ref));
    const run = OPERATORS[op];
    if (!run) throw new Error('清单里有不认识的写法：' + op);
    return run(LAZY.has(op) ? value[op] : evaluate(value[op], context), context);
  }
  return Object.fromEntries(keys.map(key => [key, evaluate(value[key], context)]));
}

export type { Json };

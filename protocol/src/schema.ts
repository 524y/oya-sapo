/** 値を検証し、定義した項目だけを含む値を返す。検証に失敗した場合は SchemaError を送出する。 */
export type Check<T> = (value: unknown, path: string) => T;

/** メッセージには項目の位置だけを含める。値(SDP など)は含めない。 */
export class SchemaError extends Error {}

export type Infer<C> = C extends Check<infer T> ? T : never;

type Shape = Record<string, Check<unknown>>;
type OptionalKeys<S extends Shape> = {
  [K in keyof S]: undefined extends Infer<S[K]> ? K : never;
}[keyof S];
export type InferShape<S extends Shape> = {
  [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]>;
} & { [K in OptionalKeys<S>]?: Infer<S[K]> };

function fail(path: string, expected: string): never {
  throw new SchemaError(`${path}: ${expected}`);
}

export const bool: Check<boolean> = (value, path) =>
  typeof value === "boolean" ? value : fail(path, "true または false が必要です");

export function int(min: number, max: number): Check<number> {
  return (value, path) =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
      ? value
      : fail(path, `${min} 以上 ${max} 以下の整数が必要です`);
}

export function text(min: number, max: number): Check<string> {
  return (value, path) =>
    typeof value === "string" && value.length >= min && value.length <= max
      ? value
      : fail(path, `${min} 文字以上 ${max} 文字以下の文字列が必要です`);
}

export function oneOf<const T extends readonly string[]>(values: T): Check<T[number]> {
  return (value, path) =>
    typeof value === "string" && values.includes(value)
      ? (value as T[number])
      : fail(path, `${values.join(" / ")} のいずれかが必要です`);
}

export function nullable<T>(check: Check<T>): Check<T | null> {
  return (value, path) => (value === null ? null : check(value, path));
}

export function optional<T>(check: Check<T>): Check<T | undefined> {
  return (value, path) => (value === undefined ? undefined : check(value, path));
}

export function array<T>(check: Check<T>, max: number): Check<T[]> {
  return (value, path) => {
    if (!Array.isArray(value) || value.length > max) fail(path, `${max} 件以下の配列が必要です`);
    return value.map((item, i) => check(item, `${path}[${i}]`));
  };
}

export function object<S extends Shape>(shape: S): Check<InferShape<S>> {
  return (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      fail(path, "オブジェクトが必要です");
    }
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const [key, check] of Object.entries(shape)) {
      const checked = check(Object.hasOwn(source, key) ? source[key] : undefined, `${path}.${key}`);
      if (checked !== undefined) result[key] = checked;
    }
    return result as InferShape<S>;
  };
}

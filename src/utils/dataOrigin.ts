export type DataOrigin = 'D1_LIVE' | 'INDEXEDDB_CACHE' | 'VIRTUAL_COMPUTED';

export interface MarkDataOriginOptions {
  deep?: boolean;
  maxDepth?: number;
}

const VALID_ORIGINS: ReadonlySet<string> = new Set<DataOrigin>([
  'D1_LIVE',
  'INDEXEDDB_CACHE',
  'VIRTUAL_COMPUTED',
]);

const originWeakMap = new WeakMap<object, DataOrigin>();
const sourceOriginMap = new Map<string, DataOrigin>();

export function isDataOrigin(value: unknown): value is DataOrigin {
  return typeof value === 'string' && VALID_ORIGINS.has(value);
}

function isTaggableObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

function shouldTraverseObject(value: object): boolean {
  if (Array.isArray(value)) {
    return true;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function markDataOrigin<T>(
  data: T,
  origin: DataOrigin,
  options?: MarkDataOriginOptions
): T {
  if (!isTaggableObject(data)) {
    return data;
  }

  const deep = options?.deep !== false;
  const maxDepth = options?.maxDepth ?? 4;

  originWeakMap.set(data, origin);

  if (!deep || maxDepth <= 0) {
    return data;
  }

  const visited = new WeakSet<object>();
  visited.add(data);

  const traverse = (current: object, depth: number): void => {
    if (depth >= maxDepth) {
      return;
    }

    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        const item = current[i];
        if (isTaggableObject(item) && !visited.has(item)) {
          visited.add(item);
          originWeakMap.set(item, origin);
          if (shouldTraverseObject(item)) {
            traverse(item, depth + 1);
          }
        }
      }
      return;
    }

    if (!shouldTraverseObject(current)) {
      return;
    }

    const keys = Object.keys(current);
    for (let i = 0; i < keys.length; i += 1) {
      const value = (current as Record<string, unknown>)[keys[i]];
      if (isTaggableObject(value) && !visited.has(value)) {
        visited.add(value);
        originWeakMap.set(value, origin);
        if (shouldTraverseObject(value)) {
          traverse(value, depth + 1);
        }
      }
    }
  };

  traverse(data, 0);
  return data;
}

export function getDataOrigin(
  input: unknown,
  fallback: DataOrigin = 'D1_LIVE'
): DataOrigin {
  if (isDataOrigin(input)) {
    return input;
  }

  if (isTaggableObject(input)) {
    const direct = originWeakMap.get(input);
    if (direct) {
      return direct;
    }
    if (Array.isArray(input) && input.length > 0 && isTaggableObject(input[0])) {
      const firstItemOrigin = originWeakMap.get(input[0]);
      if (firstItemOrigin) {
        return firstItemOrigin;
      }
    }
  }

  return fallback;
}

export function setSourceOrigin(key: string, origin: DataOrigin): void {
  if (key) {
    sourceOriginMap.set(key, origin);
  }
}

export function getSourceOrigin(
  key: string,
  fallback: DataOrigin = 'D1_LIVE'
): DataOrigin {
  return sourceOriginMap.get(key) ?? fallback;
}

export function clearSourceOrigin(key?: string): void {
  if (key) {
    sourceOriginMap.delete(key);
    return;
  }
  sourceOriginMap.clear();
}

export function getDataOriginClass(
  input: unknown,
  fallback: DataOrigin = 'D1_LIVE'
): string {
  const origin = getDataOrigin(input, fallback);
  if (origin === 'INDEXEDDB_CACHE') {
    return 'text-black';
  }
  if (origin === 'VIRTUAL_COMPUTED') {
    return 'text-violet-700';
  }
  return 'text-emerald-700';
}

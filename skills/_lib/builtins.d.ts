/// <reference lib="esnext.array" />
/// <reference lib="esnext.collection" />

interface IteratorConstructor {
  concat<T extends unknown[]>(
    ...sources: { [K in keyof T]: Iterable<T[K]> & object }
  ): IteratorObject<T[number], undefined, unknown>;
}

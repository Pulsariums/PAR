interface Node<K, V> { k: K; v: V; bytes: number; prev: Node<K, V> | null; next: Node<K, V> | null }

/**
 * LRU map with a memory cap: every entry carries an estimated byte size, the least recently used entries are dropped
 * while the total exceeds `capBytes` (the newest entry always stays, even when it alone is larger than the cap).
 *
 * Recency is an intrusive doubly linked list, so a use and an eviction are O(1). (Moving an entry to the end of a `Map` by
 * delete + set and evicting through `map.entries().next()` leaves deleted slots at the front of V8's table that every eviction
 * scans again: a cache that churns every frame, like the per-time state cache of an ending, spent seconds in that scan.)
 */
export class ByteLru<K, V> {
  private readonly map = new Map<K, Node<K, V>>();
  private head: Node<K, V> | null = null; // least recently used
  private tail: Node<K, V> | null = null; // most recently used
  private total = 0;
  evictions = 0;

  constructor(public capBytes: number, private readonly onEvict?: (key: K, value: V) => void) {}

  get bytes(): number { return this.total; }
  get size(): number { return this.map.size; }
  has(key: K): boolean { return this.map.has(key); }

  private unlink(n: Node<K, V>): void {
    if (n.prev) n.prev.next = n.next; else this.head = n.next;
    if (n.next) n.next.prev = n.prev; else this.tail = n.prev;
    n.prev = n.next = null;
  }

  private append(n: Node<K, V>): void {
    n.prev = this.tail;
    n.next = null;
    if (this.tail) this.tail.next = n; else this.head = n;
    this.tail = n;
  }

  /** Value (marked most recently used) or undefined. */
  get(key: K): V | undefined {
    const n = this.map.get(key);
    if (!n) return undefined;
    if (n !== this.tail) { this.unlink(n); this.append(n); }
    return n.v;
  }

  set(key: K, v: V, bytes: number): void {
    this.delete(key);
    const n: Node<K, V> = { k: key, v, bytes, prev: null, next: null };
    this.map.set(key, n);
    this.append(n);
    this.total += bytes;
    this.trim();
  }

  delete(key: K): boolean {
    const n = this.map.get(key);
    if (!n) return false;
    this.map.delete(key);
    this.unlink(n);
    this.total -= n.bytes;
    return true;
  }

  clear(): void {
    if (this.onEvict) for (let n = this.head; n; n = n.next) this.onEvict(n.k, n.v);
    this.map.clear();
    this.head = this.tail = null;
    this.total = 0;
  }

  /** Drops least recently used entries until the total fits `capBytes` (call after lowering the cap). */
  trim(): void {
    while (this.total > this.capBytes && this.map.size > 1 && this.head) {
      const n = this.head;
      this.map.delete(n.k);
      this.unlink(n);
      this.total -= n.bytes;
      this.evictions++;
      this.onEvict?.(n.k, n.v);
    }
  }
}

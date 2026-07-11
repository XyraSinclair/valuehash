import { createSerializer, UNORDERED, type ValueKeyOptions } from './serializer.js'

export { UNORDERED }
export type { ValueKeyOptions }

/** Create a canonical-key function with a custom unordered-collection detector. */
export function createValueKey(options: ValueKeyOptions = {}): (value: unknown) => string {
    return createSerializer(options)
}

/** Canonical, exact structural key for every value in the supported domain. */
export const valueKey = createValueKey()

/**
 * Compact a canonical key with 32-bit FNV-1a. Unlike valueKey, this layer can
 * collide: use it only where a fixed-width probabilistic digest is acceptable.
 */
export function valueHash(value: unknown): number {
    const key = valueKey(value)
    let hash = 0x811c9dc5
    for (let i = 0; i < key.length; i++) {
        const unit = key.charCodeAt(i)
        hash = Math.imul(hash ^ (unit & 0xff), 0x01000193)
        hash = Math.imul(hash ^ (unit >>> 8), 0x01000193)
    }
    return hash >>> 0
}

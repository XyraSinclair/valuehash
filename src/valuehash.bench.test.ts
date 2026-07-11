import hashIt from 'hash-it'
import hashSum from 'hash-sum'
import nodeObjectHash from 'node-object-hash'
import objectHash from 'object-hash'
import { describe, expect, it } from 'vitest'
import { valueHash, valueKey } from './index.js'

const nodeHasher = nodeObjectHash.hasher({ sort: true, coerce: false })

const candidates: Record<string, (value: unknown) => unknown> = {
    valueKey,
    valueHash,
    'object-hash': (value) => objectHash(value as Parameters<typeof objectHash>[0]),
    'hash-it': hashIt,
    'node-object-hash': (value) => nodeHasher.hash(value),
    'hash-sum': hashSum,
}

type CorrectnessCase = {
    name: string
    values: () => unknown[]
    expected: 'same' | 'distinct'
    valueKeyMayThrow?: boolean
}

const correctnessCases: CorrectnessCase[] = [
    {
        name: 'object key order',
        values: () => [{ a: 1, b: 2 }, { b: 2, a: 1 }],
        expected: 'same',
    },
    {
        name: 'type confusion',
        values: () => ['1', 1, 1n, [1]],
        expected: 'distinct',
    },
    {
        name: 'Set insertion order',
        values: () => [new Set([{ a: 1 }, 2]), new Set([2, { a: 1 }])],
        expected: 'same',
    },
    {
        name: 'Set content',
        values: () => [new Set([1]), new Set([2])],
        expected: 'distinct',
    },
    {
        name: 'Map content',
        values: () => [new Map([[1, 2]]), new Map([[2, 1]])],
        expected: 'distinct',
    },
    {
        name: 'ordered self-cycle',
        values: () => {
            const a: Record<string, unknown> = { label: 1 }
            const b: Record<string, unknown> = { label: 1 }
            a.self = a
            b.self = b
            return [a, b]
        },
        expected: 'same',
    },
    {
        name: '-0 / NaN (SameValue)',
        values: () => [-0, 0, NaN, Number.NaN],
        expected: 'distinct',
    },
    {
        name: 'cycle through Set',
        values: () => {
            const a = new Set<unknown>()
            const b = new Set<unknown>()
            a.add(a)
            b.add(b)
            return [a, b]
        },
        expected: 'same',
        valueKeyMayThrow: true,
    },
]

function judge(name: string, candidate: (value: unknown) => unknown, test: CorrectnessCase): string {
    try {
        const results = test.values().map((value) => candidate(value))
        if (test.name === '-0 / NaN (SameValue)') {
            const correct = !Object.is(results[0], results[1]) && Object.is(results[2], results[3])
            return correct ? '✓' : '✗ collision/consistency'
        }
        const same = results.every((result) => Object.is(result, results[0]))
        const correct = test.expected === 'same' ? same : !same && new Set(results).size === results.length
        return correct ? '✓' : test.expected === 'same' ? '✗ inconsistent' : '✗ collision'
    } catch {
        return name === 'valueKey' && test.valueKeyMayThrow ? '△ throws by design' : '💥 throws'
    }
}

function printCorrectness(): string[][] {
    const names = ['valueKey', 'object-hash', 'hash-it', 'node-object-hash', 'hash-sum']
    const rows = correctnessCases.map((test) => [
        test.name,
        ...names.map((name) => judge(name, candidates[name], test)),
    ])
    console.log('\nCORRECTNESS')
    console.log(`| case | ${names.join(' | ')} |`)
    console.log(`|---|${names.map(() => '---').join('|')}|`)
    for (const row of rows) console.log(`| ${row.join(' | ')} |`)
    return rows
}

function tree(size: number): object {
    const nodes = Array.from({ length: size }, (_, id) => ({ id, children: [] as object[] }))
    for (let i = 1; i < size; i++) nodes[Math.floor((i - 1) / 4)].children.push(nodes[i])
    return nodes[0]
}

const workloads: Array<[string, unknown]> = [
    ['small POJO', { id: 7, query: 'birds', filters: [true, null, { limit: 20 }] }],
    ['1k-node tree', tree(1_000)],
    ['10k-element array', Array.from({ length: 10_000 }, (_, i) => i % 997)],
    [
        'Set-heavy value',
        new Set(Array.from({ length: 200 }, (_, id) => ({ id, group: id % 7, active: id % 3 === 0 }))),
    ],
]

describe.skipIf(process.env.BENCH !== '1')('ecosystem receipts', () => {
    it('prints correctness and cyclebench speed tables', async () => {
        // Imported lazily (with @vite-ignore, which stops Vite's transform-
        // time resolution) so plain `npm test` never loads cyclebench — a
        // file:../ sibling devDependency a fresh clone or CI won't have
        // built. skipIf gates execution, not the module graph.
        const { compare } = (await import(/* @vite-ignore */ 'cyclebench')) as
            typeof import('cyclebench')
        const correctness = printCorrectness()
        expect(correctness.every((row) => row[1] === '✓' || row[1] === '△ throws by design')).toBe(true)

        const reports = []
        for (const [name, value] of workloads) {
            const report = await compare({
                candidates,
                inputs: [[value]],
                agree: false,
                timeMs: 180,
                warmupMs: 45,
                targetSliceMs: 2,
            })
            reports.push([name, report] as const)
        }

        const names = Object.keys(candidates)
        console.log('\nSPEED (µs/op; cyclebench medians)')
        console.log(`| workload | ${names.join(' | ')} |`)
        console.log(`|---|${names.map(() => '---:').join('|')}|`)
        for (const [workload, report] of reports) {
            const byName = new Map(report.candidates.map((candidate) => [candidate.name, candidate]))
            const cells = names.map((name) => {
                const result = byName.get(name)!
                return result.error ? 'THREW' : (result.nsPerOp / 1_000).toFixed(2)
            })
            console.log(`| ${workload} | ${cells.join(' | ')} |`)
        }
        console.log('* hash-sum ignores Set contents; its Set-heavy timing computes the wrong result (see CORRECTNESS).')
        expect(reports.every(([, report]) => report.candidates.every((result) => !result.error))).toBe(true)
    }, 120_000)
})

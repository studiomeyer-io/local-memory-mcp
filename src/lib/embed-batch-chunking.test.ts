/**
 * embedBatch must never hand an unbounded array to the model in one forward
 * pass (memory_learn_bulk: 500 items, memory_import: far more). The real
 * Transformers.js pipeline is replaced by a recorder so the chunking is
 * observable without loading a model.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const batchSizes: number[] = [];

vi.mock('@huggingface/transformers', () => ({
  env: {},
  pipeline: async () => async (texts: string[]) => {
    batchSizes.push(texts.length);
    const dim = 384;
    const data = new Float32Array(texts.length * dim);
    // Encode the text's own number into slot 0 so order is checkable.
    texts.forEach((t, i) => {
      data[i * dim] = Number(t.replace('passage: t', ''));
    });
    return { data, dims: [texts.length, dim] };
  },
}));

describe('embedBatch chunking', () => {
  beforeEach(async () => {
    batchSizes.length = 0;
    delete process.env.MEMORY_EMBED_MOCK;
    delete process.env.MEMORY_EMBED_DISABLED;
    (await import('./embed.js'))._resetForTests();
  });
  afterEach(async () => {
    process.env.MEMORY_EMBED_MOCK = '1';
    (await import('./embed.js'))._resetForTests();
  });

  it('splits a large input into bounded forward passes, preserving order and shape', async () => {
    const { embedBatch } = await import('./embed.js');
    const texts = Array.from({ length: 100 }, (_, i) => `t${i}`);
    const out = await embedBatch(texts);

    expect(batchSizes.length).toBeGreaterThan(1);
    expect(Math.max(...batchSizes)).toBeLessThanOrEqual(32);
    expect(batchSizes.reduce((a, b) => a + b, 0)).toBe(100);

    expect(out).toHaveLength(100);
    out.forEach((v, i) => {
      expect(v).toBeInstanceOf(Float32Array);
      expect(v!.length).toBe(384);
      expect(v![0]).toBe(i);
    });
  });
});

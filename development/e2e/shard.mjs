import { z } from 'zod';

/** `--shard 2/3`: the second of three slices of a scripted lane. */
const shardSchema = z.string().regex(/^[1-9]\d?\/[1-9]\d?$/).transform(value => {
  const [index, total] = value.split('/').map(Number);
  return { index, total };
}).refine(({ index, total }) => index <= total, 'A shard index cannot exceed the shard count');

export function parseShard({ value }) {
  return value === undefined ? undefined : shardSchema.parse(value);
}

/** Round-robin keeps each slice's mix of short and long cases close to the whole run's. */
export function shardCases({ pairs, shard }) {
  if (!shard) return pairs;
  const slice = [];
  for (let position = shard.index - 1; position < pairs.length; position += shard.total) slice.push(pairs[position]);
  return slice;
}

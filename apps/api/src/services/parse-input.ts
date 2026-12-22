import { ValidationError } from '@social-crm/core';
import { z } from 'zod';

/** Validates untrusted service input, reporting failures as a domain error. */
export function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  input: z.input<Schema>,
): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ValidationError(z.prettifyError(result.error), { cause: result.error });
  }
  return result.data;
}

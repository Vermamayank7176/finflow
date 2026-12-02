import { z } from 'zod';
import { emailSchema, fullNameSchema } from '../auth/auth.validators';

export const updateProfileBody = z
  .object({ fullName: fullNameSchema.optional() })
  .refine((b) => Object.keys(b).length > 0, { message: 'Provide at least one field to update' });

export const recipientLookupQuery = z.object({ email: emailSchema });

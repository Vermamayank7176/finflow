import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Check, X } from 'lucide-react';
import { ApiError } from '../../api/client';
import { isAdmin } from '../../api/types';
import { useAuth } from '../../providers/auth';
import { Alert, Button, Card, Field, Input, Select } from '../../components/ui/primitives';
import { Logo } from '../../components/layout/shell';
import { cn, formatDateTime } from '../../lib/utils';

const loginSchema = z.object({ email: z.email('Enter a valid email'), password: z.string().min(1, 'Password is required') });

/** Mirrors the server's password policy for instant feedback (the server still validates). */
export const PASSWORD_RULES: [string, (p: string) => boolean][] = [
  ['At least 10 characters', (p) => p.length >= 10],
  ['An uppercase letter', (p) => /[A-Z]/.test(p)],
  ['A lowercase letter', (p) => /[a-z]/.test(p)],
  ['A number', (p) => /\d/.test(p)],
  ['A symbol', (p) => /[^A-Za-z0-9]/.test(p)],
];

export const passwordSchema = z
  .string()
  .max(128)
  .refine((p) => PASSWORD_RULES.every(([, ok]) => ok(p)), 'Password does not meet the requirements');

const registerSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Enter your full name').max(100),
    email: z.email('Enter a valid email'),
    password: passwordSchema,
    confirmPassword: z.string(),
    currency: z.enum(['INR', 'USD']),
  })
  .refine((d) => d.password === d.confirmPassword, { path: ['confirmPassword'], message: 'Passwords do not match' });

function AuthCard({ title, subtitle, children }: { title: string; subtitle: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex max-w-md flex-col px-4 py-16">
      <div className="mb-6 flex justify-center">
        <Logo />
      </div>
      <Card className="p-6 sm:p-8">
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>
        <div className="mt-6">{children}</div>
      </Card>
    </div>
  );
}

const describeLoginError = (err: unknown) => {
  if (!(err instanceof ApiError)) return 'Something went wrong. Please retry.';
  if (err.code === 'ACCOUNT_LOCKED') {
    const until = (err.details as { lockedUntil?: string } | undefined)?.lockedUntil;
    return `Too many failed attempts. Your account is locked${until ? ` until ${formatDateTime(until)}` : ''}.`;
  }
  return err.message;
};

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<z.infer<typeof loginSchema>>({ resolver: zodResolver(loginSchema) });

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    try {
      const user = await login(values.email, values.password);
      const next = params.get('next');
      navigate(next && next.startsWith('/') && !next.startsWith('//') ? next : isAdmin(user.role) ? '/admin' : '/app', { replace: true });
    } catch (err) {
      setError(describeLoginError(err));
    }
  });

  return (
    <AuthCard
      title="Welcome back"
      subtitle={
        <>
          New here?{' '}
          <Link to="/register" className="font-medium text-brand-600">
            Create a demo wallet
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Email" htmlFor="email" error={formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" invalid={!!formState.errors.email} {...register('email')} />
        </Field>
        <Field label="Password" htmlFor="password" error={formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="current-password" invalid={!!formState.errors.password} {...register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={formState.isSubmitting}>
          Sign in
        </Button>
      </form>
    </AuthCard>
  );
}

export function RegisterPage() {
  const { register: signUp } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState, control } = useForm<z.infer<typeof registerSchema>>({
    resolver: zodResolver(registerSchema),
    defaultValues: { currency: 'INR' },
  });
  const password = useWatch({ control, name: 'password' }) ?? '';

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    try {
      await signUp(values);
      navigate('/app', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Registration failed. Please retry.');
    }
  });

  return (
    <AuthCard
      title="Create your demo wallet"
      subtitle={
        <>
          Already registered?{' '}
          <Link to="/login" className="font-medium text-brand-600">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Full name" htmlFor="fullName" error={formState.errors.fullName?.message}>
          <Input id="fullName" autoComplete="name" invalid={!!formState.errors.fullName} {...register('fullName')} />
        </Field>
        <Field label="Email" htmlFor="email" error={formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" invalid={!!formState.errors.email} {...register('email')} />
        </Field>
        <Field label="Password" htmlFor="password" error={formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="new-password" invalid={!!formState.errors.password} {...register('password')} />
        </Field>
        <ul className="grid grid-cols-2 gap-1 text-xs" aria-label="Password requirements">
          {PASSWORD_RULES.map(([label, ok]) => (
            <li key={label} className={cn('flex items-center gap-1', ok(password) ? 'text-emerald-600' : 'text-slate-500')}>
              {ok(password) ? <Check className="size-3" aria-hidden /> : <X className="size-3" aria-hidden />} {label}
            </li>
          ))}
        </ul>
        <Field label="Confirm password" htmlFor="confirmPassword" error={formState.errors.confirmPassword?.message}>
          <Input id="confirmPassword" type="password" autoComplete="new-password" invalid={!!formState.errors.confirmPassword} {...register('confirmPassword')} />
        </Field>
        <Field label="Wallet currency" htmlFor="currency" hint="Transfers only work between wallets of the same currency.">
          <Select id="currency" {...register('currency')}>
            <option value="INR">Indian Rupee (INR)</option>
            <option value="USD">US Dollar (USD)</option>
          </Select>
        </Field>
        <Button type="submit" className="w-full" loading={formState.isSubmitting}>
          Create account
        </Button>
        <p className="text-center text-xs text-slate-500">By continuing you accept the demo Terms. No real money is ever involved.</p>
      </form>
    </AuthCard>
  );
}

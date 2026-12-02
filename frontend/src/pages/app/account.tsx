import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Check, LogOut, Monitor, X } from 'lucide-react';
import { ApiError } from '../../api/client';
import { authApi, userApi } from '../../api/endpoints';
import { qk } from '../../api/query-keys';
import { ROLE_LABEL } from '../../api/types';
import { PageHeader } from '../../components/layout/shell';
import { Alert, Badge, Button, Card, CardHeader, Field, Input } from '../../components/ui/primitives';
import { ErrorState, LoadingRows, Modal } from '../../components/ui/feedback';
import { useToast } from '../../components/ui/toast';
import { useAuth } from '../../providers/auth';
import { cn, formatDate, formatDateTime, timeAgo } from '../../lib/utils';
import { PASSWORD_RULES, passwordSchema } from '../public/auth-pages';

const profileSchema = z.object({ fullName: z.string().trim().min(2, 'Enter your full name').max(100) });

export function ProfilePage() {
  const { setUser } = useAuth();
  const profile = useQuery({ queryKey: qk.me, queryFn: userApi.profile });
  const toast = useToast();
  const queryClient = useQueryClient();
  const { register, handleSubmit, formState } = useForm<z.infer<typeof profileSchema>>({
    resolver: zodResolver(profileSchema),
    values: profile.data ? { fullName: profile.data.fullName } : undefined,
  });
  const update = useMutation({
    mutationFn: userApi.updateProfile,
    onSuccess: (u) => {
      setUser(u);
      void queryClient.invalidateQueries({ queryKey: qk.me });
      toast.success('Profile updated');
    },
  });

  if (profile.isError) return <ErrorState error={profile.error} onRetry={() => profile.refetch()} />;
  const u = profile.data;
  return (
    <>
      <PageHeader title="Profile" description="Your account details." />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Personal information" />
          <form onSubmit={handleSubmit((v) => update.mutate(v))} className="space-y-4 p-5" noValidate>
            {update.isError && <Alert tone="danger">{update.error instanceof ApiError ? update.error.message : 'Update failed'}</Alert>}
            <Field label="Full name" htmlFor="fullName" error={formState.errors.fullName?.message}>
              <Input id="fullName" invalid={!!formState.errors.fullName} {...register('fullName')} />
            </Field>
            <Field label="Email" htmlFor="email" hint="Email changes are not supported in this demo (they would require verification).">
              <Input id="email" value={u?.email ?? ''} disabled readOnly />
            </Field>
            <Button type="submit" loading={update.isPending} disabled={!u}>
              Save changes
            </Button>
          </form>
        </Card>
        <Card>
          <CardHeader title="Account" />
          {u ? (
            <dl className="space-y-3 p-5 text-sm">
              <div className="flex justify-between">
                <dt className="text-slate-500">Role</dt>
                <dd>
                  <Badge tone={u.role === 'USER' ? 'neutral' : 'brand'}>{ROLE_LABEL[u.role]}</Badge>
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Status</dt>
                <dd>
                  <Badge tone="success">{u.status}</Badge>
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Member since</dt>
                <dd>{formatDate(u.createdAt)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Last sign-in</dt>
                <dd>{formatDateTime(u.lastLoginAt)}</dd>
              </div>
            </dl>
          ) : (
            <LoadingRows rows={3} />
          )}
        </Card>
      </div>
    </>
  );
}

const passwordFormSchema = z
  .object({ currentPassword: z.string().min(1, 'Required'), newPassword: passwordSchema, confirmPassword: z.string() })
  .refine((d) => d.newPassword === d.confirmPassword, { path: ['confirmPassword'], message: 'Passwords do not match' });

export function SecurityPage() {
  const { logoutAll } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [confirmAll, setConfirmAll] = useState(false);
  const sessions = useQuery({ queryKey: qk.sessions, queryFn: authApi.sessions });
  const { register, handleSubmit, formState, control, reset } = useForm<z.infer<typeof passwordFormSchema>>({ resolver: zodResolver(passwordFormSchema) });
  const newPassword = useWatch({ control, name: 'newPassword' }) ?? '';
  const change = useMutation({
    mutationFn: userApi.changePassword,
    onSuccess: (r) => {
      toast.success('Password changed', r.message);
      reset();
      void queryClient.invalidateQueries({ queryKey: qk.sessions });
    },
  });
  const revoke = useMutation({ mutationFn: authApi.revokeSession, onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.sessions }) });
  const all = useMutation({
    mutationFn: logoutAll,
    onSuccess: () => navigate('/login', { replace: true }),
  });

  return (
    <>
      <PageHeader title="Security" description="Password, devices and sessions." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Change password" description="Other devices will be signed out." />
          <form onSubmit={handleSubmit((v) => change.mutate(v))} className="space-y-4 p-5" noValidate>
            {change.isError && <Alert tone="danger">{change.error instanceof ApiError ? change.error.message : 'Password change failed'}</Alert>}
            <Field label="Current password" htmlFor="currentPassword" error={formState.errors.currentPassword?.message}>
              <Input id="currentPassword" type="password" autoComplete="current-password" {...register('currentPassword')} />
            </Field>
            <Field label="New password" htmlFor="newPassword" error={formState.errors.newPassword?.message}>
              <Input id="newPassword" type="password" autoComplete="new-password" {...register('newPassword')} />
            </Field>
            <ul className="grid grid-cols-2 gap-1 text-xs">
              {PASSWORD_RULES.map(([label, ok]) => (
                <li key={label} className={cn('flex items-center gap-1', ok(newPassword) ? 'text-emerald-600' : 'text-slate-500')}>
                  {ok(newPassword) ? <Check className="size-3" aria-hidden /> : <X className="size-3" aria-hidden />} {label}
                </li>
              ))}
            </ul>
            <Field label="Confirm new password" htmlFor="confirmPassword" error={formState.errors.confirmPassword?.message}>
              <Input id="confirmPassword" type="password" autoComplete="new-password" {...register('confirmPassword')} />
            </Field>
            <Button type="submit" loading={change.isPending}>
              Update password
            </Button>
          </form>
        </Card>
        <Card>
          <CardHeader
            title="Active sessions"
            description="Every device signed in to your account."
            action={
              <Button variant="danger" size="sm" icon={<LogOut className="size-4" />} onClick={() => setConfirmAll(true)}>
                Sign out everywhere
              </Button>
            }
          />
          {sessions.isLoading ? (
            <LoadingRows rows={3} />
          ) : sessions.isError ? (
            <ErrorState error={sessions.error} onRetry={() => sessions.refetch()} />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {sessions.data!.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-5 py-4">
                  <Monitor className="size-5 shrink-0 text-slate-400" aria-hidden />
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="truncate font-medium" title={s.userAgent ?? ''}>
                      {s.userAgent?.split(' ')[0] ?? 'Unknown device'} {s.current && <Badge tone="success">This device</Badge>}
                    </p>
                    <p className="text-xs text-slate-500">
                      {s.ip ?? 'unknown IP'} · active {timeAgo(s.lastUsedAt)} · signed in {formatDate(s.createdAt)}
                    </p>
                  </div>
                  {!s.current && (
                    <Button variant="ghost" size="sm" loading={revoke.isPending && revoke.variables === s.id} onClick={() => revoke.mutate(s.id)}>
                      Revoke
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <Modal
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        title="Sign out from all devices?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmAll(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={all.isPending} onClick={() => all.mutate()}>
              Sign out everywhere
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600 dark:text-slate-300">Every session, including this one, is revoked immediately and all access tokens stop working.</p>
      </Modal>
    </>
  );
}

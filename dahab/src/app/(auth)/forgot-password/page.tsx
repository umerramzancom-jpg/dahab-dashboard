'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { createClient } from '@/lib/supabase/client';
import { forgotSchema } from '@/lib/schemas';
import { Button } from '@/components/ui/button';
import { Field, Input, Notice } from '@/components/ui/input';
import type { z } from 'zod';

type V = z.infer<typeof forgotSchema>;
export default function ForgotPage() {
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<V>({ resolver: zodResolver(forgotSchema) });
  const onSubmit = async (v: V) => {
    setError(null);
    const { error } = await createClient().auth.resetPasswordForEmail(v.email, { redirectTo: `${location.origin}/auth/callback?next=/reset-password` });
    if (error) return setError(error.message);
    setSent(true);
  };
  if (sent) return <Notice kind="ok">If that email has an account, a reset link is on its way.</Notice>;
  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
      <h2 className="text-lg font-medium">Reset password</h2>
      {error && <Notice kind="error">{error}</Notice>}
      <Field label="Email" error={errors.email?.message}><Input type="email" autoComplete="email" {...register('email')} /></Field>
      <Button type="submit" className="w-full" disabled={isSubmitting}>{isSubmitting ? 'Sending…' : 'Send reset link'}</Button>
      <Link href="/login" className="block text-sm underline">Back to login</Link>
    </form>
  );
}

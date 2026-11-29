'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { createClient } from '@/lib/supabase/client';
import { loginSchema } from '@/lib/schemas';
import { Button } from '@/components/ui/button';
import { Field, Input, Notice } from '@/components/ui/input';
import type { z } from 'zod';

type V = z.infer<typeof loginSchema>;
export default function LoginPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<V>({ resolver: zodResolver(loginSchema) });
  const onSubmit = async (v: V) => {
    setError(null);
    const { error } = await createClient().auth.signInWithPassword(v);
    if (error) return setError(error.message);
    router.replace('/dashboard'); router.refresh();
  };
  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
      <h2 className="text-lg font-medium">Log in</h2>
      {error && <Notice kind="error">{error}</Notice>}
      <Field label="Email" error={errors.email?.message}><Input type="email" autoComplete="email" {...register('email')} /></Field>
      <Field label="Password" error={errors.password?.message}><Input type="password" autoComplete="current-password" {...register('password')} /></Field>
      <Button type="submit" className="w-full" disabled={isSubmitting}>{isSubmitting ? 'Logging in…' : 'Log in'}</Button>
      <div className="flex justify-between text-sm"><Link href="/forgot-password" className="underline">Forgot password?</Link><Link href="/signup" className="underline">Create account</Link></div>
    </form>
  );
}
